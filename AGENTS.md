# LifeDeck Development

This file is the canonical development guide and operating procedure for working in this repository.

## What this is

LifeDeck (repo/stack name: Tripdeck) — a personal travel/life "operating system" on AWS. React frontend, single Lambda-backed REST API, DynamoDB, S3, Cognito, Bedrock (Claude) for AI review/extraction features. Every instance runs in its own AWS account.

Design changes, above all to automation, learning and retention, must hold to `LIFEDECK_PRINCIPLES.md`.

An optional companion project, `personal-ai-agent` (Python, its own repo), watches IMAP mailboxes, extracts travel/bill events via Bedrock, and POSTs them to this repo's `/ingest` API as pending approval items that show up in the app's inbox (`app/src/components/PendingApprovals.jsx`, `cdk/lambda/pending.js`). If you're tracing where an event "came from" before a user manually added it, that pipeline is the answer.

## Repo layout — real source vs. stray copies

- `app/` — the real frontend (Vite + React 19). Work happens in `app/src/`.
- `cdk/` — the real infra + backend. `cdk/lib/tripdeck-stack.ts` defines everything; `cdk/lambda/*.js` are the Lambda handlers.

## Commands

Frontend (`app/`):
```bash
cd app
npm run dev      # local dev server (Vite)
npm run build    # production build → app/dist
npm run lint     # eslint .
```

