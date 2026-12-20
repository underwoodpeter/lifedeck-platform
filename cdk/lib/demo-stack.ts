import * as cdk          from "aws-cdk-lib";
import { Construct }     from "constructs";
import * as s3           from "aws-cdk-lib/aws-s3";
import * as cloudfront   from "aws-cdk-lib/aws-cloudfront";
import * as origins      from "aws-cdk-lib/aws-cloudfront-origins";
import * as iam          from "aws-cdk-lib/aws-iam";
import * as logs         from "aws-cdk-lib/aws-logs";
import * as acm          from "aws-cdk-lib/aws-certificatemanager";
import * as route53      from "aws-cdk-lib/aws-route53";
import * as targets      from "aws-cdk-lib/aws-route53-targets";

// ── Public demo site ────────────────────────────────────────────────────────
// Static hosting only for the demo build (app/dist-demo, `vite build --mode
// demo`): sample data in the browser, no API, no Cognito, nothing shared
// with TripdeckStack. Upload with ./deploy-demo.sh.
// A static site and its visit logs. `site` names a second copy; left out, every name is
// the general demo's, unchanged.
//
// `isolated` (sites sharing an account with LifeDeck production: the OpenClaw Challenge
// demo, the lifedeckai.org website) builds a different, minimal stack instead -- see
// isolatedSite() below. The general demo's path is untouched.
export interface IsolatedSiteOptions {
  domainNames: string[];                 // first is primary; the certificate covers all
  hostedZoneId: string; hostedZoneName: string;
  contentSecurityPolicy: string;
  spa?: boolean;                         // every unknown path serves /index.html (an app)
  directoryIndexes?: boolean;            // /page/ -> /page/index.html, /page -> /page/ (a website)
  redirectToPrimary?: boolean;           // other domain names redirect to the first
}
export interface LifeDeckDemoStackProps extends cdk.StackProps {
  site?: string;
  isolated?: IsolatedSiteOptions;
}

export class LifeDeckDemoStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props?: LifeDeckDemoStackProps) {
    super(scope, id, props);
    const site = props?.site ?? "demo";
    if (props?.isolated) { this.isolatedSite(site, props.isolated); return; }

    const bucket = new s3.Bucket(this, "DemoSiteBucket", {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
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

  // ── An isolated static site in a shared account ──────────────────────────
  // Only: one private, versioned bucket with a fixed, account-scoped name; one CloudFront
  // distribution (origin access control, HTTPS only, the cheapest price class) with a
  // response-headers policy (HSTS, CSP, no framing, no referrer); a certificate and alias
  // records for its own domain names in an existing hosted zone; for a website, a CloudFront
  // Function for directory indexes and the redirect to the primary name. No access logs (no
  // visitor data is collected), no IAM role, no Lambda, no auto-delete helper (deleting means
  // emptying the bucket first, deliberately). Every resource that takes tags is tagged
  // lifedeck:site=<site>, which is what the deployment roles are scoped to.
  private isolatedSite(site: string, o: IsolatedSiteOptions) {
    cdk.Tags.of(this).add("lifedeck:site", site);
    const bucket = new s3.Bucket(this, "SiteBucket", {
      bucketName: `lifedeck-${site}-site-${this.account}`,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      versioned: true,
      lifecycleRules: [{ noncurrentVersionExpiration: cdk.Duration.days(90) }],
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });
    const zone = route53.HostedZone.fromHostedZoneAttributes(this, "Zone", { hostedZoneId: o.hostedZoneId, zoneName: o.hostedZoneName });
    const certificate = new acm.Certificate(this, "Certificate", {
      domainName: o.domainNames[0], subjectAlternativeNames: o.domainNames.slice(1),
      validation: acm.CertificateValidation.fromDns(zone),
    });
    const headers = new cloudfront.ResponseHeadersPolicy(this, "SecurityHeaders", {
      responseHeadersPolicyName: `lifedeck-${site}-security-headers`,
      securityHeadersBehavior: {
        contentSecurityPolicy: { contentSecurityPolicy: o.contentSecurityPolicy, override: true },
        strictTransportSecurity: { accessControlMaxAge: cdk.Duration.days(365), includeSubdomains: true, override: true },
        contentTypeOptions: { override: true },
        frameOptions: { frameOption: cloudfront.HeadersFrameOption.DENY, override: true },
        referrerPolicy: { referrerPolicy: cloudfront.HeadersReferrerPolicy.NO_REFERRER, override: true },
      },
      customHeadersBehavior: { customHeaders: [
        { header: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=(), browsing-topics=()", override: true },
        { header: "Cross-Origin-Opener-Policy", value: "same-origin", override: true },
      ] },
    });
    const fn = (o.directoryIndexes || o.redirectToPrimary) ? new cloudfront.Function(this, "ViewerRequest", {
      functionName: `lifedeck-${site}-viewer-request`,
      runtime: cloudfront.FunctionRuntime.JS_2_0,
      code: cloudfront.FunctionCode.fromInline(`function handler(event) {
  var r = event.request, host = r.headers.host ? r.headers.host.value : "";
  var redirect = function (to) { return { statusCode: 301, statusDescription: "Moved Permanently", headers: { location: { value: to } } }; };
  ${o.redirectToPrimary ? `if (host !== ${JSON.stringify(o.domainNames[0])}) return redirect("https://${o.domainNames[0]}" + r.uri);` : ""}
  ${o.directoryIndexes ? `if (r.uri.endsWith("/")) r.uri += "index.html";
  else if (r.uri.lastIndexOf(".") < r.uri.lastIndexOf("/")) return redirect(r.uri + "/");` : ""}
  return r;
}`),
    }) : undefined;
    const distribution = new cloudfront.Distribution(this, "Distribution", {
      comment: `LifeDeck ${site}`,
      domainNames: o.domainNames, certificate,
      minimumProtocolVersion: cloudfront.SecurityPolicyProtocol.TLS_V1_2_2021,
      priceClass: cloudfront.PriceClass.PRICE_CLASS_100,
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(bucket),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
        responseHeadersPolicy: headers,
        ...(fn ? { functionAssociations: [{ function: fn, eventType: cloudfront.FunctionEventType.VIEWER_REQUEST }] } : {}),
      },
      errorResponses: o.spa
        ? [{ httpStatus: 403, responseHttpStatus: 200, responsePagePath: "/index.html" }, { httpStatus: 404, responseHttpStatus: 200, responsePagePath: "/index.html" }]
        : [{ httpStatus: 403, responseHttpStatus: 404, responsePagePath: "/404.html" }, { httpStatus: 404, responseHttpStatus: 404, responsePagePath: "/404.html" }],
      defaultRootObject: "index.html",
    });
    o.domainNames.forEach((name, i) => {
      const target = route53.RecordTarget.fromAlias(new targets.CloudFrontTarget(distribution));
      new route53.ARecord(this, `Alias${i}`, { zone, recordName: name, target });
      new route53.AaaaRecord(this, `AliasV6${i}`, { zone, recordName: name, target });
    });
    new cdk.CfnOutput(this, "DemoBucketName", { value: bucket.bucketName });
    new cdk.CfnOutput(this, "DemoDistributionId", { value: distribution.distributionId });
    new cdk.CfnOutput(this, "DemoUrl", { value: `https://${o.domainNames[0]}` });
  }
}
