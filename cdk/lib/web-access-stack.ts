import * as cdk       from "aws-cdk-lib";
import { Construct }  from "constructs";
import * as iam       from "aws-cdk-lib/aws-iam";
import * as budgets   from "aws-cdk-lib/aws-budgets";
import * as acm       from "aws-cdk-lib/aws-certificatemanager";
import * as route53   from "aws-cdk-lib/aws-route53";

// ── Who may deploy the isolated public sites, and nothing else ───────────────
// The sites (the lifedeckai.org website, the OpenClaw Challenge demo) share an account with
// LifeDeck production. They are deployed WITHOUT the CDK bootstrap roles (whose execution
// role has AdministratorAccess): plain CloudFormation, with two roles per site.
//   <site>-deployer  assumed by the administrator role for one deployment; may change only
//                    its own stack (and only through its service role), its bucket's objects
//                    and its distribution's cache.
//   <site>-cfn       CloudFormation's service role for that stack: may create and change only
//                    its bucket (by name), resources tagged lifedeck:site=<site> (distribution,
//                    distribution), its named CloudFront Function, origin access controls and
//                    response-headers policies (which can't carry tags), and DNS records in the
//                    one hosted zone, limited to its own names (A/AAAA).
// Each site's certificate is HERE, created with this (administrator-deployed) stack and
// referenced by its exact ARN: the service role may only read that one certificate, and the
// site roles have no ACM write access at all (explicitly denied), because ACM can't tell a new certificate from an existing one when tagging it, so
// tag-scoped certificate permissions would reach every certificate in the account.
// The deployer's change sets may hold only a static site's resource types and may never import
// an existing resource. Both roles explicitly deny every other bucket, hosted zone,
// distribution, certificate and stack, moving a domain name between distributions,
// hosted-zone and domain changes, and the services LifeDeck production runs on (DynamoDB,
// Lambda, Cognito, Bedrock, API Gateway, KMS, IAM, SSM, Secrets Manager, EventBridge, EC2).
// One monthly budget covers every site's tag (activate the tag as a cost allocation tag
// after the first deployment).
export interface PublicSite { site: string; stackName: string; domainNames: string[]; viewerFunction?: boolean }
export interface WebAccessStackProps extends cdk.StackProps {
  sites: PublicSite[];
  hostedZoneId: string;
  hostedZoneName: string;
  adminRoleArn: string;      // the administrator role allowed to assume the deployers
  acmKmsKeyArn?: string;     // ACM's AWS-managed key (alias/aws/acm): CloudFront has the service role describe it
  budgetEmail: string;
  budgetLimitUsd: number;
  extraBudgetSites?: string[];   // other lifedeck:site tags the budget covers (site-stats)
}

export class WebAccessStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: WebAccessStackProps) {
    super(scope, id, props);
    const acct = this.account, region = this.region;
    const zoneArn = `arn:aws:route53:::hostedzone/${props.hostedZoneId}`;
    const zone = route53.HostedZone.fromHostedZoneAttributes(this, "Zone", { hostedZoneId: props.hostedZoneId, zoneName: props.hostedZoneName });
    for (const s of props.sites) {
      // The site's certificate: DNS-validated in the zone (the validation records stay, for renewal).
      const certificate = new acm.Certificate(this, `${this.pascal(s.site)}Certificate`, {
        domainName: s.domainNames[0], subjectAlternativeNames: s.domainNames.slice(1), validation: acm.CertificateValidation.fromDns(zone) });
      cdk.Tags.of(certificate).add("lifedeck:site", s.site);
      this.siteRoles(s, acct, region, zoneArn, props.adminRoleArn, certificate.certificateArn, props.acmKmsKeyArn);
      new cdk.CfnOutput(this, `${this.pascal(s.site)}CertificateArn`, { value: certificate.certificateArn });
    }

