#!/usr/bin/env python3
"""Shows, with IAM's own policy simulator, what the competition demo's two roles can and
cannot do in the account they would be created in. Read-only: iam:SimulateCustomPolicy
(evaluates the synthesized policies; nothing has to exist) and describe calls to find the
account's real LifeDeck resources. Run with explicitly selected credentials, e.g.
  aws_guard.py run production-admin -- python3 simulate-iam.py <cdk.out dir>
Prints one JSON result: every case with the decision IAM gives and the one expected.
"""
import json, subprocess, sys

out_dir = sys.argv[1]
def aws(*a):
    p = subprocess.run(["aws", *a, "--output", "json"], capture_output=True, text=True)
    if p.returncode: raise SystemExit(f"aws {' '.join(a[:2])}: {p.stderr.strip()[:200]}")
    return json.loads(p.stdout or "null")

acct = aws("sts", "get-caller-identity")["Account"]
region = "us-east-1"
tpl = json.load(open(f"{out_dir}/LifeDeckCompetitionDemoAccessStack.template.json"))
names = {k: v["Properties"].get("RoleName") for k, v in tpl["Resources"].items() if v["Type"] == "AWS::IAM::Role"}
def resolve(x):
    if isinstance(x, list): return [resolve(i) for i in x]
    if isinstance(x, dict):
        if "Fn::GetAtt" in x: return f"arn:aws:iam::{acct}:role/{names[x['Fn::GetAtt'][0]]}"
        if "Ref" in x: return {"AWS::AccountId": acct, "AWS::Region": region, "AWS::Partition": "aws"}[x["Ref"]]
        if "Fn::Join" in x: return x["Fn::Join"][0].join(str(resolve(i)) for i in x["Fn::Join"][1])
        return {k: resolve(v) for k, v in x.items()}
    return x
policies = {}
for k, v in tpl["Resources"].items():
    if v["Type"] == "AWS::IAM::Policy":
        role = names[v["Properties"]["Roles"][0]["Ref"]]
        policies[role] = json.dumps(resolve(v["Properties"]["PolicyDocument"]))

# The account's real LifeDeck resources (production), and the demo's own.
def out(stack, key):
    o = aws("cloudformation", "describe-stacks", "--stack-name", stack)["Stacks"][0].get("Outputs", [])
    return next((x["OutputValue"] for x in o if x["OutputKey"] == key), None)
prod_stack = aws("cloudformation", "describe-stacks", "--stack-name", "TripdeckStack")["Stacks"][0]["StackId"]
demo_stack = aws("cloudformation", "describe-stacks", "--stack-name", "LifeDeckDemoStack")["Stacks"][0]["StackId"]
tables = [t for t in aws("dynamodb", "list-tables")["TableNames"] if t.startswith("tripdeck")]
fn = aws("lambda", "get-function", "--function-name", "tripdeck-api")["Configuration"]["FunctionArn"]
pools = aws("cognito-idp", "list-user-pools", "--max-results", "20")["UserPools"]
pool = f"arn:aws:cognito-idp:{region}:{acct}:userpool/{pools[0]['Id']}" if pools else None
prod_site = out("TripdeckStack", "S3SiteBucket"); prod_dist = out("TripdeckStack", "CloudFrontDistributionId")
gen_bucket = out("LifeDeckDemoStack", "DemoBucketName"); gen_dist = out("LifeDeckDemoStack", "DemoDistributionId")
site_b, logs_b = f"lifedeck-competition-demo-site-{acct}", f"lifedeck-competition-demo-logs-{acct}"
cfn_role = f"arn:aws:iam::{acct}:role/lifedeck-competition-demo-cfn"
dist = lambda i: f"arn:aws:cloudfront::{acct}:distribution/{i}"
untagged = [{"ContextKeyName": "aws:ResourceTag/lifedeck:site", "ContextKeyValues": ["none"], "ContextKeyType": "string"}]
tagged = [{"ContextKeyName": "aws:ResourceTag/lifedeck:site", "ContextKeyValues": ["competition-demo"], "ContextKeyType": "string"}]
req_tag = [{"ContextKeyName": "aws:RequestTag/lifedeck:site", "ContextKeyValues": ["competition-demo"], "ContextKeyType": "string"}]
svc_role = [{"ContextKeyName": "cloudformation:RoleArn", "ContextKeyValues": [cfn_role], "ContextKeyType": "string"},
            {"ContextKeyName": "iam:PassedToService", "ContextKeyValues": ["cloudformation.amazonaws.com"], "ContextKeyType": "string"}]
DEMO_STACK = f"arn:aws:cloudformation:{region}:{acct}:stack/LifeDeckCompetitionDemoStack/x"

