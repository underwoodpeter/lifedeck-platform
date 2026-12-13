# LifeDeck

**v0.1.0 — Personal Intelligence Platform Preview**

LifeDeck is an owner-operated, self-hosted personal intelligence platform. You run it in your own AWS account, and it keeps the records of a life in one place: trips, documents, policies, bills and cash flow, loyalty programs, personal items and the home's network and power, medical history. It learns only from your own decisions, and nothing acts on your behalf without your authority.

It is built from replaceable parts:
- **Functional modules** sit behind a versioned Module API (`lifedeck.module/1.1`). Exactly one module is authoritative for each kind of record, and a replacement runs in shadow beside it until a gated cut-over.
- **AI models** sit behind one model-neutral layer (Amazon Bedrock's Converse API). Any listed model can take any task, can be compared in shadow on the same requests, and is chosen by you in settings rather than in code.

Every instance is its own AWS account. Your data, compute and keys stay there. Anything specific to you, such as your own finance rules, lives in your private configuration, never in the code.

This is a preview. Interfaces and storage formats may still change, and several capabilities (the knowledge graph, governed automation) run in shadow only.

> **Try it first:** the public demo runs entirely in your browser on sample data — no sign-in, nothing sent anywhere.

## What's in the repo

| Path | What it is |
|---|---|
| `app/` | React 19 + Vite frontend. `src/App.jsx` is the shell; `lib/` shared logic, `components/` shared UI, `tabs/` one file per tab. |
| `cdk/` | AWS CDK app: `lib/tripdeck-stack.ts` (everything), `lambda/*.js` (the API), `lib/demo-stack.ts` (static demo site). |
| `cdk/analytics/` | Optional CloudFormation template: Athena over a CloudFront site's access logs. |
| `deploy.sh` | Build the app and publish it to your stack's bucket + CloudFront. |
| `deploy-demo.sh` | Build the sample-data demo (`vite build --mode demo`) and publish it. |
| `cdk/lambda/records.js` | The versioned record writer every change goes through: revisions, conditional writes, deletion markers, journaled restore. |
| `cdk/lambda/modules/` | The in-process Module API (`lifedeck.module/1.1`) and the Personal Items modules. |
| `cdk/lambda/graph*.js`, `keyring.js`, `erasure.js` | The knowledge graph: hash-chained versions, sealed content, crypto-shredding erasure, recovery keys. |
| `tools/` | Recovery-key tools (`graph-recovery/`), the mail-archive backup, deletion-marker recovery (`records/`) and the public release tool. |
| `cdk/lambda/test_*.js`, `app/src/lib/test_*.js` | Synthetic test suites (no real data, no AWS needed except the opt-in live DynamoDB check). |

See `AGENTS.md` for an architecture tour and the development rules, `RUNBOOK.md` for operations, `FUTURE_ARCHITECTURE.md` for the design and `LIFEDECK_PRINCIPLES.md` for what it holds to.

## Architecture

```
Browser → CloudFront → S3 (site)
        → API Gateway (Cognito JWT) → Lambda (Node) → DynamoDB (one table, PK=USER#{sub})
                                                    → S3 (images, presigned PUT/GET)
                                                    → Bedrock (Claude)
```

- Images go straight from the browser to S3 with presigned URLs; they never pass through Lambda.
- The JWT is checked at API Gateway, and the user id always comes from its claims.
- An optional email pipeline (a separate project) can POST extracted bookings and bills to `/ingest`; they wait in the app's Inbox for approval.

## Releases

Each release is an annotated tag (`vX.Y.Z`) with a `release.json` manifest: the storage formats it writes and reads, the oldest release it can roll back to, and whether deploying it needs writes paused. `tools/deploy/lifedeck-deploy.js` deploys a tag with configuration kept outside the checkout (`LIFEDECK_CONFIG_DIR`, optionally SOPS/age-encrypted in a private repository) and records a deployment as verified only after it checks what runs. CI runs every suite, both builds, a synth and a secret scan on synthetic data, with no AWS credentials.

## Self-hosting

### Prerequisites

Node.js 22 or later (24 recommended; the Lambdas run on Node 24), AWS CLI v2 with credentials for the account you want to use, and the CDK (`npm install -g aws-cdk`). Python 3 and OpenSSL are needed only for the tools and their tests.

### 1. Install and bootstrap

```bash
git clone <this repo> lifedeck && cd lifedeck
(cd app && npm install)
(cd cdk && npm install && cd lambda && npm install)
cd cdk && cdk bootstrap
```

### 2. Configure

```bash
cp config.example.json config.json   # still in cdk/
```

Set `prod.ownerEmail` (alerts go here). Leave `ownerSub` empty for now, and the two recovery-key fields empty until you use the knowledge graph (`config.example.json` says how to make one). Leave `v2` (a second, staging stack) and `systems` (optional Systems cards for other things in your account) as `null`.

The Watches feature searches the web with [Tavily](https://tavily.com). The stack reads the key from SSM, so the parameter has to exist — put in a real key, or any placeholder if you won't use Watches:

```bash
aws ssm put-parameter --name /tripdeck/tavily-api-key --type String --value <key-or-placeholder>
```

### 3. Enable models in Bedrock

In the Bedrock console's model catalog, request access to the models listed in `cdk/lambda/llm.js` (`MODELS`; the defaults are Claude Sonnet and Haiku — Anthropic asks for a short use-case form the first time). Access takes a few minutes. Which model runs each task can be changed later in Systems → AI models.

### 4. Deploy

```bash
cdk deploy TripdeckStack
```

About five minutes. Then create the frontend's `.env` from the outputs:

```bash
cd ../app && cp .env.example .env   # fill in ApiEndpoint, UserPoolId, UserPoolClientId
cd .. && ./deploy.sh
```

### 5. Sign up, then make yourself the owner

Open the `CloudFrontURL` output, sign up and verify your email. Some features (the Inbox, owner-only settings) belong to one owner: find your user id (the `sub`) with

```bash
aws cognito-idp list-users --user-pool-id <UserPoolId> --query "Users[].[Username,Attributes[?Name=='email'].Value|[0]]"
```

put it in `cdk/config.json` as `prod.ownerSub`, and `cdk deploy TripdeckStack` again.

### Updating

- Frontend only: `./deploy.sh`
- API / infrastructure: `cd cdk && cdk deploy TripdeckStack` (always name the stack)
- Check a Lambda change before deploying: `node --check cdk/lambda/index.js`

Tests (synthetic data, no AWS): `for t in cdk/lambda/test_*.js app/src/lib/test_*.js tools/graph-recovery/test_*.js tools/deploy/test_*.js; do node --test "$t"; done` and `python3 -m unittest tools/*/test_*.py`. `AGENTS.md` lists what each suite covers. Deploy record-writing code with writes paused (`RUNBOOK.md` → Record integrity).

## Optional: home features

Heat zones, panel power, network status and door controllers are off unless you configure them in the `heat` block of `cdk/config.json`. With none configured, the stack creates no IoT resources, heat table or schedules, and the app shows no Home cards. Each has its own guide: [devices/heat](devices/heat/README.md), [devices/power](devices/power/), [devices/doors](devices/doors/README.md).

**Doors open real locks.** They're an advanced feature, not part of a normal install. Build and test a board on the bench first, and know how it behaves before you wire it to a door you rely on:

- Only the owner account can list or open doors. `/home/doors` returns 403 to everyone else, guests included.
- An open command is never retained on its MQTT topic, so a board that reconnects later can't fire a stale one. Each command carries a request id, and every open request and strike pulse is logged in the heat table for 90 days.
- Each board connects with its own AWS IoT certificate, under a policy that only allows its own `access/<thing>/…` topics.
- Keep a mechanical way in, such as a hidden key: the strike needs power, Wi-Fi and AWS to open.

## Privacy and data retention

**Accounts.** Anyone who can reach the site can create an account. Until the owner shares with it (⋯ → Share access), it sees only an "access pending" screen, and the API refuses everything else. A guest you share with can read all of your data (events, travelers, documents, visas) but can't change it. The AWS controls, watches, AI models, home features and Ask stay owner-only.

**Calendar link.** Settings → Calendar sync gives a private subscription URL (`/calendar/<token>`, a random 192-bit token). Anyone who has the URL can read the feed without signing in, so treat it like a password. The feed carries event titles, dates and places, cruise port times, reminder text, fired watches and "Review needed" Inbox titles. It does not include confirmation numbers, documents or notes. **Regenerate** in the same place revokes the old link immediately, and every subscribed calendar has to re-subscribe with the new one.

**What is kept, and for how long**

| Data | Where | Kept |
|---|---|---|
| Your events, travelers, settings, notes | Main DynamoDB table | Until you delete them; point-in-time recovery holds 35 days of history |
| Uploaded images and PDFs | Images bucket | Until you delete them; deleted or replaced files stay as old versions for 90 days |
| Inbox items from the email pipeline | Pending table | 30 days after arrival, whether approved, rejected or untouched |
| Files attached to Inbox items | Images bucket, `pending_<id>/` | **Not removed** with the Inbox item: approved items keep using them; a rejected or expired item's files stay until you delete them |
| Shadow-model comparisons and model tests | Main table (`LLMRUN#`, `LLMTEST#`) | Until you delete them |
| Heat and sensor history · door activity · network status | Heat table | 400 days · 90 days · 365 days |
| Router logs | Home logs bucket | Kept; moved to cheaper storage after 30 days |
| Accounts | Cognito | Until deleted in the Cognito console |
| Your decisions (Inbox approvals, reviews, restores, connections) | Decision journal table (`tripdeck-intel`) | Kept; only finished command records expire (30 days) |
| Deletion markers (what was deleted, when, by whom; never the content) | Main table (`DELETED#`) | Kept, so a deleted record can't come back from a stale device |
| Knowledge graph and its keys | Graph tables | Until erased; erasure destroys the record's key (crypto-shredding) |
| Weekly exports of the tables | Backups bucket | Kept (cheaper storage after 30 days); key escrow 35 days |

The tables, the images bucket and the user pool are retained if the stack is deleted, so `cdk destroy` doesn't erase your data. Delete them by hand if that's what you want.

## Cost

Personal use is typically a few dollars a month: DynamoDB, S3 and CloudFront are pennies, Lambda and API Gateway usually sit in the free tier, and Bedrock is pay-per-call (each AI review or email extraction is a fraction of a cent to a few cents).

## Troubleshooting

- **Images stop loading after an hour** — presigned URLs expire; reload the app.
- **AI review times out** — API Gateway's hard limit is 29 s; see `RUNBOOK.md`.
- **`AccessDeniedException` from Bedrock** — model access isn't active yet for a model a task uses (Systems → AI models; the list is `cdk/lambda/llm.js`).
- **Deploy fails resolving `/tripdeck/tavily-api-key`** — create the SSM parameter (step 2).

## License

MIT — see `LICENSE`.
