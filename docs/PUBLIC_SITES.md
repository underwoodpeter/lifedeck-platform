# Public sites: lifedeckai.org and demo.lifedeckai.org

Two static sites, each in its own isolated stack, sharing an AWS account with LifeDeck production but with no access to it:

| Site | Source | Stack | Served at | Release tag |
|---|---|---|---|---|
| Website | `site/` (`node site/build.mjs`) | `LifeDeckWebsiteStack` | `lifedeckai.org` (`www.` redirects to it) | `site-vX.Y.Z` |
| OpenClaw Challenge demo | `app/` (`vite build --mode competition`) | `LifeDeckCompetitionDemoStack` | `demo.lifedeckai.org` | `competition-demo-vN` |

Both are created only when the private configuration has a `web` section (domain, hosted zone, administrator role, budget email), so nothing account-specific is in the code. A third stack, `LifeDeckWebAccessStack`, holds the deployment roles and the budget.

Each site is built, planned, deployed, updated, rolled back and deleted on its own: its own release tags, its own stack, bucket, distribution, certificate (held by the access stack) and DNS names, and its own deployment roles. Neither site's stack refers to the other or to any LifeDeck production resource.

## The website
- **Pages:** Markdown in `site/pages/`, articles in `site/articles/`, showcases in `site/showcases/` (see its README). A small dependency-free renderer escapes everything and renders only safe links.
- **Showcases** are demonstrations, research projects and competition submissions built on LifeDeck. Each one is presented as a demonstration of the architecture, not its purpose. Original submissions are kept as **historical records**: versioned pages pinned by SHA-256 in `site/showcases/records.lock.json`. The build refuses a changed record, or a new one that hasn't been deliberately locked (`node site/build.mjs --lock <name>/<version>`).
- **Privacy:**
  - no scripts, cookies, analytics or tracking;
  - no external fonts or other third-party resources (system fonts, one stylesheet, one icon);
  - `<meta name="referrer" content="no-referrer">`;
  - no access logs. Operation is watched only through CloudFront's default aggregate metrics (request counts, bytes, error rates) and the budget, none of which records an individual visitor.
- **The demo's state:** `site/site.json` `"demo"` is `"coming-soon"` until the demo is deployed and has passed live acceptance. Until then every page shows "Interactive demo — coming soon" and neither names nor links `demo.lifedeckai.org`. Setting it to `"live"` is a website release of its own. It is `"live"` from `site-v0.1.6` (2026-12-21), after the demo passed live acceptance.
- **Versioning:** `site/site.json` holds the version. A release is an annotated `site-vX.Y.Z` tag, and only a tag is published.
- **Checks:**
  - `node --test site/test_site.mjs`: the renderer's safety and built links; no active or third-party content; the positioning statements and the security page's stated limitations and reporting route; the disclosure patterns; frozen records.
  - `node --test site/test_viewer_request.mjs`: the CloudFront Function (below).
  - `node tools/check-site-templates.mjs <cdk.out>`: the synthesized stacks hold only what this page describes.
  - `site/acceptance.mjs` runs in browsers against `tools/static-serve.mjs`, which serves with the synthesized stack's exact headers and runs the template's own CloudFront Function on every request.

## Infrastructure (each site)
- **Bucket:** one private, versioned S3 bucket with a fixed, account-scoped name; all four Block Public Access settings on; noncurrent versions are kept 90 days. Its policy allows one thing: CloudFront reading objects, for its own distribution only (`AWS:SourceArn`).
- **CloudFront:**
  - origin access control, read-only (`s3:GetObject`);
  - HTTPS only (TLS 1.2+), the cheapest price class;
  - a response-headers policy: Content Security Policy, HSTS (a year, subdomains), `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, a restrictive `Permissions-Policy`, and `Cross-Origin-Opener-Policy: same-origin`.
- **Certificate and DNS:** the site's ACM certificate is created, DNS-validated and kept for renewal by `LifeDeckWebAccessStack` (administrator-deployed), and the site's stack references it only by its exact ARN (private configuration `web.certificateArns`). The site's stack adds only A/AAAA alias records for its own names.
- **Website only:** a CloudFront Function (`cdk/lib/site-viewer-request.js`, the template must hold exactly that file) does two things and nothing else:
  1. a request for any other host name (`www.`, the distribution's own `*.cloudfront.net` name) gets a 301 to the same path on the primary name;
  2. directory indexes: `/page/` is served from `/page/index.html`, and `/page` gets a 301 to `/page/`.

  Every redirect is absolute (`https://<primary>/…`), so no path, such as `//other.example` or `/\other.example`, can become a redirect to another site. Query strings are dropped; the website uses none. Unknown pages get a real 404 page.
