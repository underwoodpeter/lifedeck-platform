import * as cdk       from "aws-cdk-lib";
import { Construct }  from "constructs";
import * as iam       from "aws-cdk-lib/aws-iam";
import * as budgets   from "aws-cdk-lib/aws-budgets";

// ── Who may deploy the OpenClaw Challenge demo, and nothing else ─────────────
// The demo (LifeDeckCompetitionDemoStack, isolated) shares an account with LifeDeck
// production. It is deployed WITHOUT the CDK bootstrap roles (their execution role
// has AdministratorAccess): plain CloudFormation, with these two roles.
//   deployer  assumed by the administrator role for a deployment; may change only the
//             demo's stack (and only through the service role below), its site bucket's
//             objects and its distribution's cache.
//   cfn       CloudFormation's service role for that stack: may create and change only
//             the demo's two buckets (by name), distributions tagged lifedeck:site=<site>,
//             origin access controls and log deliveries named lifedeck-<site>-*.
// Both explicitly deny every other bucket, untagged distributions, other stacks and
// the services LifeDeck production runs on (DynamoDB, Lambda, Cognito, Bedrock, API
// Gateway, KMS, IAM, SSM, Secrets Manager, EventBridge, EC2).
// A monthly budget on the site's tag alerts the owner (the tag must be activated as a
// cost allocation tag after the first deployment).
export interface CompetitionDemoAccessStackProps extends cdk.StackProps {
  site: string;              // "competition-demo"
  siteStackName: string;     // "LifeDeckCompetitionDemoStack"
  adminRoleArn: string;      // the administrator role allowed to assume the deployer
  budgetEmail: string;
  budgetLimitUsd: number;
}

export class CompetitionDemoAccessStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: CompetitionDemoAccessStackProps) {
    super(scope, id, props);
    const { site, siteStackName } = props;
    const acct = this.account, region = this.region;
    const buckets = [`arn:aws:s3:::lifedeck-${site}-site-${acct}`, `arn:aws:s3:::lifedeck-${site}-logs-${acct}`];
    const stackArn = `arn:aws:cloudformation:${region}:${acct}:stack/${siteStackName}/*`;
    const distributions = `arn:aws:cloudfront::${acct}:distribution/*`;
    const tagged = { StringEquals: { [`aws:ResourceTag/lifedeck:site`]: site } };
    const tagging = { StringEquals: { [`aws:RequestTag/lifedeck:site`]: site } };
    const logName = (kind: string) => `arn:aws:logs:${region}:${acct}:${kind}:lifedeck-${site}-*`;

    // What neither role may ever do, whatever else allows it.
    const denyProduction = new iam.PolicyStatement({ sid: "DenyLifeDeckProductionServices", effect: iam.Effect.DENY,
      actions: ["dynamodb:*", "lambda:*", "cognito-idp:*", "cognito-identity:*", "bedrock:*", "apigateway:*", "execute-api:*",
        "kms:*", "ssm:*", "secretsmanager:*", "events:*", "scheduler:*", "ec2:*", "sts:AssumeRole"], resources: ["*"] });
    const denyOtherBuckets = new iam.PolicyStatement({ sid: "DenyEveryOtherBucket", effect: iam.Effect.DENY,
      actions: ["s3:*"], notResources: [...buckets, ...buckets.map(b => `${b}/*`)] });
    const denyUntaggedDistributions = new iam.PolicyStatement({ sid: "DenyUntaggedDistributions", effect: iam.Effect.DENY,
      actions: ["cloudfront:UpdateDistribution", "cloudfront:DeleteDistribution", "cloudfront:CreateInvalidation", "cloudfront:UntagResource",
        "cloudfront:AllowVendedLogDeliveryForResource"],
      resources: [distributions], conditions: { StringNotEquals: { [`aws:ResourceTag/lifedeck:site`]: site } } });

