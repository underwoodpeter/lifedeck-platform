// Checks a synthesized LifeDeckSiteStatsStack template against docs/PUBLIC_SITES.md → Statistics:
//   node tools/check-site-stats-template.mjs <cdk.out dir>
// Refuses (exit 1) unless:
//   - every log delivery names only the allowed fields, and none of the forbidden ones (IP address,
//     query string, cookie, forwarded-for, request ids…), with the expected S3 suffix path;
//   - the raw bucket is private, encrypted, TLS-only, unversioned and expires records within 7 days;
//   - the counts bucket is private, encrypted and TLS-only;
//   - only the aggregator and the administrator role may read raw records;
//   - the aggregator's role holds exactly: read and list raw records, write daily counts, its own logs;
//   - only the expected resource types exist, and nothing references a site stack or its roles.
import fs from "node:fs";
import path from "node:path";

export const ALLOWED_FIELDS = ["date", "time", "x-host-header", "cs-method", "cs-uri-stem", "sc-status", "sc-bytes", "sc-content-type", "sc-range-start",
  "c-country", "cs(User-Agent)"];
export const FORBIDDEN_FIELDS = ["c-ip", "cs-uri-query", "cs(Cookie)", "cs(Referer)", "asn", "x-edge-location", "x-forwarded-for", "c-port", "x-edge-request-id",
  "connection-id", "viewer-request-log-data", "viewer-response-log-data", "cmcd-session-id", "ssl-cipher", "distribution-tenant-id", "s-ip"];
const TYPES = new Set(["AWS::S3::Bucket", "AWS::S3::BucketPolicy", "AWS::IAM::Role", "AWS::IAM::Policy", "AWS::Lambda::Function", "AWS::Lambda::Permission",
  "AWS::Logs::LogGroup", "AWS::Events::Rule", "AWS::Logs::DeliverySource", "AWS::Logs::DeliveryDestination", "AWS::Logs::Delivery"]);

