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
  - visit statistics from CloudFront's own request records only, with a reduced field set (no network address, query string or cookie), raw records deleted after three days, daily totals kept (see *Statistics* below). The security page says so.
- **The demo's state:** `site/site.json` `"demo"` is `"coming-soon"` until the demo is deployed and has passed live acceptance. Until then every page shows "Interactive demo — coming soon" and neither names nor links `demo.lifedeckai.org`. Setting it to `"live"` is a website release of its own. It is `"live"` from `site-v0.1.6` (2026-12-21), after the demo passed live acceptance.
- **Versioning:** `site/site.json` holds the version. A release is an annotated `site-vX.Y.Z` tag, and only a tag is published.
- **Release order:** merge the release's pull request first, with CI passed, then tag the merged commit on `main`, then publish from the tag. The public-clone gate refuses to push a tag whose commit isn't on `main` with the `ci` check passed (`release.js release-tag`; incident 2026-12-22, `site-v0.1.10` was tagged before its pull request and is kept as published: its tree equals `main`'s `fb08560`).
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

## Statistics

Daily visit statistics for both sites, from CloudFront's own request records. **No script, cookie, fingerprint or third-party request is added to either site, and neither site stack, nor either site's roles, nor the demo's content changes.** A separate stack, `LifeDeckSiteStatsStack` (`cdk/lib/site-stats-stack.ts`), is deployed by the administrator with `tools/deploy-site-stats.sh`. It exists only when the private configuration names the distributions:

```
"web": { …, "siteStats": { "distributionIds": { "website": "E…", "competition-demo": "E…" }, "rawRetentionDays": 3 } }
```

**What CloudFront records** (standard logs v2, JSON). The field list is explicit, because the default includes the network address, query string and cookies. Each recorded field serves an approved metric:

| Field | Metric |
|---|---|
| `date`, `time` | days |
| `x-host-header` | which site name |
| `cs-method`, `cs-uri-stem`, `sc-status`, `sc-bytes`, `sc-content-type`, `sc-range-start` | page views, downloads, errors |
| `c-country` | approximate geography |
| `cs(User-Agent)` | bot and device classes |

**Never recorded:**
- `c-ip`, `asn` (network operator), `x-edge-location`;
- `cs(Referer)`: CloudFront logs the full referring URL, and origin-only can't be assured, so referral sources are **not** collected;
- `cs-uri-query`, `cs(Cookie)`, `x-forwarded-for`, `c-port`;
- request and connection ids, function log data, TLS details.

`tools/check-site-stats-template.mjs` refuses a template that names any of them.

**Where it goes and for how long:**

| Data | Where | Kept | Who can read it |
|---|---|---|---|
| Raw records | `lifedeck-site-logs-<account>`, under `<DistributionId>/<yyyy>/<MM>/<dd>/<HH>/` (possibly below CloudFront's own `AWSLogs/<account>/` prefix) | An S3 lifecycle rule expires them **3 days** after creation. S3 removes expired objects asynchronously, so removal may complete somewhat later. The bucket is unversioned, so expiry leaves no older version | The aggregator's role and the administrator role only (bucket policy denies everyone else). Private, SSE-S3, TLS only |
| Daily totals | `lifedeck-site-stats-<account>/daily/<site>/<YYYY-MM-DD>.json` | Kept (lifetime statistics); older versions of a rewritten day 30 days | The administrator. The future LifeDeck dashboard gets read-only access to `daily/*` in its own release |
| Aggregator logs | `/lifedeck/site-stats-aggregator` | 30 days | The administrator. Counts per run only, never a record |

**What the totals hold** (`lifedeck.site-stats.daily/2`, `cdk/lib/site-stats/aggregate.js`), per site and UTC day:
- requests and bytes;
- **page views:** a GET of one of the site's **known pages**, answered 200 or 304, not from a bot. The website's pages are taken from its own build at synthesis; the demo's page is `/` (`/index.html`);
- views per known page;
- **downloads:** the site's own files listed under *downloads* in `site/resources.json`. A GET answered 200, or 206 starting at byte 0, counts as a download start;
- **countries,** as CloudFront derives them (approximate);
- **devices:** phone, tablet or computer;
- **bot classes:** monitoring, AI crawler, search crawler, other bot, tool, probe;
- status codes;
- **404s,** counted as scanner probes or other. **No 404 path is stored**;
- the requested host name, if it is one of the site's own (otherwise "(other)").

**No other request path ever reaches the totals,** so an arbitrary or personal path can't. No visitor count and no referral sources are made in this phase.

**The aggregator:**
- one Lambda (Node.js 24, inline code, the SDK only), hourly at :17;
- reserved concurrency 1, so runs never overlap.

Its role may only:
- `s3:GetObject` and `s3:ListBucket` on the raw bucket;
- `s3:PutObject` and `s3:GetObject` on `daily/*` (it reads a stored day before replacing it);
- write its own log group.

**Completeness rules:**
- Only today and yesterday are ever written. Older days are never touched, because their raw records may be expiring.
- A day is read from its own delivery folders and the next day's (late records), keeping only records dated that day.
- A stored day is replaced only by input with at least as many objects and records, and different content. Otherwise it is kept, so an interrupted, partial or expiring input never shrinks a day.
- Yesterday becomes final at the first run at or after 22:00 UTC, and a final day is never rewritten.
- **Totals are provisional until final.** Today's file, and yesterday's before 22:00 UTC, are marked `"final": false` and may still grow.
- **Exceptionally late records may not be counted.** A record CloudFront delivers after its day has become final (about 46 hours after the day began), or into a folder later than the next day's, isn't added to that day. Its day's totals stay as finalized.
- Objects with identical content (same ETag) are read once.
- A listing or read error writes nothing for that site and day, and the run reports failure (EventBridge retries twice).
- Duplicate log lines in *different* objects can't be detected without request ids, which are deliberately not logged, so counts may rarely include a duplicated delivery.

**Log delivery:**
- one delivery source per distribution (`lifedeck-<site>-stats`), one S3 delivery destination;
- the raw bucket accepts `s3:PutObject` from `delivery.logs.amazonaws.com` only for this account and these two delivery sources, the same conditions as the earlier demo's working delivery;
- creating the sources needs the administrator's `logs:PutDeliverySource`, `PutDeliveryDestination` and `CreateDelivery`, and `cloudfront:AllowVendedLogDeliveryForResource` on the two distributions.

**Budget:** the stack's resources are tagged `lifedeck:site=site-stats`, and `LifeDeckWebAccessStack`'s public-sites budget includes that tag. That is a one-line change, deployed with it.

**Estimated monthly cost** (us-east-1, at present traffic: thousands to tens of thousands of requests, about 0.3 KB per record):

| Item | Estimate |
|---|---|
| CloudWatch vended-log delivery to S3 (about US$0.25/GB) | < US$0.02 |
| S3 storage and requests | < US$0.02 |
| Lambda | free tier; otherwise < US$0.01 |
| EventBridge, CloudWatch Logs | < US$0.05 |
| **Total** | **about US$0.10 a month or less** |

**Delivery path (observed after deployment, 2026-12-22):** CloudFront prefixes the configured suffix path with its own `AWSLogs/<account>/CloudFront/`, so raw keys are `AWSLogs/<account>/CloudFront/<DistributionId>/<yyyy>/<MM>/<dd>/<HH>/…`. The aggregator matches either form.

**Deployment (administrator, after approval):**
1. Publish the revised security page first (`site-v0.1.10`).
2. Add `web.siteStats` to the private configuration.
3. Run `aws_guard.py run production-admin -- tools/deploy-site-stats.sh plan` (clean checkout, `LIFEDECK_CONFIG_DIR`). It refuses a template that isn't as described here, and prints the change set. Then `… execute <name>`.
4. Deploy `LifeDeckWebAccessStack` for the budget tag.
5. Run `tools/deploy-site-stats.sh verify`:
   - the two deliveries and their exact fields;
   - the 3-day rule and the unversioned raw bucket;
   - raw objects arriving, and their actual keys (fields) checked against the list above;
   - the first daily files after the next :17.

**Rollback:**
- `tools/deploy-site-stats.sh disable` deletes the two log deliveries: logging stops at once, nothing on either site changes, and the stack is left drifted until deleted or redeployed.
- `… delete` removes the stack. The two buckets are retained; empty and delete them by hand if the totals aren't wanted.
- Revert the security page with the next website release.

**Tests:** `node --test tools/test_site_stats.mjs` covers:
- the counting on synthetic records, with no personal or arbitrary path, browser string, referrer or edge location in the totals;
- idempotency, late records, an interrupted run, duplicate objects, day boundaries, expiring input and final days;
- the stack synthesized and checked;
- the checker refusing weakened templates.

## Search engines and AI crawlers

**What the build generates** (`site/build.mjs`), every page from the pages it actually builds, so a new page is included by being built:
- **`robots.txt`:** `Allow: /` for every crawler, unchanged, plus the line `Sitemap: https://lifedeckai.org/sitemap.xml`.
- **`sitemap.xml`:** every public page at its canonical address. That is the trailing-slash form the viewer function redirects to, as in the navigation. There are no `lastmod` dates: an inaccurate date is worse than none.
- **Each page's head:**
  - a canonical link to its own address (so `/x/index.html` and `/x/` aren't indexed twice);
  - Open Graph title, description and URL, and a `twitter:card` summary.
  - Only the error page carries `noindex`. No response header adds `X-Robots-Tag`.
- **`llms.txt` (supplementary):** the same pages with their titles and descriptions, in Markdown, following the llmstxt.org *proposal*. It isn't an established standard, and nothing depends on it.

`site/test_site.mjs` checks that:
- the sitemap equals the built pages exactly;
- each page's canonical and `og:url` equal its sitemap entry;
- no page but the error page has `noindex` or `nofollow`;
- the navigation's links are canonical and in the sitemap;
- titles are unique and descriptions are 60–300 characters;
- `llms.txt` lists the same pages and nothing private.

**Structured data:**
- **Not used:** JSON-LD. It is embedded with a `<script>` element, and this site promises it runs no scripts and is tested for `<script>` anywhere.
- **Used instead:** Open Graph and the standard meta tags. Adding JSON-LD would need that rule revisited.

**Google Search Console** (once, by the owner; verification of a domain is a DNS change, which needs the owner's approval):
1. Open https://search.google.com/search-console and choose **Add property**.
2. Pick one:
   - **Domain** (`lifedeckai.org`, recommended: it covers `www.` and every path). Verify with the TXT record Google shows, added through `LifeDeckDnsVerificationStack` (below). **This is an infrastructure change: it needs the owner's approval.**
   - **URL prefix** (`https://lifedeckai.org/`). Verify with the HTML file Google offers. Adding it to `site/assets/`, with its name in `resources.json`, is a normal website release.
3. **Sitemaps:** submit `https://lifedeckai.org/sitemap.xml`. Use **URL inspection** on `/` and `/ai-best-practices/` to request indexing.
4. Expect **Pages → Not indexed** to list `/index.html`-style addresses as *Alternate page with proper canonical tag*. That is intended.

**Bing Webmaster Tools:**
1. Open https://www.bing.com/webmasters. The quickest way in is **Import from Google Search Console**, which brings the verified site and sitemap. Otherwise:
   - add the site, and verify with the XML file Bing offers (a website release), or with a CNAME record (a DNS change, needing the owner's approval);
   - submit `https://lifedeckai.org/sitemap.xml`.
2. Bing's index also feeds other search and AI tools. IndexNow, which pings engines on each publish, is optional and not set up: it would need a key file and a call made at publish time.

**The demo** (`demo.lifedeckai.org`, the frozen competition build: not changed):
- **No `robots.txt`:** as a single-page app, it answers `/robots.txt`, like every path, with its page (200, HTML). Crawlers read that as no rules, so everything is allowed.
- **Soft 404s:** unknown paths also return 200.
- **Metadata:** it has its own title, description and `og:description`.
- **Recommended for the next demo version, not the frozen one:**
  - a real `robots.txt` (allow all, with a one-page sitemap);
  - a canonical link to `https://demo.lifedeckai.org/`;
  - a 404 for unknown paths, if the hosting allows it without changing the app.

### Domain verification records (`LifeDeckDnsVerificationStack`)

**What the stack is:** one TXT record set at the domain's apex, holding only recognised verification values: `google-site-verification=…` and Bing's `MS=ms…`.
- **Where the values come from:** the private configuration (`web.dnsVerification.txt`).
- **Nothing else changes:** no other record, no IAM, no change to the site stacks.
- **Undoing it:** delete the stack.
- **Checked by:** `tools/check-dns-verification-template.mjs` (and `tools/test_dns_verification.mjs`) refuses any other shape.

**Steps** (each DNS change needs the owner's approval):
1. In Search Console, add the **Domain** property and copy the TXT value it shows: `google-site-verification=…`.
2. Add it to the private configuration: `"web": { …, "dnsVerification": { "txt": ["google-site-verification=…"] } }`.
3. `aws_guard.py run production-admin -- tools/deploy-dns-verification.sh plan` (from a clean checkout of `main`, with `LIFEDECK_CONFIG_DIR` set). It creates a change set with one Add, of the TXT record set, and changes nothing yet.
4. After approval, run `… execute <change set>`, then `… verify`. That shows the record in Route 53 and in public DNS, value prefixes only.
5. In Search Console, choose **Verify**. Keep the record: removing it un-verifies the property.

For Bing, its `MS=ms…` value goes in the same list (one more value in the same record set), unless the site is imported from Search Console instead.
