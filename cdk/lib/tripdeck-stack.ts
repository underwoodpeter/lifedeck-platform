import * as cdk          from "aws-cdk-lib";
import { Construct }     from "constructs";
import * as cognito      from "aws-cdk-lib/aws-cognito";
import * as dynamodb     from "aws-cdk-lib/aws-dynamodb";
import * as lambda       from "aws-cdk-lib/aws-lambda";
import * as apigateway   from "aws-cdk-lib/aws-apigateway";
import * as s3           from "aws-cdk-lib/aws-s3";
import * as cloudfront   from "aws-cdk-lib/aws-cloudfront";
import * as origins      from "aws-cdk-lib/aws-cloudfront-origins";
import * as iam          from "aws-cdk-lib/aws-iam";
import * as kms          from "aws-cdk-lib/aws-kms";
import * as iot          from "aws-cdk-lib/aws-iot";
import * as sns          from "aws-cdk-lib/aws-sns";
import * as subscriptions from "aws-cdk-lib/aws-sns-subscriptions";
import * as events       from "aws-cdk-lib/aws-events";
import * as targets      from "aws-cdk-lib/aws-events-targets";
import * as cloudwatch   from "aws-cdk-lib/aws-cloudwatch";
import * as cw_actions   from "aws-cdk-lib/aws-cloudwatch-actions";
import * as budgets      from "aws-cdk-lib/aws-budgets";
import * as path         from "path";
import { execSync }      from "child_process";

// Bedrock models: which model runs each task is a setting (Settings > AI
// models), with the defaults and the list of models in cdk/lambda/llm.js.

export interface TripdeckStackProps extends cdk.StackProps {
  suffix?: string;
  ownerEmail?: string;
  ownerSub?: string;
  // The graph's offline recovery key (X25519 public key, base64 SPKI;
  // tools/graph-recovery/make_recovery_key.js). Without it no data key can be
  // made for a real household. The drill key serves synthetic households only.
  graphRecoveryPublicKey?: string;
  graphDrillRecoveryPublicKey?: string;
  existingAlertTopicArn?: string;
  // A custom domain for links in alert emails and the calendar feed;
  // defaults to the stack's own CloudFront URL.
  appUrl?: string;
  // Optional Systems cards for other things in the same account (see
  // cdk/config.example.json); each one left out drops its env vars and IAM.
  systems?: {
    backupWorkstation?: { instanceId: string; heartbeatTable: string } | null;
    wanderbooks?: { athenaDatabase: string; athenaWorkgroup: string; logBucket: string; siteHost?: string; metaTable?: string; metaUser?: string } | null;
    demoAnalytics?: { athenaDatabase: string; athenaWorkgroup: string } | null;
  };
  // Optional heat zones: one ESP32 (ESPHome) thermostat per zone on AWS IoT
  // Core (devices/heat, cdk/lambda/heat.js). Left out, none of it is built.
  // Doors ride along: an ESP32 door controller per door (cdk/lambda/doors.js).
  // And the home's machines: which workstation heartbeat rows are its
  // router, UPS and computers (cdk/lambda/homenet.js).
  heat?: { zones: HeatZone[]; doors?: HomeDoor[]; home?: HomeStatus; yolink?: YoLinkSensor[]; outdoor?: { lat: number; lon: number } } | null;
  // Personal Items (Stage 3.3): Inventory records you've already merged ({ from, to } note ids).
  items?: { merged?: { from: string; to: string }[] } | null;
  // Owner-specific finance rules (lambda/financerules.js): never in code.
  finance?: { subscriptionCharges?: { fromDomain?: string; vendor?: string; amount: number; provider: string; segment?: string; payment?: boolean }[] } | null;
}
export interface YoLinkSensor {
  id: string;          // YoLink deviceId
  label: string;
  kind: "room" | "baseboard";   // air temperature (maybe humidity), or a probe on the baseboard pipe
  zone?: string;       // the heat zone's id it belongs to; left out, a room of its own
  warnF?: number; urgentF?: number;   // freeze alerts below these (room sensors)
}
export interface HomeStatus {
  router?: string;        // heartbeat row of the router log listener
  ups?: string;           // heartbeat row of the UPS watcher
  computers?: string[];   // heartbeat rows of the home's computers
  alwaysOn?: string;      // the one that runs the scripts above (silence = unmonitored)
  aps?: string;           // heartbeat row of the AP poller: which Wi-Fi AP each device is on
}
export interface HomeDoor {
  id: string;          // IoT thing name / MQTT client id; topics access/<id>/...
  label: string;
  pulseMs?: number;    // how long the relay holds the strike open (default 1000)
  existingThing?: boolean;   // already provisioned elsewhere -- don't make the thing
  mac?: string;        // the board's Wi-Fi MAC -- looked up in the AP poller's row for "via <AP>"
}
export interface HeatZone {
  id: string;        // IoT thing name and MQTT client id, e.g. "heat-living-room"
  label: string;
  title?: string;    // the card's heading when the boiler zone covers more than the unit's room
  boiler?: number;   // the boiler's zone number -- cards show "Zone 2 · Living room", in this order
  sensorsOnly?: boolean;               // no unit: a zone watched only by its YoLink sensors
  minisplit?: boolean;                 // a mini-split on an ESP8266 dongle, relayed by the Mac Mini's broker (devices/heat/bridge): no backup thermostat
  minF?: number; maxF?: number;        // setpoints the app may send
  warnF: number; urgentF: number;      // freeze alerts below these
  backupF?: number;                    // the mechanical thermostat's setting
  humidityWarn?: number;               // damp alert above this %
  rideAlong?: { lowF: number; highF: number; afterMin?: number };   // heat while another zone does (ridealong.js)
}

// The Lambdas' one code package: the handlers and their installed runtime
// dependencies, never tests, test doubles or a Mac's file litter, so a
// clean checkout of a release always packages the same bytes.
export const LAMBDA_EXCLUDE = ["test_*.js", "fakedynamo.js", ".DS_Store", "**/.DS_Store", "* [0-9]", "**/* [0-9]", "* [0-9].*", "**/* [0-9].*", "*.pyc", "__pycache__"];
const lambdaCode = () => lambda.Code.fromAsset(path.join(__dirname, "../lambda"), { exclude: LAMBDA_EXCLUDE });

export class TripdeckStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: TripdeckStackProps = {}) {
    super(scope, id, props);

    const suffix      = props.suffix      || "prod";
    if (!props.ownerEmail) throw new Error(`${id}: ownerEmail is required (cdk/config.json)`);
    const ownerEmail  = props.ownerEmail;
    const sys         = props.systems || {};
    const bw = sys.backupWorkstation, wb = sys.wanderbooks, demo = sys.demoAnalytics;
    const arn = (service: string, res: string) => `arn:aws:${service}:${this.region}:${this.account}:${res}`;
    const ownerSub    = props.ownerSub    || process.env.LIFEDECK_OWNER_SUB || "";
    const isProd      = suffix === "prod";
    const prefix      = isProd ? "tripdeck" : `tripdeck-${suffix}`;

    // ── Cognito User Pool ────────────────────────────────────────────────────
    // Create alertTopic early — needed by Lambda env vars
    let alertTopic: sns.ITopic;
    if(props.existingAlertTopicArn) {
      alertTopic = sns.Topic.fromTopicArn(this, "LifeDeckAlerts", props.existingAlertTopicArn);
    } else {
      const newTopic = new sns.Topic(this, "LifeDeckAlerts", {
        topicName: `${prefix}-alerts`,
        displayName: `LifeDeck ${suffix} Alerts`,
      });
      newTopic.addSubscription(new subscriptions.EmailSubscription(ownerEmail));
      alertTopic = newTopic;
    }

    const userPool = new cognito.UserPool(this, "TripdeckUserPool", {
      userPoolName: `${prefix}-users`,
      selfSignUpEnabled: true,           // guests can create their own accounts
      signInAliases: { email: true },
      autoVerify: { email: true },
      userVerification: {
        emailSubject: "You've been invited to LifeDeck — verify your email",
        emailBody: "Your verification code is {####}. Enter this to activate your LifeDeck guest account.",
        emailStyle: cognito.VerificationEmailStyle.CODE,
      },
      passwordPolicy: {
        minLength: 12,
        requireLowercase: true,
        requireUppercase: true,
        requireDigits: true,
        requireSymbols: true,
      },
      accountRecovery: cognito.AccountRecovery.EMAIL_ONLY,
      // MFA optional but recommended — enable in console after deploy
      mfa: cognito.Mfa.OPTIONAL,
      mfaSecondFactor: { sms: false, otp: true },  // TOTP (Authenticator app)
      removalPolicy: cdk.RemovalPolicy.RETAIN,      // never accidentally delete accounts
    });

    // App client — used by the React SPA (no client secret — SPAs can't keep secrets)
    const userPoolClient = new cognito.UserPoolClient(this, "TripdeckAppClient", {
      userPool,
      userPoolClientName: "tripdeck-spa",
      generateSecret: false,
      authFlows: {
        userPassword: false,
        userSrp: true,          // SRP: password never sent in plaintext
        custom: false,
      },
      oAuth: {
        flows: { authorizationCodeGrant: true },
        scopes: [cognito.OAuthScope.OPENID, cognito.OAuthScope.EMAIL, cognito.OAuthScope.PROFILE],
        // Update callbackUrls after you know your CloudFront domain
        callbackUrls: ["http://localhost:5173", "https://REPLACE_WITH_CLOUDFRONT_DOMAIN"],
        logoutUrls:   ["http://localhost:5173", "https://REPLACE_WITH_CLOUDFRONT_DOMAIN"],
      },
      accessTokenValidity:  cdk.Duration.hours(1),
      idTokenValidity:      cdk.Duration.hours(1),
      refreshTokenValidity: cdk.Duration.days(30),
      preventUserExistenceErrors: true,
    });

    // Hosted UI domain — gives you a Cognito-hosted login page for free
    const hostedUiDomain = userPool.addDomain("TripdeckDomain", {
      cognitoDomain: {
        domainPrefix: isProd ? `tripdeck-${this.account}` : `tripdeck-${suffix}-${this.account}`,
      },
    });

