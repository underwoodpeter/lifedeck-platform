import * as cdk     from "aws-cdk-lib";
import { Construct } from "constructs";
import * as s3      from "aws-cdk-lib/aws-s3";
import * as iam     from "aws-cdk-lib/aws-iam";
import * as lambda  from "aws-cdk-lib/aws-lambda";
import * as logs    from "aws-cdk-lib/aws-logs";
import * as events  from "aws-cdk-lib/aws-events";
import * as targets from "aws-cdk-lib/aws-events-targets";
import * as fs      from "fs";
import * as path    from "path";

// ── Statistics for the public sites, from CloudFront's own request logs ─────
// docs/PUBLIC_SITES.md → "Statistics". Deployed by the administrator (like
// LifeDeckWebAccessStack), never by a site's deployer: the site stacks and their
// roles are unchanged. CloudFront delivers each distribution's standard logs (v2)
// with ONLY the fields below -- no network address, network operator, edge location,
// referring page, query string, cookie, forwarded-for header or request id -- to a
// private bucket whose lifecycle rule expires them after a few days.
// An hourly function turns them into daily counts (no per-request value stored)
// in a second private bucket. Nothing is added to the pages: no script, cookie or
// third-party request.
// Each one serves an approved metric: date/time (days), host (which site name), method/path/status/
// bytes/content type/range start (page views, downloads, errors), c-country (approximate geography),
// user agent (bot and device classes).
export const RECORD_FIELDS = ["date", "time", "x-host-header", "cs-method", "cs-uri-stem", "sc-status", "sc-bytes", "sc-content-type", "sc-range-start",
  "c-country", "cs(User-Agent)"];
// Never logged (docs/PUBLIC_SITES.md; tools/check-site-stats-template.mjs refuses a template that names them).
// The referring page is excluded: CloudFront logs it in full, and origin-only can't be assured.
export const FORBIDDEN_FIELDS = ["c-ip", "cs-uri-query", "cs(Cookie)", "cs(Referer)", "asn", "x-edge-location", "x-forwarded-for", "c-port", "x-edge-request-id",
  "connection-id", "viewer-request-log-data", "viewer-response-log-data", "cmcd-session-id", "ssl-cipher", "distribution-tenant-id", "s-ip"];

export interface StatsSite { site: string; distributionId: string; pages: string[]; hosts: string[]; downloads?: string[] }
export interface SiteStatsStackProps extends cdk.StackProps {
  sites: StatsSite[];
  adminRoleArn: string;          // the administrator role: the only principal besides the aggregator that may read raw records
  rawRetentionDays?: number;     // default 3
}

export class SiteStatsStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: SiteStatsStackProps) {
    super(scope, id, props);
    const acct = this.account, region = this.region;
    const days = props.rawRetentionDays ?? 3;
    if (!(days >= 1 && days <= 7)) throw new Error("rawRetentionDays must be 1-7");
    for (const s of props.sites) {
      if (!/^E[A-Z0-9]{8,20}$/.test(s.distributionId)) throw new Error(`siteStats: ${s.site}: not a CloudFront distribution id`);
      if (!s.pages.length || s.pages.some(p => !/^\/[a-z0-9\-/.]*$/.test(p))) throw new Error(`siteStats: ${s.site}: pages must be plain site paths`);
    }
    cdk.Tags.of(this).add("lifedeck:site", "site-stats");

    // Raw records: private, encrypted, TLS only, unversioned (an expiry really deletes), gone after `days`.
    const raw = new s3.Bucket(this, "RawLogs", {
      bucketName: `lifedeck-site-logs-${acct}`,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL, encryption: s3.BucketEncryption.S3_MANAGED, enforceSSL: true,
      objectOwnership: s3.ObjectOwnership.BUCKET_OWNER_ENFORCED, versioned: false,
      lifecycleRules: [{ id: "raw-records-expire", expiration: cdk.Duration.days(days), abortIncompleteMultipartUploadAfter: cdk.Duration.days(1) }],
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });
    // Counts: private, versioned (an hourly rewrite keeps older versions for 30 days), kept.
    const stats = new s3.Bucket(this, "DailyStats", {
      bucketName: `lifedeck-site-stats-${acct}`,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL, encryption: s3.BucketEncryption.S3_MANAGED, enforceSSL: true,
      objectOwnership: s3.ObjectOwnership.BUCKET_OWNER_ENFORCED, versioned: true,
      lifecycleRules: [{ id: "old-versions", noncurrentVersionExpiration: cdk.Duration.days(30) }],
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });

    // The hourly aggregator: reads raw records, writes daily counts, nothing else.
    const code = fs.readFileSync(path.join(__dirname, "site-stats", "aggregate.js"), "utf8");
    const fnLogs = new logs.LogGroup(this, "AggregatorLogs", { logGroupName: "/lifedeck/site-stats-aggregator", retention: logs.RetentionDays.ONE_MONTH, removalPolicy: cdk.RemovalPolicy.DESTROY });
    const role = new iam.Role(this, "AggregatorRole", {
      roleName: "lifedeck-site-stats-aggregator",
      assumedBy: new iam.ServicePrincipal("lambda.amazonaws.com"),
      description: "Reads the public sites' raw request records and writes their daily counts; nothing else",
    });
    role.addToPolicy(new iam.PolicyStatement({ sid: "ReadRawRecords", actions: ["s3:GetObject"], resources: [raw.arnForObjects("*")] }));
    role.addToPolicy(new iam.PolicyStatement({ sid: "ListRawRecords", actions: ["s3:ListBucket"], resources: [raw.bucketArn] }));
    role.addToPolicy(new iam.PolicyStatement({ sid: "WriteDailyCounts", actions: ["s3:PutObject"], resources: [stats.arnForObjects("daily/*")] }));
    // Reads a stored day before replacing it, so a day is never replaced by one built from less input.
    role.addToPolicy(new iam.PolicyStatement({ sid: "ReadDailyCounts", actions: ["s3:GetObject"], resources: [stats.arnForObjects("daily/*")] }));
    // Without list permission S3 answers a read of a day not yet written with AccessDenied, not
    // NoSuchKey (found on the first run, 2026-12-22), so the aggregator couldn't tell "new day" from
    // a real refusal and wrote nothing. Listing is limited to daily/.
    role.addToPolicy(new iam.PolicyStatement({ sid: "ListDailyCounts", actions: ["s3:ListBucket"], resources: [stats.bucketArn],
      conditions: { StringLike: { "s3:prefix": ["daily/*"] } } }));
    role.addToPolicy(new iam.PolicyStatement({ sid: "OwnLogs", actions: ["logs:CreateLogStream", "logs:PutLogEvents"], resources: [`${fnLogs.logGroupArn}:*`] }));
    const fn = new lambda.Function(this, "Aggregator", {
      functionName: "lifedeck-site-stats-aggregator",
      runtime: lambda.Runtime.NODEJS_24_X, handler: "index.handler", code: lambda.Code.fromInline(code),
      timeout: cdk.Duration.minutes(5), memorySize: 256, role, logGroup: fnLogs,
      reservedConcurrentExecutions: 1,          // one run at a time; a late run never races an earlier one
      environment: { RAW_BUCKET: raw.bucketName, STATS_BUCKET: stats.bucketName,
        SITES: JSON.stringify(props.sites.map(s => ({ site: s.site, distributionId: s.distributionId, pages: s.pages, hosts: s.hosts.map(h => h.toLowerCase()), downloads: s.downloads || [] }))) },
    });
    new events.Rule(this, "Hourly", { schedule: events.Schedule.cron({ minute: "17" }), targets: [new targets.LambdaFunction(fn, { retryAttempts: 2 })] });

    // Who may read raw records: the aggregator and the administrator role, nobody else.
    raw.addToResourcePolicy(new iam.PolicyStatement({ sid: "OnlyTheAggregatorAndAdministratorRead", effect: iam.Effect.DENY, principals: [new iam.AnyPrincipal()],
      actions: ["s3:GetObject", "s3:GetObjectVersion"], resources: [raw.arnForObjects("*")],
      conditions: { StringNotEquals: { "aws:PrincipalArn": [role.roleArn, props.adminRoleArn] } } }));

    // One delivery per distribution, into the raw bucket, with the reduced field set.
    const destination = new logs.CfnDeliveryDestination(this, "RawDestination", { name: "lifedeck-site-stats-raw", destinationResourceArn: raw.bucketArn, outputFormat: "json" });
    const sourceNames: string[] = [];
    for (const s of props.sites) {
      const id = s.site.replace(/(^|-)(\w)/g, (_, __, c) => c.toUpperCase());
      const source = new logs.CfnDeliverySource(this, `${id}Source`, { name: `lifedeck-${s.site}-stats`, logType: "ACCESS_LOGS",
        resourceArn: `arn:aws:cloudfront::${acct}:distribution/${s.distributionId}` });
      sourceNames.push(source.name);
      const delivery = new logs.CfnDelivery(this, `${id}Delivery`, { deliverySourceName: source.name, deliveryDestinationArn: destination.attrArn,
        recordFields: RECORD_FIELDS, s3SuffixPath: "{DistributionId}/{yyyy}/{MM}/{dd}/{HH}", s3EnableHiveCompatiblePath: false });
      delivery.addDependency(source);
    }
    raw.addToResourcePolicy(new iam.PolicyStatement({ sid: "CloudFrontLogDelivery", principals: [new iam.ServicePrincipal("delivery.logs.amazonaws.com")],
      actions: ["s3:PutObject"], resources: [raw.arnForObjects("*")],
      // The same conditions as the earlier demo's working delivery (demo-stack.ts): this account, these sources.
      conditions: { StringEquals: { "aws:SourceAccount": acct },
        ArnLike: { "aws:SourceArn": sourceNames.map(n => `arn:aws:logs:${region}:${acct}:delivery-source:${n}`) } } }));
    for (const c of this.node.findAll()) if (c instanceof logs.CfnDelivery) c.node.addDependency(raw.policy!);

    new cdk.CfnOutput(this, "RawBucket", { value: raw.bucketName });
    new cdk.CfnOutput(this, "StatsBucket", { value: stats.bucketName });
    new cdk.CfnOutput(this, "AggregatorFunction", { value: fn.functionName });
  }
}