Infra/backend (`cdk/`):
```bash
cd cdk
npm install
cdk list                           # TripdeckStack, LifeDeckDemoStack, and TripdeckStackV2 if config.json has "v2"
cdk diff TripdeckStack             # inspect infrastructure and Lambda changes before deploying
cdk deploy TripdeckStack           # prod — must name the stack explicitly, no default
cdk deploy TripdeckStackV2         # isolated staging stack (own DynamoDB/Cognito/CloudFront)
cdk destroy TripdeckStackV2        # tear down staging when done
node --check cdk/lambda/index.js   # syntax check on Lambda handlers
node --test cdk/lambda/test_homenet.js  # home monitoring status/overload/recovery regression tests
node --test cdk/lambda/test_llm.js      # model layer (Converse, shadow runs) + AI models scoring
node --test cdk/lambda/test_provenance.js  # Inbox decisions: automatic only via autoRun, never a request body
node --test cdk/lambda/test_decisions.js   # Inbox decision lock + journal: concurrency, retries, lease expiry, sweeper, undo then reapproval; evidence index incremental vs rebuilt, shadow mode
node --test cdk/lambda/test_evidence.js    # Evidence Firewall: only the owner's explicit decisions count; undo, independence, decay, record size
node --test cdk/lambda/test_evaluation.js  # evaluation datasets: classes never mixed, field-level validation, frozen versions and scorer, rescore reproduces, held out, erasure
node --test cdk/lambda/test_guard.js       # safety guard: every historical failure wording caught (safety, security, action required, financial), routine mail flows, the guard has the last word on every Inbox plan
node --test cdk/lambda/test_payments.js    # bill payments: obligation kept, payments recorded beside it, card fees counted once; never matched by amount alone (identity, dates, currency, direction, references, one eligible bill); recurring, delayed, split, duplicate and scheduled payments
node --test cdk/lambda/test_instruments.js # payment instruments: debit never a credit liability, cardholders on one account, two notices of one payment reconciled (never by amount alone), repeats, duplicates kept but never counted
node --test cdk/lambda/test_reconcile.js   # Apple subscription reconciliation: verified unique links only; identical amounts, several subscriptions (one receipt), owner-named one-to-many, refunds, cardholders, delayed postings, virtual cards and purpose, idempotent and reversible
python3 -m unittest tools/archive-backup/test_archive_backup.py  # mail-agent extraction archive: incremental segments, rotation without loss, SHA-256-checked restore
python3 -m unittest tools/card-import/test_card_import.py  # card importer: reconciled charges linked once, duplicates never link targets; prepaid top-ups: one charge for one top-up counted once (unresolved until reconciled), ambiguous ones counted and flagged
node --test cdk/lambda/test_rules.js       # rules and suggestions: owner-only authority, concurrent versions, bitemporal reads, three-decision miner behind the firewall, suggestion-only, restore; consolidated families: mandatory exclusions, retention, verified identities, conflicts to you
node --test cdk/lambda/test_execution.js   # governed execution in shadow (Release D): never live; controls, exclusions, layered families, verified subjects, last-moment checks, atomic usage limits, idempotent plans, suspension at the owner's undo time, rollback, evaluation
node --test cdk/lambda/test_prepaid.js     # prepaid accounts (prepaid.js): a replenishment adjustment is a settings change (never a bill, never automatic, confirmed, journaled, undoable); a top-up is prepaid funding, a duplicate only on evidence (same email or transaction reference), two real same-day top-ups both kept; the card's charge counted once; toll activity kept as evidence, never an expense; unfamiliar prepaid email never a bill by itself; learning by purpose
node --test tools/deploy/test_deploy.js     # release-based deployment: the release manifest matches the code, rollback needs storage and recovery compatibility (a tag alone never suffices), plans that remove or replace resources are refused, the tag must be the locked commit and tree, the Lambda package carries no tests or Mac litter, configuration only as a fingerprint
node --test cdk/lambda/test_finance_rules.js  # owner-specific finance rules only from private configuration (finance.subscriptionCharges): a configured rule matches exactly what a built-in one did; none configured, none applied
node --test cdk/lambda/test_item_links.js  # Personal Items connections: directed network/power edges between permanent references, PoE as both, several at once in one journaled decision, stored once and shown from both ends, no reverse links or loops, merged ids resolved, removal with history, the downstream walk Stage 3.4 uses
node --test cdk/lambda/test_item_questions.js  # Personal Items open questions: each listed with a stable id and what it's about, answered or left for later, journaled; nothing imported, Inventory untouched
node --test cdk/lambda/test_records.js     # record integrity (records.js, §18.20): a unique revision per write (same millisecond too), conditional updates (409/410), idempotent creates (a lost response retried), deletion markers in the delete's transaction, no resurrection by stale saves, queues, creates or automation, restore only by a journaled decision, erasure over every restore, recomputed read-modify-writes that never file a bill twice, markers through recovery; and an audit that no writer bypasses records.js
node --test cdk/lambda/test_record_paths.js  # the same through the real handlers: two devices on one record, stale clients against deleted records, older app versions (428, PUT /data retired), the mail pipeline racing app edits and other mail, cancellation markers, undo restores under its decision and never over an erasure, Restore from a backup file
RECORDS_LIVE_TABLE=tripdeck NODE_PATH=… node --test cdk/lambda/test_records_live.js  # the guarantees against real DynamoDB (synthetic partition, deleted after; skipped without the variable)
node --test app/src/lib/test_sync.js       # the app's side: versions from /data sent back, one save at a time per record, a lost create retried with the same key, refusals kept as conflicts and never queued
node --test cdk/lambda/test_masking.js     # protected values (§18.17): identifiers to their last four, secrets entirely, ids/media untouched; restore keeps originals for unchanged fields and partial edits, takes explicit replacements, refuses untraceable masked values; reveal only of protected values; restoreTokens for model answers
node --test cdk/lambda/test_modules.js     # the internal Module API (lifedeck.module/1.0) and its Personal Items pilot: one contract suite for V1 (Inventory) and V2 (graph), versions apart, exactly one authoritative writer, semantic equivalence, shadow commands that can't write, the cut-over gate, rollback
node --test cdk/lambda/test_items.js       # Personal Items (Stage 3.3, development): the read-only plan from Inventory (physical items only, exact-name links, duplicates never merged, no identifier values), review groups with plan hashes; protected identifier keys (normalised matching, rotation, retire rules, canaries through KMS and offline with each recovery key, re-wrap on key changes, never in the clear)
node --test cdk/lambda/test_subjects.js    # rule subjects by permanent graph identity (Stage 3.2, dual read only): equivalence with the registry, renamed accounts (confirmed names only), card replacement never inherits, missing/conflicting/closed identities fail safe, the cut-over gate refuses widening, rollback is today's matching, nothing written
node --test cdk/lambda/test_graph.js       # knowledge graph foundation (Phase 3 Stage 3.0): ids, hash-chained versions, concurrency, bitemporal reads and historical traversal, server-set provenance, ownership vs administration, aliases, journal in the same transaction, erasure and its replay after a restore, verification; re-runs add no link twice; overlapping-import leftovers found from envelopes and closed
node --test cdk/lambda/test_erasure.js     # graph crypto-shredding (Stage 3.0b): sealed content, entity and person erasure (co-owned kept), access denied vs permanent, restore from before an erasure, no key resurrection, escrow expiry, lookup-key rotation, recovery into a new account; two independent recovery keys (each recovers alone, neither resurrects an erased key), re-wrap inside AWS, key registry (possession and recovery checks, revocation, replacement); temporary gate exception (backup checks within a day, at most 14 days, closed at expiry, reminders, never counted as offline copies)
python3 -m unittest tools/graph-recovery/test_lifedeck_verify.py  # the device-side recovery check (iPhone a-Shell / Mac) against LifeDeck's own wrap
node --test tools/graph-recovery/test_recovery_page.js  # the in-app recovery-key page: OpenSSL-compatible keys both ways, backup copies, the Mac backup from the iPhone (mac_backup.js), LifeDeck's real checks, recovery with only Node or OpenSSL, CSP matches its code, no network or storage
node --test cdk/lambda/test_backup.js      # long-term backups: weekly exports, manifest/hash checks, staleness alarm, extraction archive status
```