    // ── CloudFormation's service role for the demo stack ──
    const cfn = new iam.Role(this, "CfnRole", {
      roleName: `lifedeck-${site}-cfn`,
      assumedBy: new iam.ServicePrincipal("cloudformation.amazonaws.com", { conditions: { StringEquals: { "aws:SourceAccount": acct } } }),
      description: `CloudFormation service role for ${siteStackName} only: its buckets, tagged distribution, OAC and log delivery`,
      maxSessionDuration: cdk.Duration.hours(1),
    });
    cfn.addToPolicy(new iam.PolicyStatement({ sid: "DemoBuckets",
      actions: ["s3:CreateBucket", "s3:DeleteBucket", "s3:ListBucket", "s3:GetBucket*", "s3:PutBucket*", "s3:DeleteBucketPolicy",
        "s3:GetEncryptionConfiguration", "s3:PutEncryptionConfiguration", "s3:GetLifecycleConfiguration", "s3:PutLifecycleConfiguration"],
      resources: buckets }));
    cfn.addToPolicy(new iam.PolicyStatement({ sid: "CreateTaggedDistribution",
      actions: ["cloudfront:CreateDistribution", "cloudfront:CreateDistributionWithTags", "cloudfront:TagResource"],
      resources: [distributions], conditions: tagging }));
    cfn.addToPolicy(new iam.PolicyStatement({ sid: "ManageTaggedDistribution",
      actions: ["cloudfront:GetDistribution", "cloudfront:GetDistributionConfig", "cloudfront:UpdateDistribution", "cloudfront:DeleteDistribution",
        "cloudfront:ListTagsForResource", "cloudfront:UntagResource", "cloudfront:AllowVendedLogDeliveryForResource"],
      resources: [distributions], conditions: tagged }));
    // Origin access controls carry no tags, so IAM can't tell them apart; CloudFormation only
    // ever acts on the stack's own (and the deployer can act on no other stack).
    cfn.addToPolicy(new iam.PolicyStatement({ sid: "OriginAccessControl",
      actions: ["cloudfront:CreateOriginAccessControl", "cloudfront:GetOriginAccessControl", "cloudfront:UpdateOriginAccessControl",
        "cloudfront:DeleteOriginAccessControl", "cloudfront:ListOriginAccessControls"],
      resources: [`arn:aws:cloudfront::${acct}:origin-access-control/*`] }));
    cfn.addToPolicy(new iam.PolicyStatement({ sid: "DemoLogDelivery",
      actions: ["logs:PutDeliverySource", "logs:GetDeliverySource", "logs:DeleteDeliverySource", "logs:PutDeliveryDestination",
        "logs:GetDeliveryDestination", "logs:DeleteDeliveryDestination", "logs:CreateDelivery", "logs:GetDelivery", "logs:DeleteDelivery",
        "logs:TagResource", "logs:UntagResource", "logs:ListTagsForResource"],
      resources: [logName("delivery-source"), logName("delivery-destination"), `arn:aws:logs:${region}:${acct}:delivery:*`] }));
    cfn.addToPolicy(new iam.PolicyStatement({ sid: "DescribeDeliveries", actions: ["logs:DescribeDeliveries", "logs:DescribeDeliverySources", "logs:DescribeDeliveryDestinations"], resources: ["*"] }));
    for (const s of [denyProduction, denyOtherBuckets, denyUntaggedDistributions]) cfn.addToPolicy(s);
    cfn.addToPolicy(new iam.PolicyStatement({ sid: "DenyIam", effect: iam.Effect.DENY, actions: ["iam:*"], resources: ["*"] }));