    // ── DynamoDB ─────────────────────────────────────────────────────────────
    // PK = USER#<cognitoSub>   SK = EVENT#<id> | TRAVELER#<id> | VISA#<id> | CURRENCY#<id>
    const table = new dynamodb.Table(this, "TripdeckTable", {
      tableName:    prefix,
      partitionKey: { name: "PK", type: dynamodb.AttributeType.STRING },
      sortKey:      { name: "SK", type: dynamodb.AttributeType.STRING },
      billingMode:  dynamodb.BillingMode.PAY_PER_REQUEST,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
      pointInTimeRecovery: true,
      deletionProtection: true,   // owner-authorized 2026-12-12; an in-place change, never a replacement
      encryption: dynamodb.TableEncryption.AWS_MANAGED,  // encrypt at rest
      // Only routine model-shadow comparisons (LLMRUN#, 90 days; llm.js,
      // retention.js) carry expiresAt here. A test fails if anything else
      // in the main table's writers sets it.
      timeToLiveAttribute: "expiresAt",
    });

    // ── S3 — image storage ────────────────────────────────────────────────────
    // Structure: images/<cognitoSub>/<itemId>/<field>.jpg
    // Lambda issues presigned URLs; browser uploads/downloads directly — never proxied
    const imagesBucket = new s3.Bucket(this, "TripdeckImagesBucket", {
      bucketName:        `${prefix}-images-${this.account}`,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption:        s3.BucketEncryption.S3_MANAGED,
      versioned:         true,           // accidental delete protection
      lifecycleRules: [{
        // Clean up old versions after 90 days to save cost
        noncurrentVersionExpiration: cdk.Duration.days(90),
      }],
      cors: [{
        allowedMethods: [s3.HttpMethods.GET, s3.HttpMethods.PUT, s3.HttpMethods.HEAD],
        allowedOrigins: ["*"],
        allowedHeaders: ["*", "Content-Type", "x-amz-date", "Authorization", "x-amz-content-sha256"],
        exposedHeaders: ["ETag"],
        maxAge: 3000,
      }],
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });

    // ── S3 — static site hosting ──────────────────────────────────────────────
    const siteBucket = new s3.Bucket(this, "TripdeckSiteBucket", {
      bucketName:        `${prefix}-site-${this.account}`,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      removalPolicy:     cdk.RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });

    // ── Lambda ────────────────────────────────────────────────────────────────
    // NODEJS_24_X -- the current GA LTS runtime (nodejs26.x is still public
    // preview, no SLA/support, not for production). This stack's Lambdas
    // were on NODEJS_20_X, which AWS deprecated Apr 30, 2026 -- found via the
    // same "check for EOL instead of waiting for it to fail" instinct behind
    // the Bedrock model lifecycle check (index.js's checkBedrockModelLifecycle).
    // All 3 Lambdas below share this runtime version.
    const apiLambda = new lambda.Function(this, "TripdeckApiLambda", {
      functionName: `${prefix}-api`,
      runtime:      lambda.Runtime.NODEJS_24_X,
      handler:      "index.handler",
      code:         lambdaCode(),
      timeout:      cdk.Duration.seconds(60),
      memorySize:   256,
      environment: {
        TABLE_NAME:    table.tableName,
        IMAGES_BUCKET: imagesBucket.bucketName,
        USER_POOL_ID:  userPool.userPoolId,
        OWNER_SUB:     ownerSub,
        ALERT_TOPIC_ARN: alertTopic.topicArn,
        SEARCH_PROVIDER: "tavily",
        // CloudFormation dynamic reference, resolved fresh on every deploy
        // (not just when set) -- unlike a plain env var sourced from the
        // deployer's shell, this can never silently wipe the real key just
        // because whoever ran `cdk deploy` didn't have TAVILY_API_KEY
        // exported locally. Rotate by `aws ssm put-parameter --overwrite`
        // on /tripdeck/tavily-api-key; no code change needed, next deploy
        // (of anything) picks it up automatically. Version omitted on
        // purpose so it always resolves to latest. Plain `ssm:` (not
        // `ssm-secure:`) -- CloudFormation doesn't support SecureString
        // dynamic references inside Lambda environment variables at all
        // (deploy-time error, confirmed the hard way); no regression vs.
        // before either way, since a Lambda env var is always visible in
        // plaintext to anyone with lambda:GetFunctionConfiguration.
        TAVILY_API_KEY: "{{resolve:ssm:/tripdeck/tavily-api-key}}",
        UPLOAD_URL_TTL:   "900",
        DOWNLOAD_URL_TTL: "604800",
        // Analyze (analyze.js) tells the model which CDK the repo is on.
        CDK_VERSION: require("aws-cdk-lib/package.json").version,
        CDK_NODE_RUNTIME: lambda.determineLatestNodeRuntime(this).name,   // what its custom resources get
        // Optional Systems cards (cdk/config.json "systems"): another app's
        // EC2 instance + heartbeat table, and Athena stacks made from
        // cdk/analytics/cloudfront-athena-analytics.yaml.
        ...(bw ? { BACKUP_INSTANCE_ID: bw.instanceId, MINI_HEARTBEAT_TABLE: bw.heartbeatTable } : {}),
        ...(wb ? { WANDERBOOKS_ATHENA_DATABASE: wb.athenaDatabase, WANDERBOOKS_ATHENA_WORKGROUP: wb.athenaWorkgroup, WANDERBOOKS_SITE_HOST: wb.siteHost || "" } : {}),
        ...(wb?.metaTable ? { WANDERBOOKS_META_TABLE: wb.metaTable, WANDERBOOKS_META_USER: wb.metaUser || "" } : {}),
        ...(demo ? { DEMO_ATHENA_DATABASE: demo.athenaDatabase, DEMO_ATHENA_WORKGROUP: demo.athenaWorkgroup } : {}),
      },
    });

    table.grantReadWriteData(apiLambda);
    imagesBucket.grantReadWrite(apiLambda);