export function check(template) {
  const problems = [], R = template.Resources || {};
  const of = t => Object.entries(R).filter(([, v]) => v.Type === t);
  for (const [k, v] of Object.entries(R)) if (!TYPES.has(v.Type)) problems.push(`${k}: resource type ${v.Type} is not allowed`);
  const text = JSON.stringify(template);
  if (/lifedeck-(website|competition-demo)-(deployer|cfn)|LifeDeckWebsiteStack|LifeDeckCompetitionDemoStack/.test(text)) problems.push("references a site stack or its roles");
  // Deliveries
  const deliveries = of("AWS::Logs::Delivery");
  if (!deliveries.length) problems.push("no log delivery");
  for (const [k, v] of deliveries) {
    const f = v.Properties.RecordFields || [];
    if (!f.length) problems.push(`${k}: no explicit field list (the default includes the IP address, query string and cookies)`);
    for (const x of f) if (!ALLOWED_FIELDS.includes(x)) problems.push(`${k}: field ${x} is not allowed`);
    for (const x of FORBIDDEN_FIELDS) if (f.includes(x)) problems.push(`${k}: forbidden field ${x}`);
    if (v.Properties.S3SuffixPath !== "{DistributionId}/{yyyy}/{MM}/{dd}/{HH}") problems.push(`${k}: unexpected suffix path`);
  }
  for (const [k, v] of of("AWS::Logs::DeliverySource")) {
    const arn = JSON.stringify(v.Properties.ResourceArn);       // a string, or a join when the account is a CloudFormation value
    if (v.Properties.LogType !== "ACCESS_LOGS" || !arn.includes("arn:aws:cloudfront::") || !/:distribution\/E[A-Z0-9]{8,20}/.test(arn))
      problems.push(`${k}: not a CloudFront distribution access-log source`);
  }
  // Buckets
  const buckets = of("AWS::S3::Bucket");
  const raw = buckets.find(([k]) => /RawLogs/.test(k)), stats = buckets.find(([k]) => /DailyStats/.test(k));
  if (!raw || !stats || buckets.length !== 2) problems.push("expected exactly the raw and the counts bucket");
  for (const [k, v] of buckets) {
    const p = v.Properties, pab = p.PublicAccessBlockConfiguration || {};
    if (!(pab.BlockPublicAcls && pab.BlockPublicPolicy && pab.IgnorePublicAcls && pab.RestrictPublicBuckets)) problems.push(`${k}: public access not fully blocked`);
    if (!p.BucketEncryption) problems.push(`${k}: not encrypted`);
  }
  if (raw) {
    const p = raw[1].Properties;
    if (p.VersioningConfiguration?.Status === "Enabled") problems.push("raw bucket is versioned (expired records would survive as old versions)");
    const exp = (p.LifecycleConfiguration?.Rules || []).filter(r => r.Status === "Enabled" && r.ExpirationInDays && !r.Prefix && !r.Filter);
    if (!exp.length || Math.min(...exp.map(r => r.ExpirationInDays)) > 7) problems.push("raw records don't expire within 7 days");
  }
  // Bucket policies: TLS only on both; raw read limited to two principals; delivery limited to its sources.
  const policies = of("AWS::S3::BucketPolicy").map(([, v]) => v.Properties.PolicyDocument.Statement).flat();
  if (policies.filter(s => s.Effect === "Deny" && JSON.stringify(s.Condition || {}).includes("aws:SecureTransport")).length < 2) problems.push("TLS isn't enforced on both buckets");
  const readDeny = policies.find(s => s.Sid === "OnlyTheAggregatorAndAdministratorRead");
  if (!readDeny || readDeny.Effect !== "Deny" || (readDeny.Condition?.StringNotEquals?.["aws:PrincipalArn"] || []).length !== 2) problems.push("raw records are not limited to the aggregator and the administrator");
  const deliveryAllow = policies.find(s => s.Sid === "CloudFrontLogDelivery");
  if (!deliveryAllow || !deliveryAllow.Condition?.ArnLike?.["aws:SourceArn"] || !deliveryAllow.Condition?.StringEquals?.["aws:SourceAccount"]) problems.push("log delivery isn't limited to this account's delivery sources");
  // The aggregator's permissions
  const allowed = new Set(["s3:GetObject", "s3:ListBucket", "s3:PutObject", "logs:CreateLogStream", "logs:PutLogEvents"]);
  for (const [k, v] of of("AWS::IAM::Policy")) for (const s of v.Properties.PolicyDocument.Statement) {
    for (const a of [].concat(s.Action)) if (!allowed.has(a)) problems.push(`${k}: action ${a} is not allowed`);
    if (s.Resource === "*" || [].concat(s.Resource).includes("*")) problems.push(`${k}: a wildcard resource`);
    if ([].concat(s.Action).includes("s3:PutObject") && !JSON.stringify(s.Resource).includes("daily/*")) problems.push(`${k}: writes outside daily/`);
    if ([].concat(s.Action).includes("s3:DeleteObject")) problems.push(`${k}: may delete objects`);
    if ([].concat(s.Action).includes("s3:ListBucket") && JSON.stringify(s.Resource).includes("DailyStats") && JSON.stringify(s.Condition?.StringLike?.["s3:prefix"]) !== '["daily/*"]')
      problems.push(`${k}: lists the counts bucket beyond daily/`);
  }
  for (const [k, v] of of("AWS::IAM::Role")) if ((v.Properties.ManagedPolicyArns || []).length) problems.push(`${k}: managed policies attached`);
  return problems;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const dir = process.argv[2];
  const file = path.join(dir || "", "LifeDeckSiteStatsStack.template.json");
  if (!dir || !fs.existsSync(file)) { console.error("usage: check-site-stats-template.mjs <cdk.out dir containing LifeDeckSiteStatsStack.template.json>"); process.exit(2); }
  const problems = check(JSON.parse(fs.readFileSync(file, "utf8")));
  for (const p of problems) console.error(`✗ ${p}`);
  if (problems.length) process.exit(1);
  console.log("✓ LifeDeckSiteStatsStack is as docs/PUBLIC_SITES.md describes");
}
