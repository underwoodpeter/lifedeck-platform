// Checks the synthesized public-site stacks (cdk.out) before anything is planned or deployed:
//   node tools/check-site-templates.mjs <cdk.out dir>
// - each site stack holds only a static site's resource types (no CDK metadata, IAM, Lambda,
//   custom resources, nested stacks or logs), every taggable resource is tagged for its site,
//   and its bucket is private and its distribution reads it only through origin access control;
// - the website's CloudFront Function is exactly cdk/lib/site-viewer-request.js;
// - the access stack holds only the per-site roles, their policies and the budget.
import fs from "node:fs";
import path from "node:path";

const dir = process.argv[2];
const load = n => JSON.parse(fs.readFileSync(path.join(dir, `${n}.template.json`), "utf8"));
const problems = [];
const check = (ok, msg) => { if (!ok) problems.push(msg); };
const SITE_TYPES = ["AWS::S3::Bucket", "AWS::S3::BucketPolicy", "AWS::CloudFront::Distribution", "AWS::CloudFront::OriginAccessControl",
  "AWS::CloudFront::ResponseHeadersPolicy", "AWS::CloudFront::Function", "AWS::CertificateManager::Certificate", "AWS::Route53::RecordSet"];
const TAGGABLE = ["AWS::S3::Bucket", "AWS::CloudFront::Distribution", "AWS::CertificateManager::Certificate"];

for (const [stack, site, fn] of [["LifeDeckWebsiteStack", "website", true], ["LifeDeckCompetitionDemoStack", "competition-demo", false]]) {
  const t = load(stack), res = Object.entries(t.Resources);
  for (const [id, r] of res) {
    check(SITE_TYPES.includes(r.Type) && (fn || r.Type !== "AWS::CloudFront::Function"), `${stack}: ${id} is ${r.Type}, not a static site's`);
    if (TAGGABLE.includes(r.Type)) check((r.Properties.Tags || []).some(x => x.Key === "lifedeck:site" && x.Value === site), `${stack}: ${id} isn't tagged lifedeck:site=${site}`);
  }
  check(!t.Parameters || Object.keys(t.Parameters).length === 0, `${stack}: has parameters (bootstrap or otherwise)`);
  const bucket = res.find(([, r]) => r.Type === "AWS::S3::Bucket")[1].Properties;
  check(Object.values(bucket.PublicAccessBlockConfiguration || {}).length === 4 && Object.values(bucket.PublicAccessBlockConfiguration).every(v => v === true), `${stack}: bucket not fully private`);
  check(bucket.VersioningConfiguration?.Status === "Enabled", `${stack}: bucket not versioned`);
  check(!bucket.LoggingConfiguration, `${stack}: bucket logging`);
  const policy = res.find(([, r]) => r.Type === "AWS::S3::BucketPolicy")[1].Properties.PolicyDocument.Statement;
  for (const s of policy.filter(s => s.Effect === "Allow"))
    check(s.Principal?.Service === "cloudfront.amazonaws.com" && [s.Action].flat().every(a => a === "s3:GetObject") && s.Condition?.StringEquals?.["AWS:SourceArn"],
      `${stack}: bucket policy allows more than CloudFront reading objects from its own distribution`);
  const dist = res.find(([, r]) => r.Type === "AWS::CloudFront::Distribution")[1].Properties.DistributionConfig;
  check(!dist.Logging, `${stack}: distribution access logging`);
  check(dist.DefaultCacheBehavior.ViewerProtocolPolicy === "redirect-to-https" && dist.ViewerCertificate.MinimumProtocolVersion === "TLSv1.2_2021", `${stack}: HTTPS settings`);
  check(dist.Origins.length === 1 && dist.Origins[0].OriginAccessControlId && dist.Origins[0].S3OriginConfig?.OriginAccessIdentity === "", `${stack}: origin not S3 through OAC alone`);
  const fns = res.filter(([, r]) => r.Type === "AWS::CloudFront::Function");
  if (fn) {
    const src = fs.readFileSync(new URL("../cdk/lib/site-viewer-request.js", import.meta.url), "utf8");
    const primary = dist.Aliases[0];
    check(fns.length === 1 && fns[0][1].Properties.FunctionCode === src.replace("__PRIMARY__", primary).replace("__REDIRECT__", "true").replace("__INDEXES__", "true"),
      `${stack}: the CloudFront Function isn't exactly site-viewer-request.js for ${primary}`);
  }
}
const access = Object.entries(load("LifeDeckWebAccessStack").Resources);
for (const [id, r] of access) check(["AWS::IAM::Role", "AWS::IAM::Policy", "AWS::Budgets::Budget"].includes(r.Type), `LifeDeckWebAccessStack: ${id} is ${r.Type}`);
check(access.filter(([, r]) => r.Type === "AWS::IAM::Role").length === 4, "LifeDeckWebAccessStack: not exactly four roles");
for (const [id, r] of access.filter(([, r]) => r.Type === "AWS::IAM::Role")) check(!r.Properties.ManagedPolicyArns, `LifeDeckWebAccessStack: ${id} has managed policies`);
console.log(problems.length ? problems.join("\n") : "public-site templates: as required");
process.exit(problems.length ? 1 : 0);
