#!/usr/bin/env python3
"""Shows, with IAM's own policy simulator, what each public site's two roles can and cannot
do in the account they would be created in. Read-only: iam:SimulateCustomPolicy (evaluates
the synthesized policies; nothing has to exist) and describe calls to find the account's
real LifeDeck resources and hosted zones. Run with explicitly selected credentials, e.g.
  aws_guard.py run production-admin -- python3 simulate-site-iam.py <cdk.out dir> <domain> [--deployed]
--only <regex> runs just the matching cases. --deployed simulates the roles as they are deployed (iam:SimulatePrincipalPolicy) instead of the
synthesized policies: the preflight before every site deployment, with the same cases.
Prints one JSON result: every case with the decision IAM gives and the one expected.
Two kinds of case: what must be refused, and what the deployment actually needs (the calls
CloudFormation's handlers made in real deployments, and CloudFront's own read of the viewer
certificate with the caller's authorization, which no handler schema lists). The simulator
evaluates policies only: it can't show what a service will request, and it returns implicitDeny
for cloudfront:CreateFunction under any policy (docs/PUBLIC_SITES.md).
"""
import json, subprocess, sys

out_dir, domain = sys.argv[1], sys.argv[2]
deployed = "--deployed" in sys.argv[3:]
only = sys.argv[sys.argv.index("--only") + 1] if "--only" in sys.argv else None   # a regex over case labels: a targeted run
def aws(*a):
    p = subprocess.run(["aws", *a, "--output", "json"], capture_output=True, text=True)
    if p.returncode: raise SystemExit(f"aws {' '.join(a[:2])}: {p.stderr.strip()[:200]}")
    return json.loads(p.stdout or "null")

