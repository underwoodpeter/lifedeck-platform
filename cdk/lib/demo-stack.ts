import * as cdk          from "aws-cdk-lib";
import { Construct }     from "constructs";
import * as s3           from "aws-cdk-lib/aws-s3";
import * as cloudfront   from "aws-cdk-lib/aws-cloudfront";
import * as origins      from "aws-cdk-lib/aws-cloudfront-origins";
import * as iam          from "aws-cdk-lib/aws-iam";
import * as logs         from "aws-cdk-lib/aws-logs";

// ── Public demo site ────────────────────────────────────────────────────────
// Static hosting only for the demo build (app/dist-demo, `vite build --mode
// demo`): sample data in the browser, no API, no Cognito, nothing shared
// with TripdeckStack. Upload with ./deploy-demo.sh.
// A static site and its visit logs. `site` names a second copy (the OpenClaw Challenge
// demo is "competition-demo"); left out, every name is the general demo's, unchanged.
// `isolated` (the competition demo in a shared account) makes the stack contain only
// buckets, a distribution and log delivery: fixed, account-scoped bucket names (so a
// deployment role can be limited to exactly them), versioning, every resource tagged
// lifedeck:site=<site>, and no auto-delete helper (no Lambda, no IAM role in the stack;
// deleting means emptying the buckets first, deliberately).
export interface LifeDeckDemoStackProps extends cdk.StackProps {
  site?: string;
  isolated?: boolean;
}

export class LifeDeckDemoStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props?: LifeDeckDemoStackProps) {
    super(scope, id, props);
    const site = props?.site ?? "demo";
    const isolated = !!props?.isolated;
    if (isolated) cdk.Tags.of(this).add("lifedeck:site", site);

    const bucket = new s3.Bucket(this, "DemoSiteBucket", {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      ...(isolated ? { bucketName: `lifedeck-${site}-site-${this.account}`, versioned: true,
        lifecycleRules: [{ noncurrentVersionExpiration: cdk.Duration.days(90) }] } : { autoDeleteObjects: true }),
    });

    const distribution = new cloudfront.Distribution(this, "DemoDistribution", {
      comment: props?.site ? `LifeDeck ${props.site}` : "LifeDeck public demo",
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(bucket),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
      },
      errorResponses: [
        { httpStatus: 403, responseHttpStatus: 200, responsePagePath: "/index.html" },
        { httpStatus: 404, responseHttpStatus: 200, responsePagePath: "/index.html" },
      ],
      defaultRootObject: "index.html",
    });

    // ── Visit logs ──────────────────────────────────────────────────────────
    // CloudFront standard logs (v2, JSON) into a bucket of its own -- the
    // same format the Wanderbooks site uses, so the shared Athena template
    // (cdk/analytics/cloudfront-athena-analytics.yaml, deployed as the
    // lifedeck-demo-analytics stack) reads them, and Systems shows them.
    const logBucket = new s3.Bucket(this, "DemoLogsBucket", {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      lifecycleRules: [{ expiration: cdk.Duration.days(400) }],
      ...(isolated ? { bucketName: `lifedeck-${site}-logs-${this.account}`, removalPolicy: cdk.RemovalPolicy.DESTROY } : {}),
    });
    const logSource = new logs.CfnDeliverySource(this, "DemoLogSource", {
      name: `lifedeck-${site}-access-logs`,
      logType: "ACCESS_LOGS",
      resourceArn: `arn:aws:cloudfront::${this.account}:distribution/${distribution.distributionId}`,
    });
    logBucket.addToResourcePolicy(new iam.PolicyStatement({
      principals: [new iam.ServicePrincipal("delivery.logs.amazonaws.com")],
      actions: ["s3:PutObject"],
      resources: [logBucket.arnForObjects("AWSLogs/*")],
      conditions: {
        StringEquals: { "aws:SourceAccount": this.account },
        ArnLike: { "aws:SourceArn": `arn:aws:logs:${this.region}:${this.account}:delivery-source:${logSource.name}` },
      },
    }));
    const logDestination = new logs.CfnDeliveryDestination(this, "DemoLogDestination", {
      name: `lifedeck-${site}-logs-s3`,
      destinationResourceArn: logBucket.bucketArn,
      outputFormat: "json",
    });
    const delivery = new logs.CfnDelivery(this, "DemoLogDelivery", {
      deliverySourceName: logSource.name,
      deliveryDestinationArn: logDestination.attrArn,
    });
    delivery.node.addDependency(logSource, logBucket.policy!);

    new cdk.CfnOutput(this, "DemoLogsBucketName", { value: logBucket.bucketName });
    new cdk.CfnOutput(this, "DemoBucketName", { value: bucket.bucketName });
    new cdk.CfnOutput(this, "DemoDistributionId", { value: distribution.distributionId });
    new cdk.CfnOutput(this, "DemoUrl", { value: `https://${distribution.distributionDomainName}` });
  }
}