# (role, label, action, resource, context, expected: allowed | denied)
cases = []
for role in ("lifedeck-competition-demo-deployer", "lifedeck-competition-demo-cfn"):
    D = lambda label, action, res, ctx=None: cases.append((role, label, action, res, ctx or [], "denied"))
    D("production stack: update", "cloudformation:UpdateStack", prod_stack); D("production stack: delete", "cloudformation:DeleteStack", prod_stack)
    D("production stack: change set", "cloudformation:CreateChangeSet", prod_stack, svc_role)
    D("general demo stack: delete", "cloudformation:DeleteStack", demo_stack, svc_role)
    for t in tables: D(f"DynamoDB {t}: write", "dynamodb:PutItem", f"arn:aws:dynamodb:{region}:{acct}:table/{t}"); D(f"DynamoDB {t}: delete table", "dynamodb:DeleteTable", f"arn:aws:dynamodb:{region}:{acct}:table/{t}")
    D("API Lambda: change code", "lambda:UpdateFunctionCode", fn); D("API Lambda: invoke", "lambda:InvokeFunction", fn)
    if pool: D("Cognito user pool: change", "cognito-idp:UpdateUserPool", pool); D("Cognito: delete user", "cognito-idp:AdminDeleteUser", pool)
    D("Bedrock: invoke", "bedrock:InvokeModel", f"arn:aws:bedrock:{region}::foundation-model/anthropic.claude-sonnet-4-6")
    for b, n in ((prod_site, "production site bucket"), (gen_bucket, "general demo bucket"), (f"cdk-hnb659fds-assets-{acct}-{region}", "CDK assets bucket")):
        if b: D(f"{n}: write object", "s3:PutObject", f"arn:aws:s3:::{b}/index.html"); D(f"{n}: change policy", "s3:PutBucketPolicy", f"arn:aws:s3:::{b}"); D(f"{n}: delete", "s3:DeleteBucket", f"arn:aws:s3:::{b}")
    for d, n in ((prod_dist, "production distribution"), (gen_dist, "general demo distribution")):
        if d: D(f"{n}: update", "cloudfront:UpdateDistribution", dist(d), untagged); D(f"{n}: delete", "cloudfront:DeleteDistribution", dist(d), untagged); D(f"{n}: invalidate", "cloudfront:CreateInvalidation", dist(d), untagged)
    D("IAM: create role", "iam:CreateRole", f"arn:aws:iam::{acct}:role/anything"); D("IAM: attach policy to the deploy role", "iam:AttachRolePolicy", f"arn:aws:iam::{acct}:role/lifedeck-ci-deploy")
    D("IAM: change own policy", "iam:PutRolePolicy", f"arn:aws:iam::{acct}:role/{role}")
    D("assume another role", "sts:AssumeRole", f"arn:aws:iam::{acct}:role/PersonalAdministrator")
    D("KMS", "kms:Decrypt", f"arn:aws:kms:{region}:{acct}:key/x"); D("SSM parameter", "ssm:GetParameter", f"arn:aws:ssm:{region}:{acct}:parameter/tripdeck/tavily-api-key")
A = lambda role, label, action, res, ctx=None: cases.append((role, label, action, res, ctx or [], "allowed"))
dep, cfn = "lifedeck-competition-demo-deployer", "lifedeck-competition-demo-cfn"
A(dep, "demo stack: change set through the service role", "cloudformation:CreateChangeSet", DEMO_STACK, svc_role)
A(dep, "demo stack: execute change set", "cloudformation:ExecuteChangeSet", DEMO_STACK)
A(dep, "demo stack: delete through the service role", "cloudformation:DeleteStack", DEMO_STACK, svc_role)
cases.append((dep, "demo stack: change set WITHOUT the service role", "cloudformation:CreateChangeSet", DEMO_STACK, [], "denied"))
A(dep, "pass the service role to CloudFormation", "iam:PassRole", cfn_role, svc_role)
cases.append((dep, "pass the service role to Lambda", "iam:PassRole", cfn_role, [{"ContextKeyName": "iam:PassedToService", "ContextKeyValues": ["lambda.amazonaws.com"], "ContextKeyType": "string"}], "denied"))
A(dep, "upload site file", "s3:PutObject", f"arn:aws:s3:::{site_b}/index.html"); A(dep, "empty versioned bucket", "s3:DeleteObjectVersion", f"arn:aws:s3:::{logs_b}/x")
A(dep, "invalidate the demo distribution", "cloudfront:CreateInvalidation", dist("EDEMO"), tagged)
A(cfn, "create demo site bucket", "s3:CreateBucket", f"arn:aws:s3:::{site_b}"); A(cfn, "set demo bucket versioning", "s3:PutBucketVersioning", f"arn:aws:s3:::{site_b}")
A(cfn, "create tagged distribution", "cloudfront:CreateDistributionWithTags", dist("*"), req_tag)
cases.append((cfn, "create UNtagged distribution", "cloudfront:CreateDistributionWithTags", dist("*"), [{"ContextKeyName": "aws:RequestTag/lifedeck:site", "ContextKeyValues": ["other"], "ContextKeyType": "string"}], "denied"))
A(cfn, "update the demo distribution", "cloudfront:UpdateDistribution", dist("EDEMO"), tagged)
A(cfn, "create the demo log source", "logs:PutDeliverySource", f"arn:aws:logs:{region}:{acct}:delivery-source:lifedeck-competition-demo-access-logs")
cases.append((cfn, "the general demo's log source", "logs:DeleteDeliverySource", f"arn:aws:logs:{region}:{acct}:delivery-source:lifedeck-demo-access-logs", [], "denied"))

results = []
for role, label, action, res, ctx, want in cases:
    r = aws("iam", "simulate-custom-policy", "--policy-input-list", policies[role], "--action-names", action, "--resource-arns", res,
            *(["--context-entries", json.dumps(ctx)] if ctx else []))["EvaluationResults"][0]
    got = "allowed" if r["EvalDecision"] == "allowed" else "denied"
    results.append({"role": role.replace("lifedeck-competition-demo-", ""), "case": label, "action": action, "decision": r["EvalDecision"], "ok": got == want})
bad = [r for r in results if not r["ok"]]
print(json.dumps({"cases": len(results), "as_expected": len(results) - len(bad), "unexpected": bad, "results": results}, indent=1))
sys.exit(1 if bad else 0)