    new budgets.CfnBudget(this, "Budget", {
      budget: { budgetName: "lifedeck-public-sites", budgetType: "COST", timeUnit: "MONTHLY",
        budgetLimit: { amount: props.budgetLimitUsd, unit: "USD" },
        costFilters: { TagKeyValue: [...props.sites.map(s => s.site), ...(props.extraBudgetSites || [])].map(s => `user:lifedeck:site$${s}`) } },
      notificationsWithSubscribers: [
        { notification: { notificationType: "ACTUAL", comparisonOperator: "GREATER_THAN", threshold: 50, thresholdType: "PERCENTAGE" },
          subscribers: [{ subscriptionType: "EMAIL", address: props.budgetEmail }] },
        { notification: { notificationType: "FORECASTED", comparisonOperator: "GREATER_THAN", threshold: 100, thresholdType: "PERCENTAGE" },
          subscribers: [{ subscriptionType: "EMAIL", address: props.budgetEmail }] },
      ],
    });
  }

  private pascal(site: string) { return site.replace(/(^|-)(\w)/g, (_, __, c) => c.toUpperCase()); }

  private siteRoles(p: PublicSite, acct: string, region: string, zoneArn: string, adminRoleArn: string, certificateArn: string, acmKmsKeyArn?: string) {
    const { site, stackName } = p;
    const id = this.pascal(site);
    const bucket = `arn:aws:s3:::lifedeck-${site}-site-${acct}`;
    const stackArn = `arn:aws:cloudformation:${region}:${acct}:stack/${stackName}/*`;
    const changeSets = `arn:aws:cloudformation:${region}:${acct}:changeSet/lifedeck-${site}-*/*`;
    const distributions = `arn:aws:cloudfront::${acct}:distribution/*`;
    const tagged = { StringEquals: { "aws:ResourceTag/lifedeck:site": site } };
    const tagging = { StringEquals: { "aws:RequestTag/lifedeck:site": site } };
    // DNS names this site may write: exactly its own names (its certificate's validation
    // records belong to this stack, not the site's).
    const names = p.domainNames;
    const siteTypes = ["AWS::S3::Bucket", "AWS::S3::BucketPolicy", "AWS::CloudFront::Distribution", "AWS::CloudFront::OriginAccessControl",
      "AWS::CloudFront::ResponseHeadersPolicy", "AWS::Route53::RecordSet", ...(p.viewerFunction ? ["AWS::CloudFront::Function"] : [])];

    const deny = (sid: string, actions: string[], extra: Partial<iam.PolicyStatementProps>) =>
      new iam.PolicyStatement({ sid, effect: iam.Effect.DENY, actions, ...extra });
    const productionServices = ["dynamodb:*", "lambda:*", "cognito-idp:*", "cognito-identity:*", "bedrock:*", "apigateway:*", "execute-api:*",
      "kms:*", "ssm:*", "secretsmanager:*", "events:*", "scheduler:*", "ec2:*", "sts:AssumeRole", "logs:*", "route53domains:*"];
    const shared = [
      deny("DenyEveryOtherBucket", ["s3:*"], { notResources: [bucket, `${bucket}/*`] }),
      deny("DenyOtherSitesResources", ["cloudfront:UpdateDistribution", "cloudfront:DeleteDistribution", "cloudfront:CreateInvalidation", "cloudfront:UntagResource"],
        { resources: [distributions], conditions: { StringNotEquals: { "aws:ResourceTag/lifedeck:site": site } } }),
      deny("DenyCertificateChanges", ["acm:RequestCertificate", "acm:ImportCertificate", "acm:DeleteCertificate", "acm:AddTagsToCertificate", "acm:RemoveTagsFromCertificate",
        "acm:RenewCertificate", "acm:RevokeCertificate", "acm:ExportCertificate", "acm:UpdateCertificateOptions", "acm:ResendValidationEmail", "acm:PutAccountConfiguration"], { resources: ["*"] }),
      deny("DenyOtherHostedZones", ["route53:ChangeResourceRecordSets", "route53:ChangeTagsForResource"], { notResources: [zoneArn] }),
      deny("DenyAliasMoves", ["cloudfront:AssociateAlias"], { resources: ["*"] }),
      deny("DenyHostedZoneChanges", ["route53:CreateHostedZone", "route53:DeleteHostedZone", "route53:UpdateHostedZoneComment", "route53:AssociateVPCWithHostedZone",
        "route53:ChangeCidrCollection", "route53:CreateKeySigningKey", "route53:EnableHostedZoneDNSSEC", "route53:DisableHostedZoneDNSSEC"], { resources: ["*"] }),
    ];

    // ── CloudFormation's service role for this site's stack ──
    const cfn = new iam.Role(this, `${id}CfnRole`, {
      roleName: `lifedeck-${site}-cfn`,
      assumedBy: new iam.ServicePrincipal("cloudformation.amazonaws.com", { conditions: { StringEquals: { "aws:SourceAccount": acct } } }),
      description: `CloudFormation service role for ${stackName} only`,
      maxSessionDuration: cdk.Duration.hours(1),
    });
    const allow = (sid: string, actions: string[], resources: string[], conditions?: Record<string, unknown>) =>
      cfn.addToPolicy(new iam.PolicyStatement({ sid, actions, resources, ...(conditions ? { conditions } : {}) }));
    allow("SiteBucket", ["s3:CreateBucket", "s3:DeleteBucket", "s3:ListBucket", "s3:GetBucket*", "s3:PutBucket*", "s3:DeleteBucketPolicy",
      "s3:GetEncryptionConfiguration", "s3:PutEncryptionConfiguration", "s3:GetLifecycleConfiguration", "s3:PutLifecycleConfiguration"], [bucket]);
    // CloudFormation's S3 handler tags the bucket through the tagging API and reads its whole
    // configuration back after creating it (the AWS::S3::Bucket schema's create/read permissions).
    allow("SiteBucketTagsAndReadBack", ["s3:TagResource", "s3:UntagResource", "s3:ListTagsForResource", "s3:GetAccelerateConfiguration", "s3:GetAnalyticsConfiguration",
      "s3:GetInventoryConfiguration", "s3:GetMetricsConfiguration", "s3:GetReplicationConfiguration", "s3:GetIntelligentTieringConfiguration"], [bucket]);
    allow("CreateTaggedDistribution", ["cloudfront:CreateDistribution", "cloudfront:CreateDistributionWithTags", "cloudfront:TagResource"], [distributions], tagging);
    allow("ManageTaggedDistribution", ["cloudfront:GetDistribution", "cloudfront:GetDistributionConfig", "cloudfront:UpdateDistribution", "cloudfront:DeleteDistribution",
      "cloudfront:ListTagsForResource", "cloudfront:UntagResource"], [distributions], tagged);
    // Origin access controls and response-headers policies carry no tags, so IAM can't tell
    // them apart; CloudFormation acts only on this stack's own (and the deployer on no other stack).
    allow("UntaggableCloudFrontParts", ["cloudfront:CreateOriginAccessControl", "cloudfront:GetOriginAccessControl", "cloudfront:UpdateOriginAccessControl",
      "cloudfront:DeleteOriginAccessControl", "cloudfront:ListOriginAccessControls", "cloudfront:CreateResponseHeadersPolicy", "cloudfront:GetResponseHeadersPolicy",
      "cloudfront:UpdateResponseHeadersPolicy", "cloudfront:DeleteResponseHeadersPolicy", "cloudfront:ListResponseHeadersPolicies"],
      [`arn:aws:cloudfront::${acct}:origin-access-control/*`, `arn:aws:cloudfront::${acct}:response-headers-policy/*`]);
    if (p.viewerFunction) allow("SiteFunction", ["cloudfront:CreateFunction", "cloudfront:UpdateFunction", "cloudfront:PublishFunction", "cloudfront:DeleteFunction",
      "cloudfront:DescribeFunction", "cloudfront:GetFunction", "cloudfront:TagResource", "cloudfront:UntagResource", "cloudfront:ListTagsForResource"],
      [`arn:aws:cloudfront::${acct}:function/lifedeck-${site}-*`]);   // CloudFormation tags the function with the stack's tags
    // CloudFront reads the viewer certificate with the caller's authorization when it creates or
    // updates the distribution (InvalidViewerCertificate without it, 2026-12-21): read-only, this
    // site's one certificate. Every ACM write stays denied below, export (the private key) included.
    allow("ReadOwnCertificate", ["acm:DescribeCertificate", "acm:GetCertificate"], [certificateArn]);
    allow("SiteDnsRecords", ["route53:ChangeResourceRecordSets"], [zoneArn], {
      "ForAllValues:StringLike": { "route53:ChangeResourceRecordSetsNormalizedRecordNames": names },
      "ForAllValues:StringEquals": { "route53:ChangeResourceRecordSetsRecordTypes": ["A", "AAAA"] } });
    allow("ReadZone", ["route53:GetHostedZone", "route53:ListResourceRecordSets"], [zoneArn]);
    allow("ListZones", ["route53:ListHostedZones"], ["*"]);   // read-only; the record-set handler lists zones
    allow("DnsChangeStatus", ["route53:GetChange"], ["arn:aws:route53:::change/*"]);
    // Creating the distribution, ACM (for CloudFront, with the service role's authorization)
    // describes its AWS-managed key and grants CloudFront decryption of the certificate's key
    // (kms:DescribeKey, then kms:CreateGrant: each AccessDenied under the KMS deny, 2026-12-21).
    // Only that one key; the grant only through ACM, for an AWS resource, to decrypt -- the key
    // policy's own conditions. Every other KMS action stays denied, on it and on every other key.
    if (acmKmsKeyArn) {
      allow("DescribeAcmKey", ["kms:DescribeKey"], [acmKmsKeyArn]);
      allow("AcmDecryptGrantForCloudFront", ["kms:CreateGrant"], [acmKmsKeyArn], { StringEquals: { "kms:ViaService": `acm.${region}.amazonaws.com` },
        Bool: { "kms:GrantIsForAWSResource": "true" }, "ForAllValues:StringEquals": { "kms:GrantOperations": ["Decrypt"] } });
      cfn.addToPolicy(deny("DenyLifeDeckProductionServices", productionServices.filter(a => a !== "kms:*"), { resources: ["*"] }));
      cfn.addToPolicy(deny("DenyKmsExceptAcmKey", ["kms:*"], { notResources: [acmKmsKeyArn] }));
      cfn.addToPolicy(new iam.PolicyStatement({ sid: "DenyAcmKeyUse", effect: iam.Effect.DENY, notActions: ["kms:DescribeKey", "kms:CreateGrant"], resources: [acmKmsKeyArn] }));
    } else cfn.addToPolicy(deny("DenyLifeDeckProductionServices", productionServices, { resources: ["*"] }));
    for (const s of shared) cfn.addToPolicy(s);
    cfn.addToPolicy(new iam.PolicyStatement({ sid: "DenyIam", effect: iam.Effect.DENY, actions: ["iam:*"], resources: ["*"] }));

    // ── The deployer: assumed by the administrator role for one deployment ──
    const deployer = new iam.Role(this, `${id}DeployerRole`, {
      roleName: `lifedeck-${site}-deployer`,
      assumedBy: new iam.ArnPrincipal(adminRoleArn),
      description: `Deploys ${stackName} only (through ${cfn.roleName}), uploads its site and invalidates its cache`,
      maxSessionDuration: cdk.Duration.hours(1),
    });
    const d = (sid: string, actions: string[], resources: string[], conditions?: Record<string, unknown>) =>
      deployer.addToPolicy(new iam.PolicyStatement({ sid, actions, resources, ...(conditions ? { conditions } : {}) }));
    d("StackThroughServiceRole", ["cloudformation:DeleteStack", "cloudformation:TagResource", "cloudformation:ContinueUpdateRollback", "cloudformation:RollbackStack"], [stackArn],
      { StringEquals: { "cloudformation:RoleArn": cfn.roleArn } });
    // A change set: only through the service role, and only with a static site's resource types.
    d("ChangeSetOfSiteResources", ["cloudformation:CreateChangeSet"], [stackArn],
      { StringEquals: { "cloudformation:RoleArn": cfn.roleArn }, "ForAllValues:StringEquals": { "cloudformation:ResourceTypes": siteTypes } });
    d("CancelOwnUpdate", ["cloudformation:CancelUpdateStack"], [stackArn]);
    d("StackReview", ["cloudformation:DescribeChangeSet", "cloudformation:ExecuteChangeSet", "cloudformation:DeleteChangeSet", "cloudformation:ListChangeSets",
      "cloudformation:DescribeStacks", "cloudformation:DescribeStackEvents", "cloudformation:DescribeStackResources", "cloudformation:GetTemplate"], [stackArn, changeSets]);
    d("PassOnlyTheServiceRole", ["iam:PassRole"], [cfn.roleArn], { StringEquals: { "iam:PassedToService": "cloudformation.amazonaws.com" } });
    d("SiteContent", ["s3:ListBucket", "s3:ListBucketVersions", "s3:GetBucketLocation"], [bucket]);
    d("SiteObjects", ["s3:GetObject", "s3:PutObject", "s3:DeleteObject", "s3:GetObjectVersion", "s3:DeleteObjectVersion"], [`${bucket}/*`]);
    d("SiteCache", ["cloudfront:CreateInvalidation", "cloudfront:GetInvalidation", "cloudfront:GetDistribution"], [distributions], tagged);
    deployer.addToPolicy(deny("DenyLifeDeckProductionServices", productionServices, { resources: ["*"] }));
    for (const s of shared) deployer.addToPolicy(s);
    // Importing an existing resource into the stack would bring it under this role's control: never.
    deployer.addToPolicy(new iam.PolicyStatement({ sid: "DenyImports", effect: iam.Effect.DENY, actions: ["cloudformation:CreateChangeSet"], resources: ["*"],
      conditions: { Null: { "cloudformation:ImportResourceTypes": "false" } } }));
    deployer.addToPolicy(new iam.PolicyStatement({ sid: "DenyOtherResourceTypes", effect: iam.Effect.DENY, actions: ["cloudformation:CreateChangeSet"], resources: ["*"],
      conditions: { "ForAnyValue:StringNotEquals": { "cloudformation:ResourceTypes": siteTypes } } }));
    deployer.addToPolicy(new iam.PolicyStatement({ sid: "DenyOtherStacks", effect: iam.Effect.DENY, actions: ["cloudformation:*"], notResources: [stackArn, changeSets] }));
    deployer.addToPolicy(new iam.PolicyStatement({ sid: "DenyIamExceptTheServiceRole", effect: iam.Effect.DENY, actions: ["iam:*"], notResources: [cfn.roleArn] }));
    deployer.addToPolicy(new iam.PolicyStatement({ sid: "DenyDnsAndCertificates", effect: iam.Effect.DENY, actions: ["route53:Change*", "acm:*"], resources: ["*"] }));

    new cdk.CfnOutput(this, `${id}DeployerRoleArn`, { value: deployer.roleArn });
    new cdk.CfnOutput(this, `${id}CfnRoleArn`, { value: cfn.roleArn });
  }
}
