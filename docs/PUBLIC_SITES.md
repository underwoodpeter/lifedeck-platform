# Public sites: lifedeckai.org and demo.lifedeckai.org

Two static sites, each in its own isolated stack, sharing an AWS account with LifeDeck production but with no access to it:

| Site | Source | Stack | Served at |
|---|---|---|---|
| Website | `site/` (`node site/build.mjs`) | `LifeDeckWebsiteStack` | `lifedeckai.org` (`www.` redirects to it) |
| OpenClaw Challenge demo | `app/` (`vite build --mode competition`) | `LifeDeckCompetitionDemoStack` | `demo.lifedeckai.org` |

Both are created only when the private configuration has a `web` section (domain, hosted zone, administrator role, budget email), so nothing account-specific is in the code.

## The website
- **Pages:** Markdown in `site/pages/`, articles in `site/articles/`, showcases in `site/showcases/` (see its README). A small dependency-free renderer escapes everything and renders only safe links.
- **Showcases** are demonstrations, research projects and competition submissions built on LifeDeck. Each one is presented as a demonstration of the architecture, not its purpose. Original submissions are kept as **historical records**: versioned pages pinned by SHA-256 in `site/showcases/records.lock.json`. The build refuses a changed record, or a new one that hasn't been deliberately locked (`node site/build.mjs --lock <name>/<version>`).
- **Privacy:**
  - no scripts, cookies, analytics or tracking;
  - no external fonts or other third-party resources (system fonts, one stylesheet, one icon);
  - `<meta name="referrer" content="no-referrer">`;
  - no access logs.
- **Versioning:** `site/site.json` holds the version. A release is an annotated `site-vX.Y.Z` tag, and only a tag is published.
- **Checks:** `node --test site/test_site.mjs` covers:
  - the renderer's safety and built links;
  - no active or third-party content;
  - the positioning statements and the security page's stated limitations;
  - the disclosure patterns;
  - frozen records.

  `site/acceptance.mjs` runs in browsers against `tools/static-serve.mjs`, which serves with the synthesized stack's exact headers and request rules.

## Infrastructure (each site)
- **Bucket:** one private, versioned S3 bucket with a fixed, account-scoped name; noncurrent versions are kept 90 days.
- **CloudFront:**
  - origin access control;
  - HTTPS only (TLS 1.2+), the cheapest price class;
  - a response-headers policy: Content Security Policy, HSTS (a year, subdomains), `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, a restrictive `Permissions-Policy`, and `Cross-Origin-Opener-Policy: same-origin`.
- **Certificate and DNS:** an ACM certificate validated through DNS in the existing hosted zone, and A/AAAA alias records for the site's own names.
- **Website only:** a CloudFront Function serves directory indexes (`/page/` → `/page/index.html`, `/page` → `/page/`) and redirects `www.` to the apex. Unknown pages get a real 404 page.
- **Not in either stack:** an IAM role, a Lambda, CDK bootstrap parameters or access logs. Everything that takes tags is tagged `lifedeck:site=<site>`.

**CSP:**
- **Website:** `default-src 'none'; style-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`.
- **Demo:** `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`. The app sets inline styles, so styles allow `'unsafe-inline'`. Scripts don't.

## Deployment permissions (`LifeDeckWebAccessStack`)
The sites are never deployed through the CDK bootstrap roles, whose execution role has AdministratorAccess. Each site has two roles:
- **`lifedeck-<site>-deployer`:** assumed by the administrator role, for one hour at most. It may:
  - create and execute change sets on its own stack only, and only with its service role;
  - pass that one role, to CloudFormation only;
  - read and write its own bucket's objects;
  - invalidate its own tagged distribution.

  It may change no DNS and no certificate itself.
- **`lifedeck-<site>-cfn`:** CloudFormation's service role for that stack. It may:
  - create and change its own bucket (by name);
  - create and change distributions and certificates tagged for its own site;
  - manage its named CloudFront Function, origin access controls and response-headers policies (which can't carry tags);
  - write DNS records in the one hosted zone, limited to its own names and to A, AAAA and validation CNAMEs.
- **Explicit denies, on both roles:**
  - every other bucket, stack, distribution, certificate and hosted zone, including the other site's;
  - hosted-zone creation and deletion, and domain changes;
  - IAM (the deployer may only pass its one role);
  - DynamoDB, Lambda, Cognito, Bedrock, API Gateway, KMS, SSM, Secrets Manager, EventBridge, EC2, CloudWatch Logs;
  - assuming any role.
- **Budget:** one monthly budget, `lifedeck-public-sites`, on both sites' tags. It emails the owner at 50 % actual and 100 % forecast. Activate `lifedeck:site` as a cost allocation tag once the first deployment has created tagged resources.

**Evidence:**
- `cdk diff --method=template` of the three stacks shows additions only.
- `tools/simulate-site-iam.py` runs IAM's policy simulator over the synthesized policies against the account's real LifeDeck resources and hosted zones. Every production resource is denied; only each site's own resources are allowed.

## Deploy, roll back, delete (each step needs the owner's approval)
```
G="python3 <lifedeck-private>/tools/aws-guard/aws_guard.py run production-admin --"
export LIFEDECK_CONFIG_DIR=<private configuration with "web">
# once, by the administrator: the roles and the budget (IAM)
$G aws cloudformation deploy --stack-name LifeDeckWebAccessStack --template-file <cdk.out>/LifeDeckWebAccessStack.template.json --capabilities CAPABILITY_NAMED_IAM
# each site, as its deployer
$G tools/deploy-site.sh <website|competition-demo> plan             # change set, printed; nothing changes
$G tools/deploy-site.sh <website|competition-demo> execute <name>   # after review
$G tools/deploy-site.sh <website|competition-demo> upload           # only from an annotated site-v* / competition-demo-v* tag
```
- **Roll back content:** check out the previous release tag and `upload`. Bucket versions also keep 90 days of history.
- **Roll back infrastructure:** CloudFormation rolls back a failed change set by itself. For an earlier template, `plan` and `execute` from an earlier tag.
- **Delete:** `deploy-site.sh <site> delete` empties the bucket (every version) and deletes the stack through its service role. Deleting `LifeDeckWebAccessStack` afterwards is the administrator's.

Neither site touches the general demo or LifeDeck production.