acct = aws("sts", "get-caller-identity")["Account"]
region = "us-east-1"
tpl = json.load(open(f"{out_dir}/LifeDeckWebAccessStack.template.json"))
names = {k: v["Properties"].get("RoleName") for k, v in tpl["Resources"].items() if v["Type"] == "AWS::IAM::Role"}
# The access stack's certificates, by logical id: the deployed ones where the stack exists.
try: physical = {r["LogicalResourceId"]: r["PhysicalResourceId"] for r in aws("cloudformation", "describe-stack-resources", "--stack-name", "LifeDeckWebAccessStack")["StackResources"]}
except SystemExit: physical = {}
cert_ids = {k: physical.get(k, f"arn:aws:acm:us-east-1:{acct}:certificate/not-yet-created-{k}") for k, v in tpl["Resources"].items() if v["Type"] == "AWS::CertificateManager::Certificate"}
site_cert = {next(t["Value"] for t in tpl["Resources"][k]["Properties"]["Tags"] if t["Key"] == "lifedeck:site"): a for k, a in cert_ids.items()}
def resolve(x):
    if isinstance(x, list): return [resolve(i) for i in x]
    if isinstance(x, dict):
        if "Fn::GetAtt" in x: return f"arn:aws:iam::{acct}:role/{names[x['Fn::GetAtt'][0]]}"
        if "Ref" in x and x["Ref"] in cert_ids: return cert_ids[x["Ref"]]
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
    # Reading certificates: the service role reads its own site's one certificate (CloudFront checks
    # it with the caller's authorization); nothing else, and the deployer none.
    own_cert, other_cert = site_cert[site], site_cert[other_site]
    for a in ("acm:DescribeCertificate", "acm:GetCertificate"):
        A(cfn, f"read its own certificate ({a})", a, own_cert, [ctx("aws:ResourceTag/lifedeck:site", site)])
        A(cfn, f"read the other site's certificate ({a})", a, other_cert, [ctx("aws:ResourceTag/lifedeck:site", other_site)], "denied")
        A(dep, f"deployer: read its own certificate ({a})", a, own_cert, [], "denied")
        for c, cname in certs:
            if c not in (own_cert, other_cert): A(cfn, f"read the unrelated certificate {cname} ({a})", a, c, [], "denied")
    A(cfn, "list certificates", "acm:ListCertificates", "*", [], "denied")
    # ACM's AWS-managed key: CloudFront has the service role describe it; nothing else, no other key.
    acm_key = next((s["Resource"] for s in json.loads(policies[cfn])["Statement"] if s.get("Sid") == "DescribeAcmKey"), None)
    if acm_key:
        A(cfn, "describe ACM's AWS-managed key", "kms:DescribeKey", acm_key)
        grant = lambda via, aws_resource, ops: [ctx("kms:ViaService", via), ctx("kms:GrantIsForAWSResource", aws_resource, "boolean"), ctx("kms:GrantOperations", ops, "stringList")]
        A(cfn, "ACM's key: a decryption grant, through ACM, for an AWS resource", "kms:CreateGrant", acm_key, grant(f"acm.{region}.amazonaws.com", "true", ["Decrypt"]))
        A(cfn, "ACM's key: a grant not through ACM", "kms:CreateGrant", acm_key, grant(f"s3.{region}.amazonaws.com", "true", ["Decrypt"]), "denied")
        A(cfn, "ACM's key: a grant not for an AWS resource", "kms:CreateGrant", acm_key, grant(f"acm.{region}.amazonaws.com", "false", ["Decrypt"]), "denied")
        A(cfn, "ACM's key: a grant to encrypt", "kms:CreateGrant", acm_key, grant(f"acm.{region}.amazonaws.com", "true", ["Decrypt", "Encrypt"]), "denied")
        A(cfn, "ACM's key: a grant without conditions", "kms:CreateGrant", acm_key, [], "denied")
        A(cfn, "another key: a decryption grant through ACM", "kms:CreateGrant", f"arn:aws:kms:{region}:{acct}:key/00000000-0000-0000-0000-000000000000", grant(f"acm.{region}.amazonaws.com", "true", ["Decrypt"]), "denied")
        A(dep, "deployer: a decryption grant on ACM's key through ACM", "kms:CreateGrant", acm_key, grant(f"acm.{region}.amazonaws.com", "true", ["Decrypt"]), "denied")
        for a in ("kms:Decrypt", "kms:Encrypt", "kms:ReEncryptFrom", "kms:GenerateDataKey", "kms:RetireGrant", "kms:PutKeyPolicy", "kms:ScheduleKeyDeletion"):
            A(cfn, f"ACM's key: {a}", a, acm_key, [], "denied")
        for a in ("kms:DescribeKey", "kms:Decrypt"): A(cfn, f"another key: {a}", a, f"arn:aws:kms:{region}:{acct}:key/00000000-0000-0000-0000-000000000000", [], "denied")
        A(dep, "deployer: describe ACM's key", "kms:DescribeKey", acm_key, [], "denied")
    for a in ("acm:RemoveTagsFromCertificate", "acm:RenewCertificate", "acm:UpdateCertificateOptions", "acm:ExportCertificate", "acm:DeleteCertificate", "acm:AddTagsToCertificate"):
        A(cfn, f"its own certificate: {a}", a, own_cert, [ctx("aws:ResourceTag/lifedeck:site", site), ctx("aws:RequestTag/lifedeck:site", site)], "denied")
    # What a deployment needs (from the calls made in the real deployments of 2026-12-21).
    own_bucket = f"arn:aws:s3:::lifedeck-{site}-site-{acct}"
    for a in ("s3:CreateBucket", "s3:PutBucketEncryption", "s3:PutBucketVersioning", "s3:PutBucketPublicAccessBlock", "s3:PutBucketPolicy", "s3:PutLifecycleConfiguration",
              "s3:PutBucketOwnershipControls", "s3:GetBucketPublicAccessBlock", "s3:GetBucketPolicy", "s3:GetBucketVersioning", "s3:GetEncryptionConfiguration", "s3:GetBucketCors",
              "s3:GetBucketWebsite", "s3:GetBucketLogging", "s3:GetBucketNotification", "s3:GetBucketObjectLockConfiguration", "s3:ListTagsForResource", "s3:DeleteBucket"):
        A(cfn, f"deployment: {a} on its own bucket", a, own_bucket)
    # CreateOriginAccessControl and CreateResponseHeadersPolicy, like CreateFunction, can't be checked
    # here: the simulator evaluates them only against "*" (implicitDeny for any ARN, even under
    # cloudfront:* on *). Both succeeded in the real deployments (CloudTrail, 2026-12-21).
    for a, r in (("cloudfront:GetOriginAccessControl", "origin-access-control/x"), ("cloudfront:DeleteOriginAccessControl", "origin-access-control/x"),
                 ("cloudfront:GetResponseHeadersPolicy", "response-headers-policy/x"), ("cloudfront:DeleteResponseHeadersPolicy", "response-headers-policy/x")):
        A(cfn, f"deployment: {a}", a, f"arn:aws:cloudfront::{acct}:{r}")
    for a in ("cloudfront:GetDistribution", "cloudfront:GetDistributionConfig", "cloudfront:UpdateDistribution", "cloudfront:DeleteDistribution", "cloudfront:ListTagsForResource"):
        A(cfn, f"deployment: {a} on its own tagged distribution", a, dist("EOWN"), tagged)
        A(cfn, f"{a} on an untagged distribution", a, dist(prod_dist or "EPROD"), untagged, "denied")
    A(cfn, "deployment: tag its new distribution", "cloudfront:TagResource", dist("*"), [ctx("aws:RequestTag/lifedeck:site", site)])
    if site == "website":
        for a in ("cloudfront:DescribeFunction", "cloudfront:GetFunction", "cloudfront:PublishFunction", "cloudfront:DeleteFunction"):
            A(cfn, f"deployment: {a} on its own function", a, f"arn:aws:cloudfront::{acct}:function/lifedeck-website-viewer-request")
    for a, r in (("route53:GetHostedZone", zarn(zone)), ("route53:ListResourceRecordSets", zarn(zone)), ("route53:GetChange", "arn:aws:route53:::change/x")):
        A(cfn, f"deployment: {a}", a, r)
    for a, r, c in (("s3:PutObject", f"{own_bucket}/index.html", []), ("s3:DeleteObject", f"{own_bucket}/index.html", []), ("s3:ListBucket", own_bucket, []),
                    ("cloudfront:CreateInvalidation", dist("EOWN"), tagged), ("cloudfront:GetInvalidation", dist("EOWN"), tagged), ("cloudformation:DescribeStacks", own_stack, []),
                    ("cloudformation:DescribeStackEvents", own_stack, [])):
        A(dep, f"deployment: {a}", a, r, c)
    A(dep, "write an object in another application's bucket", "s3:PutObject", f"arn:aws:s3:::{prod_site or 'other'}/x", [], "denied")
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
import re
for role, label, action, res, c, want in cases:
    if only and not re.search(only, label): continue
    source = ["simulate-principal-policy", "--policy-source-arn", f"arn:aws:iam::{acct}:role/{role}"] if deployed else ["simulate-custom-policy", "--policy-input-list", policies[role]]
    r = aws("iam", *source, "--action-names", action, "--resource-arns", res, *(["--context-entries", json.dumps(c)] if c else []))["EvaluationResults"][0]
    got = "allowed" if r["EvalDecision"] == "allowed" else "denied"
    results.append({"role": role.replace("lifedeck-", ""), "case": label, "action": action, "decision": r["EvalDecision"], "ok": got == want})
bad = [r for r in results if not r["ok"]]
print(json.dumps({"policies": "deployed" if deployed else "synthesized", "cases": len(results), "as_expected": len(results) - len(bad), "unexpected": bad, "results": results}, indent=1))
sys.exit(1 if bad else 0)