- **Not in either stack:** an IAM role, a Lambda, a custom resource, CDK bootstrap parameters or metadata, or access logs. Every resource that takes tags is tagged `lifedeck:site=<site>`.

**CSP:**
- **Website:** `default-src 'none'; style-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`.
- **Demo:** `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`. The app sets inline styles, so styles allow `'unsafe-inline'`. Scripts don't.

## Deployment permissions (`LifeDeckWebAccessStack`)
The sites are never deployed through the CDK bootstrap roles, whose execution role has AdministratorAccess. Each site has two roles:
- **`lifedeck-<site>-deployer`:** assumed by the administrator role, for one hour at most. It may:
  - create change sets on its own stack only, only with its service role, and only holding a static site's resource types (S3 bucket and bucket policy, CloudFront distribution, origin access control, response-headers policy, the website's function, ACM certificate, Route 53 record set);
  - execute, roll back, cancel and delete its own stack (deletion through its service role);
  - pass that one role, to CloudFormation only;
  - read and write its own bucket's objects;
  - invalidate its own tagged distribution.

  It may change no DNS and no certificate itself, and it may never import an existing resource into its stack.
- **`lifedeck-<site>-cfn`:** CloudFormation's service role for that stack. It may:
  - create and change its own bucket (by name);
  - create and change distributions tagged for its own site;
  - manage its named CloudFront Function, origin access controls and response-headers policies (which can't carry tags);
  - write DNS records in the one hosted zone, limited to its own names and to `A` and `AAAA` records.
- **Explicit denies, on both roles:**
  - every other bucket, stack, distribution, certificate and hosted zone, including the other site's;
  - moving a domain name between distributions (`cloudfront:AssociateAlias`);
  - hosted-zone creation and deletion, DNSSEC and domain changes;
  - IAM (the deployer may only pass its one role);
  - DynamoDB, Lambda, Cognito, Bedrock, API Gateway, KMS, SSM, Secrets Manager, EventBridge, EC2, CloudWatch Logs;
  - assuming any role.
- **Budget:** one monthly budget, `lifedeck-public-sites`, on both sites' tags. It emails the owner at 50 % actual and 100 % forecast. Activate `lifedeck:site` as a cost allocation tag once the first deployment has created tagged resources; until then the budget can't see the sites' costs.

**What IAM alone can't tell apart (residuals):**
- **Untaggable CloudFront parts.** Origin access controls and response-headers policies carry no tags and are named by generated ids, so the service role may change any of them in the account. It is used only by CloudFormation for its own stack. CloudFormation acts only on that stack's resources, and the deployer can't import an existing resource or create another stack.
- **The site's own bucket policy.** The service role may change its own bucket's policy and public-access settings, and the account has no account-wide Block Public Access. Only a deliberately changed template could make the bucket public, and the template check refuses a policy that allows more than CloudFront reading objects.
- **First deployment (happened, 2026-12-21).** The first website change set failed and rolled back cleanly. CloudFormation requests a certificate untagged and tags it afterwards, and it tags a CloudFront Function with the stack's tags. The roles were then corrected from the resource types' own handler permissions (`aws cloudformation describe-type`): the function's own tags by its name, the bucket's tagging API and configuration read-back, and `route53:ListHostedZones` (read-only).
- **Certificates are not the site roles' (2026-12-21).** Tag-scoped certificate permissions can't be made safe, because ACM can't tell a newly requested certificate from an existing one when it is tagged. With them, IAM let either role tag any of the account's existing certificates for its own site, then delete it. The simulator confirmed this for all nine existing certificates; in practice only CloudFormation, acting on its own stack's resources, used the role. So the certificates moved to `LifeDeckWebAccessStack`, and every ACM write is explicitly denied to both roles of both sites. The simulator checks every existing certificate in the account.
- **Reading the certificate (2026-12-21).** The next website deployment failed when the distribution was created: `InvalidViewerCertificate`, and the stack rolled back cleanly. The certificate itself was valid: ISSUED in us-east-1, in this account, covering both aliases, RSA-2048, with a chain that verifies. CloudTrail confirms the request named exactly that certificate and that the service role had no ACM read permission. The cause is inferred: CloudFront reads the viewer certificate with the caller's authorization, and AWS doesn't document this for CloudFormation's distribution handler. Each service role may now run `acm:DescribeCertificate` and `acm:GetCertificate` on its own site's one certificate only. `GetCertificate` returns the public certificate and chain, never the private key (`ExportCertificate` stays denied). Deployers still have no ACM access, and neither role may list certificates or change any.
- **ACM's AWS-managed key (2026-12-21).** With the certificate readable, the deployment failed the same way. This time CloudTrail showed the cause directly: during `CreateDistributionWithTags`, the service role was refused `kms:DescribeKey` on ACM's AWS-managed key (`alias/aws/acm`) by the KMS deny. Each service role may now describe that one key, which returns key metadata only. The next attempt then showed `kms:CreateGrant` refused. ACM grants CloudFront decryption of the certificate's private key, using the caller's authorization. Each service role may now create that grant, under the key policy's own conditions: on that key only, only through ACM, only for an AWS resource, and only for `Decrypt`. Every other KMS action stays denied, on that key and on every other key, and the deployers keep `kms:*` denied. The key's ARN is private configuration (`web.acmKmsKeyArn`).
- **Indirect dependencies, reviewed.** Beyond the handlers' documented permissions:
  - The distribution refers to its certificate (read as above, along with ACM's key description), its own origin access control, response-headers policy and function (all readable by the role), the bucket's regional domain name (no permission needed) and a managed cache policy.
  - It has no logging bucket, no web ACL and no Lambda@Edge.
  - The bucket uses S3-managed encryption, not KMS.
  - The alias records point at CloudFront's own hosted zone.

  No other cross-service read is known. Anything CloudFront checks unannounced would show as a failed creation, a rollback and a fix scoped to that resource.
- **The simulator's blind spot.** IAM's policy simulator can't evaluate `cloudfront:CreateFunction` (it returns implicitDeny under any policy). The function's creation is checked by the deployment itself, and its tagging by the simulator.

**Evidence:**
- `cdk diff --method=template` of the three stacks shows additions only (never the default change-set method, which creates placeholder stacks).
- `tools/simulate-site-iam.py` runs IAM's policy simulator over the synthesized policies against the account's real LifeDeck resources, certificates and hosted zones. Every production resource is denied; only each site's own resources are allowed. The residuals above are included as cases, shown as allowed. Its cases cover both kinds of check:
  - **What must be refused.**
  - **What a deployment needs:** the calls CloudFormation's handlers made in the real deployments (S3 configuration, origin access control, response-headers policy, function, distribution by tag, DNS reads), the upload and the cache invalidation, and reading the site's own certificate. Reading the other site's certificate or any unrelated certificate stays denied, as does listing, tagging, changing, deleting or exporting any certificate.
- **Preflight before every deployment:** `simulate-site-iam.py <cdk.out> <domain> --deployed` runs the same cases against the roles as deployed. A deployment goes ahead only with every case as expected. The simulator evaluates policies, not services: it can't show a service's own indirect requests, and it can't evaluate `cloudfront:CreateFunction`, `CreateOriginAccessControl` or `CreateResponseHeadersPolicy` against a resource. All three succeeded in the real deployments.
- `tools/check-site-templates.mjs` checks the synthesized templates.

## Deploy, update, roll back, delete (each step needs the owner's approval)
```
G="python3 <lifedeck-private>/tools/aws-guard/aws_guard.py run production-admin --"
export LIFEDECK_CONFIG_DIR=<private configuration with "web">
```

**1. Access stack (IAM roles, the two certificates and the budget), by the administrator:**
```
$G aws cloudformation create-change-set --stack-name LifeDeckWebAccessStack --change-set-name lifedeck-web-access-<UTC time> \
  --change-set-type CREATE --template-body file://<cdk.out>/LifeDeckWebAccessStack.template.json --capabilities CAPABILITY_NAMED_IAM
$G aws cloudformation describe-change-set --stack-name LifeDeckWebAccessStack --change-set-name <name>   # review: 4 roles, 4 policies, 2 certificates, 1 budget
$G aws cloudformation execute-change-set --stack-name LifeDeckWebAccessStack --change-set-name <name>
```
- **Update:** the same, with `--change-set-type UPDATE`.
- **Roll back:** CloudFormation rolls back a failed change set by itself. For an earlier policy, plan and execute the earlier template.
- **Delete:** only after both site stacks are deleted, because each site's stack needs its service role to be deleted: `$G aws cloudformation delete-stack --stack-name LifeDeckWebAccessStack`.

Once the certificates are issued, copy the access stack's `WebsiteCertificateArn` and `CompetitionDemoCertificateArn` outputs into the private configuration as `web.certificateArns.website` and `web.certificateArns["competition-demo"]`. A site's stack isn't synthesized, and so can't be planned, until its ARN is there. Also set `web.acmKmsKeyArn` to the ARN of ACM's AWS-managed key, from `aws kms describe-key --key-id alias/aws/acm`. ACM creates that key with its first certificate. Without it, CloudFront can't use the certificate.

**2. Each site, as its deployer, from a checkout of its release tag:**
```
$G tools/deploy-site.sh <website|competition-demo> plan             # change set from the tag, printed; nothing changes
$G python3 tools/simulate-site-iam.py <cdk.out> <domain> --deployed  # preflight: every case as expected
$G tools/deploy-site.sh <website|competition-demo> execute <name>   # after review
$G tools/deploy-site.sh <website|competition-demo> upload           # build from the tag, publish, invalidate
```
- `plan` and `upload` refuse anything but a clean checkout at an annotated `site-v*` or `competition-demo-v*` tag, and `plan` refuses a template with any other resource type. `node --test tools/test_deploy_site.mjs` checks this offline.
- **Roll back content:** check out the previous release tag and `upload`. Bucket versions also keep 90 days of history.
- **Roll back infrastructure:** CloudFormation rolls back a failed change set by itself. For an earlier template, `plan` and `execute` from an earlier tag.
- **Delete:** `deploy-site.sh <site> delete` empties the bucket (every version) and deletes the stack through its service role, including its DNS records. The certificate stays, with the access stack.

Neither site touches the general demo or LifeDeck production.

## Release history
- **`site-v0.1.0`, `competition-demo-v1` (2026-12-21): never deployed.** They contain a deployment tooling defect: `deploy-site.sh` looked for the repository root one directory too high. Its first real `plan` therefore refused at the release-tag check, failing closed before creating anything. Both tags are kept unchanged as historical releases.
- **`site-v0.1.1`, `competition-demo-v2`:** the same sites with the corrected script. `tools/test_deploy_site.mjs` (run in CI) now runs the script offline against a stub AWS CLI. It checks that the root is found from the repository root, from `tools/` and from an unrelated directory; that each site plans only its own stack from its own tag; and that a missing, lightweight or other site's tag, or a dirty checkout, refuses before any change.

## Live acceptance (after each first deployment)
- **Headers:** with `curl -sI`, the response-headers policy is exactly what the template says.
- **Redirects (website):** `http://` goes to `https://`; `www.` goes to the apex; `/principles` goes to `/principles/`; `//other.example` stays on the site.
- **Privacy:** in each browser, no cookies or storage and no request to any other host.
- **Real Firefox, the demo:** load, reload and navigate the demo with every deployed header, including `Cross-Origin-Opener-Policy`. Local tests ran Firefox without that header (see `docs/COMPETITION_DEMO.md`), so this is the first check with it.
