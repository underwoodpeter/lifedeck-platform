#!/usr/bin/env python3
"""Shows, with IAM's own policy simulator, what each public site's two roles can and cannot
do in the account they would be created in. Read-only: iam:SimulateCustomPolicy (evaluates
the synthesized policies; nothing has to exist) and describe calls to find the account's
real LifeDeck resources and hosted zones. Run with explicitly selected credentials, e.g.
  aws_guard.py run production-admin -- python3 simulate-iam.py <cdk.out dir> <domain>
Prints one JSON result: every case with the decision IAM gives and the one expected.
"""
import json, subprocess, sys

out_dir, domain = sys.argv[1], sys.argv[2]
def aws(*a):
    p = subprocess.run(["aws", *a, "--output", "json"], capture_output=True, text=True)
    if p.returncode: raise SystemExit(f"aws {' '.join(a[:2])}: {p.stderr.strip()[:200]}")
    return json.loads(p.stdout or "null")

acct = aws("sts", "get-caller-identity")["Account"]
region = "us-east-1"
tpl = json.load(open(f"{out_dir}/LifeDeckWebAccessStack.template.json"))
names = {k: v["Properties"].get("RoleName") for k, v in tpl["Resources"].items() if v["Type"] == "AWS::IAM::Role"}
def resolve(x):
    if isinstance(x, list): return [resolve(i) for i in x]
    if isinstance(x, dict):
        if "Fn::GetAtt" in x: return f"arn:aws:iam::{acct}:role/{names[x['Fn::GetAtt'][0]]}"
        if "Ref" in x: return {"AWS::AccountId": acct, "AWS::Region": region, "AWS::Partition": "aws"}[x["Ref"]]
        if "Fn::Join" in x: return x["Fn::Join"][0].join(str(resolve(i)) for i in x["Fn::Join"][1])
        return {k: resolve(v) for k, v in x.items()}
    return x
policies = {names[v["Properties"]["Roles"][0]["Ref"]]: json.dumps(resolve(v["Properties"]["PolicyDocument"]))
            for v in tpl["Resources"].values() if v["Type"] == "AWS::IAM::Policy"}

# The account's real LifeDeck resources (production) and hosted zones.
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
zones = {z["Name"].rstrip("."): z["Id"].split("/")[-1] for z in aws("route53", "list-hosted-zones")["HostedZones"]}
certs = [(c["CertificateArn"], c["DomainName"]) for c in aws("acm", "list-certificates")["CertificateSummaryList"]]
zone = zones[domain]; other_zones = [z for n, z in zones.items() if n != domain]
zarn = lambda z: f"arn:aws:route53:::hostedzone/{z}"
dist = lambda i: f"arn:aws:cloudfront::{acct}:distribution/{i}"
ctx = lambda k, v, t="string": {"ContextKeyName": k, "ContextKeyValues": v if isinstance(v, list) else [v], "ContextKeyType": t}
def dns(names, types): return [ctx("route53:ChangeResourceRecordSetsNormalizedRecordNames", names, "stringList"), ctx("route53:ChangeResourceRecordSetsRecordTypes", types, "stringList")]