**Config.** Owner email/sub and the optional Systems cards (another app's EC2 instance + heartbeat table, Athena analytics stacks) live in `cdk/config.json` (gitignored; `cdk/config.example.json` is the template) — `cdk/bin/tripdeck.ts` reads it and passes it to the stack, which drops the env vars and IAM for any Systems card left out. Nothing account-specific is hardcoded in the stack; the Lambda's `APP_URL` comes from the stack's own CloudFront distribution. The frontend's `app/.env` (from `app/.env.example`) holds the API URL, Cognito ids and the optional demo URL.

Deploy frontend only (build + S3 sync + CloudFront invalidation; bucket and distribution read from the stack's outputs):
```bash
./deploy.sh       # prod
./deploy-v2.sh    # staging — writes app/.env.v2, temp-swaps app/.env, restores app/.env.prod after
./deploy-demo.sh  # public demo — `vite build --mode demo` → LifeDeckDemoStack bucket
```

**Public demo.** `vite build --mode demo` (see `app/vite.config.js`) swaps `src/api.js`/`src/auth.js` for `src/demo/` versions that run on sample data in localStorage (`src/demo/data.js`) — no login, no API, no AWS calls. Hosted by `LifeDeckDemoStack` (`cdk/lib/demo-stack.ts`, static S3 + CloudFront only). New `api.js` exports need a stub in `src/demo/api.js` or the demo build fails. Demo visits: `LifeDeckDemoStack` writes CloudFront logs to its own bucket; `cdk/analytics/cloudfront-athena-analytics.yaml` is deployed a second time as stack `lifedeck-demo-analytics` (database `lifedeck_demo_logs`) over it, and `/settings/aws/demo-stats` shows them on Systems.

**Testing.** Backend monitoring and home-status regression tests live in `cdk/lambda/test_homenet.js` (run with `node --test cdk/lambda/test_homenet.js`); the model layer and AI-model scoring in `cdk/lambda/test_llm.js`; Inbox decision provenance in `cdk/lambda/test_provenance.js`, the decision lock, journal and evidence index in `cdk/lambda/test_decisions.js`, the Evidence Firewall in `cdk/lambda/test_evidence.js`, evaluation datasets and runs in `cdk/lambda/test_evaluation.js`, rules, the miner and suggestions in `cdk/lambda/test_rules.js`, governed execution in shadow in `cdk/lambda/test_execution.js`, the knowledge graph in `cdk/lambda/test_graph.js`, its erasure and recovery keys in `cdk/lambda/test_erasure.js`, rule subjects by graph identity in `cdk/lambda/test_subjects.js` (the device-side check in `tools/graph-recovery/test_lifedeck_verify.py`, the in-app recovery-key page in `tools/graph-recovery/test_recovery_page.js`), record integrity (versions, deletion markers, restore; every record writer goes through `cdk/lambda/records.js`) in `cdk/lambda/test_records.js`, `test_record_paths.js` and, against real DynamoDB, `test_records_live.js`, with the app's side in `app/src/lib/test_sync.js`, the Inbox safety guard in `cdk/lambda/test_guard.js`, bill payments and card fees in `cdk/lambda/test_payments.js`, payment instruments and card-payment reconciliation in `cdk/lambda/test_instruments.js`, Apple subscription reconciliation in `cdk/lambda/test_reconcile.js` and the card importer's links in `tools/card-import/test_card_import.py`; long-term backups in `cdk/lambda/test_backup.js` (restore procedure: `RUNBOOK.md` → *Long-term backups*) and the mail-agent extraction archive in `tools/archive-backup/test_archive_backup.py` (`RUNBOOK.md` → *Mail agent extraction archive*); the optional companion collectors (router, UPS and computer heartbeats) are tested in their own repo. For Lambda handlers without unit test coverage yet, validate changes with `node --check`, local builds/linting, and by verifying the deployed API / CloudWatch logs.

## Architecture

```
User (Web) → CloudFront → S3 (site) / API Gateway (Cognito JWT authorizer) → Lambda (Node 24)
                                                        │
                                     ┌──────────────────┼──────────────────┐
                                DynamoDB            S3 (images)         Bedrock (Claude)
                            (single table,        (presigned PUT/GET)   AI review / extraction
                          PK=USER#{sub} SK=EVENT#{id})
```

- **Two independent stacks from one class.** `cdk/lib/tripdeck-stack.ts` exports a single `TripdeckStack` class parameterized by `suffix`/`ownerEmail`/`ownerSub`; `cdk/bin/tripdeck.ts` instantiates `TripdeckStack` (prod, suffix `"prod"`, plus optional `systems`/`heat` config) and, when `config.v2` is set in `cdk/config.json`, `TripdeckStackV2` (staging, suffix `"v2"`). Changing the stack class affects both — check which behavior should differ by suffix before assuming a change is prod-only.
- **DynamoDB tables.** All event types (flights, hotels, car rentals, cruises, hikes, documents, policies, etc. — see `EVENT_TYPES` in `app/src/lib/theme.js`) live in one main table (`TripdeckTable`), isolated per user by partition key. `PendingEventsTable` stores not-yet-approved ingested events (approve/reject via `cdk/lambda/pending.js`). `IntelTable` (`tripdeck-intel`) is the decision journal (`cdk/lambda/journal.js`): every Inbox decision with its actor and authority, the command that made it, and a permanent completion record; retained and deletion-protected, only completed command records expire. It also holds the evidence index (`EVID#`, built by `cdk/lambda/evidence.js`): learning from the owner's explicit decisions only, derived from the journal and rebuildable from it, run in shadow beside the legacy Inbox-table history (`SHADOW#`), the evaluation datasets and runs (`EVALCASE#`, `EVALSET#`, `EVALRUN#`, `EVALOUT#`; `cdk/lambda/evaluation.js`, `evalset.js`, see `RUNBOOK.md` → *Evaluation datasets*), and versioned rules and suggestions (`RULE#`, `RULEV#`, `RULEKEY#`; `cdk/lambda/rules.js`, `rulestore.js`, consolidated rule families in `families.js`, see `RUNBOOK.md` → *Rules and suggestions*; suggestion-only), and Release D's governed execution in shadow (`EXEC#`, `GRANT#`, `USE#`, `RES#`, `SUSP#`; `cdk/lambda/execution.js`, `execstore.js`, see `RUNBOOK.md` → *Governed execution*; nothing executes until Release E). Only the pending Lambda writes it. `GraphTable` (`tripdeck-graph`, `cdk/lambda/graph.js`) is the Phase 3 temporal knowledge graph (Stage 3.0: synthetic drill data only, direct invoke only; see `RUNBOOK.md` → *Knowledge graph*); its content is sealed under per-record data keys in `GraphKeysTable` (`tripdeck-graph-keys`, never in long-term exports; `keyring.js`), wrapped by one KMS key, with erasures in an immutable ledger (`erasure.js`). When `config.heat` configures zones, doors, or home telemetry, an optional third table (`HeatTable`) is provisioned.
- **Router Lambda and specialized Lambdas.** `cdk/lambda/index.js` (~2,750 lines) is the main API router that dispatches on `(method, resource)` — see `exports.handler` (starting ~line 949, with the `if (method === ... && resource === ...)` chain starting ~line 969). New API routes get added there, then wired in `cdk/lib/tripdeck-stack.ts` via `api.root.addResource(...).addMethod(...)`. `ingest.js` (`TripdeckIngestLambda`, API key + usage plan for `personal-ai-agent`), `pending.js` (`TripdeckPendingLambda`, ~3,720 lines, inbox approval + scheduled auto-run), and optionally `heat.js` (`TripdeckHeatLambda`, home/IoT telemetry) are separate Lambdas; helper modules (`doors.js`, `homenet.js`, `ical.js`, `yolink.js`) are imported by the handlers.
- **Images never touch Lambda.** Uploads go straight from the browser to S3 via presigned PUT URLs (`/images/upload-url`, 15 min TTL); downloads use presigned GET URLs (60 min TTL) that `hydrateImageUrls()` in the frontend refreshes on every app load.
- **Auth.** Cognito JWT is enforced at API Gateway (`CognitoUserPoolsAuthorizer`) on user API routes — `userId` always comes from JWT claims, never the request body. Exceptions: `GET /calendar/{token}` is a public token-authenticated iCal feed handled before the JWT check in `index.js`; `/ingest` and `/ingest/resolved` use an API Gateway API key + usage plan; and `index.js` also handles EventBridge Scheduler invocations (`aws.scheduler`).
- **Frontend: `App.jsx` shell plus `lib/`, `components/`, `tabs/`.** `app/src/App.jsx` is the shell: state, data loading/saving, header, ⋯ menu, Settings/Systems, and which tab renders. `lib/` is shared non-UI logic (theme/constants, format, cruise, travel rules/visas, timeline, search, shows, cash flow, dates, trips, PDF). `components/` is shared UI: `EditDrawer.jsx` (the event editor), `cards.jsx` (Timeline day cards), `utilities.jsx`/`loyalty.jsx` (account drawers), `popups.jsx`, `systems.jsx` (Systems cards), `shared.jsx` (Field, CopyBtn, ImagePopup…). `tabs/` holds one file per tab; all except `Dashboard.jsx` (Timeline) and `BriefTab.jsx` load lazily (`lazy()` + `Suspense` in `App.jsx`). Dependencies point one way: `lib/` imports nothing from components/tabs/App, and components/tabs never import from App.jsx. `app/src/api.js` is the thin fetch wrapper (`apiFetch`) plus a localStorage cache (`tripdeck_data_v2` key) for offline/cache-first loading.
- **AI features run in-account via Bedrock**, not a direct Anthropic API call: `/ai/review`, `/ai/fill-from-images`, `/ai/notes-import`, `/ai/extract-utility-bill`, `/ai/find-itinerary`, `/ai/travel-help`, `/ai/transfer-help`, `/ai/show-info`, and `/ai/ask` are Lambda routes in `index.js`; `pending.js` (inbox mapping) and `analyze.js` use Bedrock too. Every call goes through `cdk/lambda/llm.js` — `llm.ask(task, …)` on Bedrock's model-neutral Converse API, so any listed model (Claude, Amazon Ergo, Nova) can take any task. Which model runs each task, an optional shadow model compared on the same requests, and replay tests against approved Inbox items are owner settings (Systems → AI models; the header's Bedrock button sends raw text on the `prompt` task, `POST /settings/llm/prompt`; `models.js`, `LLMCONFIG`/`LLMRUN#`/`LLMTEST#` rows in the main table). The personal-ai-agent reads its model from the same setting (`GET /ingest/llm-config`) and reports its shadow runs (`POST /ingest/llm-run`). See `RUNBOOK.md` → *Bedrock models*.

## Known operational gotchas (see RUNBOOK.md for full detail)

- API Gateway has a hard 29s timeout; Lambda timeouts are configured separately in CDK (currently 60s for `TripdeckApiLambda`, 300s for `TripdeckPendingLambda`, and 15s for `TripdeckIngestLambda` and `TripdeckHeatLambda`) — if an API-invoked AI call hits 29s, it is hitting API Gateway's limit rather than the Lambda timeout.
- The Tavily search API key (Watches feature) is CDK-managed via an SSM Parameter Store dynamic reference (`/tripdeck/tavily-api-key`, see `RUNBOOK.md`) — resolved fresh on every `cdk deploy TripdeckStack`, no manual reset step. Rotate by overwriting the SSM parameter, not by editing the Lambda directly.
- Presigned image URLs expiring (60 min) look like a bug ("images not loading") but are fixed by a normal app reload, not a code change.

## Persistent Project Memory

- At the beginning of every new session, read `development/memory/MEMORY.md`.
- Load additional memory files from `development/memory/` when relevant to the current task.
- Treat historical memory as advisory context; current user instructions and the policies in this file take precedence.
- Claude Code keeps its project memory in its own auto-memory directory instead (see `CLAUDE.md`).

## Development & Deployment Procedures

### Routine Local Development (No Individual Approval Required)
- Normal source editing, local builds (`npm run build`, `vite build --mode demo`), testing (`node --test`, `python3 ...`), linting (`eslint`), syntax checks (`node --check`, `bash -n`, `py_compile`), and read-only Git inspection are permitted without individual step-by-step approval.

### DCP (Deploy, Commit, Push)
- **DCP** is an explicit user authorization to execute the end-to-end release workflow for the current changes:
  1. Run relevant tests/checks and inspect `cdk diff` if infrastructure/backend files changed.
  2. Deploy the affected components (`cdk deploy TripdeckStack`, `./deploy.sh`, etc.).
  3. Verify production (Lambda status/invocations, S3/CloudFront, live health checks as applicable).
  4. Create a signed-off Git commit (`git commit -s`) and push to the private GitHub repository.
- DCP requires **only one user authorization** for the overall workflow, subject to configured tool permissions.
- **Documentation-only changes** (e.g. `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `RUNBOOK.md`, `README.md`) skip steps 2–3: no AWS deployment, just commit with sign-off and push.
- **Stop DCP immediately** if tests fail, deployment fails, unexpected infrastructure changes appear in `cdk diff`, or Git conflicts occur.
- **Never force-push.**

### SP (Sync Public)
- **SP** copies the current committed code into the public `lifedeck` repository as one new commit. It never pushes this repository's history. One tool does every step: `tools/public-release/release.js`.
  1. `node tools/public-release/release.js all --out <scratch dir> --public <clone of the public repo>` (add `--ref worktree` to preview uncommitted changes). It exports `HEAD` minus `tools/public-release/exclude.txt` (the card importer, `scripts/`, the stray `app/*.jsx` copies), removes every passage of a Markdown file between a `private:start` and a `private:end` HTML comment (deployment records: dates, key ids, applied corrections), **scans** (the personal values in the gitignored `tools/public-release/denylist.local` and in `cdk/config.json`/`app/.env`; account ids, keys, emails, IPs, UUIDs, AWS hosts and home paths outside `allow.txt`), **builds** the copy alone from `cdk/config.example.json` (installs, every synthetic test suite, the app and demo builds, `cdk synth`, a licence summary) and **stages** it in the public clone. Any scan finding or failed step **stops** it: fix the source here (comments and fixtures use placeholders; deployment records go in private passages), never the copy.
  2. Review the staged diff and `<out>/scan.txt`, `<out>/build.json`.
  3. Commit in the public clone with sign-off (`git commit -s`) as the GitHub noreply address, and push. **Never force-push.**
- Keep the code generic so SP stays a copy: personal values (device ids, network names, addresses, owner) belong in `cdk/config.json` or the gitignored `secrets.yaml`/`config.json` files; examples in comments and test fixtures use placeholders (`ABC123`, `JANE DOE`, `example.invalid`), never real bookings, people, accounts or emails; a new personal value goes in `denylist.local` so the scan catches it.

### Releases and deployments (open-source first)
- The public `lifedeck-platform` repository is the source for generic code; a production deployment runs a **tag** of it with a private deployment's configuration. Each release carries `release.json` (`lifedeck.release/1`): the storage formats it writes and reads, the module contract, the oldest release it may roll back to, whether its deploy needs writes paused, and its recovery requirements. Change it with any change to a storage format; `tools/deploy/test_deploy.js` checks it against the code.
- `tools/deploy/lifedeck-deploy.js` runs from a private deployment repository: `release.lock` is the **requested** release, `deployed.json` the last **verified** one (written only by `verify`, after every check passes). `plan` checks the tag (annotated, the locked commit and tree), builds a clean export, runs the tests, synthesizes with configuration decrypted by SOPS/age into a private temporary folder (`LIFEDECK_CONFIG_DIR`; only its fingerprint is kept) and refuses a diff that removes or replaces a resource (IAM changes need `--allow-iam`). `deploy` runs only a fresh plan with the same configuration; `rollback-check` applies the manifests' rules.
- `LIFEDECK_CONFIG_DIR` (`cdk/config.json`, `app/.env` under it) replaces the in-checkout files when set. Development and CI use synthetic configuration (`config.example.json`, `.env.example`).
- CI (`.github/workflows/ci.yml`) has no AWS credentials and no production configuration. Install the local gate in every checkout that can push publicly: `tools/public-release/hooks/install.sh` (pre-commit scans the staged tree, pre-push each pushed commit: personal values and secretlint; it refuses without `denylist.local`).

### Safety & Security Guardrails
- **Never commit** credentials, private development memory (`development/memory/`), generated build artifacts (`dist/`, `dist-demo/`, `cdk.out/`), or personal configuration (`cdk/config.json`, `app/.env`, `devices/power/config.json`).
- **AWS Bedrock runtime integration:** Do not modify the Bedrock runtime integration (the model list and defaults in `cdk/lambda/llm.js`, IAM permissions, or Bedrock client wiring) without explicit user authorization. Switching a task's model is the owner's own setting in Systems → AI models — don't change `LLMCONFIG` directly.
- **Record integrity (Core):** records in the main table (`EVENT#`, `TRAVELER#`, `VISA#`, `CURRENCY#`) are changed only through `cdk/lambda/records.js` (modules: Core's versioned writer, `lifedeck.module/1.1`). Never write, edit or delete them directly in DynamoDB, from a new route, a module, an agent or a tool; `test_records.js` audits for bypasses. Deploy record-writing code with writes paused and never run server code older than `records.js` with writes on (RUNBOOK → Record integrity).
- **Separate authorization required** for:
  - Destructive AWS operations (e.g., `cdk destroy`, deleting tables/buckets/stacks, or replacing stateful resources).
  - Privileged system changes (`sudo`, system LaunchDaemons, OS/firewall/network configuration).
  - Production device modifications (router/AP configuration changes, ESP32 flashing, UPS/NUT daemon restarts).
