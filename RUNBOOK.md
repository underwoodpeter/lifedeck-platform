# LifeDeck Runbook

## AI Review timeout

The `✦ AI` button calls Bedrock Claude via Lambda. As your data grows the prompt gets larger and Claude takes longer to respond.

**Symptoms:** "Error running review" after ~15-30 seconds.

**Fix — increase Lambda timeout:**
```bash
aws lambda update-function-configuration \
  --function-name tripdeck-api \
  --timeout 60
```
Maximum Lambda timeout is 900 seconds (15 min). API Gateway has a hard 29-second limit — if you need more than 29s, the architecture needs async (SNS/SQS) which is a bigger change.

**Current timeout:** 30 seconds (set via CDK stack)

**Rule of thumb:**
- < 20 events → ~5s
- 20-50 events → ~10-15s
- 50+ events → may need 30-60s timeout

---

## Bedrock models

Every model call goes through `cdk/lambda/llm.js` on Bedrock's **Converse** API, which takes the same request for any vendor's model. The Mac agent's `agent/llm.py` does the same.

- **Models** that can be picked: `MODELS` in `llm.js` (Bedrock id, $/million tokens in/out, whether it reads images/PDFs, model-specific fields such as Ergo's reasoning budget). Adding one is one line there plus model access in the Bedrock console, then a deploy.
- **Tasks**: `TASKS` in `llm.js` (Inbox → event, email reader, scans, travel help, Ask, review & watches, quick add, Analyze), each with a default.
- **Which model runs each task** is a setting: **Systems → AI models** (stored as `LLMCONFIG` in the main table, read by the Lambdas with a 1-minute cache and by the agent every 5 minutes). Switching needs no deploy; the Changes list has Undo.

**To move a task to another model:**
1. **Replay test** (Inbox task): replays the last 20 approved Inbox items through the current model and the candidate and scores both against the events as saved. The saved events began as the current model's answers, so it starts ahead where nothing was edited — read the differences list.
2. **Shadow** it for a few days: set the task's shadow model; it answers the same real requests alongside (never used), and the card shows fields that agreed, time and cost per call. Failed shadow calls never affect the real answer.
3. **Switch.** Without a passing replay test (within 5 points of the current model) or 5 shadow runs in the last 30 days, the app asks first.

Text-only models (Amazon Ergo: Bedrock rejects its images and PDFs) are skipped for those requests: the agent sends an email with attachments to the task's default model instead, and a shadow skips it.

**Retiring models:** the daily lifecycle check (`checkBedrockModelLifecycle`) watches the Inbox task's model and stages Settings → Bedrock model migration plus a to-do; the switch itself is done in AI models.

---

**Retention of shadow comparisons.** `LLMRUN#` rows (both answers of a shadow run) expire 90 days after they were recorded, through the main table's TTL attribute `expiresAt` (`cdk/lambda/retention.js`; enabled 2026-12-11). Nothing else in the main table carries `expiresAt`, and `test_llm.js` fails if any other writer sets it. Model settings and their history (`LLMCONFIG`, where a model switch now keeps its evidence and scorecard), replay tests (`LLMTEST#`) and `MODELMIGRATION` never expire, nor does a shadow run that supported a recorded model switch. The rows already there were backfilled from their own dates (`{"shadowRetention":{"dryRun":true}}` on the pending Lambda reports first; `false` applies; conditional on `LLMRUN#` and no existing expiry).

## Lambda Node runtime EOL

AWS retires Node runtimes periodically. Check [AWS Lambda runtimes](https://docs.aws.amazon.com/lambda/latest/dg/lambda-runtimes.html).

**Current runtime:** Node 20

**To update:** Change `lambda.Runtime.NODEJS_20_X` in `cdk/lib/tripdeck-stack.ts` and run `cdk deploy`.

---

## Presigned URL expiry

S3 presigned URLs expire after 60 minutes. Images appear broken after this.

**This is handled automatically** — `hydrateImageUrls()` refreshes all URLs on every app load.

If images aren't loading: force-reload the app to trigger a fresh hydration.

---

## Deploy commands

```bash
# Full prod deploy
cd Tripdeck   # the repo root

# Infrastructure changes (always specify stack name — app has multiple stacks)
cd cdk && cdk deploy TripdeckStack

# Frontend only
./deploy.sh

# V2 staging (not deployed: removed 2026-12-01, unused since April. To bring it back,
# set "v2" in cdk/config.json, then run the two commands below.)
cd cdk && cdk deploy TripdeckStackV2
./deploy-v2.sh

# Tear down V2
cd cdk && cdk destroy TripdeckStackV2

# List all stacks
cd cdk && cdk list
```

> **Note:** Always specify the stack name (`TripdeckStack` or `TripdeckStackV2`).  
> Running `cdk deploy` without a name will error since the app contains multiple stacks.

---

## Long-term backups

Every Sunday 06:00 UTC `TripdeckBackupLambda` (`cdk/lambda/backup.js`) exports the main table, the Inbox (pending) table, the decision journal (`tripdeck-intel`) and the graph (`tripdeck-graph`), all as of one instant (the hour at least 15 minutes back: a coherent checkpoint, listed in `checkpoints/<time>.json`), to `s3://tripdeck-backups-<account>/exports/<table>/<date>/` as gzipped DynamoDB JSON. Every day at 07:00 UTC it checks each finished export -- every data file's MD5 against the export manifest, its SHA-256 and item count -- and writes `verification.json` beside it and `latest.json` at the bucket root. A failed check, a failed export, or no verified backup of a table for 8 days raises the `tripdeck-backup-check` alarm (LifeDeck alerts topic).

The bucket is versioned and moves objects to Glacier Instant Retrieval after 30 days; nothing expires. Only the account root can delete objects or suspend versioning, so erasing something from backups is a root (break-glass) step.

**Check:** `aws s3 cp s3://tripdeck-backups-<account>/latest.json -`

**Restore drill** (into a scratch table; never over a live one):

```bash
# 1. Import an export into a new table
aws dynamodb import-table --table-creation-parameters '{"TableName":"restore-drill-<table>","AttributeDefinitions":[{"AttributeName":"PK","AttributeType":"S"},{"AttributeName":"SK","AttributeType":"S"}],"KeySchema":[{"AttributeName":"PK","KeyType":"HASH"},{"AttributeName":"SK","KeyType":"RANGE"}],"BillingMode":"PAY_PER_REQUEST"}' \
  --input-format DYNAMODB_JSON --input-compression-type GZIP \
  --s3-bucket-source S3Bucket=tripdeck-backups-<account>,S3KeyPrefix=exports/<table>/<date>/AWSDynamoDB/<export-id>/data/
# 2. When ACTIVE, scan it and compare with the export (counts and per-item hash)
# 3. Delete only the restore-drill-* table
```

**Protection of the backed-up tables:** all four have point-in-time recovery and are retained if the stack is deleted (`DeletionPolicy: Retain`). The main table, the journal and the graph are also deletion-protected; the Inbox (pending) table is not (its items expire in 30 days).

**Recovering the main table keeps deletions:** an export (or a point-in-time restore) brings records back as they were at that time, so before using a restored `restore-drill-*` table, apply the deletion markers recorded since (records deleted or erased later stay gone; dry run first, then `--apply`; it writes only the restore-drill table and prints keys, never content):
```bash
NODE_PATH=<an install of @aws-sdk/client-dynamodb>/node_modules node tools/records/reconcile_markers.js --target restore-drill-tripdeck --markers tripdeck
```

Point-in-time recovery (35 days) and the on-demand backups cover recent mistakes; restore those with `restore-table-to-point-in-time` / `restore-table-from-backup` into a `restore-drill-*` table the same way. "Latest restorable" lags a few minutes: restore to an explicit time after the writes you need.

## Evidence index and shadow mode

The pending Lambda learns, in shadow, only from the owner's explicit Inbox decisions (`cdk/lambda/evidence.js`, Phase 2 Release A). Each pattern (sender, kind, has-amount) has one `EVID#<generation>#<historyKey>` record in `tripdeck-intel`, updated in the same transaction that journals the decision; `EVIDGEN` says which generation is live. It is derived: dropping it loses nothing, and it is rebuilt from the journal. Where the firewall's plan for an Inbox item differs from the legacy plan, the 5-minute run writes one `SHADOW#<itemId>` entry. The legacy plan still acts.

Direct invokes (API Gateway can't send these keys):

```bash
F=$(aws lambda list-functions --query 'Functions[?starts_with(FunctionName,`TripdeckStack-TripdeckPendingLambda`)].FunctionName' --output text)
aws lambda invoke --function-name $F --payload '{"rebuildEvidence":true}' --cli-binary-format raw-in-base64-out /dev/stdout   # new generation from the journal, swapped in atomically
aws lambda invoke --function-name $F --payload '{"compareEvidence":true}' --cli-binary-format raw-in-base64-out /dev/stdout   # live generation vs a fresh fold; mismatched should be []
aws lambda invoke --function-name $F --payload '{"shadowReport":true}' --cli-binary-format raw-in-base64-out /dev/stdout      # what the firewall would change, by kind and pattern
```

`INTELCONFIG.decide` is `shadow` (the default) or `legacy` (no shadow entries), or a map per automatic kind (`{"default":"shadow","bill":"legacy"}`). `independenceGapMinutes` (60) and `halfLifeDays` (180) tune independence and confidence. None of them affects `capture`. After a restore, rebuild and compare: the restored journal must give the same index.

## Evaluation datasets

Model comparisons for the Inbox → event task run against frozen, versioned datasets in `tripdeck-intel` (`cdk/lambda/evaluation.js`, `evalset.js`; Phase 2 Release B). Systems → AI models → *Evaluation* does everything below; the API is `/pending/eval/...` on the pending Lambda.

- **Three classes, never mixed.** *Ground truth*: an approved Inbox item you validated field by field (✓ right, ✎ corrected, ✗ wrong, ? unsure); only ✓ and ✎ fields are scored, and the validation is journaled as an owner decision (`eval-validate`, never evidence). *Historical*: approved items as saved, unchecked. *Synthetic*: the fixtures in `cdk/lambda/eval_fixtures.js` (invented data). Each class is its own dataset (`map-ground_truth`, `map-historical`, `map-synthetic`).
- **Records.** `EVALCASE#<caseId>` (frozen input, context, attachment copies with version id and SHA-256, expected fields, content hash), `EVALSET#<datasetId>#V#<nnnn>` (written once: case ids and hashes, scorer, its own hash), `EVALRUN#<runId>` (manifest: dataset version and hash, scorer, model id, prompt version and template hash, parameters, context sent; status; summary; scoreHash), `EVALOUT#<runId>#<caseId>#<rep>` (one model answer with latency, tokens, cost and the call's manifest), `EVALERASED#<caseId>` (ids and hash only). None carries `expiresAt`, except `EVALOUT#` when `INTELCONFIG.evalOutputRetentionDays` is set.
- **Attachments** of a case are copied to `eval/<caseId>/` in the images bucket, so they outlive the 30-day Inbox item.
- **Runs.** *Infer* calls the model (once, or up to 5 times as a distribution; at most 200 calls per run, about $0.02 per call on Sonnet). *Rescore* re-scores an infer run's saved answers, calls nothing, and must reproduce its scoreHash exactly (`reproduces: true`). Infer and rescore runs are never compared with each other. Two runs on the same dataset version and scorer compare case by case with a sign test.
- **Small numbers.** Below `INTELCONFIG.evalMinCases` (30) cases a score reads "insufficient evidence", with its 95% interval.
- **Held out.** A ground-truth case can be held out: scored (and reported apart), never shown by `GET /pending/eval/cases/<id>` for development.
- **Scorers.** `map-v1` is frozen (a golden-hash test fails if its behaviour changes); new criteria get a new version.
- **Erasure.** *Erase* on a case journals `eval-erase`, deletes every version of its attachment copies, its saved answers and the case, leaves an `EVALERASED#` tombstone, and publishes a new dataset version without it. Older versions keep only ids and hashes; a run on one reports the erased cases.

Infer runs execute in the pending Lambda (`{"evalRun":{"runId":"..."}}`, invoked by the API) and re-invoke themselves near the 5-minute limit, skipping answers already saved.

- **Which code ran.** Every run manifest has `code: { commit, dirty, buildId }`: the commit the stack was deployed from (`dirty: true` when `cdk/lambda` had uncommitted changes then, as in every DCP, which deploys before it commits) and `buildId`, the SHA-256 of the handler sources. Recompute a checkout's build id with `node cdk/lambda/buildinfo.js`; the commit whose build id matches is the code that ran. A rescore records its own code and the source run's (`sourceCode`).

- **Routing (task `route`, scorer `route-v1`).** Where a financial item is filed: the account (exact), the line (name) and the signed amount (within one cent). Ground-truth cases come only from your applied financial corrections (`POST /pending/eval/route-cases {correctionId, sourceItemId}`): the email frozen from its Inbox row, the fields the correction changed marked *corrected* and the ones it confirmed *correct*, validated by the correction's journal decision, held out by default. Dataset `route-ground_truth`. A run (`{"mode":"route"}`) replays the current Inbox planner on each case with today's accounts and decision history: deterministic for a given code and state, and rescorable. Development fixtures for routing are the placeholder regression tests (`test_payments.js`, `test_decisions.js`), never these cases.

**Planned, not built** (Release B follow-ups, accepted 2026-12-11):
- *Ground truth beyond the 30-day Inbox.* Validation will be able to start from a journal decision instead of a live Inbox item: the decision's minimal evidence snapshot plus the approved event as saved (main table, `result.promotedId`) and, where an evaluation copy exists, the frozen input. Cases built that way are marked `source: "journal"`, keep the same field-level validation, class and hashes, and never use a decision that wasn't the owner's explicit approval.
- *Mac agent extraction.* The personal-ai-agent's `extract` task (email → raw fields) needs its own datasets and scorer (`extract-v1`), with the raw email frozen under the same erasure rules. Today only the `map` task is evaluated.
- *The 30-case minimum stays* (`INTELCONFIG.evalMinCases`; it can be raised, not lowered below 30).
- *Held out at context construction.* Before any evaluation case is used as a prompt example, the code that builds the prompt must pass its cases through `evaluation.developmentOnly()`, which refuses held-out cases. No prompt uses examples yet.

## Financial corrections

Owner-approved corrections to one filed bill at a time (`cdk/lambda/corrections.js`, `{"financialCorrection":{...}}` on the pending Lambda):

```json
{"financialCorrection":{"id":"fc-<words>","accountId":"e_…","billId":"bill_…","dryRun":true,
  "expect":{"totalAmount":0},"set":{"totalAmount":0},"reason":"…","sources":[{"type":"inbox","id":"…"}]}}
```

The dry run (the default) shows the record as it stands, what changes, and that month's account totals and lines before and after; it refuses if the bill doesn't hold exactly what `expect` says. Only `totalAmount`, `accountNumber` (the line), `rateComponents` and `notes` can be corrected, and each must be expected before it is set. With `"dryRun":false` the owner's journal decision (`category: "finance"`, before, after, reason, sources, impact) and the change are one transaction across both tables; the old values stay on the entry under `corrections[]`, and a second run reports "already applied". Inbox items, emails and the card ledger are never touched.

## Bill payments

A payment confirmation for a bill already on file (`cdk/lambda/payments.js`) is recorded **on** that bill (`payments[]`: amount, date, fee, confirmation, source Inbox item); the bill's `totalAmount` stays what was owed. Split and partial payments add up until it's paid. A card or processing fee is part of the payment, never of the bill: it is counted once, where the card ledger counts it (`feeCountedIn` names that ledger charge), or marked "unconfirmed" for you to check. Only a plain payment in full is handled automatically; a payment with a fee, a part payment, an overpayment beyond 5%, or a second notice about a recorded payment waits for you, and a refund is never treated as a payment. Bills marked paid before December 2026 (fee folded into `totalAmount`) were left as they were, apart from the property-tax correction.

**Matching a payment to a bill is never by amount alone** (`payments.matchPayment`). A bill is eligible only when all of these hold:
- the payee is the account's;
- an account number the email names is the bill's;
- the payment date (when the notice arrived) is between 5 days before the statement and 45 days after the due date;
- it is in dollars (another currency goes to you);
- it is money out to an obligation: not a refund, not an income account, and not a card-payment account, whose entries are payments themselves;
- a payment reference both sides carry agrees.

Exactly one bill must then be eligible; a reference both share settles a tie, and anything else goes to you. A notice of a payment already recorded within 5 days is a duplicate. A "payment scheduled" notice is never proof that a payment was made.

**Card-payment dates.** A card payment filed from a scheduled notice keeps its scheduled date as `statementDate`; `paymentDates` adds `scheduled` and `confirmed` (the day a completed-payment notice arrived), with the notices it rests on (`evidence[]`, each `completed: true`). Set only by a journaled financial correction (fields `paymentDates` and `paid`).

**Doubtful filing lines.** A plan that would file to a line carried over from an earlier email waits for you when this email contradicts it: on a card-payment account, the email names another product or card number; on any other account, a named line (a product, a service) the email doesn't mention. Meter and account numbers aren't expected in emails and aren't checked; recognizers (duplicates, subscriptions by merchant and amount, the card ledger) keep their own rules. Loyalty statements wait for you when two members hold the same programme and the email has no member number, or when the email is a promotion.

`{"automationAudit":true}` on the pending Lambda replays today's plans, read-only, for every Inbox item the still-enabled kinds (bill, loyalty, trip_cost) acted on: which would still act by themselves, and which now wait, with the reason.

## Release-based deployment

A deployment repository (private) holds `release.lock` (the requested tag, commit and tree), `deployed.json` and `history.jsonl` (verified deployments), and `config/cdk.config.sops.json` and `config/app.env.sops` (SOPS/age). From it:

1. Edit `release.lock` to the new tag (`git rev-parse vX.Y.Z^{commit}` and `^{tree}` in the public repository).
2. `node <platform>/tools/deploy/lifedeck-deploy.js plan --deploy .`: the tag is fetched and checked, built from a clean export, tested and synthesized; `.state/plan.json` and `.state/diff.txt` show what would change. A removed or replaced resource refuses the plan; IAM changes need `--allow-iam` and their own authorization. A rollback is refused unless the target reads every storage format the verified release writes and the verified release allows going back that far.
3. If the manifest says writes must pause, pause them (Record integrity) first: `deploy` refuses otherwise.
4. `… deploy --deploy .` (stack, then frontend), then `… verify --deploy .`: the stack settled, the Lambda code is the planned package, the pending Lambda reports the requested commit, writes accept work, every frontend file is the built one. Only then is `deployed.json` written; commit it with `release.lock`.

Rolling back is the same with an older tag in `release.lock`. `status` shows requested against verified.

## Owner-specific finance rules

Rules that only make sense for one owner live in `cdk/config.json` → `finance` (never in code; `cdk/lambda/financerules.js`), passed to the pending and ingest Lambdas as `FINANCE_RULES` on `cdk deploy`. `subscriptionCharges`: a charge its merchant name can't place, by sender domain (`fromDomain`, any day) or merchant (`vendor`, near the 1st), an exact `amount`, the utility account (`provider`) and its line (`segment`); `payment: true` makes a payment notice of exactly that amount from that sender the charge. With none configured, none apply. The example configuration shows the shape.

## Payment instruments and card payments

`INSTRUMENTS` (main table, `cdk/lambda/instruments.js`) lists your payment instruments, written only by your journaled decision (`{"instruments":{"set":[…],"expectedVersion":n,"dryRun":true}}` on the pending Lambda; versions kept in `history`). A credit card names its credit account and line (two cardholders' cards on one account share it, each with its own spending account); a debit card or bank account names its funding account and never a credit account. A card is identified by institution, product, last four and holder together.

A card payment's two notices (the issuer's "we've received your payment", which names the card; the bank's "direct debit to Capital One", which names the account it came from) are one payment only when each is the other's counterpart: same amount, same card-payment account, the bank's debit 0–5 days after the issuer's payment date, and exactly one such record. The later notice is linked to the earlier record (its `paymentSource` or `destination`, and `notices[]`) instead of being filed again; two candidates, no card, or an unregistered source wait for you, and the same notice twice is a repeat. A debit card's or bank account's number is refused as a line on a card-payment account.

**Virtual cards** (`form: "virtual"`) are instruments of their own, with their own number, purpose and provenance. Each sits on its physical card's credit account and line (`parentId`; validation refuses anything else). It is never a separate liability and never a payment destination: payments go to the account, and `creditByProduct` skips virtual cards. Its charges post on the physical card's statement (`postsAs`), so the card ledger has no rows of its own for it and nothing is counted twice. A `purpose` (merchant plus the subscription lines it pays) makes anything else charged to it an owner-review item (`outsidePurpose`); nothing is ever assigned to a card because of its purpose. `provenance` records who confirmed it and on what evidence. Validity dates stay empty unless a source gives them.

New instruments get their `ins_` id when the registry is written, so the id a dry run shows is not the stored one; read it back before using it.

**Duplicates.** A correction may set `duplicateOf` ({kind: "bill" | "card-ledger", ref, why}) on an entry that is another notice of a record kept elsewhere. The entry stays with its amount; the app (`app/src/lib/duplicates.js`, at load and save), payment matching and the card importer (`tools/card-import`, rerun `install.sh` after editing) leave it out of every total.

## Apple subscription reconciliation

A subscription bill filed from an Apple receipt (Apple Subscriptions) and the card charge that paid it are one expense (`cdk/lambda/reconcile.js`). The amount and a window from one day before to three days after the receipt only *select* candidates. A link needs all of:
- **merchant:** an Apple charge, not an Apple Card payment
- **instrument:** the bill's `paymentInstrument`, or a card named in its notes, matched through the registry and its aliases, is the cardholder the ledger charged
- **currency:** both in dollars
- **direction:** a charge with a charge, a refund with a refund
- **identity:** a subscription line linked before stays with the same cardholder
- **purpose:** a purpose-restricted card (such as a virtual card for one merchant's plan) only for what it is for
- **receipt:** several bills against one charge share one receipt reference (`receipt.id`); amounts that merely add up are never enough
- **uniqueness:** exactly one match each way

A virtual card's charge is matched under the physical card it posts as.

**Relationships.**
- **One to one:** found by the hourly run.
- **Many to one (one receipt's bills against one charge):** linked automatically only with a shared receipt. Otherwise it is proposed to you.
- **One to many (one bill paid by several charges):** only by `reconcileLink`, with you naming the charges. It is never searched for by combining amounts.

The link is written on every bill (`cardCharge`, with `rows` when there are several charges, and `group` when there are several bills). The card importer then counts the charges once, through the bills. Original records are untouched: the charge stays in the ledger and the bills keep their amounts.

**Commands** (direct invokes on the pending Lambda, dry run by default):
- `{"reconcileSubscriptions":{"apply":false}}` reports links, proposals that need you, ambiguities and `outsidePurpose` charges. The hourly run applies only links that pass every check, each as the reconciler's journaled (system) decision.
- `{"reconcileLink":{id, accountId, billIds, rows, instrumentId, receipt, reason, sources}}` is your approval of a link you name. It records the instrument and receipt your evidence establishes, then requires every check, the exact amounts, and no other identical charge in the window. Before values are kept in `corrections[]`. One journaled owner decision covers the whole group. It is refused if run again.
- `{"reconcileUnlink":{id, accountId, billId, reason}}` undoes a link for the whole group in one transaction. The link is kept in `corrections[]` and its charges in `reconcileRejected`, so they aren't proposed again.


## Mail agent extraction archive (historical evidence)

The personal-ai-agent on the Mac logs every email it processes, including the full extraction, to `logs/launchd_stdout.log` in its folder (since 25 Jul 2026, about 1,250 emails by 11 Dec 2026). LifeDeck's own copies expire with the Inbox after 30 days, so this file is often the only remaining evidence for older items. It was used, read-only, to resolve the October and November 2026 card payments.

Since 11 Dec 2026 the whole logs folder is backed up daily to its own bucket (`tools/archive-backup/`, the `ArchiveBucket` in `TripdeckStack`):

| Aspect | Now |
|---|---|
| **Storage** | `tripdeck-archive-<account>`: private (Block Public Access), its own KMS key (`alias/tripdeck-archive`, yearly rotation), TLS only, versioned. Bucket and key are retained if the stack is deleted. A bucket policy denies deleting any object or version, deleting the bucket, suspending versioning and setting a lifecycle to everyone but the account root (CloudFormation may still manage the bucket). There is no expiry or lifecycle of any kind. |
| **Access** | The Mac uploads as the IAM user `tripdeck-archive-uploader` (AWS profile `lifedeck-archive`). It can put objects under `archive/` and `status/` and read them back, and is explicitly denied every delete. The backup Lambda reads only `status/`. No other role, no Lambda handler, and no model reads the archive. |
| **Backups** | `archive_backup.py backup`, daily at 03:30 by the LaunchAgent `lifedeck.archive-backup` (run on wake if the Mac was asleep). Logs go up as append-only segments: only bytes added since the last run, up to the last complete line. A log is followed by its first bytes, so one renamed by rotation keeps its history. Other files (maps, cursors) go up whole when their SHA-256 changes. |
| **Integrity** | Every upload carries its SHA-256. S3 checks it on arrival, and the script reads it back (HeadObject with checksum mode) before recording the upload. The manifest (`archive/<host>/manifest.json`, versioned) lists every segment with its offsets and SHA-256, and each log's SHA-256 up to its last segment. |
| **Rotation** | When `launchd_stdout.log` passes 64 MB and is fully uploaded, it is renamed `launchd_stdout.YYYYMMDD.log` and the agent is restarted (the existing passwordless kickstart rule) to open a new one. Until the restart, the agent keeps writing to the renamed file, which stays backed up, so no line is lost. Rotated files are kept; nothing is deleted. The agent's own `agent.log` rotation (5 MB × 3) still drops its oldest file, but that file is in the archive first. |
| **Monitoring** | Each run writes `status/<host>.json`. The daily backup check (backup.js, 07:00 UTC) flags a failed run, or none in 2 days. It emails through the backup alarm and shows on Systems → Backups. |
| **First backup** | The whole folder. An incremental run then sends only what's new, and a full restore rebuilds every file and checks each SHA-256 against the manifest. |

**Check a restore** (any time): `python3 ~/Library/Application\ Support/archive-backup/archive_backup.py verify`. It restores everything into a temporary folder, checks every segment and file against its SHA-256, and compares each with the files on this Mac.

**Recover on a replacement Mac:**
1. Clone this repository and install the AWS CLI.
2. Create a new access key for the uploader (`aws iam create-access-key --user-name tripdeck-archive-uploader`, as an admin). Store it with `aws configure --profile lifedeck-archive`, then deactivate the old Mac's key.
3. Copy `tools/archive-backup/config.example.json` to `~/Library/Application Support/archive-backup/config.json` and fill it in. Use the same `host` as before, so the new Mac continues the same archive.
4. Run `python3 tools/archive-backup/archive_backup.py restore ~/restored-archive`. Every segment and file is checked; any mismatch stops the restore. Restored logs are named `<id>--<original name>`. Older versions of everything stay in the bucket, and the manifest's own versions say which.
5. Reinstall the agent and copy the restored files into its `logs/` folder, dropping the `<id>--` prefix. State files such as `imap_watermarks.json` keep it from re-reading mail. Then run `zsh tools/archive-backup/install.sh`.
6. The first run finds no local state, so it reads the archive's manifest and continues from it. Restored logs are recognised by their contents, and only new lines are uploaded. Nothing in the bucket is ever overwritten: it keeps every version.

Rules: nothing from the archive is imported automatically, into DynamoDB or anywhere else. It is never indexed for retrieval, given to a model, or trusted as learning evidence. It is consulted, read-only, to support an owner-approved correction, and cited in that correction's sources. Expiring or deleting anything in it needs the owner's approval.

**Erasure** (only for an erasure you authorized in LifeDeck, by its `era_…` id; nothing is ever deleted automatically, and nothing expires):
1. Run `archive_backup.py redact <era_id> <terms file>` (a dry run). It lists every line here holding a term, and every backed-up object version that holds one.
2. Run it again with `--apply`. This replaces the matching spans with `[erased <era_id>]` in the files here, leaving every other line as it is, and drops the generations that held them from the manifest. The next backup uploads the redacted files. It writes the purge plan to `~/Library/Application Support/archive-backup/redactions/<era_id>.json`.
3. As the account root (break-glass), run the plan's `delete-object --version-id` commands. The uploader can never delete.
4. Run `archive_backup.py verify`.

These logs are the agent's extraction records, not the original emails, which stay in the mailbox.

## Inbox safety guard

`cdk/lambda/guard.js` has the last word on every Inbox plan (`planApproval`), before and after any recognizer or history. It never lets LifeDeck handle these by itself:
- **safety:** LifeDeck's own monitoring (SNS alerts, home and heat tasks) and alarm wording from anyone (heat or doors offline, leaks, freezes, power, UPS)
- **security:** sign-ins, new devices, wallet and virtual cards, Find My, passwords and codes, fraud
- **action required:** information required, secure messages, settlements, past due, deadlines, verification
- **financial alerts:** declines, failed payments, low or zero balances, credit alerts

Wording that *may* be one of these ("alert", "important", a terms change) is treated the same: you decide. Financial records (statements, confirmations, trades, memberships, cancellations, refunds) may be filed automatically but never dismissed automatically. The plan stays on the card as a guess, with the reason.

`{"guardAudit":true}` on the pending Lambda re-runs the guard, read-only, over every Inbox row and every automatic decision in the journal: what it would now stop, and the automatic dismissals it would still allow.

## Rules and suggestions

Versioned rules and learned preferences in `tripdeck-intel` (`cdk/lambda/rules.js`, `rulestore.js`; Phase 2 Release C), shown in the Inbox under *💡 Suggestions*; the API is `/pending/rules/...` on the pending Lambda. **Suggestion-only:** planning and the automatic run never act on a rule; Release D works out in shadow what they would do (*Governed execution*), and promotion to active is refused until Release E.

- **Records.** `RULEV#<ruleId>#<000000n>`: one immutable version (status, origin, scope, action, risk class, `validFrom`/`validTo`, `recordedAt`, evidence, explanation, authority, provenance, ownership, the change and its decision id, `prevHash`/`hash`). `RULE#<ruleId>`: the head (current version and hash). `RULEKEY#<patternKey>`: which rule a pattern and action belong to. `RULEMINE`: the last mining run. None carries `expiresAt`; authorization (Release D) is `authorizationExpiresAt` on an active version.
- **Ids.** `rul_` + 26 characters (`cdk/lambda/ids.js`), sortable, never reused; the graph's ids will use the same generator.
- **Every change** is one transaction: the new version, the head (only if it still points at the version the caller read: `expectedVersion`), the key and the change's journal decision (`category: "rules"`, `action: "rule-<change>"`, never a vote). Concurrent changes: one wins, the others get 409 and record nothing. Capture off: 409; journal down: 503.
- **Statuses.** `candidate` (the miner's proposal, or an agent's), `suggested` (you accepted or wrote it), `deferred` (Not now), `rejected`, `withdrawn` (the evidence stopped supporting a proposal you hadn't decided), `retired` (stays in force until `validTo`), and `active`/`suspended` (Release D). Only your decision moves a rule to `suggested`; the miner and agents can only propose.
- **Learned or yours.** `origin: "learned"` when the scope and action are what your decisions show; `"owner"` when you wrote it, kept it in the review, or changed what it does.
- **Mining** runs at most hourly after the 5-minute scheduled run, or from *Check for new suggestions*. A candidate needs at least 3 (`INTELCONFIG.ruleMinAgreeing`, never below 3) of your explicit decisions that agree (same action; for filings the same account), on different Inbox items at least `independenceGapMinutes` (60) apart, all after the last contradiction (an opposite decision or any undo). Every decision it rests on is re-read from the journal and passed through the Evidence Firewall. Explanations are generated from the evidence, each date naming its journal decision. A deferred proposal returns on new evidence; a rejected or retired one only on 3 newer agreeing decisions; your accepted rules are never rewritten by the miner.
- **Consolidated rules (Release C.1, `cdk/lambda/families.js`).** The one-time review is twelve proposed rules in five layers (processing, routing, attention, learned preference, execution), not 90 per-sender patterns; *Proposed rules* in the Suggestions panel shows one card each, with the earlier patterns it covers (context, never evidence), conflicts, risks and how many earlier dismissals were automatic. Your decision per card is *Authorize* (still suggestion-only until Release D), *Suggestion only* (never promotable) or *Reject*; each is a versioned rule (`scope.family`, schema 2) written with its journal decision. Every family excludes safety, security, action-required, financial-alert and uncertain messages, and that can't be changed; attention rules always keep the record, and the families holding protected messages can't be quiet. Routing rules need a verified card (its last four in your card ledger, plus optionally its card account) or account, a verified destination and an amount ceiling. `GET /pending/rules/families/preview` shows what the authorized rules would do with today's Inbox; floors, conflicts, limits and missing rules all go to you.
- **C.1 safeguards.** A card is identified by issuer, card account, product line and last four together, never the last four alone; a card rule matches only when the issuer matches too. Safety (A1) and security (A2) messages always reach you right away, never in a digest. Authorizing a family rule records a preference only: every family version carries `executes: false`, and `verifyRules` flags any that doesn't, until Release D promotion exists.
- **Per-subject rules (amended C.1).** P1, P3, R1 and R4 are decided one subject at a time (`subject` in the request; it is part of the rule's scope and key):
  - **P1:** a registered credit card (`ins_` id in the instrument registry). A virtual card is its own subject and posts as its physical card.
  - **R1:** a credit account (`<card-payment account id>|<line>`). Every cardholder's card and every virtual card on it is one liability.
  - **P3:** a subscription line (`<account id>|<line>`). It can only be authorized when its provider has a reconciliation adapter (Apple); others stay suggestions.
  - **R4:** a loyalty member account.

  Subjects are verified against LifeDeck's records when you decide. Each has its own ceiling, and a new ceiling is a new authorization.
  A credit account is `<card-payment account>|<line>` (two lines on one account are two liabilities, and no card may be on both). An item's subject comes from the instrument registry (`families.subjectOf`): its card for P1, that card's credit account for R1; an unknown or ambiguous card has no subject, so no per-subject rule covers it. Renaming a line in the registry makes its rule cover nothing until you decide again; it never widens one. An income account is never a subscription subject.
- **Matching safeguards** (`families.matchRules`, `combine`). These all go to you:
  - an uncertain card attribution, or a charge outside a virtual card's purpose;
  - a P2 or P3 link that the payment or subscription reconciliation checks didn't verify as unique (amount and date never suffice);
  - a link whose linked record's own rule would refuse it, because of its ceiling or exclusions;
  - a grouped link (several bills, one charge) whose whole or any one part is over the ceiling;
  - two rules that disagree on where an event goes.

  Processing, routing and attention rules that agree may all apply to one event, and B is always a suggestion. A scheduled card payment is never recorded as paid; it stays with you until the payment is received. Loyalty statements add dated observations, and an older one never overwrites a newer balance.
- **Review context.** Each hour, after mining (or `{"prepareReview":true}`), where each reviewed pattern's items were filed, each decision's family and up to three examples (date, title, vendor, amount) are copied from the Inbox rows still there into `REAUTHCTX#<patternKey>`, so they outlast the rows' 30 days. A snapshot never shrinks; it is context, never evidence, and decides nothing.
- **Bitemporal reads.** `GET /pending/rules/<id>?validAt=<iso>&knownAt=<iso>`: the version in force on `validAt` as known at `knownAt`, plus history, current evidence confidence and authorization, kept apart.

Direct invokes:

```bash
aws lambda invoke --function-name $F --payload '{"verifyRules":true}' --cli-binary-format raw-in-base64-out /dev/stdout   # every head, hash chain and decision; problems should be []
aws lambda invoke --function-name $F --payload '{"mineRules":true}' --cli-binary-format raw-in-base64-out /dev/stdout     # mine now
```

After a restore, run `verifyRules` against the restored table (or `rules.verifyRules` over its scanned items) as well as the evidence comparison.

## Knowledge graph (Phase 3, Stage 3.0)

`tripdeck-graph` (`cdk/lambda/graph.js`) is the temporal knowledge graph's foundation: entities, relationships, aliases and observations as immutable, hash-chained versions under `HH#<household>`.
- **Stage 3.0 scope:** it holds only the synthetic drill household. Nothing imports personal records, changes a rule subject or serves graph context to an agent. It is reached only by direct invoke on the pending Lambda.
- **Items:**
  - `ENT#<id>#V#<n>` / `REL#<relId>#V#<n>`: the envelope (ids, type, dates, status, ownership, provenance, `contentHash`, `prevHash`, `hash`).
  - `ENTC#…` / `RELC#…`: the personal content (label, attributes, salt), kept apart.
  - `…#CUR`: the conditional-write point.
  - `ALIAS#<ns>#<value>#V#<n>` and `#CUR`: one entity per alias at a time.
  - `ERASURE#<id>`: what an erasure removed (ids only).
- **Indexes cover every version** (GSI1 outgoing edges and aliases, GSI2 incoming, GSI3 by type), so a historical traversal finds closed and changed relationships.
- **Time:** valid time (`validFrom`/`validTo`), recorded time (`recordedAt`) and the source's own date (`sourceAt`) are kept apart. A read `asOf {validAt, knownAt}` takes the latest recorded version whose interval holds `validAt`. A close ends everything recorded before it from its end date; a bounded correction covers only its own interval.
- **Provenance** is set by the server from the write's context, never from a request:
  - source, actor, authenticity, confidence (observed from a verified source, confirmed, derived, proposed) and authority are separate;
  - `confirmed` needs an explicit owner decision that names the fact it establishes (`entity:<id>`, …), written in the same transaction as the fact;
  - no graph fact is ever learning evidence (`learningEvidence: false`, checked).
- **Ownership** is unknown unless stated, and sharing is private by default. Administering, keeping, using, paying for and having access to something are their own relationships, not ownership. An administrator decides about household things, never about another member's own information without that member's delegation.
- **Erasure** (`erase`, needs your explicit decision for that entity): your decision is recorded first, then a ledger (ids only) in the table and as a copy in `s3://tripdeck-backups-<account>/erasures/`. Then it:
  - removes every version's content, observations and aliases;
  - seals the entity and its relationships with a final `erased` version.

  The hash chains still verify, because they cover each version's salted content hash, not the content. After **any** restore, run `replayErasure` with the ledgers from S3 before using the table. Older exports in the backups bucket still hold content erased since: see *Unresolved* below.

**Checks** (pending Lambda):

```bash
aws lambda invoke --function-name $F --payload '{"graphVerify":true}' --cli-binary-format raw-in-base64-out /dev/stdout      # hash chains, pointers, aliases, journal references, erasures; problems should be []
aws lambda invoke --function-name $F --payload '{"graphDrill":{"seed":true}}' --cli-binary-format raw-in-base64-out /dev/stdout  # seed the synthetic drill household (once)
aws lambda invoke --function-name $F --payload '{"graphImportDryRun":true}' --cli-binary-format raw-in-base64-out /dev/stdout  # Stage 3.1 identity import, planned: entities, provenance (confirmed only where a decision establishes the fact), conflicts, rule-subject mapping; writes nothing, carries no personal details
aws lambda invoke --function-name $F --payload '{"recoveryCanary":true}' --cli-binary-format raw-in-base64-out /dev/stdout     # a synthetic key wrapped to your recovery key, for checking recovery from the next escrow export
aws lambda invoke --function-name $F --payload '{"phase3Estimate":true}' --cli-binary-format raw-in-base64-out /dev/stdout      # this month's Phase 3 costs: tagged (in the budget) and untagged (exports, Bedrock evaluation runs, Lambda); approximate list prices
```

**Restore drill** (Stage 3.0 gate):
1. Restore `tripdeck-graph` and `tripdeck-intel` to point in time at the same instant, into `restore-drill-*` tables.
2. Run `graph.verifyItems` over the restored graph with the restored journal's decision ids, and
3. compare item by item with live as of that instant: both in one read-only call, `aws lambda invoke --function-name $F --payload '{"graphRestoreDrill":{"graphTable":"restore-drill-graph-<date>","journalTable":"restore-drill-intel-<date>"}}' --cli-binary-format raw-in-base64-out --cli-read-timeout 300 /dev/stdout` (counts only; sealed content is opened with the live key table inside the Lambda; the pending Lambda may only read `restore-drill-*` tables).
4. Import the latest checkpoint export of the graph (`import-table`, with the three GSIs added to the creation parameters) and verify it the same way.
5. Delete only the `restore-drill-*` tables.

**Recovery into a replacement AWS account:**
1. Deploy the stack (`cdk deploy`).
2. Import each table of one checkpoint (`checkpoints/<time>.json` names the exports) with `import-table`, the graph with its GSIs.
3. Replay the erasure ledgers.
4. Run `graphVerify` and `verifyRules`.

The exports are SSE-S3 (no customer key), so they can be read without this account's KMS keys. Protected identifiers (Stage 3.3) will add their own key escrow and canaries. The budget `lifedeck-phase-3` (prod) emails you when resources tagged `lifedeck-phase=3` pass 80% of $15 a month, or are forecast to pass it. It needs the cost allocation tag `lifedeck-phase` active in Billing; Bedrock costs aren't tagged and aren't in it.

**Stage 3.1 closure check** (read-only, counts only): `aws lambda invoke --function-name $F --payload '{"graphImportVerify":true}' --cli-binary-format raw-in-base64-out --cli-read-timeout 300 /dev/stdout`. Every planned entity resolves by its import alias to one active entity of its type, every planned link is in force, nothing active is outside the plan, confirmations are current, a dry re-run would write nothing; `problems` should be [].


### Rule subjects by permanent identity (Stage 3.2: dual read only)

The registry (instruments, accounts) and the rules (`rulestore.js`) stay authoritative and are their only writers; the graph is written only by the identity import. `subjects.js` reads both and never writes. A per-subject rule (P1 card, R1 credit account line, P3 subscription line, R4 loyalty member) names its subject as the registry does; its permanent identity is the entity that subject's import alias names (`subjects.keyOf`, the same keys as the import). Under the graph a rule covers an item when both are the same entity, except:
- **fail safe:** a subject that doesn't resolve, resolves to the wrong type, or to an entity that isn't active (a closed account, a replaced card) covers nothing;
- **never wider by itself:** the same entity under another name (a renamed line) counts only when that name's alias was established by your decision (`graph.resolveAlias` → `confirmed`);
- **card replacement:** a replacement card is a different entity, so instrument-specific authorization never carries over.

`families.matchRules` takes the comparison as an option; the default is the registry's string equality, so nothing changes until the cut-over.

**Dual read and replay** (read-only; keeps a counts-only summary as `SUBJREPLAY#latest`): `aws lambda invoke --function-name $F --payload '{"subjectDualRead":true}' --cli-binary-format raw-in-base64-out --cli-read-timeout 300 /dev/stdout`. It resolves every per-subject rule, compares registry and graph over each rule × every subject in the registry's domain for its family, and replays every Inbox item through Release D's own planning (`routePlan` → `familiesOf` → `matchRules` both ways).

**Cut-over gate** (`subjects.gate`; needs your separate authorization): every rule subject resolves, the replay compared at least one item, no comparison is wider (or covered by a different rule) under the graph, narrower ones each have their reason, and no rule executes. Rollback is the registry mode: rules and subjects are never rewritten, so nothing needs undoing.

**Checkpoint restore drill** (restore drill step 4, with real table restoration): `node tools/graph-recovery/checkpoint_drill.js [checkpoint]` imports the graph (with its GSIs) and the journal from one coordinated checkpoint into `restore-drill-ckpt-*` tables, runs `graphRestoreDrill` on them and deletes only those tables. Items changed in live since the checkpoint show as `differ`/`onlyLive`; `problems` must be 0.

### Personal Items (Stage 3.3: development; nothing imported)

Inventory (Notes of kind thing and access, with rooms, buildings and properties) stays the authoritative record and its only writer; Personal Items (the 🧰 Items tab) is its read-only successor view until a separately approved cut-over. `itemplan.js` plans what Inventory and LifeDeck's monitoring configuration would become in the graph (FUTURE_ARCHITECTURE §18.16): one proposed `item` per physical thing; heating zones, the home network and power, the collectors and cloud services as `system`, `network`, `agent` and `service_endpoint`, never items; locations and `feeds` only on exact, unique names; duplicates (same serial, same name) as proposals, never merged; serials, specs and anything that reads like an identifier reduced to flags. The configuration reaches the pending Lambda as `ITEM_SOURCES` (names and ids only; a door's hardware address only as `hasMac`); records you already merged in Inventory are `items.merged` in `cdk/config.json`, kept as aliases.

- **Your decisions, no import:** Confirm or Hold a review group (journaled `item-review`, `IMPORTREVIEW#items#<group>`, against that group's exact plan hash) and set an item's criticality (`item-criticality`, `ITEMCRIT#<key>`: critical, important, routine or none). Derived criticality, failure propagation, redundancy and single points of failure are Stage 3.4.
- **Checks** (read-only, counts only):
  ```bash
  aws lambda invoke --function-name $F --payload '{"itemImportDryRun":true}' --cli-binary-format raw-in-base64-out --cli-read-timeout 300 /dev/stdout
  aws lambda invoke --function-name $F --payload '{"identifierExposure":true}' --cli-binary-format raw-in-base64-out --cli-read-timeout 300 /dev/stdout   # where full identifiers already sit: kinds and counts, never values
  ```
- **Protected identifier keys** (`identifiers.js`): versioned household keys as `IDKEY#<version>` in the journal table (so in every checkpoint), wrapped by the KMS key and to every active recovery key, never in the clear; each with a synthetic canary. Hashing uses the newest version; matching tries every version; a version is never deleted (retire stops new hashes only; the newest can't be retired). They are re-wrapped with every recovery re-wrap, and the restore drill verifies their canaries from the restored journal. `aws lambda invoke --function-name $F --payload '{"identifierKeys":{"action":"verify"}}' ...` (also `init`, once, and `rotate`). No identifier is hashed or imported until these keys pass recovery verification and you authorize it.

**Connections** (🧰 Items → 🔌 on an item; FUTURE_ARCHITECTURE §18.21): your physical network and power topology. Pick Network, Power or PoE, whether the item provides to or gets from the others, the medium, then any Personal Items (search, several at once): one journaled decision (`item-links`) for the batch. Each connection is stored once, oriented upstream → downstream, and shown from both ends; the same one again is reported; a link back the other way or closing a loop is refused, and for network can be added as a redundant physical link (**Add as redundant link**); power loops never. Removing keeps its history. `POST /pending/graph/items/links` `{ add: [{ type, via, from, to, redundant? }], remove: [id] }`; the plan (`GET …/items/plan`) lists them as `links`. Nothing is imported, Inventory isn't touched, and outage analysis is Stage 3.4.

### Protected values: masking and reveal (FUTURE_ARCHITECTURE §18.17)

`masking.js` (one detector, also used by the item plan and the exposure assessment): hardware identifiers (a note's `serial` field; MAC addresses, IMEI, ICCID, VIN and labelled serials in any text) show as `••••1234`; authentication secrets (password, PIN and code fields such as `wifi_password`; inline "door code: …"; everything in an access record but where it is) show as `••••••`.
- **Where:** `GET /data`, `/archetype`, `/person` and the calendar feed (API Lambda), the Inbox list and review log (pending Lambda), and every model prompt (`llm.converse`, the one place all calls pass through). Search, PDF exports and sharing work from `/data`, so they inherit it. Responses list what was masked as `_masked: [{ path, kind }]`.
- **Writes never store a masked value:** `PATCH /events/{id}` restores originals (`masking.restore`): an unchanged masked field keeps the stored value, masked parts of an edited text are put back in place, a new value is taken, and a token that can't be traced to the stored value is refused (409). Inbox decisions sent from a masked card get their values back from the stored email, or are refused. Model answers that become records (notes import, fill from images, bill extraction, Ask add, the Inbox mapper) get your own values back with `unmask`; the model only ever saw tokens.
- **Stale and concurrent edits:** restoration only ever uses the record as stored at write time, the same record and the same field, so a stale tab can't bring back an outdated value; a stale token that no longer matches is refused (409, code `masked`). Every save is conditional on the record's version (Record integrity below), so the original restored is always the one stored at the version the edit was based on. Inbox decisions restore only from that item's own email (`masking.restoreFromSource`), each value once; model answers only from their own request (`unmask`).
- **Images and PDFs aren't masked** (FUTURE_ARCHITECTURE §18.19): fill from images, bill extraction and travel help answer 428 with a one-time `consentId` (a `CONSENT#` item bound to you, the route and the hash of the exact attachment bytes). The app asks you; only your yes resends with that id, which the route consumes by a conditional delete (single use, within 10 minutes, the same bytes) and passes on as proof; `llm.converse` re-hashes the attachments it is about to send and refuses any image or PDF without a matching proof. Unanswered consents are removed after 10 minutes; nothing is remembered.
- **Reveal:** the Show button on a masked note field or body (`POST /pending/graph/reveal`, owner only, `Cache-Control: no-store`): journaled as `protected-reveal` with the record, field and kind, never the value; shown for 30 seconds.
- **Unchanged:** stored records and emails (the evidence), backups and checkpoint exports (they read the tables, lossless), images, and the monitoring configuration (the door's hardware address stays where monitoring needs it). Images and PDFs sent to a model aren't masked (only text can be).

### Record integrity: versions, deletion markers, restore (FUTURE_ARCHITECTURE §18.20)

Every record in the main table (`EVENT#`, `TRAVELER#`, `VISA#`, `CURRENCY#`) is written only through `cdk/lambda/records.js`, from the app (`index.js`), the mail pipeline and automatic processing (`pending.js`), modules (Core's versioned writer) and the card importer alike; `test_records.js` audits the source for any writer that bypasses it.
- **Revisions:** every successful write stamps a new opaque `rev` (random, so two writes in the same millisecond still differ) beside `updatedAt`. A record from before revisions is identified by its `updatedAt` (`u.<time>`) until its first write. `GET /data` sends each record's version as `_v`.
- **Saves from the app:** `PATCH /events|travelers|visas|currencies/{id}` with `_v` (an update, written only if that is still the stored version) or `_create: <key>` (a new record; the same key again returns the same record, for a lost response or an offline replay). Refusals carry a code and the current version, never values: **409** `changed` (edited elsewhere) or `exists`, **410** `deleted` or `erased`, **428** `unversioned` (a save naming neither, which is what an app version from before this sends), **403** a save that tries to restore. `DELETE …?v=<version>` likewise. `PUT /data` (the whole-list save) is retired: **410** `retired`.
- **The app** keeps versions beside the data (`lib/sync.js`), saves one record at a time per record, only records that changed, and runs auto-pay, ride tasks and show lookups only after the server's data has loaded (never on the cached copy). A refused save is never queued: it goes to the conflicts bar under the header (`components/conflicts.jsx`), which says which record and why, with Reload; what you typed is kept on that device only, encrypted under a non-extractable WebCrypto key in IndexedDB (`lib/conflicts.js`), shown to you on request, and cleared on sign-out. The offline queue moves a refused entry there and carries on.
- **Server writers** (Inbox approvals, bill filing, balances, charges, travel credits, escalations, travel-rule reminders, passports, watches) read, change and write only over the version read; on a conflict they read the record again and recompute (`R.mutate`), so a racing app edit or another email is never overwritten. A bill filed from an Inbox item carries `sourceItemId`, and the same item is never filed twice. Your financial corrections and owner reconciliation links are refused, not recomputed, if the account changed (re-run the dry run).
- **Deletion markers:** a delete writes `DELETED#<KIND>#<id>` in the same transaction (when, by whom, through what, the last revision; never content). No save, create, offline queue, automation, import or Inbox approval brings a marked record back.
- **Restore:** only your decision. ⋯ → Restore (a backup file) calls `POST /pending/records/restore`: one journaled `records-restore` decision (ids only); deleted records come back under it, records already there are kept as they are, erased ones and ones holding masked values are refused. An Inbox undo of an approval that deleted a record restores it under the undo command's decision. Markers keep the history of deletions and restores.
- **Erasure** (`records.erase`, your journaled decision) removes the record and marks the marker erased: nothing restores it afterwards, including recovery from backups.

**Real DynamoDB check** (synthetic partition `USER#synthetic-integrity-<run>`, everything deleted at the end, `expiresAt` as a backstop): `RECORDS_LIVE_TABLE=tripdeck NODE_PATH=<an install of @aws-sdk/client-dynamodb>/node_modules node --test cdk/lambda/test_records_live.js`.

**After deploying this, reload LifeDeck on every device:** an app version from before gets 428 on its next save (nothing written) and shows its generic error until reloaded; its queued offline edits then go to the conflicts bar.

**Pausing writes (maintenance).** Every writer of records runs in the API Lambda (`tripdeck-api`: app saves, watches, escalations) or the pending Lambda (Inbox, the 5-minute automatic run, restores). Zero concurrency on both stops every write; the app shows its cached data as offline and keeps edits in its offline queue (they come back as conflicts, never as overwrites); mail keeps arriving in the Inbox table (the ingest Lambda writes no records); throttled scheduled runs are retried by Lambda for up to 6 hours. (A per-method API Gateway throttle is not enough: the authorizer answers before it.)
```bash
P=TripdeckStack-TripdeckPendingLambdaBDF5DF4C-4i2upRrGFK3n
aws lambda put-function-concurrency --function-name tripdeck-api --reserved-concurrent-executions 0
aws lambda put-function-concurrency --function-name $P --reserved-concurrent-executions 0
# resume
aws lambda delete-function-concurrency --function-name tripdeck-api
aws lambda delete-function-concurrency --function-name $P
```
Deploys of record-writing code run paused: pause, `cdk deploy`, confirm every function has the new code (`aws lambda get-function --function-name … --query Configuration.CodeSha256`: the five functions share one asset), resume, `./deploy.sh` at once.

**Rollback.** Server code older than `records.js` (5a51f00 and before) doesn't check versions or markers, so it is never run with writes on:
- **Frontend only** (the app misbehaves, the server is fine): redeploy the previous frontend. Safe: an older app sends the `_v` it received, so its edits are still version-checked; its creates are refused (428) and stay in its queue.
- **Server:** fix forward. If the older server must run, pause writes first and keep them paused while it runs; deploy a fixed version with `records.js` before resuming. If writes ever ran on older code, before resuming run the read-only audit (`NODE_PATH=… node tools/records/reconcile_markers.js --audit tripdeck`): it lists records present that a marker says are deleted, for your decision (nothing is changed automatically). A version token covers `updatedAt` as well as `rev`, so edits the older code made are still detected as changes afterwards.

### Prepaid accounts and automatic replenishment (E-ZPass and the like)

`cdk/lambda/prepaid.js` reads what a prepaid account's email is for, not who sent it or its amount:
- **Settings notice** ("adjusting your replenishment amount from $40 to $30"): the Inbox proposes the change on the matched account (by the account number on file, else the provider's name; ambiguous means yours to pick): top-up amount, previous amount, balance threshold, review interval, effective date and review period when stated. Never a bill, never automatic. Confirming records `replenish` on the account through the record writer (earlier settings kept in `replenish.history`, the email named in `replenish.source`), journaled as your decision, undoable. A notice whose settings are already on file is a dismiss.
- **Top-up** ("your account has been replenished $30, card ending 1234, transaction ZP…"): filed on the account as prepaid funding (`prepaidFunding`, `sourceItemId`, the provider's `reference`, the card in its notes). A duplicate only on evidence: the same email, or the same transaction reference. The same amount the same day without that is a proposal for you (two real top-ups both stay; never merged).
- **The card's charge for it** stays an ordinary card purchase (both records kept). Counted once: the reconciler links it (`prepaid-funding-v1`) when the match is unique and the card verified; until then the card importer, finding exactly one top-up for one charge of that merchant (same amount, a day before to three days after), counts it through the top-up and labels it `unresolved, awaiting reconciliation`; with more candidates either way it links nothing, the charge stays in card spending and the month's card bill says it may also be a top-up (unresolved). The app tags top-ups `card linked` or `card unresolved`.
- **Toll activity**: kept on the account (`prepaidActivity`: the email's sender, subject and amount, once per email) as the record of what the balance paid for; never an expense.
- **Anything else from a prepaid account** (wording LifeDeck doesn't recognize) is a proposal only, never a bill by itself.
- **The card importer runs from its own copy** (`~/Library/Application Support/card-import/card_import.py`, hourly, LaunchAgent `com.<user>.card-import`), not from the repo: a change to `tools/card-import/card_import.py` is live only when copied there. Install: keep the old copy beside it (`card_import.py.<commit>.bak`), copy the new one in under a temporary name and `mv` it over (an hourly run never sees half a file), check its SHA-256 against the commit, and watch the next run in `~/Library/Logs/card-import/stdout.log`. Before installing, a dry run of each version (no `--write`) against the live data shows the difference.
- **Rollback compatibility:** the server and the importer can roll back separately. An older importer with the current server counts a top-up's card charge in card spending as well as the top-up (it doesn't know top-ups), so roll the importer back only while no unreconciled top-ups exist, or roll both back together; an older server with the current importer is safe (no top-ups are filed, the importer finds none). Server rollbacks stay under the record-integrity rules (no pre-`records.js` server with writes on).
- **Learning** is per purpose (the history key ends `|prepaid-config`, `|prepaid-charge`, `|prepaid-usage`): rejecting a notice teaches nothing about the sender's top-ups, and a notice that changes something is always shown to you.
- The account panel shows the settings (**Prepaid · automatic replenishment**) and tags top-ups.

### Module API pilot (Personal Items; FUTURE_ARCHITECTURE §19a)

`cdk/lambda/modules/`: the in-process contract `lifedeck.module/1.1` (`contract.js`: manifest, health, query, refs, export, and command only by declared capability; contract and implementation versions apart; a registry that requires exactly one authoritative implementation per domain; Core's context, whose writer refuses every write in shadow; semantic comparison by permanent reference; the cut-over gate). 1.1 (record integrity, §18.20): every record a query returns carries its `version`, and a live write goes only through Core's versioned writer (`c.writer`: an update or removal names the version it was based on, a create its idempotency key; otherwise 428). A 1.0 implementation still reads, but never writes live and can't be a cut-over candidate. The first two implementations of the `personal-items` domain:
- `inventory-native@1.1.0` (V1, authoritative): today's Inventory, read-only through the module (Inventory's own app paths stay its writer), each answer with its Inventory record's version;
- `items-graph@0.2.0` (V2, prepared): graph-backed items, never authoritative; its one command (`setStatus`) only says what it would write in shadow, and live it is refused while it isn't the writer.

Shadow comparison (read-only, counts only): `aws lambda invoke --function-name $F --payload '{"moduleShadow":true}' --cli-binary-format raw-in-base64-out --cli-read-timeout 300 /dev/stdout`. Until Personal Items are imported V2 is empty, so the comparison shows V1's records as `onlyIn.a`; that is expected. Authority moves only through `cutoverGate` (contract tests, equivalent comparisons, a proven rollback) and then your separate decision.

### Identity review and import (Stage 3.1)

**Systems → Identity review** shows what LifeDeck's records would become in the graph (`graphimport.js`), group by group:
- the registry;
- household and travellers, with the cardholder link;
- the card-payment account;
- subscriptions;
- income sources;
- bill accounts and merchants;
- memberships with a number;
- memberships without one.

How it works:
- **Confirm or Hold** is your journaled decision on that group, for the plan as shown (its hash); a confirmation never carries over to a plan that changed.
- **Personal details** (names, dates of birth, phones, member numbers) never appear in the review. They are read from their source only at import, sealed under the household's keys.
- **Proposals only:**
  - a second cardholder is proposed from records that name them (the card's spending account and a statement line), never guessed, for you to confirm;
  - holding a card is not owning the credit account, whose owners stay unknown until you say;
  - a card's rewards programme is proposed as earned by its credit account;
  - memberships are never merged; one without a number is kept as a proposal but never matched to statements.
- **Import** (`POST /pending/graph/import`) writes nothing until the recovery gate is open. The gate (`POST /pending/graph/gate`, or Systems → Recovery keys) opens only when **two independent recovery keys** have each passed a possession and a recovery check and cover every live data key, **and** you state that your offline copies are made and each verified. Then the import writes only the groups you confirmed, in order, each under one decision naming every fact it establishes.
- **Unresolved items:** they wait without holding back the rest, and a rerun writes nothing twice.
- **Reviewing before the gate opens.** You can confirm or hold groups at any time, from any device (Systems → 🪪 Identity review). Each confirmation is recorded against that group's exact plan hash. If the plan changes, it lapses and asks for review again. Nothing is imported until the recovery gate is open and you run the import.
- **No merchants** (your decision of 12 Dec 2026): bill accounts are `bill_account` entities, and an account's name is never a merchant. Merchant discovery is a separate, later step, from verified card transactions, receipts and commercial relationships, with its own owner review (`FUTURE_ARCHITECTURE.md` §6.4b).
- **Unchanged:** existing records and write paths; rule subjects stay as they are until Stage 3.2.

### Erasure by crypto-shredding (Stage 3.0b)

Every household except the plaintext `synthetic-drill` seals each version's content under its own record's data key (`cdk/lambda/keyring.js`): one per entity and one per relationship, AES-256-GCM.
- **Keys:**
  - **The KEK:** one KMS key (`alias/tripdeck-graph-kek`, yearly rotation), never one per entity, wraps every data key.
  - **The recovery keys:** each data key is also wrapped, separately, to every active offline recovery key of yours (X25519, one per device; see *Your offline recovery keys*). Any one of them recovers on its own.
  - **The key table:** `tripdeck-graph-keys` holds only wrapped keys. It has point-in-time recovery and deletion protection, and is **never** in the long-term exports.
  - **The escrow:** a daily export (05:30 UTC, `backup.js` `escrow`) goes to `tripdeck-key-escrow-<account>`, kept 35 days and no longer (your decision of 12 Dec 2026). Only the account root can delete there or change its lifecycle.
- **Aliases** are blind indexes (an HMAC of the value under the household's lookup key, versioned in the key table). The value is sealed under the entity's data key.
- **Erasure** (`graph.erase({ entityId } | { personId })`) needs your explicit decision for that scope. Synthetic households may be erased by the system for drills. Nothing exposes erasure to agents or the automatic run. In order:
  1. Your decision is recorded.
  2. An entry goes into the erasure ledger (`s3://tripdeck-backups-<account>/erasures/`, hash-chained, each entry written only if absent, root-only delete).
  3. The data keys are deleted from the key table.
  4. Live content, observations and aliases are removed.
  5. Every record is sealed with an `erased` version (ids, type and dates only).

  A person's erasure covers them and everything that is their own information (`ownership.subjectPerson`), plus every relationship touching them. Things they co-own stay; only their link to them goes.
- **Two states**, from the ledger (`{"graphErasureDrill":{"action":"status"}}` for the drill household):
  - **access denied:** from the erasure on. Every loader refuses the keys, but copies of them still exist in point-in-time recovery and the escrow for up to 36 days.
  - **permanently erased:** recorded by the daily check (`erasureComplete`, 06:45 UTC) only once the window has passed **and** no escrow object from before the erasure remains. Then no copy of the key exists, and every copy of the content (point-in-time recovery, checkpoint exports) is ciphertext under a key that doesn't exist.
- **Restores, migrations and offline recovery** consult the ledger, which is outside every restorable table, so an erased key is refused even if a restored table still holds it. After any restore, run `replayErasure` with the ledger before use.
- **Lookup-key rotation** (yearly, and after any suspected compromise; `rotateLookup`):
  - every alias moves to a new index with its whole history (no new identity, no lost match);
  - the old version is denied in the ledger;
  - old index entries in exports become unlinkable once no copy of the old key remains.

**What is cryptographic and what is not:**

| Guarantee | Kind |
|---|---|
| Erased graph content (every version, every export, point-in-time recovery) unreadable once permanent | cryptographic (no copy of the data key exists) |
| Erased aliases unlinkable in old exports after a lookup-key rotation has completed | cryptographic, after the window |
| A restored key refused before the window passes | access control and procedure: the loader checks the ledger; `replayErasure` after every restore |
| The ledger can't be rolled back | operational: versioned S3, write-if-absent, root-only delete, hash chain shows any change |
| Only you erase a real household; agents never | access control: server-side checks; no route exposes it |
| Envelope metadata (ids, type, dates, endpoints) kept as audit | by design, not erased; protected facts belong in sealed attributes |
| Inbox rows, main-table records, evaluation cases, the mail archive | operational: `erasure.coordinate` lists the steps; their exports need a break-glass purge |

**Your offline recovery keys** (required before any real graph data). One per device, each made **on** that device; only its public key ever reaches LifeDeck. No private key moves between devices, and none goes to AWS.

The registry (`cdk/lambda/recoverykeys.js`; `RECOVERYKEYS#owner` in the intel table, every version kept as `RECOVERYKEYSV#owner#<v>`, every change your journaled decision) and Systems → Recovery keys:
- **pending:** registered; nothing is wrapped to it. A **possession check** (a secret wrapped to it exactly as data keys are; the device answers with the secret's fingerprint, which only the key can produce) makes it
- **active:** every new data key is wrapped to it, and the **re-wrap** (in the Lambda: the KMS key unwraps each live data key in memory, it is wrapped to the new public key and zeroed; counts only are logged) gives every live key a wrap for it. Erased keys are never re-wrapped: the ledger is checked, and a write only replaces an item that still exists as it was read. A **recovery check** then reads a freshly stored live key back through this key's own wrap.
- **revoked:** nothing new is wrapped to it, and the re-wrap removes its wraps from the live key table. The last active key can't be revoked, nor one whose removal leaves no key that has passed a recovery check. A revoked key is never registered again.
- **replacement:** register the new key naming the one it replaces; once the new key is active and covers every live key, the old one is revoked by itself.

The re-wrap also runs every day with the erasure check (06:45 UTC), and on demand: `aws lambda invoke --function-name $F --payload '{"recoveryRewrap":{"dryRun":true}}' --cli-binary-format raw-in-base64-out /dev/stdout` (coverage only).

**The checks, on the device that holds the key.** In the app: *Open on this device* (below). On the command line: `lifedeck_verify.py` is served at `https://<your LifeDeck address>/recovery/lifedeck_verify.py` (source `app/public/recovery/`): standard-library Python, and `openssl` opens your key. It prints nothing secret.
1. In Systems → Recovery keys, choose *Possession check* (pending key) or *Recovery check* (active key), then *Copy check*.
2. On the device, in the key's folder:
   ```
   pbpaste > check.json
   python3 lifedeck_verify.py prepare check.json
   openssl pkeyutl -derive -inkey <private key file> -peerkey check-epk.pem -out check-shared.bin
   python3 lifedeck_verify.py answer check.json check-shared.bin
   ```
   The `openssl` step asks for the key's passphrase. The last step deletes `check-shared.bin` and prints a 16-character answer.
3. Paste the answer into LifeDeck.

**Passphrases in Apple Passwords** (two entries, `LifeDeck — Mac Recovery` and `LifeDeck — iPhone Recovery`; Apple Passwords is end-to-end encrypted). Never put a key file or its contents in Apple Passwords. Never type or paste a passphrase into a chat, an AI assistant, a terminal command line or a note outside Apple Passwords. Pause any clipboard-history app while you do this.

*Mac* (the passphrase is in the login Keychain as `lifedeck-graph-recovery-passphrase`). In your own Terminal window, not through an assistant:
1. Run `security find-generic-password -w -s lifedeck-graph-recovery-passphrase | tr -d '\n' | pbcopy`. It prints nothing; the passphrase is now on the clipboard.
2. In Passwords, choose **+** (New Password):
   - Title (website or label): `LifeDeck — Mac Recovery`
   - User name: `recovery key <key id>`
   - Password: paste with ⌘V
   - Notes: `Opens the Mac recovery key file (~/.lifedeck/recovery/lifedeck-recovery-private.pem) and its offline copies. The key file is not stored here.`

   Save.
3. Run `pbcopy < /dev/null` to clear the clipboard.
4. Check the entry: in Passwords, choose *Copy Password*, then in Terminal run `[ "$(pbpaste)" = "$(security find-generic-password -w -s lifedeck-graph-recovery-passphrase)" ] && echo same || echo DIFFERENT; pbcopy < /dev/null`.

*iPhone:* made in step 2 below, before the key, so the passphrase only ever goes from the generator to Apple Passwords and the `openssl` prompt.

**The iPhone key, in the app** (Safari 17 or later; the stricter command-line way follows):
1. On the iPhone, in LifeDeck, go to Systems → Recovery keys → **Create a key on this device**. The recovery-key page opens in a new tab (`/recovery/key.html`).
2. **Passphrase:** tap the passphrase field and accept Safari's **Strong Password**. Safari saves it to Passwords under your LifeDeck address with the user name `LifeDeck — iPhone Recovery`. Then **Create key**. Safari makes the key with WebCrypto; nothing leaves the phone.
   - If Safari doesn't offer to save it, create the Passwords entry before you continue (Title `LifeDeck — iPhone Recovery`, the passphrase, and a note naming the key file). Don't continue until it is saved.
3. **Save key file → Save to Files → On My iPhone** (a folder such as LifeDeck), never iCloud Drive. The file is `lifedeck-recovery-<key id>.pem`: a passphrase-encrypted PKCS#8 key (PBKDF2-HMAC-SHA256, 600,000 iterations, AES-256-CBC), the same format `openssl` writes and reads.
4. **Open and confirm:** pick the saved file; Passwords fills the passphrase. This proves the saved copy and the passphrase both work before LifeDeck relies on the key. Only then does the page hand the public key back to the LifeDeck tab.
5. Back in LifeDeck, the public key is filled in. Device: `iPhone`. **Register**. Put the key id in the Passwords entry's notes.
6. **Possession check → Open on this device**, pick the file and press *Open the check*. The answer is handed back; press **Submit**. Then **Recovery check** the same way. After the possession check the key is active and every live key is re-wrapped to it.
7. **Offline copy:** in Files, copy the key file from On My iPhone to a USB-C drive, never to iCloud Drive. Check the copy by running a recovery check and picking the copy on the drive. Keep the drive apart from the phone.

The page has one inline script and one inline style, allowed by hash, under a Content Security Policy that forbids every network request (`connect-src 'none'`), forms, framing and any other script; CloudFront sends the same policy as a header for `/recovery/*` (`tools/graph-recovery/csp.js`). It uses the browser's own WebCrypto and `crypto.getRandomValues`, no libraries. It stores nothing (no local storage, cookies or logs) and hands back to LifeDeck only the public key and check answers, by `postMessage` to the same-origin tab that opened it. `node --test tools/graph-recovery/test_recovery_page.js` checks that OpenSSL reads its keys and it reads OpenSSL's, that it answers LifeDeck's real checks, and that a key it made recovers LifeDeck's wraps with only Node or OpenSSL.

**The risk of making or using a key in the app.** The page is served by LifeDeck's own CloudFront and S3, in the same AWS account the key exists to recover *without*. Anyone who controlled that account could replace the page with one that sends your key and passphrase elsewhere the next time you open a key file in it (when making it, or at a check). The CSP doesn't help there: they would change it too. The command-line way doesn't have this exposure, because `openssl`, not LifeDeck's code, opens the key. To keep it small:
- Make the key in the app once, then run later checks with the **offline tool** or the command line.
- If you ever suspect the AWS account was compromised, treat every key opened in the hosted page since then as exposed: revoke and replace it (table below).

**The offline tool** is the same page as a file: Systems → Recovery keys → *Download the offline tool* (`lifedeck-recovery-tool.html`). On a Mac, open it from Finder in Safari or Chrome; it runs with no network (its own CSP forbids it) and answers a pasted check. Verify it before relying on it, against a source outside AWS: in a clone of this repository from GitHub, `git show <commit>:app/public/recovery/key.html | shasum -a 256` must equal `shasum -a 256 lifedeck-recovery-tool.html`. The tool is deliberately one readable file. On the iPhone, the offline equivalent is a-Shell with `lifedeck_verify.py`: Files won't run a downloaded page's script.

**The iPhone key, in a-Shell** (free, App Store; everything runs on the phone, offline is fine):
1. In a-Shell, run `openssl version`. It must be OpenSSL 1.1.1 or later, not LibreSSL. Then:
   ```
   mkdir -p ~/Documents/lifedeck-recovery && cd ~/Documents/lifedeck-recovery && pwd
   ```
   `~/Documents` is *On My iPhone ▸ a-Shell*, which isn't synchronized. The path must not contain `Mobile Documents` or `iCloud`; if it does, stop.
2. **The passphrase:**
   1. Run `openssl rand -base64 24 | tr -d '\n' | pbcopy`. It prints nothing and copies a random 32-character passphrase.
   2. In Passwords, choose **+**:
      - Title: `LifeDeck — iPhone Recovery`
      - User name: `recovery key (iPhone)`
      - Password: paste
      - Notes: `Opens On My iPhone ▸ a-Shell ▸ lifedeck-recovery ▸ lifedeck-recovery-iphone.pem and its offline copy. The key file is not stored here.`

      Save. Keep the passphrase on the clipboard for step 3.
3. **The key:** run `openssl genpkey -algorithm X25519 -aes-256-cbc -out lifedeck-recovery-iphone.pem`. Paste the passphrase at both prompts; nothing is echoed. Then:
   - Run `pbcopy < /dev/null`.
   - Run `head -1 lifedeck-recovery-iphone.pem`. It must say `-----BEGIN ENCRYPTED PRIVATE KEY-----`.
4. **The public key:**
   1. Run `openssl pkey -in lifedeck-recovery-iphone.pem -pubout -out lifedeck-recovery-iphone-public.pem`. Paste the passphrase from Passwords, then run `pbcopy < /dev/null`.
   2. Run `curl -O https://<your LifeDeck address>/recovery/lifedeck_verify.py && python3 lifedeck_verify.py pubkey lifedeck-recovery-iphone-public.pem`. It shows the public key and its key id.
   3. Run `pbcopy < lifedeck-recovery-iphone-public.pem`. This is the public key only.
5. **Register it:** in LifeDeck (Safari), go to Systems → Recovery keys → Register. Device: `iPhone`; paste the public key. The key id shown must match step 4. Put the key id in the Passwords entry's user name.
6. **Possession check**, then **Recovery check** (the three steps above, with `-inkey lifedeck-recovery-iphone.pem`). After the possession check the key is active and every live key has been re-wrapped to it.
7. **Offline copy:**
   1. In Files, go to On My iPhone ▸ a-Shell ▸ lifedeck-recovery, and copy `lifedeck-recovery-iphone.pem` to a USB-C drive, never to iCloud Drive.
   2. Check the copy: in a-Shell, run `pickFolder`, choose the drive, and run a recovery check with `-inkey` pointing at the copy.
   3. Keep the drive apart from the phone.

   An iCloud *device backup* of the phone includes a-Shell's files. The key in it is encrypted by its passphrase, and the backup is end-to-end encrypted only with Advanced Data Protection on.


**Temporary gate exception** (while you can't make offline copies, e.g. travelling; your decision; at most 14 days, normally 10). It never counts as offline copies: they stay outstanding and the permanent gate still needs them.
1. **A backup copy of each key**, the same key under its own passphrase:
   - *iPhone key:* Systems → Recovery keys → **Make a backup copy** (the key page). Pick the key file, enter its passphrase, then set a new one; save it in Passwords as its own entry (`LifeDeck — Temporary Backup (<key id>)`). Then **Share or save the backup copy → Mail**.
   - *Mac key, from the iPhone alone* (`tools/graph-recovery/mac_backup.js`; whoever operates the Mac runs the two commands, nobody needs its screen):
     1. On the Mac: `node tools/graph-recovery/mac_backup.js start https://<your LifeDeck address>` makes a one-time key (`~/.lifedeck/recovery/backup-session.pem`, owner-only, good for an hour) and prints a link.
     2. On the iPhone, open the link (the key page's *Mac key backup*). Accept Safari's strong passphrase and save it in Passwords as `LifeDeck — Temporary Backup (Mac key)`, then **Make the request** and send the request text back. It carries the passphrase sealed to the Mac's one-time key (LifeDeck's wrap format), so whoever relays it can't read it. **Keep the tab open.**
     3. On the Mac: `node tools/graph-recovery/mac_backup.js finish '<request>' <images bucket>`. It opens the passphrase in memory, re-encrypts the key under it (`change_passphrase.js`: PBKDF2-HMAC-SHA256, 600,000 iterations, AES-256-CBC), with the current passphrase from the login Keychain, seals the copy to the tab's own key, uploads it to `recovery-relay/` for a 15-minute link and deletes the one-time key. It prints only the key id and the link.
     4. On the iPhone, open the link (Safari downloads the sealed file; even if it lands in iCloud Drive it can't be opened without the tab), pick it under *Open the copy*: the tab opens it, checks it is the Mac key and opens with your backup passphrase. **Share or save the backup copy → Mail.**
     5. On the Mac: `node tools/graph-recovery/mac_backup.js cleanup <images bucket> <session>` deletes every version of the relay file.

     Nothing secret is printed or logged; the passphrase exists unsealed only in the tab and in the Mac process's memory. Where someone else operates the Mac, this, like the Keychain passphrase already there, rests on the script doing only that; the request and the reply are sealed to keys it never shows. Alternatively, on the Mac itself: `node tools/graph-recovery/change_passphrase.js ~/.lifedeck/recovery/lifedeck-recovery-private.pem ~/.lifedeck/recovery/lifedeck-recovery-mac-backup.pem`, then email that file and delete it.
2. **Send each to yourself from a mailbox outside Apple** (your ISP account, with From: set to it), never from iCloud, so the copies and their passphrases are with different companies. Never put a passphrase in the email. If you used `change_passphrase.js` on the Mac, delete its `-backup.pem` once sent.
3. **Backup check** each key: Systems → Recovery keys → *Backup check* → save the emailed attachment to Files (On My iPhone), *Open on this device*, pick that saved copy and enter the backup passphrase → Submit. Delete the saved copy afterwards. The journal records that it opened (proof) and that it was the emailed copy (your statement).
   At least one key's backup must pass (your choice, 12 Dec 2026): a key without one stays on its own device only for the exception, recorded as `withoutBackup` with that risk.
4. Within 24 hours of the checks: tick *I accept these risks*, name where the copies are, **Grant 10-day exception**. The journal (`graph-gate-exception`) records the expiry, the backups, `offlineCopies: 0`, `offlineCopiesOutstanding: true` and the risks:
   - a backup copy is protected only by its own passphrase;
   - an emailed copy can't be reliably deleted: treat it as permanent, and if its passphrase is exposed, revoke and replace the key;
   - that the checked file was the stored copy is your statement;
   - offline copies are not made; losing a device and its backup together loses that key;
   - at expiry imports stop; imported data stays.
5. Imports are allowed until the expiry. The daily check (06:45 UTC) emails reminders (the LifeDeck alerts topic) 3 days and 1 day before, and at expiry closes the exception (`graph-gate-exception-expired`). The import refuses at the expiry instant either way.
6. Back home: make the two offline copies, verify each, and open the recovery gate (offline copies verified). That replaces the exception (`supersedes` names it).

**The identity import runs in the background** (it takes a minute or two; Identity review shows "Importing…", then each group's result). `IMPORTRUN#home` in the intel table is its lock (a 10-minute lease) and its last result: one import at a time. A re-run adds nothing already there: entities by their import alias, links by an active link of the same type between the same two entities (`graph.hasEdge`, envelopes only).

**Leftovers of overlapping imports** (12 Dec 2026: two runs overlapped before the lock existed): Identity review lists duplicate links (same type, same two entities; the first kept) and entities no import alias names, from the envelopes alone (`graphimport.duplicates`). **Close them** is your decision (`graph-import-cleanup`): each is closed with a new version, its history kept, never deleted. Read-only preview: `aws lambda invoke --function-name $F --payload '{"graphImportCleanupPreview":true}' --cli-binary-format raw-in-base64-out /dev/stdout`.

**A gate decision recorded in error** (e.g. the permanent gate opened without the USB copies): Systems → Recovery keys → **Withdraw (recorded in error)**, with the reason. Your decision `graph-recovery-gate-withdrawn` closes the gate and names the decision it withdraws; that decision stays in the journal. The permanent form appears only after ticking *I've made the offline (USB) copies*.

**Yearly:**
- Run a recovery check for each key.
- On the Mac, run `node tools/graph-recovery/recover.js --escrow <a downloaded escrow export> --erasures <the downloaded ledger> --key <copy>` against each Mac copy. Any one key is enough: each opens only its own wrap. It must report every live key recovered and none failed.

**Losing or compromising a key:**

| What happens | Consequence | What to do |
|---|---|---|
| One key lost (device gone, file deleted, passphrase forgotten) | Nothing is lost: the other key, and this account's KMS key, still recover everything | Revoke it, make a replacement on a device you hold, register it naming the lost key, and pass both checks. Until then you have one key, so the gate's two-key condition no longer holds for new imports |
| Both keys lost | Recovery **outside this AWS account** becomes impossible; inside it, KMS still reads everything | Make two new keys at once. The re-wrap covers every live key. Escrow exports from before still carry only the old wraps until they expire (35 days) |
| A passphrase exposed, key file not | No effect on its own | Re-encrypt the file under a new passphrase (Mac: `change_passphrase.js`; iPhone: `openssl pkey -in old.pem -aes-256-cbc -out new.pem`), then update the Apple Passwords entry |
| A key file exposed, passphrase not | Protected by a random 192-bit passphrase (iPhone) or the Mac's random one | Replace the key when convenient |
| A key **and** its passphrase exposed | Whoever has them can open data keys only from a copy of the key table: a key-escrow export, a point-in-time restore or the live table. All of these are inside your AWS account | Revoke at once (its wraps leave the live table immediately), then register a replacement. Copies made before the revocation keep its wrap up to 35 days. The data keys themselves are unchanged by revocation, so fully closing the exposure would also need the data keys rotated (content re-sealed under new keys). That isn't built; it would be a separate change |
| A device lost with its key on it | Treat as exposed until you know otherwise | Revoke and replace |
| LifeDeck's hosted site may have been altered (AWS account compromised) | A key opened in the hosted recovery page since then may be exposed with its passphrase | Revoke and replace each such key, making the replacements with the command line or a verified offline tool |

**Recovery into a replacement AWS account:**
1. Deploy the stack.
2. Download the latest escrow export and the erasure ledger.
3. Run `recover.js … --kms-key <new KEK ARN> --out keys.json`. Erased keys are refused.
4. Import `keys.json` into the new key table, and import the latest checkpoint (graph, journal, main, Inbox).
5. Replay the erasure ledger, then run `graphVerify`.

## Governed execution (Release D, shadow)

What your authorized rules **would** do with each Inbox item: worked out on every 5-minute run and recorded, never done. The code is `cdk/lambda/execution.js` (pure) and `execstore.js` (intel table), called from `releaseDShadow` in `pending.js`.

**Nothing executes.**
- `LIVE_EXECUTION` is false, and a grant can only be made in `shadow` mode; `live` is refused (403).
- The shadow pass never calls a handler, a command or an Inbox write.
- Every rule version keeps `executes: false`.
- Live execution is Release E, separately authorized.

**For each item, in order** (any failure leaves the item to you):
1. **Controls.** `INBOXAUTO.data`:
   - `master` (off stops every automatic action, the legacy kinds included; the kinds are kept as you set them);
   - `execution.mode` (`shadow` or `off`);
   - `execution.families` (one switch per family).

   Each part is saved only when sent, and journaled (`auto-settings`).
2. **Mandatory exclusions.** Safety, security, action-required, financial-alert and uncertain messages never execute. They get their attention family (A1–A3, notify now).
3. **Layers.** The plan is split into processing (P1–P3), routing (R1–R4), attention (A1–A4) and execution (B, always yours).
4. **Subjects.** Each is resolved and verified:
   - **P1:** the card, from the registry;
   - **R1:** that card's credit account;
   - **P3:** the line, and only with an adapter, the line named in the email, and the line's last amount (a price change is yours);
   - **R4:** the member, only when the email names its member number.

   Unresolved or unverified items wait for you.
5. **Your preference rule** for that family and subject (`families.matchRules`: ceilings, exclusions, the linked record's rule).
6. **The grant.** One you recorded for that exact rule version, or a simulated one: the rule's own ceiling, 10 a day, 60 a month, 90 days from the version. Last-moment checks, each of which leaves the item to you:
   - **rule changed:** the rule's version or hash differs from the grant's (a recorded grant for an older version never falls back to a simulated one);
   - **status:** the grant is revoked or expired, or the rule is retired;
   - **suspended:** the rule is suspended;
   - **decayed:** confidence has fallen below 0.5 (it halves every `halfLifeDays` since you last confirmed);
   - **changed circumstances:** the subject no longer verifies, the card was replaced or closed, or the issuer is different.
7. **Conflicts.** Layers that agree may all apply; two destinations are yours.
8. **Sampling.** 1 in 10 of what would execute goes to you anyway (deterministic per item and rule).
9. **Usage.** The reservation (`RES#<grant>#<planId>`) and the day and month counters (`USE#…`) are written in one transaction, each counter conditional on its limit. Concurrent items can never together pass a limit, and the same plan is reserved once.

**Records** (intel table, never evidence, no TTL):
- `EXEC#<itemId>`: the latest shadow decision for an item. It is rewritten only when the plan changes and keeps the previous result. The Inbox card shows it as "🧭 Rules (shadow, nothing done)".
- `GRANT#`, `USE#`, `RES#`: grants, usage counters and reservations.
- `SUSP#`, `RESUME#`: suspensions, and your lifting of them.
- `EXECCONF#`: your latest confirmation of a rule.
- `EXECCURSOR`: how far your decisions have been checked.

**Suspension and confirmation.** Each run reads your new explicit decisions (automatic and legacy ones never count):
- an undo, or a different decision on an item a rule would have handled, suspends that rule from your decision's own timestamp;
- agreeing confirms the rule (resets its decay);
- only you lift a suspension (`POST /pending/rules/<ruleId>/resume`, journaled).

**Rollback.** Set `execution.mode` to `off` (or turn the master switch off): every item waits for you. It doesn't turn any legacy kind back on or change the firewall's mode, and nothing automatic becomes evidence either way.

**API** (pending Lambda; grants are your journaled decisions, category `execution`):
- `POST /pending/rules/<ruleId>/grant` `{mode:"shadow", version, limits:{amountMax, perDay, perMonth, amountPerMonth?}, authorizationExpiresAt, note}`. The ceiling can't exceed the rule's, and a grant lasts at most a year.
- `POST /pending/rules/grants/<grantId>/revoke`.
- `POST /pending/rules/<ruleId>/resume`.
- `GET /pending/rules/grants` (suspensions).
- `GET /pending/rules/execution` (the report).

**Report** (`{"releaseDReport":true}`, read-only). Ground truth is your explicit decisions only; agreement with legacy automation is never counted as correct. It reports:
- accuracy of proposals, by routing family;
- safe abstention;
- incorrect proposed actions;
- potentially unauthorized proposals, recomputed independently of `decide`;
- mandatory exclusions;
- authorization, ceiling and usage refusals;
- conflicts;
- coverage;
- your review workload (including samples);
- duplicates prevented;
- suspensions;
- evidence contamination (evidence references not eligible);
- days of shadow operation.

`heldOut` replays the held-out route ground-truth cases (validated by your approved corrections; never used as development fixtures) and says, for each, whether the rules would act and whether that would be the validated filing. Development fixtures live only in `test_execution.js`.

**Observation period:** it began at the first real shadow event, 02:31 UTC on 12 Dec 2026, recorded by your decision (`EXECOBS`, `{"releaseDObservation":{"startedAt":…}}`, set once). The report shows `observation.startedAt` and `earliestReviewAt`, 14 days on.

**Release E gate** (separate authorization), all of these:
- at least 14 days of representative shadow operation;
- enough coverage of the proposed kinds;
- reviewed evaluation results;
- a successful restore verification.

Elapsed time alone doesn't satisfy it.

## Monitoring

- **AWS Health alerts** → the owner email in `cdk/config.json`, via the SNS alerts topic
- **Lambda errors** → CloudWatch alarm `lifedeck-lambda-errors` (5+ errors in 5 min)
- **Lambda slow** → CloudWatch alarm `lifedeck-lambda-slow` (p95 > 25s)
- **CloudWatch logs** → `/aws/lambda/tripdeck-api`

```bash
# Live log tail
aws logs tail /aws/lambda/tripdeck-api --follow
```

---

## If /ingest route disappears after CDK deploy
The ingest route is manually wired (not in CDK). If it disappears, re-run:
scripts/restore-ingest-route.sh (to be created)
Or follow the manual steps in session 3 notes.

## Post-CDK-deploy checklist (updated)
Everything is now fully CDK-managed — no manual steps needed after
`cdk deploy TripdeckStack`.

### Tavily API key (Watches feature)
Sourced from SSM Parameter Store (`/tripdeck/tavily-api-key`, plain
String type) via a CloudFormation dynamic reference in
`tripdeck-stack.ts`'s Lambda environment block
(`{{resolve:ssm:/tripdeck/tavily-api-key}}`) — resolved fresh on every
deploy, so it can no longer be silently wiped by a deploy running without
the key set in the deployer's shell (this is what caused the Aug 3 outage
where Watches started 500ing).

Plain `String`, not `SecureString`: CloudFormation doesn't support
`ssm-secure` dynamic references inside `AWS::Lambda::Function` environment
variables (confirmed via a failed deploy attempt) — no regression either
way, since a Lambda env var is always visible in plaintext to anyone with
`lambda:GetFunctionConfiguration` regardless of how the value got there.

To rotate the key:
```
aws ssm put-parameter --name /tripdeck/tavily-api-key --type String \
  --value "<new key>" --overwrite --region us-east-1
```
No code change or explicit redeploy needed — the *next* `cdk deploy`
of anything picks up the new value automatically (the dynamic reference
re-resolves on every deploy, not just when this parameter changes).