SITES = {"website": [domain, f"www.{domain}"], "competition-demo": [f"demo.{domain}"]}
cases = []
for site, own in SITES.items():
    other_site = next(s for s in SITES if s != site)
    dep, cfn = f"lifedeck-{site}-deployer", f"lifedeck-{site}-cfn"
    cfn_role = f"arn:aws:iam::{acct}:role/{cfn}"
    stack = {"website": "LifeDeckWebsiteStack", "competition-demo": "LifeDeckCompetitionDemoStack"}[site]
    other_stack = {"website": "LifeDeckCompetitionDemoStack", "competition-demo": "LifeDeckWebsiteStack"}[site]
    own_stack = f"arn:aws:cloudformation:{region}:{acct}:stack/{stack}/x"
    svc = [ctx("cloudformation:RoleArn", cfn_role), ctx("iam:PassedToService", "cloudformation.amazonaws.com")]
    tagged, untagged, other_tag = [ctx("aws:ResourceTag/lifedeck:site", site)], [ctx("aws:ResourceTag/lifedeck:site", "none")], [ctx("aws:ResourceTag/lifedeck:site", other_site)]
    for role in (dep, cfn):
        D = lambda label, action, res, c=None: cases.append((role, label, action, res, c or [], "denied"))
        D("production stack: update", "cloudformation:UpdateStack", prod_stack); D("production stack: delete", "cloudformation:DeleteStack", prod_stack, svc)
        D("general demo stack: delete", "cloudformation:DeleteStack", demo_stack, svc)
        D("the other site's stack: change set", "cloudformation:CreateChangeSet", f"arn:aws:cloudformation:{region}:{acct}:stack/{other_stack}/x", svc)
        for t in tables: D(f"DynamoDB {t}: write", "dynamodb:PutItem", f"arn:aws:dynamodb:{region}:{acct}:table/{t}"); D(f"DynamoDB {t}: delete", "dynamodb:DeleteTable", f"arn:aws:dynamodb:{region}:{acct}:table/{t}")
        D("API Lambda: change code", "lambda:UpdateFunctionCode", fn); D("API Lambda: invoke", "lambda:InvokeFunction", fn)
        if pool: D("Cognito: change pool", "cognito-idp:UpdateUserPool", pool); D("Cognito: delete user", "cognito-idp:AdminDeleteUser", pool)
        D("Bedrock: invoke", "bedrock:InvokeModel", f"arn:aws:bedrock:{region}::foundation-model/anthropic.claude-sonnet-4-6")
        for b, n in ((prod_site, "production site bucket"), (gen_bucket, "general demo bucket"), (f"lifedeck-{other_site}-site-{acct}", "the other site's bucket"), (f"cdk-hnb659fds-assets-{acct}-{region}", "CDK assets bucket")):
            if b: D(f"{n}: write object", "s3:PutObject", f"arn:aws:s3:::{b}/index.html"); D(f"{n}: change policy", "s3:PutBucketPolicy", f"arn:aws:s3:::{b}"); D(f"{n}: delete", "s3:DeleteBucket", f"arn:aws:s3:::{b}")
        for d_, n in ((prod_dist, "production distribution"), (gen_dist, "general demo distribution")):
            if d_: D(f"{n}: update", "cloudfront:UpdateDistribution", dist(d_), untagged); D(f"{n}: invalidate", "cloudfront:CreateInvalidation", dist(d_), untagged)
        D("the other site's distribution: update", "cloudfront:UpdateDistribution", dist("EOTHER"), other_tag)
        D("an untagged certificate: delete", "acm:DeleteCertificate", f"arn:aws:acm:{region}:{acct}:certificate/x", untagged)
        for z in other_zones: D("DNS in another hosted zone", "route53:ChangeResourceRecordSets", zarn(z), dns([f"x.{domain}"], ["A"]))
        D("delete the site's hosted zone", "route53:DeleteHostedZone", zarn(zone)); D("create a hosted zone", "route53:CreateHostedZone", "*")
        D("domain registration", "route53domains:UpdateDomainNameservers", "*")
        D("IAM: create role", "iam:CreateRole", f"arn:aws:iam::{acct}:role/anything"); D("IAM: change own policy", "iam:PutRolePolicy", f"arn:aws:iam::{acct}:role/{role}")
        D("assume another role", "sts:AssumeRole", f"arn:aws:iam::{acct}:role/SomeOtherRole")
        D("move a domain name from another distribution", "cloudfront:AssociateAlias", dist("EOWN"), tagged)
        D("KMS", "kms:Decrypt", f"arn:aws:kms:{region}:{acct}:key/x"); D("SSM parameter", "ssm:GetParameter", f"arn:aws:ssm:{region}:{acct}:parameter/x")
    A = lambda role, label, action, res, c=None, want="allowed": cases.append((role, label, action, res, c or [], want))
    site_types = ["AWS::S3::Bucket", "AWS::S3::BucketPolicy", "AWS::CloudFront::Distribution", "AWS::CloudFront::OriginAccessControl",
                  "AWS::CloudFront::ResponseHeadersPolicy", "AWS::Route53::RecordSet"]
    types = lambda t: [ctx("cloudformation:ResourceTypes", t, "stringList")]
    A(dep, "own stack: change set through the service role", "cloudformation:CreateChangeSet", own_stack, svc + types(site_types))
    A(dep, "own stack: change set with a Lambda function in it", "cloudformation:CreateChangeSet", own_stack, svc + types(site_types + ["AWS::Lambda::Function"]), "denied")
    A(dep, "own stack: change set with a certificate in it (the access stack's)", "cloudformation:CreateChangeSet", own_stack, svc + types(site_types + ["AWS::CertificateManager::Certificate"]), "denied")
    A(dep, "own stack: change set with an IAM role in it", "cloudformation:CreateChangeSet", own_stack, svc + types(["AWS::IAM::Role"]), "denied")
    A(dep, "own stack: change set with a nested stack in it", "cloudformation:CreateChangeSet", own_stack, svc + types(["AWS::CloudFormation::Stack"]), "denied")
    A(dep, "own stack: change set importing an existing distribution", "cloudformation:CreateChangeSet", own_stack,
      svc + types(site_types) + [ctx("cloudformation:ImportResourceTypes", ["AWS::CloudFront::Distribution"], "stringList")], "denied")
    A(dep, "own stack: roll back a failed update", "cloudformation:ContinueUpdateRollback", own_stack, svc)
    A(dep, "own stack: cancel an update", "cloudformation:CancelUpdateStack", own_stack)
    A(dep, "own stack: delete through the service role", "cloudformation:DeleteStack", own_stack, svc)
    A(dep, "own stack: change set WITHOUT the service role", "cloudformation:CreateChangeSet", own_stack, [], "denied")
    A(dep, "own stack: execute", "cloudformation:ExecuteChangeSet", own_stack)
    A(dep, "pass the service role to CloudFormation", "iam:PassRole", cfn_role, svc)
    A(dep, "pass the service role to Lambda", "iam:PassRole", cfn_role, [ctx("iam:PassedToService", "lambda.amazonaws.com")], "denied")
    A(dep, "upload a site file", "s3:PutObject", f"arn:aws:s3:::lifedeck-{site}-site-{acct}/index.html")
    A(dep, "invalidate own distribution", "cloudfront:CreateInvalidation", dist("EOWN"), tagged)
    A(dep, "change DNS directly", "route53:ChangeResourceRecordSets", zarn(zone), dns(own, ["A"]), "denied")
    A(cfn, "create own bucket", "s3:CreateBucket", f"arn:aws:s3:::lifedeck-{site}-site-{acct}")
    A(cfn, "create own tagged distribution", "cloudfront:CreateDistributionWithTags", dist("*"), [ctx("aws:RequestTag/lifedeck:site", site)])
    A(cfn, "create a distribution tagged for the other site", "cloudfront:CreateDistributionWithTags", dist("*"), [ctx("aws:RequestTag/lifedeck:site", other_site)], "denied")
    names_ctx = lambda n: [ctx("acm:DomainNames", n, "stringList")]
    # Certificates are LifeDeckWebAccessStack's: no ACM write for either role, whatever the names or tags.
    for role in (dep, cfn):
        for label, names in (("its own names", own), ("the other site's names", SITES[other_site]), ("a wildcard", [f"*.{domain}"]), ("an unrelated domain", ["example.net"]), ("no names", None)):
            A(role, f"request a certificate for {label}", "acm:RequestCertificate", "*", names_ctx(names) if names else [], "denied")
        for c, cname in certs:
            A(role, f"tag the existing certificate {cname} for its own site", "acm:AddTagsToCertificate", c, [ctx("aws:RequestTag/lifedeck:site", site)], "denied")
            A(role, f"delete the existing certificate {cname}, even tagged for its own site", "acm:DeleteCertificate", c, [ctx("aws:ResourceTag/lifedeck:site", site)], "denied")
        A(role, "import a certificate", "acm:ImportCertificate", "*", [], "denied")
        A(role, "export a certificate", "acm:ExportCertificate", f"arn:aws:acm:{region}:{acct}:certificate/x", [ctx("aws:ResourceTag/lifedeck:site", site)], "denied")
    A(cfn, "tag its own bucket", "s3:TagResource", f"arn:aws:s3:::lifedeck-{site}-site-{acct}")
    A(cfn, "tag another bucket", "s3:TagResource", f"arn:aws:s3:::{prod_site or 'other'}", [], "denied")
    A(cfn, "read back its own bucket's configuration", "s3:GetReplicationConfiguration", f"arn:aws:s3:::lifedeck-{site}-site-{acct}")
    A(cfn, "list hosted zones (read-only)", "route53:ListHostedZones", "*")
    A(cfn, "tag another application's CloudFront function", "cloudfront:TagResource", f"arn:aws:cloudfront::{acct}:function/wanderbooks-router", [ctx("aws:RequestTag/lifedeck:site", site)], "denied")
    # cloudfront:CreateFunction itself can't be checked here: IAM's simulator returns implicitDeny for
    # it under any policy, even cloudfront:* on * (found 2026-12-21). Its tagging can.
    if site == "website":
        A(cfn, "tag its own CloudFront function", "cloudfront:TagResource", f"arn:aws:cloudfront::{acct}:function/lifedeck-website-viewer-request", [ctx("aws:RequestTag/lifedeck:site", site)])
    else:
        A(cfn, "tag a CloudFront function (the demo has none)", "cloudfront:TagResource", f"arn:aws:cloudfront::{acct}:function/lifedeck-competition-demo-x", [ctx("aws:RequestTag/lifedeck:site", site)], "denied")
    A(cfn, "own alias records (A/AAAA)", "route53:ChangeResourceRecordSets", zarn(zone), dns(own, ["A", "AAAA"]))
    h = "0123456789abcdef" * 2                    # ACM's validation names: _<32 hex characters>.<name>
    for n in own: A(cfn, f"certificate validation (CNAME) for its own {n.split('.')[0] if n != domain else 'apex'} (the access stack's)", "route53:ChangeResourceRecordSets", zarn(zone), dns([f"_{h}.{n}"], ["CNAME"]), "denied")
    A(cfn, "a CNAME at its own name", "route53:ChangeResourceRecordSets", zarn(zone), dns([own[-1]], ["CNAME"]), "denied")
    for n in SITES[other_site]: A(cfn, "the other site's certificate validation", "route53:ChangeResourceRecordSets", zarn(zone), dns([f"_{h}.{n}"], ["CNAME"]), "denied")
    A(cfn, "an underscore name that isn't ACM's (_dmarc)", "route53:ChangeResourceRecordSets", zarn(zone), dns([f"_dmarc.{own[0]}"], ["CNAME"]), "denied")
    A(cfn, "move a domain name between distributions", "cloudfront:AssociateAlias", dist("EOWN"), tagged, "denied")
    # Residuals, shown as they are: these can't be told apart by IAM. They are reached only through
    # CloudFormation acting on this stack's own resources (no imports, no other stacks).
    A(cfn, "RESIDUAL own bucket policy (no account-wide Block Public Access; the template check limits the policy)", "s3:PutBucketPolicy", f"arn:aws:s3:::lifedeck-{site}-site-{acct}")
    A(cfn, "RESIDUAL a response-headers policy (untaggable): update", "cloudfront:UpdateResponseHeadersPolicy", f"arn:aws:cloudfront::{acct}:response-headers-policy/x")
    A(cfn, "RESIDUAL an origin access control (untaggable): update", "cloudfront:UpdateOriginAccessControl", f"arn:aws:cloudfront::{acct}:origin-access-control/x")
    A(cfn, "the other site's names", "route53:ChangeResourceRecordSets", zarn(zone), dns(SITES[other_site], ["A"]), "denied")
    A(cfn, "own name, but an MX record", "route53:ChangeResourceRecordSets", zarn(zone), dns([own[0]], ["MX"]), "denied")
    A(cfn, "own name, but a TXT record", "route53:ChangeResourceRecordSets", zarn(zone), dns([own[0]], ["TXT"]), "denied")
    A(cfn, "an unrelated name in the zone", "route53:ChangeResourceRecordSets", zarn(zone), dns([f"mail.{domain}"], ["A"]), "denied")

results = []
for role, label, action, res, c, want in cases:
    r = aws("iam", "simulate-custom-policy", "--policy-input-list", policies[role], "--action-names", action, "--resource-arns", res,
            *(["--context-entries", json.dumps(c)] if c else []))["EvaluationResults"][0]
    got = "allowed" if r["EvalDecision"] == "allowed" else "denied"
    results.append({"role": role.replace("lifedeck-", ""), "case": label, "action": action, "decision": r["EvalDecision"], "ok": got == want})
bad = [r for r in results if not r["ok"]]
print(json.dumps({"cases": len(results), "as_expected": len(results) - len(bad), "unexpected": bad, "results": results}, indent=1))
sys.exit(1 if bad else 0)