    // Settings > AWS tab: standing, non-expiring Start/Stop control for
    // backup-workstation's EC2 failover instance (as opposed to the
    // offline-alert email's short-lived signed link). Start/Stop are
    // scoped tightly to this one instance ARN; DescribeInstances doesn't
    // support resource-level scoping at all (confirmed via a real
    // UnauthorizedOperation with the ARN in place -- AWS silently ignores
    // it and requires Resource: "*" for this specific action), so it gets
    // its own broader statement. Not a meaningful widening in practice:
    // this Lambda already has far broader read access elsewhere (DynamoDB,
    // S3, Cognito), and the actual API call itself is still scoped to one
    // InstanceId regardless of what the IAM grant technically allows.
    if (bw) {
    apiLambda.addToRolePolicy(new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: ["ec2:StartInstances", "ec2:StopInstances"],
      resources: [arn("ec2", `instance/${bw.instanceId}`)],
    }));
    apiLambda.addToRolePolicy(new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: ["ec2:DescribeInstances"],
      resources: ["*"],
    }));
    // Mini/MBP heartbeat status + mute/unmute + dashboard scan -- GetItem/
    // UpdateItem/Scan DO support resource-level scoping (unlike
    // ec2:DescribeInstances above).
    apiLambda.addToRolePolicy(new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: ["dynamodb:GetItem", "dynamodb:UpdateItem", "dynamodb:Scan"],
      resources: [arn("dynamodb", `table/${bw.heartbeatTable}`)],
    }));
    }
    // AWS-wide resource dashboard (Settings > AWS > Resources) -- discovers
    // every Lambda/S3 bucket in the account at request time rather than a
    // hardcoded list, so List/Describe-style actions again need
    // Resource: "*" (same ec2:DescribeInstances lesson as above -- these
    // action types don't support resource-level IAM scoping at all).
    apiLambda.addToRolePolicy(new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: ["lambda:ListFunctions", "cloudwatch:GetMetricData", "s3:ListAllMyBuckets"],
      resources: ["*"],
    }));
    // Bedrock spend card (Systems) -- Cost Explorer has no resource-level scoping.
    apiLambda.addToRolePolicy(new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: ["ce:GetCostAndUsage"],
      resources: ["*"],
    }));

    // Cognito — allow Lambda to look up users by email for sharing
    apiLambda.addToRolePolicy(new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: [
        "cognito-idp:ListUsers",
        "cognito-idp:AdminGetUser",
        "cognito-idp:AdminCreateUser",
        "cognito-idp:AdminSetUserPassword",
      ],
      resources: [userPool.userPoolArn],
    }));

    // Bedrock — allow Lambda to invoke Claude
    apiLambda.addToRolePolicy(new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: [
        "bedrock:InvokeModel",
        "bedrock:InvokeModelWithResponseStream",
      ],
      resources: ["*"],
    }));

    // Analyze (analyze.js): POST /ai/analyze starts a job and the Lambda
    // runs it by invoking itself asynchronously (a model answer can take
    // longer than API Gateway's 29 s). By name, not ARN: a function's own
    // ARN in its own role policy is a circular dependency.
    apiLambda.addToRolePolicy(new iam.PolicyStatement({
      actions: ["lambda:InvokeFunction"],
      resources: [`arn:aws:lambda:${this.region}:${this.account}:function:${prefix}-api`],
    }));

    // Bedrock control plane — read-only, lets the daily scheduled check (see
    // checkBedrockModelLifecycle in index.js) ask AWS directly whether
    // the Inbox task's model has gone LEGACY/has an end-of-life date, instead of
    // only finding out when InvokeModel itself starts failing.
    apiLambda.addToRolePolicy(new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: ["bedrock:ListFoundationModels", "bedrock:GetFoundationModel"],
      resources: ["*"],
    }));

    apiLambda.addToRolePolicy(new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: [
        "aws-marketplace:ViewSubscriptions",
        "aws-marketplace:Subscribe",
        "aws-marketplace:Unsubscribe",
      ],
      resources: ["*"],
    }));

    // Settings > AWS tab: Wanderbooks traffic stats, querying views the
    // standalone wanderbooks-analytics CFT (cdk/analytics/) creates. Athena
    // itself needs no resource-level scoping beyond the one workgroup;
    // Glue read access is scoped to that stack's database; S3 needs GetObject
    // on the raw log bucket Athena scans PLUS read/write on the Athena
    // workgroup's own query-results bucket (Athena writes results there
    // before returning them, and re-reads them back).
    if (wb) {
    apiLambda.addToRolePolicy(new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: [
        "athena:StartQueryExecution",
        "athena:GetQueryExecution",
        "athena:GetQueryResults",
        "athena:StopQueryExecution",
      ],
      resources: [arn("athena", `workgroup/${wb.athenaWorkgroup}`)],
    }));
    apiLambda.addToRolePolicy(new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: ["glue:GetDatabase", "glue:GetTable", "glue:GetTables", "glue:GetPartitions"],
      resources: [
        arn("glue", "catalog"),
        arn("glue", `database/${wb.athenaDatabase}`),
        arn("glue", `table/${wb.athenaDatabase}/*`),
      ],
    }));
    apiLambda.addToRolePolicy(new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: ["s3:GetObject", "s3:ListBucket"],
      resources: [
        `arn:aws:s3:::${wb.logBucket}`,
        `arn:aws:s3:::${wb.logBucket}/*`,
      ],
    }));
    apiLambda.addToRolePolicy(new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: ["s3:GetObject", "s3:PutObject", "s3:ListBucket", "s3:GetBucketLocation"],
      resources: [
        `arn:aws:s3:::${wb.athenaWorkgroup}-athena-results-${this.account}`,
        `arn:aws:s3:::${wb.athenaWorkgroup}-athena-results-${this.account}/*`,
      ],
    }));
    }

    // Systems > LifeDeck demo visits: the lifedeck-demo-analytics stack (same
    // template as Wanderbooks) over LifeDeckDemoStack's log bucket.
    if (demo) {
    apiLambda.addToRolePolicy(new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: ["athena:StartQueryExecution", "athena:GetQueryExecution", "athena:GetQueryResults", "athena:StopQueryExecution"],
      resources: [arn("athena", `workgroup/${demo.athenaWorkgroup}`)],
    }));
    apiLambda.addToRolePolicy(new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: ["glue:GetDatabase", "glue:GetTable", "glue:GetTables", "glue:GetPartitions"],
      resources: [
        arn("glue", "catalog"),
        arn("glue", `database/${demo.athenaDatabase}`),
        arn("glue", `table/${demo.athenaDatabase}/*`),
      ],
    }));
    apiLambda.addToRolePolicy(new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: ["s3:GetObject", "s3:ListBucket"],
      resources: ["arn:aws:s3:::lifedeckdemostack-demologsbucket*", "arn:aws:s3:::lifedeckdemostack-demologsbucket*/*"],
    }));
    apiLambda.addToRolePolicy(new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: ["s3:GetObject", "s3:PutObject", "s3:ListBucket", "s3:GetBucketLocation"],
      resources: [
        `arn:aws:s3:::${demo.athenaWorkgroup}-athena-results-${this.account}`,
        `arn:aws:s3:::${demo.athenaWorkgroup}-athena-results-${this.account}/*`,
      ],
    }));
    }

    // Wanderbooks stats: adventure/day names for the per-adventure rollup --
    // GetItem on the site owner's metadata item only.
    if (wb?.metaTable) apiLambda.addToRolePolicy(new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: ["dynamodb:GetItem"],
      resources: [arn("dynamodb", `table/${wb.metaTable}`)],
      conditions: { "ForAllValues:StringEquals": { "dynamodb:LeadingKeys": [`USER#${wb.metaUser}`] } },
    }));

    // ── API Gateway ───────────────────────────────────────────────────────────
    const api = new apigateway.RestApi(this, "TripdeckApi", {
      restApiName:  `${prefix}-api`,
      description:  `LifeDeck ${suffix} API`,
      deployOptions: { stageName: "prod" },
      defaultCorsPreflightOptions: {
        allowOrigins: apigateway.Cors.ALL_ORIGINS,
        allowMethods: apigateway.Cors.ALL_METHODS,
        allowHeaders: ["Content-Type", "Authorization"],
      },
    });

    // Cognito Authorizer — validates JWT on every request automatically
    const authorizer = new apigateway.CognitoUserPoolsAuthorizer(this, "TripdeckAuthorizer", {
      cognitoUserPools: [userPool],
      authorizerName:   "tripdeck-cognito-auth",
      identitySource:   "method.request.header.Authorization",
    });

    const withAuth: apigateway.MethodOptions = {
      authorizer,
      authorizationType: apigateway.AuthorizationType.COGNITO,
    };

    const lambdaIntegration = new apigateway.LambdaIntegration(apiLambda, {
      timeout: cdk.Duration.seconds(29),
      allowTestInvoke: false,
      scopePermissionToMethod: false,
    });

    // Routes
    // GET  /data              — full hydration load
    // PUT  /data              — full save
    // PATCH  /events/{id}
    // DELETE /events/{id}
    // PATCH  /travelers/{id}
    // DELETE /travelers/{id}
    // PATCH  /visas/{id}
    // DELETE /visas/{id}
    // PATCH  /currencies/{id}
    // DELETE /currencies/{id}
    // POST /images/upload-url — returns { uploadUrl, downloadUrl, key }
    // POST /images/delete     — deletes an image by key

    const addCrud = (parent: apigateway.IResource, name: string) => {
      const collection = parent.addResource(name);
      const item       = collection.addResource("{id}");
      item.addMethod("PATCH",  lambdaIntegration, withAuth);
      item.addMethod("DELETE", lambdaIntegration, withAuth);
      return { collection, item };
    };

    const dataRes = api.root.addResource("data");
    dataRes.addMethod("GET", lambdaIntegration, withAuth);
    dataRes.addMethod("PUT", lambdaIntegration, withAuth);

    // GET /archetype/{name} -- generic read across all types sharing one of
    // the four archetypes (event/account/document/rule). See TYPE_ARCHETYPE
    // in index.js -- step 1 of generalizing the backend.
    const archetypeRes = api.root.addResource("archetype");
    archetypeRes.addResource("{name}").addMethod("GET", lambdaIntegration, withAuth);

    // GET /person/{id} -- consolidated Documents + Accounts linked to one
    // traveler by travelerId (identity docs, membership cards, loyalty
    // accounts together).
    const personRes = api.root.addResource("person");
    personRes.addResource("{id}").addMethod("GET", lambdaIntegration, withAuth);

    addCrud(api.root, "events");
    addCrud(api.root, "travelers");
    addCrud(api.root, "visas");
    addCrud(api.root, "currencies");

    const imagesRes = api.root.addResource("images");
    imagesRes.addResource("upload-url").addMethod("POST",  lambdaIntegration, withAuth);
    imagesRes.addResource("delete").addMethod("POST",      lambdaIntegration, withAuth);
    imagesRes.addResource("refresh-url").addMethod("POST", lambdaIntegration, withAuth);

    // Allow Lambda to publish signup notifications
    apiLambda.addToRolePolicy(new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: ["sns:Publish"],
      resources: [alertTopic.topicArn],
    }));

    // Notify owner on new signup
    const notifyRes = api.root.addResource("notify");
    notifyRes.addResource("signup").addMethod("POST", lambdaIntegration, withAuth);

    // Watch routes
    const watchesRes = api.root.addResource("watches");
    watchesRes.addMethod("GET",  lambdaIntegration, withAuth);
    watchesRes.addMethod("POST", lambdaIntegration, withAuth);
    const watchByIdRes = watchesRes.addResource("{id}");
    watchByIdRes.addMethod("PATCH",  lambdaIntegration, withAuth);
    watchByIdRes.addMethod("DELETE", lambdaIntegration, withAuth);
    watchByIdRes.addResource("run").addMethod("POST", lambdaIntegration, withAuth);

    // ── EventBridge Scheduler — run watches daily at 8am UTC ─────────────────
    const watchSchedule = new events.Rule(this, "WatchSchedule", {
      ruleName: `${prefix}-watch-schedule`,
      description: "Daily watch runner for LifeDeck",
      schedule: events.Schedule.cron({ minute: "0", hour: "8" }),
    });
    watchSchedule.addTarget(new targets.LambdaFunction(apiLambda, {
      event: events.RuleTargetInput.fromObject({
        source: "aws.scheduler",
        "detail-type": "LifeDeck Watch Runner",
      }),
    }));

    // Allow EventBridge to invoke Lambda
    apiLambda.addPermission("EventBridgeInvoke", {
      principal: new iam.ServicePrincipal("events.amazonaws.com"),
      sourceArn: watchSchedule.ruleArn,
    });
    const sharesRes = api.root.addResource("shares");
    sharesRes.addMethod("GET",  lambdaIntegration, withAuth);
    sharesRes.addMethod("POST", lambdaIntegration, withAuth);
    const shareByIdRes = sharesRes.addResource("{guestId}");
    shareByIdRes.addMethod("DELETE", lambdaIntegration, withAuth);

    // AI review — calls Bedrock Claude with user's full data context
    const aiRes = api.root.addResource("ai");
    aiRes.addResource("review").addMethod("POST", lambdaIntegration, withAuth);
    const analyzeRes = aiRes.addResource("analyze");
    analyzeRes.addMethod("POST", lambdaIntegration, withAuth);
    analyzeRes.addResource("{id}").addMethod("GET", lambdaIntegration, withAuth);
    aiRes.addResource("fill-from-images").addMethod("POST", lambdaIntegration, withAuth);
    aiRes.addResource("find-itinerary").addMethod("POST", lambdaIntegration, withAuth);
    aiRes.addResource("extract-utility-bill").addMethod("POST", lambdaIntegration, withAuth);
    aiRes.addResource("travel-help").addMethod("POST", lambdaIntegration, withAuth);
    aiRes.addResource("transfer-help").addMethod("POST", lambdaIntegration, withAuth);
    aiRes.addResource("show-info").addMethod("POST", lambdaIntegration, withAuth);
    aiRes.addResource("notes-import").addMethod("POST", lambdaIntegration, withAuth);
    aiRes.addResource("ask").addMethod("POST", lambdaIntegration, withAuth);

    // Card purchases list (Cash Flow) -- reads the card importer's ledger in S3.
    api.root.addResource("card-ledger").addMethod("GET", lambdaIntegration, withAuth);

    // Settings — escalation thresholds + iCal token management
    const settingsRes = api.root.addResource("settings");
    settingsRes.addMethod("GET", lambdaIntegration, withAuth);
    settingsRes.addMethod("PUT", lambdaIntegration, withAuth);
    settingsRes.addResource("ical-token").addResource("regenerate").addMethod("POST", lambdaIntegration, withAuth);

    // Settings > Travel entry rules — single source of truth for ETIAS/UK
    // ETA facts (see pending.js's DEFAULT_TRAVEL_RULES) + the retroactive
    // re-check that patches already-booked trips when a rule changes.
    const travelRulesRes = settingsRes.addResource("travel-rules");
    travelRulesRes.addMethod("GET", lambdaIntegration, withAuth);
    travelRulesRes.addMethod("PUT", lambdaIntegration, withAuth);
    settingsRes.addResource("reevaluate-travel-rules").addMethod("POST", lambdaIntegration, withAuth);

    // Settings > Bedrock model migration — the staged, reviewable candidate
    // from checkBedrockModelLifecycle's daily check (see index.js).
    const modelMigrationRes = settingsRes.addResource("model-migration");
    modelMigrationRes.addMethod("GET", lambdaIntegration, withAuth);
    modelMigrationRes.addResource("approve").addMethod("POST", lambdaIntegration, withAuth);
    modelMigrationRes.addResource("dismiss").addMethod("POST", lambdaIntegration, withAuth);

    // Settings > AWS tab — standing Start/Stop control for the EC2 backup-workstation failover instance
    const settingsAwsRes = settingsRes.addResource("aws");
    settingsAwsRes.addResource("backup-instance-status").addMethod("GET", lambdaIntegration, withAuth);
    settingsAwsRes.addResource("start-backup-instance").addMethod("POST", lambdaIntegration, withAuth);
    settingsAwsRes.addResource("stop-backup-instance").addMethod("POST", lambdaIntegration, withAuth);
    settingsAwsRes.addResource("mute-heartbeat-alerts").addMethod("POST", lambdaIntegration, withAuth);
    settingsAwsRes.addResource("unmute-heartbeat-alerts").addMethod("POST", lambdaIntegration, withAuth);
    settingsAwsRes.addResource("resource-dashboard").addMethod("GET", lambdaIntegration, withAuth);
    settingsAwsRes.addResource("wanderbooks-stats").addMethod("GET", lambdaIntegration, withAuth);
    settingsAwsRes.addResource("demo-stats").addMethod("GET", lambdaIntegration, withAuth);
    settingsAwsRes.addResource("backups").addMethod("GET", lambdaIntegration, withAuth);
    settingsAwsRes.addResource("bedrock-usage").addMethod("GET", lambdaIntegration, withAuth);
    // Settings > AI models (models.js): each task's model, shadow runs, replay tests.
    const llmRes = settingsRes.addResource("llm");
    llmRes.addMethod("GET", lambdaIntegration, withAuth);
    llmRes.addMethod("PUT", lambdaIntegration, withAuth);
    llmRes.addResource("runs").addMethod("GET", lambdaIntegration, withAuth);
    llmRes.addResource("prompt").addMethod("POST", lambdaIntegration, withAuth);
    const llmTestRes = llmRes.addResource("test");
    llmTestRes.addMethod("POST", lambdaIntegration, withAuth);
    llmTestRes.addResource("{id}").addMethod("GET", lambdaIntegration, withAuth);

    // Public, unauthenticated calendar feed — resolved via a random token, not Cognito
    const calendarRes = api.root.addResource("calendar");
    calendarRes.addResource("{token}").addMethod("GET", lambdaIntegration);


    // ── Pending Events Table ──────────────────────────────────────────────────
    const pendingTable = new dynamodb.Table(this, "PendingEventsTable", {
      partitionKey: { name: "PK", type: dynamodb.AttributeType.STRING },
      sortKey:      { name: "SK", type: dynamodb.AttributeType.STRING },
      billingMode:  dynamodb.BillingMode.PAY_PER_REQUEST,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
      timeToLiveAttribute: "ttl",
      pointInTimeRecovery: true,   // items expire in 30 days; this is their only undo
      deletionProtection: true,    // owner-authorized 2026-12-12; the 30-day item TTL is unchanged
    });

    // GSI for status-based queries
    pendingTable.addGlobalSecondaryIndex({
      indexName: "status-index",
      partitionKey: { name: "status", type: dynamodb.AttributeType.STRING },
      sortKey:      { name: "extracted_at", type: dynamodb.AttributeType.STRING },
    });

    // apiLambda needs pending-table access for the calendar feed (owner's pending
    // items as synthetic entries) and the daily escalation failsafe.
    pendingTable.grantReadWriteData(apiLambda);
    apiLambda.addEnvironment("PENDING_TABLE_NAME", pendingTable.tableName);

    // ── Heat zones (optional) — ESP32 thermostats on AWS IoT Core ─────────────
    // Each zone's device publishes ESPHome's MQTT topics under
    // lifedeck/heat/<thing>/...; a rule sends them to heatLambda, which keeps
    // the latest state and a reading a minute (35 days, TTL) in its own table
    // and raises freeze/offline alerts. The API reads that table and sends
    // setpoints as retained commands. Device certificates are made outside
    // CloudFormation (the private key must never leave the Mac and the
    // device): devices/heat/provision.sh.
    const heatZones = props.heat?.zones || [];
    const doors = props.heat?.doors || [];
    const home = props.heat?.home || null;
    const yolink = props.heat?.yolink || [];
    if (heatZones.length || doors.length || home) {
      const heatTable = new dynamodb.Table(this, "HeatTable", {
        tableName:    `${prefix}-heat`,
        partitionKey: { name: "device", type: dynamodb.AttributeType.STRING },
        sortKey:      { name: "ts", type: dynamodb.AttributeType.STRING },
        billingMode:  dynamodb.BillingMode.PAY_PER_REQUEST,
        timeToLiveAttribute: "ttl",
        removalPolicy: cdk.RemovalPolicy.RETAIN,
      });
      const heatLambda = new lambda.Function(this, "TripdeckHeatLambda", {
        functionName: `${prefix}-heat`,
        runtime:      lambda.Runtime.NODEJS_24_X,
        handler:      "heat.handler",
        code:         lambdaCode(),
        timeout:      cdk.Duration.seconds(15),
        memorySize:   256,   // the YoLink poll and ride-along reach ~120 MB
        environment: {
          HEAT_TABLE_NAME:    heatTable.tableName,
          HEAT_ZONES:         JSON.stringify(heatZones),
          HEAT_YOLINK:        JSON.stringify(yolink),
          HOME_DOORS:         JSON.stringify(doors),
          PENDING_TABLE_NAME: pendingTable.tableName,
          ALERT_TOPIC_ARN:    alertTopic.topicArn,
        },
      });
      heatTable.grantReadWriteData(heatLambda);
      pendingTable.grantWriteData(heatLambda);
      alertTopic.grantPublish(heatLambda);

      heatTable.grantReadWriteData(apiLambda);
      apiLambda.addEnvironment("HEAT_TABLE_NAME", heatTable.tableName);
      apiLambda.addEnvironment("HEAT_ZONES", JSON.stringify(heatZones));
      apiLambda.addEnvironment("HEAT_YOLINK", JSON.stringify(yolink));
      if (props.heat?.outdoor) apiLambda.addEnvironment("HEAT_OUTDOOR", JSON.stringify(props.heat.outdoor));   // outside temp on /home/heat (Open-Meteo)
      const iotArn = (r: string) => `arn:aws:iot:${this.region}:${this.account}:${r}`;
      apiLambda.addToRolePolicy(new iam.PolicyStatement({ actions: ["iot:DescribeEndpoint"], resources: ["*"] }));
      apiLambda.addToRolePolicy(new iam.PolicyStatement({ actions: ["iot:Publish", "iot:RetainPublish"], resources: [iotArn("topic/lifedeck/heat/*")] }));
      // A ride-along zone's setpoint is sent by heatLambda (ridealong.js).
      if (heatZones.some(z => z.rideAlong)) {
        heatLambda.addToRolePolicy(new iam.PolicyStatement({ actions: ["iot:DescribeEndpoint"], resources: ["*"] }));
        heatLambda.addToRolePolicy(new iam.PolicyStatement({ actions: ["iot:Publish", "iot:RetainPublish"], resources: [iotArn("topic/lifedeck/heat/*")] }));
      }

      // A device may connect only as its own thing, and only touch its own topics.
      const thing = "${iot:Connection.Thing.ThingName}";
      const heatPolicy = new iot.CfnPolicy(this, "HeatDevicePolicy", {
        policyName: `${prefix}-heat-device`,
        policyDocument: {
          Version: "2012-10-17",
          Statement: [
            { Effect: "Allow", Action: "iot:Connect", Resource: iotArn(`client/${thing}`), Condition: { Bool: { "iot:Connection.Thing.IsAttached": "true" } } },
            { Effect: "Allow", Action: ["iot:Publish", "iot:RetainPublish", "iot:Receive"], Resource: iotArn(`topic/lifedeck/heat/${thing}/*`) },
            { Effect: "Allow", Action: "iot:Subscribe", Resource: iotArn(`topicfilter/lifedeck/heat/${thing}/*`) },
          ],
        },
      });
      heatZones.filter(z => !z.sensorsOnly).forEach(z => new iot.CfnThing(this, `HeatThing-${z.id}`, { thingName: z.id }));

      const heatRule = new iot.CfnTopicRule(this, "HeatRule", {
        ruleName: `${prefix.replace(/[^A-Za-z0-9_]/g, "_")}_heat`,
        topicRulePayload: {
          awsIotSqlVersion: "2016-03-23",
          sql: "SELECT topic() AS topic, encode(*, 'base64') AS payload FROM 'lifedeck/heat/#' WHERE NOT endswith(topic(), '/command')",
          actions: [{ lambda: { functionArn: heatLambda.functionArn } }],
          ruleDisabled: false,
        },
      });
      heatLambda.addPermission("HeatRuleInvoke", { principal: new iam.ServicePrincipal("iot.amazonaws.com"), sourceArn: heatRule.attrArn });

      // YoLink sensors: read from YoLink's cloud every 5 minutes (yolink.js),
      // with the app's User Access Credentials from SSM.
      if (yolink.length) {
        heatLambda.addToRolePolicy(new iam.PolicyStatement({ actions: ["ssm:GetParameters"],
          resources: [arn("ssm", "parameter/tripdeck/yolink-uaid"), arn("ssm", "parameter/tripdeck/yolink-secret")] }));
        new events.Rule(this, "YoLinkPoll", {
          schedule: events.Schedule.rate(cdk.Duration.minutes(5)),
          targets: [new targets.LambdaFunction(heatLambda, { event: events.RuleTargetInput.fromObject({ check: "yolink" }) })],
        });
      }

      const homeRes = api.root.addResource("home");
      const heatRes = homeRes.addResource("heat");
      heatRes.addMethod("GET", lambdaIntegration, withAuth);
      heatRes.addMethod("POST", lambdaIntegration, withAuth);

      // Home status: the always-on Mac pushes router and UPS events to
      // lifedeck/home/<source>/event (one rule into heatLambda, which also
      // checks for silent heartbeats every 5 minutes), keeps its daily router
      // logs in a bucket, and the API reads it all for GET /home/status.
      if (home && bw) {
        const homeEnv = JSON.stringify(home);
        const beatsArn = arn("dynamodb", `table/${bw.heartbeatTable}`);
        heatLambda.addEnvironment("HOME_STATUS", homeEnv);
        heatLambda.addEnvironment("MINI_HEARTBEAT_TABLE", bw.heartbeatTable);
        heatLambda.addToRolePolicy(new iam.PolicyStatement({ actions: ["dynamodb:GetItem", "dynamodb:BatchGetItem"], resources: [beatsArn] }));
        apiLambda.addEnvironment("HOME_STATUS", homeEnv);
        apiLambda.addToRolePolicy(new iam.PolicyStatement({ actions: ["dynamodb:BatchGetItem"], resources: [beatsArn] }));
        const homeRule = new iot.CfnTopicRule(this, "HomeRule", {
          ruleName: `${prefix.replace(/[^A-Za-z0-9_]/g, "_")}_home`,
          topicRulePayload: {
            awsIotSqlVersion: "2016-03-23",
            sql: "SELECT topic() AS topic, encode(*, 'base64') AS payload FROM 'lifedeck/home/+/event'",
            actions: [{ lambda: { functionArn: heatLambda.functionArn } }],
            ruleDisabled: false,
          },
        });
        heatLambda.addPermission("HomeRuleInvoke", { principal: new iam.ServicePrincipal("iot.amazonaws.com"), sourceArn: homeRule.attrArn });
        // A year of router logs is ~70 MB; cheaper storage after a month.
        const homeLogs = new s3.Bucket(this, "HomeLogsBucket", {
          blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL, enforceSSL: true, encryption: s3.BucketEncryption.S3_MANAGED,
          removalPolicy: cdk.RemovalPolicy.RETAIN,
          lifecycleRules: [{ transitions: [{ storageClass: s3.StorageClass.GLACIER_INSTANT_RETRIEVAL, transitionAfter: cdk.Duration.days(30) }] }],
        });
        homeRes.addResource("status").addMethod("GET", lambdaIntegration, withAuth);
        new cdk.CfnOutput(this, "HomeLogsBucketName", { value: homeLogs.bucketName, description: "→ the always-on Mac's router_syslog.py (daily upload)" });
      }

      // Doors: heartbeats and relay events from the configured doors only
      // (other door controllers on access/... belong to other apps), an
      // offline check every 5 minutes, and the API may send OPEN -- never
      // retained -- to exactly these doors.
      if (doors.length) {
        apiLambda.addEnvironment("HOME_DOORS", JSON.stringify(doors));
        apiLambda.addToRolePolicy(new iam.PolicyStatement({ actions: ["iot:Publish"], resources: doors.map(d => iotArn(`topic/access/${d.id}/command`)) }));
        const doorRule = new iot.CfnTopicRule(this, "DoorRule", {
          ruleName: `${prefix.replace(/[^A-Za-z0-9_]/g, "_")}_doors`,
          topicRulePayload: {
            awsIotSqlVersion: "2016-03-23",
            sql: `SELECT topic() AS topic, encode(*, 'base64') AS payload FROM 'access/+/+' WHERE (topic(3) = 'heartbeat' OR topic(3) = 'event') AND (${doors.map(d => `topic(2) = '${d.id}'`).join(" OR ")})`,
            actions: [{ lambda: { functionArn: heatLambda.functionArn } }],
            ruleDisabled: false,
          },
        });
        heatLambda.addPermission("DoorRuleInvoke", { principal: new iam.ServicePrincipal("iot.amazonaws.com"), sourceArn: doorRule.attrArn });
        new events.Rule(this, "DoorOfflineCheck", {
          schedule: events.Schedule.rate(cdk.Duration.minutes(5)),
          targets: [new targets.LambdaFunction(heatLambda, { event: events.RuleTargetInput.fromObject({ check: "doors" }) })],
        });
        // New doors provisioned here connect as their own thing and touch only their own topics.
        const doorPolicy = new iot.CfnPolicy(this, "DoorDevicePolicy", {
          policyName: `${prefix}-door-device`,
          policyDocument: {
            Version: "2012-10-17",
            Statement: [
              { Effect: "Allow", Action: "iot:Connect", Resource: iotArn(`client/${thing}`), Condition: { Bool: { "iot:Connection.Thing.IsAttached": "true" } } },
              { Effect: "Allow", Action: ["iot:Publish", "iot:Receive"], Resource: iotArn(`topic/access/${thing}/*`) },
              { Effect: "Allow", Action: "iot:Subscribe", Resource: iotArn(`topicfilter/access/${thing}/*`) },
            ],
          },
        });
        doors.filter(d => !d.existingThing).forEach(d => new iot.CfnThing(this, `DoorThing-${d.id}`, { thingName: d.id }));
        const doorsRes = homeRes.addResource("doors");
        doorsRes.addMethod("GET", lambdaIntegration, withAuth);
        doorsRes.addMethod("POST", lambdaIntegration, withAuth);
        new cdk.CfnOutput(this, "DoorDevicePolicyName", { value: doorPolicy.policyName!, description: "→ devices/doors/README.md" });
      }

      new cdk.CfnOutput(this, "HeatDevicePolicyName", { value: heatPolicy.policyName!, description: "→ devices/heat/provision.sh" });
    }

    // ── Ingest Lambda — receives events from local agent ──────────────────────
    const ingestLambda = new lambda.Function(this, "TripdeckIngestLambda", {
      runtime:      lambda.Runtime.NODEJS_24_X,
      handler:      "ingest.handler",
      code:         lambdaCode(),
      timeout:      cdk.Duration.seconds(15),
      memorySize:   128,
      environment: {
        PENDING_TABLE_NAME: pendingTable.tableName,
        OWNER_USER_SUB:     ownerSub,
        IMAGES_BUCKET:      imagesBucket.bucketName,
      },
    });
    pendingTable.grantWriteData(ingestLambda);
    pendingTable.grantReadData(ingestLambda); // GET /ingest/resolved -- see ingest.js's handleResolved
    // GET /ingest/llm-config + POST /ingest/llm-run (models.js): the agent's
    // models and its shadow comparisons, kept in the main table.
    ingestLambda.addEnvironment("TABLE_NAME", table.tableName);
    table.grantReadWriteData(ingestLambda);
    imagesBucket.grantWrite(ingestLambda);

    // API key for machine-to-machine ingest (agent → API Gateway)
    const ingestApiKey = new apigateway.ApiKey(this, "TripdeckIngestApiKey", {
      apiKeyName: `${prefix}-agent-key`,
      description: "API key for local AI agent to post events",
    });

    const ingestUsagePlan = new apigateway.UsagePlan(this, "TripdeckApiIngestUsagePlan", {
      name: `${prefix}-agent-usage-plan`,
      throttle: { rateLimit: 10, burstLimit: 20 },
      apiStages: [{ api, stage: api.deploymentStage }],
    });
    ingestUsagePlan.addApiKey(ingestApiKey);

    // /ingest route — API key auth, no Cognito
    const ingestRes = api.root.addResource("ingest");
    ingestRes.addMethod("POST",
      new apigateway.LambdaIntegration(ingestLambda, { allowTestInvoke: false, scopePermissionToMethod: false }),
      { apiKeyRequired: true }
    );
    // GET /ingest/resolved — personal-ai-agent polls this (same API key)
    // to find out which of its submitted items were approved/rejected,
    // so pending_resolver.py can move an approved item's source email to
    // Trash. See ingest.js's handleResolved.
    ingestRes.addResource("resolved").addMethod("GET",
      new apigateway.LambdaIntegration(ingestLambda, { allowTestInvoke: false, scopePermissionToMethod: false }),
      { apiKeyRequired: true }
    );
    ingestRes.addResource("llm-config").addMethod("GET",
      new apigateway.LambdaIntegration(ingestLambda, { allowTestInvoke: false, scopePermissionToMethod: false }),
      { apiKeyRequired: true }
    );
    ingestRes.addResource("llm-run").addMethod("POST",
      new apigateway.LambdaIntegration(ingestLambda, { allowTestInvoke: false, scopePermissionToMethod: false }),
      { apiKeyRequired: true }
    );

    // ── Pending Lambda — approve/reject events from inbox ─────────────────────
    // The commit this deploy comes from, and whether cdk/lambda differed from it.
    const sourceCommit = (() => {
      const git = (args: string) => execSync(`git ${args}`, { cwd: path.join(__dirname, "../.."), stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
      try { return { commit: git("rev-parse --short=12 HEAD"), dirty: git("status --porcelain -- cdk/lambda") ? "1" : "0" }; }
      catch { return { commit: "unknown", dirty: "1" }; }
    })();
    const pendingLambda = new lambda.Function(this, "TripdeckPendingLambda", {
      runtime:      lambda.Runtime.NODEJS_24_X,
      handler:      "pending.handler",
      code:         lambdaCode(),
      // API calls are still cut at API Gateway's 29s; the longer limit is for
      // the inbox auto run (several approvals, each a Bedrock call).
      timeout:      cdk.Duration.seconds(300),
      memorySize:   256,
      environment: {
        PENDING_TABLE_NAME: pendingTable.tableName,
        TABLE_NAME:         table.tableName,
        OWNER_SUB:          ownerSub,
        IMAGES_BUCKET:      imagesBucket.bucketName,
        // Named in evaluation run manifests (buildinfo.js) beside the build id.
        SOURCE_COMMIT:      sourceCommit.commit,
        SOURCE_DIRTY:       sourceCommit.dirty,
      },
    });

    pendingTable.grantReadWriteData(pendingLambda);
    table.grantReadWriteData(pendingLambda);
    imagesBucket.grantRead(pendingLambda);
    // Card purchase alerts are appended to the card ledger (approve-to-ledger).
    imagesBucket.grantPut(pendingLambda, "ledger/*");
    // Evaluation cases keep their own copy of an Inbox item's attachments
    // (evalset.js): written once per case, and every version deleted when
    // the owner erases the case.
    imagesBucket.grantPut(pendingLambda, "eval/*");
    imagesBucket.grantDelete(pendingLambda, "eval/*");

    // ── Intel table — the decision journal (persistent intelligence) ─────────
    // Every Inbox decision, the command that made it, and the capture
    // settings: DECISION#, CMD#, INTELCONFIG, GAP# under USER#<owner>, plus
    // the derived evidence index (EVID#, EVIDGEN), shadow-mode
    // comparisons (SHADOW#), rules and suggestions (RULE#, RULEV#, RULEKEY#,
    // RULEMINE) and evaluation datasets and runs (EVALCASE#, EVALSET#,
    // EVALRUN#, EVALOUT#, EVALERASED#). Its own
    // table so only the pending Lambda can write decisions (the ingest Lambda,
    // which can write the main table, gets nothing here), and so it outlives
    // an app rollback: retained, deletion-protected, point-in-time recovery.
    // Only CMD# records expire (expiresAt, 30 days).
    const intelTable = new dynamodb.Table(this, "IntelTable", {
      tableName:    `${prefix}-intel`,
      partitionKey: { name: "PK", type: dynamodb.AttributeType.STRING },
      sortKey:      { name: "SK", type: dynamodb.AttributeType.STRING },
      billingMode:  dynamodb.BillingMode.PAY_PER_REQUEST,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
      deletionProtection: true,
      pointInTimeRecovery: true,
      encryption: dynamodb.TableEncryption.AWS_MANAGED,
      timeToLiveAttribute: "expiresAt",
    });
    intelTable.grantReadWriteData(pendingLambda);
    pendingLambda.addEnvironment("INTEL_TABLE_NAME", intelTable.tableName);
    intelTable.grantReadData(apiLambda);
    apiLambda.addEnvironment("INTEL_TABLE_NAME", intelTable.tableName);

    // The temporal knowledge graph (Phase 3, cdk/lambda/graph.js): entities,
    // relationships, aliases and observations as immutable versions under
    // HH#<household>. Indexes cover every version (not only the current one),
    // so historical traversal finds closed and changed relationships. Only
    // the pending Lambda reads or writes it, by direct invoke; nothing serves
    // it to an agent yet. Retained, deletion-protected, point-in-time
    // recovery, in the weekly checkpoint exports; no TTL, ever.
    const graphTable = new dynamodb.Table(this, "GraphTable", {
      tableName:    `${prefix}-graph`,
      partitionKey: { name: "PK", type: dynamodb.AttributeType.STRING },
      sortKey:      { name: "SK", type: dynamodb.AttributeType.STRING },
      billingMode:  dynamodb.BillingMode.PAY_PER_REQUEST,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
      deletionProtection: true,
      pointInTimeRecovery: true,
      encryption: dynamodb.TableEncryption.AWS_MANAGED,
    });
    for (const [name, pk, sk] of [["GSI1", "g1pk", "g1sk"], ["GSI2", "g2pk", "g2sk"], ["GSI3", "g3pk", "g3sk"]])
      graphTable.addGlobalSecondaryIndex({ indexName: name, partitionKey: { name: pk, type: dynamodb.AttributeType.STRING },
        sortKey: { name: sk, type: dynamodb.AttributeType.STRING }, projectionType: dynamodb.ProjectionType.ALL });
    // Phase 3's own costs, for the budget below (a cost allocation tag).
    cdk.Tags.of(graphTable).add("lifedeck-phase", "3");
    graphTable.grantReadWriteData(pendingLambda);
    pendingLambda.addEnvironment("GRAPH_TABLE_NAME", graphTable.tableName);

    // Crypto-shredding for the graph (cdk/lambda/keyring.js, erasure.js): one
    // KMS key (the KEK) wraps every per-record data key; the keys live only in
    // their own table, never in the long-term exports (point-in-time recovery
    // and a daily escrow export kept 35 days are their only copies), so an
    // erased key is gone from everywhere once that window passes.
    const graphKek = new kms.Key(this, "GraphKek", {
      alias: `${prefix}-graph-kek`, description: "LifeDeck graph: wraps the per-record data keys", enableKeyRotation: true, removalPolicy: cdk.RemovalPolicy.RETAIN,
    });
    const graphKeysTable = new dynamodb.Table(this, "GraphKeysTable", {
      tableName:    `${prefix}-graph-keys`,
      partitionKey: { name: "K", type: dynamodb.AttributeType.STRING },
      billingMode:  dynamodb.BillingMode.PAY_PER_REQUEST,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
      deletionProtection: true,
      pointInTimeRecovery: true,
      encryption: dynamodb.TableEncryption.AWS_MANAGED,
    });
    for (const r of [graphKek, graphKeysTable]) cdk.Tags.of(r).add("lifedeck-phase", "3");
    graphKek.grantEncryptDecrypt(pendingLambda);
    graphKeysTable.grantReadWriteData(pendingLambda);
    pendingLambda.addEnvironment("GRAPH_KEK_ARN", graphKek.keyArn);
    pendingLambda.addEnvironment("GRAPH_KEYS_TABLE", graphKeysTable.tableName);
    if (props.graphRecoveryPublicKey) pendingLambda.addEnvironment("GRAPH_RECOVERY_PUBLIC_KEY", props.graphRecoveryPublicKey);
    // Personal Items' dry run reads LifeDeck's monitoring configuration: names
    // and ids only. A hardware address never goes in (doors carry hasMac).
    const h: any = props.heat || {};
    // Owner-specific finance rules, private to this deployment.
    if (props.finance?.subscriptionCharges?.length) {
      const financeRules = JSON.stringify({ subscriptionCharges: props.finance.subscriptionCharges });
      pendingLambda.addEnvironment("FINANCE_RULES", financeRules);
      ingestLambda.addEnvironment("FINANCE_RULES", financeRules);
    }
    pendingLambda.addEnvironment("ITEM_SOURCES", JSON.stringify({
      home: h.home || null,
      zones: (h.zones || []).map((z: any) => ({ id: z.id, label: z.label, boiler: z.boiler || null })),
      yolink: (h.yolink || []).map((y: any) => ({ id: y.id, label: y.label, kind: y.kind, zone: y.zone || null })),
      doors: (h.doors || []).map((d: any) => ({ id: d.id, label: d.label, existingThing: d.existingThing || null, hasMac: !!d.mac })),
      services: Object.keys(props.systems || {}),
      merged: props.items?.merged || [],
    }));
    // The graph restore drill reads restore-drill-* tables (never live ones; pending.js graphRestoreDrill).
    pendingLambda.addToRolePolicy(new iam.PolicyStatement({
      actions: ["dynamodb:Query", "dynamodb:GetItem", "dynamodb:DescribeTable"],
      resources: [`arn:aws:dynamodb:${this.region}:${this.account}:table/restore-drill-*`],
    }));
    // Reminders before a temporary recovery gate exception expires (pending.js gateExceptionCheck).
    pendingLambda.addEnvironment("ALERT_TOPIC_ARN", alertTopic.topicArn);
    alertTopic.grantPublish(pendingLambda);
    if (props.graphDrillRecoveryPublicKey) pendingLambda.addEnvironment("GRAPH_DRILL_RECOVERY_PUBLIC_KEY", props.graphDrillRecoveryPublicKey);
    if (isProd) {
      // An alert when Phase 3's tagged resources cost more than $15 a month
      // (actual over 80%, or forecast over 100%). Bedrock calls aren't
      // tagged: model costs are tracked in Systems -> AI models, not here.
      new budgets.CfnBudget(this, "Phase3Budget", {
        budget: { budgetName: "lifedeck-phase-3", budgetType: "COST", timeUnit: "MONTHLY", budgetLimit: { amount: 15, unit: "USD" },
          costFilters: { TagKeyValue: ["user:lifedeck-phase$3"] } },
        notificationsWithSubscribers: [
          { notification: { notificationType: "ACTUAL", comparisonOperator: "GREATER_THAN", threshold: 80, thresholdType: "PERCENTAGE" }, subscribers: [{ subscriptionType: "EMAIL", address: ownerEmail }] },
          { notification: { notificationType: "FORECASTED", comparisonOperator: "GREATER_THAN", threshold: 100, thresholdType: "PERCENTAGE" }, subscribers: [{ subscriptionType: "EMAIL", address: ownerEmail }] },
        ],
      });
    }

    // ── Long-term backups (backup.js) ─────────────────────────────────────────
    // Weekly native exports of the main table, the Inbox and the decision
    // journal, checked daily against their manifests; past point-in-time
    // recovery's 35 days, kept indefinitely. Versioned, and no one but the
    // account root can delete an object or suspend versioning (the
    // CloudFormation role may still manage the bucket); the Lambda can only
    // add. Erasure from backups is therefore a root (break-glass) action.
    const backupBucket = new s3.Bucket(this, "BackupBucket", {
      bucketName:        `${prefix}-backups-${this.account}`,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption:        s3.BucketEncryption.S3_MANAGED,
      enforceSSL:        true,
      versioned:         true,
      removalPolicy:     cdk.RemovalPolicy.RETAIN,
      lifecycleRules: [{
        transitions:                  [{ storageClass: s3.StorageClass.GLACIER_INSTANT_RETRIEVAL, transitionAfter: cdk.Duration.days(30) }],
        noncurrentVersionTransitions: [{ storageClass: s3.StorageClass.GLACIER_INSTANT_RETRIEVAL, transitionAfter: cdk.Duration.days(30) }],
        abortIncompleteMultipartUploadAfter: cdk.Duration.days(7),
      }],
    });
    const rootArn = `arn:aws:iam::${this.account}:root`;
    backupBucket.addToResourcePolicy(new iam.PolicyStatement({
      effect: iam.Effect.DENY, principals: [new iam.AnyPrincipal()],
      actions: ["s3:DeleteObject", "s3:DeleteObjectVersion"], resources: [backupBucket.arnForObjects("*")],
      conditions: { ArnNotEquals: { "aws:PrincipalArn": rootArn } },
    }));
    backupBucket.addToResourcePolicy(new iam.PolicyStatement({
      effect: iam.Effect.DENY, principals: [new iam.AnyPrincipal()],
      actions: ["s3:PutBucketVersioning"], resources: [backupBucket.bucketArn],
      conditions: { ArnNotLike: { "aws:PrincipalArn": [rootArn, `arn:aws:iam::${this.account}:role/cdk-*-cfn-exec-role-*`] } },
    }));
    // ── Mail-agent extraction archive (tools/archive-backup) ──────────────────
    // The personal-ai-agent's log of every email it extracted, backed up
    // daily from the Mac: historical evidence for owner-approved corrections,
    // never imported, indexed or given to a model. Its own KMS key; versioned;
    // no expiry of any kind; nothing (but the account root) can delete an
    // object or the bucket, or change versioning or lifecycle.
    const archiveKey = new kms.Key(this, "ArchiveKey", {
      alias:             `alias/${prefix}-archive`,
      description:       "LifeDeck mail-agent extraction archive",
      enableKeyRotation: true,
      removalPolicy:     cdk.RemovalPolicy.RETAIN,
      pendingWindow:     cdk.Duration.days(30),
    });
    const archiveBucket = new s3.Bucket(this, "ArchiveBucket", {
      bucketName:        `${prefix}-archive-${this.account}`,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption:        s3.BucketEncryption.KMS,
      encryptionKey:     archiveKey,
      bucketKeyEnabled:  true,
      enforceSSL:        true,
      versioned:         true,
      removalPolicy:     cdk.RemovalPolicy.RETAIN,
    });
    archiveBucket.addToResourcePolicy(new iam.PolicyStatement({
      effect: iam.Effect.DENY, principals: [new iam.AnyPrincipal()],
      actions: ["s3:DeleteObject", "s3:DeleteObjectVersion"], resources: [archiveBucket.arnForObjects("*")],
      conditions: { ArnNotEquals: { "aws:PrincipalArn": rootArn } },
    }));
    archiveBucket.addToResourcePolicy(new iam.PolicyStatement({
      effect: iam.Effect.DENY, principals: [new iam.AnyPrincipal()],
      actions: ["s3:DeleteBucket", "s3:PutBucketVersioning", "s3:PutLifecycleConfiguration"], resources: [archiveBucket.bucketArn],
      conditions: { ArnNotLike: { "aws:PrincipalArn": [rootArn, `arn:aws:iam::${this.account}:role/cdk-*-cfn-exec-role-*`] } },
    }));
    // The Mac uploads, reads back to verify and restore; it can never delete.
    const archiveUploader = new iam.User(this, "ArchiveUploader", { userName: `${prefix}-archive-uploader` });
    archiveUploader.addToPolicy(new iam.PolicyStatement({
      actions: ["s3:PutObject", "s3:AbortMultipartUpload"], resources: [archiveBucket.arnForObjects("archive/*"), archiveBucket.arnForObjects("status/*")],
    }));
    archiveUploader.addToPolicy(new iam.PolicyStatement({
      actions: ["s3:GetObject", "s3:GetObjectVersion", "s3:GetObjectAttributes", "s3:GetObjectVersionAttributes"], resources: [archiveBucket.arnForObjects("*")],
    }));
    archiveUploader.addToPolicy(new iam.PolicyStatement({ actions: ["s3:ListBucket", "s3:ListBucketVersions"], resources: [archiveBucket.bucketArn] }));
    archiveUploader.addToPolicy(new iam.PolicyStatement({ actions: ["kms:GenerateDataKey", "kms:Decrypt"], resources: [archiveKey.keyArn] }));
    archiveUploader.addToPolicy(new iam.PolicyStatement({ effect: iam.Effect.DENY, actions: ["s3:DeleteObject", "s3:DeleteObjectVersion", "s3:DeleteBucket"], resources: [archiveBucket.bucketArn, archiveBucket.arnForObjects("*")] }));
    new cdk.CfnOutput(this, "ArchiveBucketName", { value: archiveBucket.bucketName });
    new cdk.CfnOutput(this, "ArchiveUploaderName", { value: archiveUploader.userName });

    const backedUp = [table, pendingTable, intelTable, graphTable];
    // The key escrow: daily exports of the graph's key table (wrapped keys
    // only), for recovery with the owner's offline key. Kept 35 days and no
    // longer (owner decision, 2026-12-12): the one place where expiry is the
    // purpose, so an erased key stops existing anywhere.
    const keyEscrowBucket = new s3.Bucket(this, "KeyEscrowBucket", {
      bucketName:        `${prefix}-key-escrow-${this.account}`,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption:        s3.BucketEncryption.S3_MANAGED,
      enforceSSL:        true,
      versioned:         true,
      removalPolicy:     cdk.RemovalPolicy.RETAIN,
      lifecycleRules: [{ expiration: cdk.Duration.days(35), noncurrentVersionExpiration: cdk.Duration.days(1),
        abortIncompleteMultipartUploadAfter: cdk.Duration.days(1) }, { expiredObjectDeleteMarker: true }],
    });
    keyEscrowBucket.addToResourcePolicy(new iam.PolicyStatement({
      effect: iam.Effect.DENY, principals: [new iam.AnyPrincipal()],
      actions: ["s3:DeleteObject", "s3:DeleteObjectVersion", "s3:PutLifecycleConfiguration", "s3:PutBucketVersioning"], resources: [keyEscrowBucket.bucketArn, keyEscrowBucket.arnForObjects("*")],
      conditions: { ArnNotLike: { "aws:PrincipalArn": [`arn:aws:iam::${this.account}:root`, `arn:aws:iam::${this.account}:role/cdk-*-cfn-exec-role-*`] } },
    }));
    cdk.Tags.of(keyEscrowBucket).add("lifedeck-phase", "3");
    const backupLambda = new lambda.Function(this, "TripdeckBackupLambda", {
      runtime:    lambda.Runtime.NODEJS_24_X,
      handler:    "backup.handler",
      code:       lambdaCode(),
      timeout:    cdk.Duration.seconds(300),
      memorySize: 512,
      environment: {
        BACKUP_BUCKET:     backupBucket.bucketName,
        BACKUP_TABLE_ARNS: backedUp.map(t => t.tableArn).join(","),
        KEY_TABLE_ARN:     graphKeysTable.tableArn,
        KEY_ESCROW_BUCKET: keyEscrowBucket.bucketName,
        ARCHIVE_BUCKET:    archiveBucket.bucketName,
      },
    });
    backupLambda.addToRolePolicy(new iam.PolicyStatement({
      actions: ["dynamodb:ExportTableToPointInTime"], resources: backedUp.map(t => t.tableArn),
    }));
    backupLambda.addToRolePolicy(new iam.PolicyStatement({
      actions: ["dynamodb:DescribeExport"], resources: backedUp.map(t => `${t.tableArn}/export/*`),
    }));
    backupLambda.addToRolePolicy(new iam.PolicyStatement({ actions: ["dynamodb:ListExports"], resources: ["*"] }));
    backupLambda.addToRolePolicy(new iam.PolicyStatement({ actions: ["dynamodb:ExportTableToPointInTime"], resources: [graphKeysTable.tableArn] }));
    backupLambda.addToRolePolicy(new iam.PolicyStatement({ actions: ["s3:PutObject", "s3:AbortMultipartUpload", "s3:PutObjectAcl"], resources: [keyEscrowBucket.arnForObjects("escrow/*")] }));
    // The daily erasure check lists the escrow's versions (ids and dates only).
    pendingLambda.addToRolePolicy(new iam.PolicyStatement({ actions: ["s3:ListBucketVersions"], resources: [keyEscrowBucket.bucketArn] }));
    pendingLambda.addEnvironment("KEY_ESCROW_BUCKET", keyEscrowBucket.bucketName);
    // The export writes as this role: put (multipart) objects, never delete.
    backupLambda.addToRolePolicy(new iam.PolicyStatement({
      actions: ["s3:PutObject", "s3:AbortMultipartUpload", "s3:PutObjectAcl"], resources: [backupBucket.arnForObjects("*")],
    }));
    backupBucket.grantRead(backupLambda);
    // An erasure's ledger (ids only) is copied here when it happens, so a
    // restore from an older backup can be erased again (graph.js).
    pendingLambda.addToRolePolicy(new iam.PolicyStatement({ actions: ["s3:PutObject"], resources: [backupBucket.arnForObjects("erasures/*")] }));
    pendingLambda.addToRolePolicy(new iam.PolicyStatement({ actions: ["s3:GetObject"], resources: [backupBucket.arnForObjects("erasures/*")] }));
    pendingLambda.addToRolePolicy(new iam.PolicyStatement({ actions: ["s3:ListBucket"], resources: [backupBucket.bucketArn], conditions: { StringLike: { "s3:prefix": ["erasures/*"] } } }));
    pendingLambda.addEnvironment("BACKUP_BUCKET", backupBucket.bucketName);
    // The daily check reads the archive's status files (not the archive itself).
    backupLambda.addToRolePolicy(new iam.PolicyStatement({ actions: ["s3:GetObject"], resources: [archiveBucket.arnForObjects("status/*")] }));
    backupLambda.addToRolePolicy(new iam.PolicyStatement({ actions: ["s3:ListBucket"], resources: [archiveBucket.bucketArn], conditions: { StringLike: { "s3:prefix": ["status/*"] } } }));
    archiveKey.grantDecrypt(backupLambda);
    // Systems → Backups shows the daily check's summary (latest.json only).
    apiLambda.addToRolePolicy(new iam.PolicyStatement({ actions: ["s3:GetObject"], resources: [backupBucket.arnForObjects("latest.json")] }));
    apiLambda.addEnvironment("BACKUP_BUCKET", backupBucket.bucketName);
    new events.Rule(this, "BackupWeekly", {
      description: "LifeDeck long-term backups: export the tables",
      schedule: events.Schedule.cron({ weekDay: "SUN", hour: "6", minute: "0" }),
      targets: [new targets.LambdaFunction(backupLambda, { event: events.RuleTargetInput.fromObject({ action: "start" }) })],
    });
    new events.Rule(this, "KeyEscrowDaily", {
      description: "LifeDeck graph: daily key escrow export (kept 35 days)",
      schedule: events.Schedule.cron({ hour: "5", minute: "30" }),
      targets: [new targets.LambdaFunction(backupLambda, { event: events.RuleTargetInput.fromObject({ action: "escrow" }) })],
    });
    new events.Rule(this, "ErasureCompletionDaily", {
      description: "LifeDeck graph: record erasures whose key copies can no longer exist",
      schedule: events.Schedule.cron({ hour: "6", minute: "45" }),
      targets: [new targets.LambdaFunction(pendingLambda, { event: events.RuleTargetInput.fromObject({ erasureComplete: true }) })],
    });
    new events.Rule(this, "BackupDailyCheck", {
      description: "LifeDeck long-term backups: verify finished exports",
      schedule: events.Schedule.cron({ hour: "7", minute: "0" }),
      targets: [new targets.LambdaFunction(backupLambda, { event: events.RuleTargetInput.fromObject({ action: "verify" }) })],
    });
    new cloudwatch.Alarm(this, "BackupCheckAlarm", {
      alarmName: `${prefix}-backup-check`,
      alarmDescription: "A backup export failed its check, no table has a verified backup in 8 days, or the mail-agent archive backup failed or is stale",
      metric: backupLambda.metricErrors({ period: cdk.Duration.days(1), statistic: "Sum" }),
      threshold: 1,
      evaluationPeriods: 1,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    }).addAlarmAction(new cw_actions.SnsAction(alertTopic));

    // Inbox auto actions (pending.js autoRun): every 5 minutes, right after
    // each ingest, and when a kind is switched on (the Lambda invokes itself
    // -- by name pattern, since its own ARN in its own role is circular).
    const inboxAutoRule = new events.Rule(this, "InboxAutoRun", {
      description: "Inbox auto actions for LifeDeck",
      schedule: events.Schedule.rate(cdk.Duration.minutes(5)),
    });
    inboxAutoRule.addTarget(new targets.LambdaFunction(pendingLambda, {
      event: events.RuleTargetInput.fromObject({ "detail-type": "LifeDeck Inbox Auto Run" }),
    }));
    pendingLambda.grantInvoke(ingestLambda);
    // Settings > AI models replay tests run in the pending Lambda (models.js).
    pendingLambda.grantInvoke(apiLambda);
    apiLambda.addEnvironment("PENDING_FUNCTION_NAME", pendingLambda.functionName);
    ingestLambda.addEnvironment("PENDING_FUNCTION_NAME", pendingLambda.functionName);
    pendingLambda.addToRolePolicy(new iam.PolicyStatement({
      actions: ["lambda:InvokeFunction"],
      resources: [`arn:aws:lambda:${this.region}:${this.account}:function:${this.stackName}-TripdeckPendingLambda*`],
    }));

    // Bedrock for pending Lambda (field mapping on approve)
    pendingLambda.addToRolePolicy(new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: ["bedrock:InvokeModel", "bedrock:InvokeModelWithResponseStream"],
      resources: ["*"],
    }));

    const pendingIntegration = new apigateway.LambdaIntegration(pendingLambda, {
      allowTestInvoke: false,
      scopePermissionToMethod: false,
    });

    // /pending routes — Cognito auth
    const pendingRes = api.root.addResource("pending");
    pendingRes.addMethod("GET", pendingIntegration, withAuth);
    const pendingItemRes = pendingRes.addResource("{id}");
    pendingItemRes.addResource("approve").addMethod("POST", pendingIntegration, withAuth);
    pendingItemRes.addResource("reject").addMethod("POST",  pendingIntegration, withAuth);
    // Utility bills only — routes a pending item's bill into an existing/new
    // utility_account's billHistory instead of a standalone document event.
    pendingItemRes.addResource("approve-to-utility").addMethod("POST", pendingIntegration, withAuth);
    // Loyalty/mileage statements only — same routing pattern as
    // approve-to-utility above, into a loyalty_account's balanceHistory.
    // This is a REST API with explicitly-registered resources (not a
    // {proxy+} catch-all), so pending.js's own path.endsWith() dispatch
    // logic is not enough on its own -- a route with no matching API
    // Gateway resource never reaches the Lambda integration at all,
    // and API Gateway's own "no such route" 403 carries no CORS headers,
    // which is what a browser reports as a CORS failure rather than a
    // plain 403 (confirmed the hard way: this endpoint returned exactly
    // that until this resource was added).
    pendingItemRes.addResource("approve-to-loyalty").addMethod("POST", pendingIntegration, withAuth);
    // Card purchase alerts -> the card ledger the statement importer reads.
    pendingItemRes.addResource("approve-to-ledger").addMethod("POST", pendingIntegration, withAuth);
    // A card's charge alert onto the booking it paid for (its dollar cost).
    pendingItemRes.addResource("charge-to-event").addMethod("POST", pendingIntegration, withAuth);
    // Auto actions: per-kind switches, the review log, and per-item
    // reviewed/undo (pending.js, "Auto actions, review log and undo").
    const autoSettingsRes = pendingRes.addResource("auto-settings");
    autoSettingsRes.addMethod("GET", pendingIntegration, withAuth);
    autoSettingsRes.addMethod("PUT", pendingIntegration, withAuth);
    pendingRes.addResource("log").addMethod("GET", pendingIntegration, withAuth);
    pendingItemRes.addResource("reviewed").addMethod("POST", pendingIntegration, withAuth);
    pendingItemRes.addResource("undo").addMethod("POST", pendingIntegration, withAuth);
    // Evaluation datasets, validation and runs (evalset.js): /pending/eval and
    // everything under it. GET and POST only, so CORS preflight stays open.
    const evalRes = pendingRes.addResource("eval");
    evalRes.addMethod("GET", pendingIntegration, withAuth);
    const evalProxy = evalRes.addResource("{proxy+}");
    evalProxy.addMethod("GET", pendingIntegration, withAuth);
    evalProxy.addMethod("POST", pendingIntegration, withAuth);
    // Rules, suggestions and the re-authorization review (rulestore.js):
    // /pending/rules and /pending/rules/{id}/accept|modify|defer|reject|retire.
    const rulesRes = pendingRes.addResource("rules");
    rulesRes.addMethod("GET", pendingIntegration, withAuth);
    rulesRes.addMethod("POST", pendingIntegration, withAuth);
    const rulesProxy = rulesRes.addResource("{proxy+}");
    rulesProxy.addMethod("GET", pendingIntegration, withAuth);
    rulesProxy.addMethod("POST", pendingIntegration, withAuth);
    // The identity review and import (Phase 3 Stage 3.1, graphimport.js):
    // /pending/graph/review, /pending/graph/review/<group>, /pending/graph/gate,
    // /pending/graph/import -- the owner only (pending.js checks the sub).
    const graphRes = pendingRes.addResource("graph");
    const graphProxy = graphRes.addResource("{proxy+}");
    graphProxy.addMethod("GET", pendingIntegration, withAuth);
    graphProxy.addMethod("POST", pendingIntegration, withAuth);
    // /pending/records/restore -- your explicit, journaled restore of
    // records from a backup file (records.js, FUTURE_ARCHITECTURE §18.20);
    // the owner only (pending.js checks the sub).
    pendingRes.addResource("records").addResource("{proxy+}").addMethod("POST", pendingIntegration, withAuth);

    // Output the ingest API key value
    new cdk.CfnOutput(this, "IngestApiKey", {
      value: ingestApiKey.keyId,
      description: "Agent API key ID — get value with: aws apigateway get-api-key --include-values --api-key <id>",
    });
    new cdk.CfnOutput(this, "PendingTableName", {
      value: pendingTable.tableName,
      description: "Pending events table name",
    });

    // ── CloudFront ────────────────────────────────────────────────────────────
    const siteOrigin = origins.S3BucketOrigin.withOriginAccessControl(siteBucket);
    // The recovery-key page (app/public/recovery/key.html) is served with its
    // own Content Security Policy as a header: only its inline script and
    // style by hash, no network, no framing (tools/graph-recovery/csp.js).
    const { policy: recoveryCsp } = require("../../tools/graph-recovery/csp");
    const recoveryHeaders = new cloudfront.ResponseHeadersPolicy(this, "RecoveryPageHeaders", {
      comment: "LifeDeck recovery-key page: strict CSP, no referrer, no framing",
      securityHeadersBehavior: {
        contentSecurityPolicy: { contentSecurityPolicy: recoveryCsp(), override: true },
        contentTypeOptions: { override: true },
        frameOptions: { frameOption: cloudfront.HeadersFrameOption.DENY, override: true },
        referrerPolicy: { referrerPolicy: cloudfront.HeadersReferrerPolicy.NO_REFERRER, override: true },
        strictTransportSecurity: { accessControlMaxAge: cdk.Duration.days(365), includeSubdomains: true, override: true },
      },
      customHeadersBehavior: { customHeaders: [{ header: "Cache-Control", value: "no-cache", override: true }] },
    });
    const distribution = new cloudfront.Distribution(this, "TripdeckDistribution", {
      defaultBehavior: {
        origin: siteOrigin,
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
      },
      additionalBehaviors: {
        "recovery/*": {
          origin: siteOrigin,
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
          cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
          responseHeadersPolicy: recoveryHeaders,
        },
      },
      errorResponses: [
        { httpStatus: 403, responseHttpStatus: 200, responsePagePath: "/index.html" },
        { httpStatus: 404, responseHttpStatus: 200, responsePagePath: "/index.html" },
      ],
      defaultRootObject: "index.html",
    });

    // ── Monitoring & Alerts ───────────────────────────────────────────────────
    // alertTopic already created above

    // Lambda error alarm
    const errorAlarm = new cloudwatch.Alarm(this, "LambdaErrorAlarm", {
      alarmName: `${prefix}-lambda-errors`,
      alarmDescription: "Lambda errors in last 5 minutes",
      metric: apiLambda.metricErrors({
        period: cdk.Duration.minutes(5),
        statistic: "Sum",
      }),
      threshold: 5,
      evaluationPeriods: 1,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });
    errorAlarm.addAlarmAction(new cw_actions.SnsAction(alertTopic));

    // Lambda duration alarm
    const durationAlarm = new cloudwatch.Alarm(this, "LambdaDurationAlarm", {
      alarmName: `${prefix}-lambda-slow`,
      alarmDescription: "Lambda p95 duration over 25s",
      metric: apiLambda.metricDuration({
        period: cdk.Duration.minutes(5),
        statistic: "p95",
      }),
      threshold: 25000,
      evaluationPeriods: 2,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });
    durationAlarm.addAlarmAction(new cw_actions.SnsAction(alertTopic));

    new cdk.CfnOutput(this, "AlertTopicArn", {
      value: alertTopic.topicArn,
      description: "SNS topic for all LifeDeck alerts",
    });

    // ── Outputs ───────────────────────────────────────────────────────────────
    new cdk.CfnOutput(this, "ApiEndpoint", {
      value: api.url,
      description: "→ VITE_API_URL",
    });
    new cdk.CfnOutput(this, "UserPoolId", {
      value: userPool.userPoolId,
      description: "→ VITE_USER_POOL_ID",
    });
    new cdk.CfnOutput(this, "UserPoolClientId", {
      value: userPoolClient.userPoolClientId,
      description: "→ VITE_USER_POOL_CLIENT_ID",
    });
    new cdk.CfnOutput(this, "CognitoHostedUiDomain", {
      value: `https://${hostedUiDomain.domainName}.auth.${this.region}.amazoncognito.com`,
      description: "Cognito Hosted UI base URL (for reference)",
    });
    // Links in alert emails and the calendar feed (the API isn't behind
    // this distribution, so no dependency cycle).
    apiLambda.addEnvironment("APP_URL", props.appUrl || `https://${distribution.distributionDomainName}`);

    new cdk.CfnOutput(this, "CloudFrontURL", {
      value: `https://${distribution.distributionDomainName}`,
      description: "Your app URL — bookmark this. Also paste into callbackUrls in stack and redeploy.",
    });
    new cdk.CfnOutput(this, "CloudFrontDistributionId", {
      value: distribution.distributionId,
      description: "Needed for cache invalidation on deploy",
    });
    new cdk.CfnOutput(this, "S3SiteBucket", {
      value: siteBucket.bucketName,
      description: "Upload built React app here",
    });
    new cdk.CfnOutput(this, "S3ImagesBucket", {
      value: imagesBucket.bucketName,
      description: "Passport scans + ticket images stored here",
    });
    new cdk.CfnOutput(this, "DynamoTableName", {
      value: table.tableName,
      description: "DynamoDB table",
    });

    // ── Create your user (run this after deploy) ──────────────────────────────
    // aws cognito-idp admin-create-user \
    //   --user-pool-id <UserPoolId> \
    //   --username your@email.com \
    //   --temporary-password "Temp1234!" \
    //   --user-attributes Name=email,Value=your@email.com Name=email_verified,Value=true
  }
}