    // ── The deployer: assumed by the administrator role for one deployment ──
    const deployer = new iam.Role(this, "DeployerRole", {
      roleName: `lifedeck-${site}-deployer`,
      assumedBy: new iam.ArnPrincipal(props.adminRoleArn),
      description: `Deploys ${siteStackName} only (through ${cfn.roleName}), uploads its site and invalidates its cache`,
      maxSessionDuration: cdk.Duration.hours(1),
    });
    deployer.addToPolicy(new iam.PolicyStatement({ sid: "DemoStackThroughServiceRole",
      actions: ["cloudformation:CreateChangeSet", "cloudformation:DeleteStack", "cloudformation:TagResource"], resources: [stackArn],
      conditions: { StringEquals: { "cloudformation:RoleArn": cfn.roleArn } } }));
    deployer.addToPolicy(new iam.PolicyStatement({ sid: "DemoStackReview",
      actions: ["cloudformation:DescribeChangeSet", "cloudformation:ExecuteChangeSet", "cloudformation:DeleteChangeSet", "cloudformation:ListChangeSets",
        "cloudformation:DescribeStacks", "cloudformation:DescribeStackEvents", "cloudformation:DescribeStackResources", "cloudformation:GetTemplate"],
      resources: [stackArn, `arn:aws:cloudformation:${region}:${acct}:changeSet/lifedeck-${site}-*/*`] }));
    deployer.addToPolicy(new iam.PolicyStatement({ sid: "PassOnlyTheServiceRole", actions: ["iam:PassRole"], resources: [cfn.roleArn],
      conditions: { StringEquals: { "iam:PassedToService": "cloudformation.amazonaws.com" } } }));
    deployer.addToPolicy(new iam.PolicyStatement({ sid: "SiteContent",
      actions: ["s3:ListBucket", "s3:ListBucketVersions", "s3:GetBucketLocation"], resources: buckets }));
    deployer.addToPolicy(new iam.PolicyStatement({ sid: "SiteObjects",
      actions: ["s3:GetObject", "s3:PutObject", "s3:DeleteObject", "s3:GetObjectVersion", "s3:DeleteObjectVersion"],
      resources: buckets.map(b => `${b}/*`) }));
    deployer.addToPolicy(new iam.PolicyStatement({ sid: "SiteCache",
      actions: ["cloudfront:CreateInvalidation", "cloudfront:GetInvalidation", "cloudfront:GetDistribution"], resources: [distributions], conditions: tagged }));
    for (const s of [denyProduction, denyOtherBuckets, denyUntaggedDistributions]) deployer.addToPolicy(s);
    deployer.addToPolicy(new iam.PolicyStatement({ sid: "DenyOtherStacks", effect: iam.Effect.DENY, actions: ["cloudformation:*"],
      notResources: [stackArn, `arn:aws:cloudformation:${region}:${acct}:changeSet/lifedeck-${site}-*/*`] }));
    deployer.addToPolicy(new iam.PolicyStatement({ sid: "DenyIamExceptTheServiceRole", effect: iam.Effect.DENY,
      actions: ["iam:*"], notResources: [cfn.roleArn] }));

    // ── Budget on the site's tag ──
    new budgets.CfnBudget(this, "Budget", {
      budget: { budgetName: `lifedeck-${site}`, budgetType: "COST", timeUnit: "MONTHLY",
        budgetLimit: { amount: props.budgetLimitUsd, unit: "USD" },
        costFilters: { TagKeyValue: [`user:lifedeck:site$${site}`] } },
      notificationsWithSubscribers: [
        { notification: { notificationType: "ACTUAL", comparisonOperator: "GREATER_THAN", threshold: 50, thresholdType: "PERCENTAGE" },
          subscribers: [{ subscriptionType: "EMAIL", address: props.budgetEmail }] },
        { notification: { notificationType: "FORECASTED", comparisonOperator: "GREATER_THAN", threshold: 100, thresholdType: "PERCENTAGE" },
          subscribers: [{ subscriptionType: "EMAIL", address: props.budgetEmail }] },
      ],
    });

    new cdk.CfnOutput(this, "DeployerRoleArn", { value: deployer.roleArn });
    new cdk.CfnOutput(this, "CfnRoleArn", { value: cfn.roleArn });
  }
}
