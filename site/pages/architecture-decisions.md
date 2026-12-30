---
title: Design decisions
description: The significant architectural choices behind LifeDeck, with the alternatives considered, the reasons, the trade-offs and their status.
path: /architecture/decisions/
---

# Design decisions

Each decision below records the choice, the alternatives considered, why the choice was made, and what it costs. The status uses the same words as the [architecture diagrams](/architecture/). These are summaries: they leave out operational details that would help an attacker more than a reader.

| Decision | Status |
|---|---|
| [DD-01: One owner, one account](#dd-01-one-owner-one-account) | Implemented |
| [DD-02: Managed, serverless services](#dd-02-managed-serverless-services) | Implemented |
| [DD-03: One writer for records](#dd-03-one-writer-for-records) | Implemented |
| [DD-04: Proposals, not actions](#dd-04-proposals-not-actions) | Implemented |
| [DD-05: The Evidence Firewall](#dd-05-the-evidence-firewall) | Implemented |
| [DD-06: Automation earns trust in shadow](#dd-06-automation-earns-trust-in-shadow) | Experimental (shadow only) |
| [DD-07: Model independence](#dd-07-model-independence) | Implemented |
| [DD-08: Owner-only until sharing is rebuilt](#dd-08-owner-only-until-sharing-is-rebuilt) | Deployed, source not yet public; guest sharing disabled |
| [DD-09: An owner-approved publisher](#dd-09-an-owner-approved-publisher) | Deployed, source not yet public |
| [DD-10: Public code, private configuration](#dd-10-public-code-private-configuration) | Implemented |
| [DD-11: Erasure that stays erased](#dd-11-erasure-that-stays-erased) | Experimental (synthetic data only) |
| [DD-12: Companions with their own boundaries](#dd-12-companions-with-their-own-boundaries) | Implemented |
| [DD-13: Reconcile economic events, not documents](#dd-13-reconcile-economic-events-not-documents) | Partly implemented; reporting deployed, source not yet public |

## DD-01: One owner, one account

- **Decision:** each LifeDeck instance serves one owner, and runs entirely in that owner's own cloud account. There is no LifeDeck service, shared backend or central copy.
- **Alternatives:**
  - a hosted multi-tenant service (simpler to update; one operator holds everyone's data);
  - a local-only app (no cloud dependency; no access from everywhere, and weaker backups).
- **Why:** ownership, privacy and data sovereignty are the [founding principles](/principles/). With no operator in between, there is no one else to trust, subpoena or breach.
- **Trade-offs:**
  - the owner pays for and operates the instance;
  - updates are the owner's decision, not pushed;
  - nothing is shared between instances, including improvements learned from use.

## DD-02: Managed, serverless services

- **Decision:** the instance is built from managed services: content delivery, an API gateway with token checks, functions, a key-value database, object storage and AI models through Amazon Bedrock.
- **Alternatives:**
  - servers or containers the owner maintains;
  - a self-hosted stack on home hardware.
- **Why:**
  - nothing to patch;
  - it costs little at personal scale;
  - each service's access is granted narrowly;
  - the same template deploys anywhere.
- **Trade-offs:**
  - it is tied to one cloud provider's services;
  - the API gateway's 29-second request limit shapes long AI tasks;
  - local development needs emulation or a separate staging stack.

## DD-03: One writer for records

- **Decision:** every change to a record goes through one module. It enforces revisions, conditional updates, idempotent creates, deletion markers and journaled restores. A test fails if any code writes records another way.
- **Alternatives:** direct table writes from each feature, with conventions.
- **Why:**
  - records are edited from several devices, retried after lost responses, and touched by older app versions and automated paths;
  - conventions don't hold across all of those, and one enforced writer does;
  - deleted records must never come back through a stale save, and an erasure must win over any restore.
- **Trade-offs:** every new feature must use the module's interfaces, which is more code than a direct write.

## DD-04: Proposals, not actions

- **Decision:** information from outside (a companion mail agent, an import, an agent) becomes a proposal in the Inbox, never a change by itself: it changes only by the owner's decision, or by automatic handling the owner has switched on for that kind of routine item, journaled and undoable. A deterministic safety guard keeps safety, security, money and required action in front of the owner. Every decision is journaled with who made it and under what authority.
- **Alternatives:** applying confident extractions automatically.
- **Why:**
  - extraction from email is fallible and email is untrusted input;
  - the owner's authority over their own records is a founding principle;
  - the journal makes every decision explainable and reversible.
- **Trade-offs:**
  - more of the owner's attention;
  - informational mail and suggested rules reduce it over time, without giving up review.

## DD-05: The Evidence Firewall

- **Decision:** only the owner's explicit decisions count as evidence for learning. Automatic outcomes, model output and agent actions never do.
- **Alternatives:** learning from everything the system does, including its own automatic actions.
- **Why:**
  - a system that learns from its own actions can reinforce its own mistakes and grant itself authority;
  - keeping evidence to human decisions keeps learning anchored and auditable.
- **Trade-offs:** slower learning, and some useful signals are deliberately ignored.
- **In depth:** [the Evidence Firewall](/architecture/evidence-firewall/), a named architectural principle.

## DD-06: Automation earns trust in shadow

- **Decision:** rules mined from the owner's decisions are suggestions until the owner approves them. Governed execution of approved rules runs in shadow: it records what it would have done and executes nothing. Live execution needs its own approval, after a measured shadow period.
- **Alternatives:** enabling approved rules immediately.
- **Why:**
  - shadow results show how a rule behaves on real input before it can act;
  - controls, exclusions and limits can be tested without consequences.
- **Trade-offs:** automation arrives later, and the owner reviews shadow reports.
- **Status:** experimental, shadow only: governed execution of rules executes nothing today. Owner-enabled automatic handling of routine Inbox items is separate (see DD-04).

## DD-07: Model independence

- **Decision:** every AI task in the platform goes through one model layer on Amazon Bedrock's model-neutral API, called through the owner's own AWS account. The owner chooses the model per task. A shadow model and frozen evaluation datasets compare models before a change. In the platform's own model layer, protected values in the text are masked before it is sent, and images and PDFs go only with the owner's authorization. Answers are parsed as data, never followed as instructions.
- **Alternatives:** calling one vendor's API directly from each feature.
- **Why:**
  - models change quickly, and no single model should be load-bearing;
  - requests go to Amazon Bedrock under the owner's own AWS account and its permissions, not to a separate AI provider;
  - evaluation makes a switch a measured decision.
- **Trade-offs:**
  - the lowest common denominator across models;
  - some vendor-specific features are unused;
  - a separate companion, such as a mail agent, has its own path to models, so the platform's controls can't be assumed to cover it.

## DD-08: Owner-only until sharing is rebuilt

- **Decision:** the owner's deployment serves its owner only. Every route identifies the owner positively and refuses every other account before any lookup. Guest sharing is switched off until a guest view built from allowlists passes independent review.
- **Alternatives:** keeping the original guest sharing, whose limitation is that a guest can read all records, while a replacement is prepared.
- **Why:** a known limitation in sharing is a privacy failure, not a feature gap. Switching it off was the safe choice.
- **Trade-offs:**
  - no sharing for now;
  - the public preview release still contains the original guest sharing, with its limitation documented, until the next public release.
- **Planned:** LifeDeck Share, an isolated sharing module that publishes only typed, minimal, revocable projections.
- **Status:** deployed in the owner's instance (v0.1.1, December 2026, after independent review); source not yet public.

## DD-09: An owner-approved publisher

- **Decision:**
  - production is changed only by a separate publisher that developers and AI coding agents can't modify;
  - it deploys exactly the change set the owner reviewed and approved with a signature, after a backup and with writes paused;
  - builds run without cloud credentials;
  - routine releases can run inside a time-limited window the owner opens.
- **Alternatives:** deploying from a developer's machine or a CI service with production credentials.
- **Why:** development increasingly involves AI agents, and none of them should hold the keys to the owner's data.
- **Trade-offs:** more steps per release, which release windows reduce for routine changes.
- **Status:** deployed in the owner's instance (v0.1.1 and v0.1.2, December 2026); source not yet public.

## DD-10: Public code, private configuration

- **Decision:**
  - the platform's code is public and generic;
  - each deployment's identities, devices and rules live in its private, encrypted configuration;
  - public code is exported from private development as one new commit at a time, with privacy, secret, identity and history scans;
  - every checkout that can publish runs the same scanning gate.
- **Alternatives:**
  - developing in public directly;
  - keeping everything private.
- **Why:**
  - the code is worth sharing, and the owner's data never is;
  - the export and its scans make "nothing personal in public" something that is checked, not a habit. A passing scan lowers the risk; it doesn't prove that nothing personal is there.
- **Trade-offs:**
  - two repositories to keep in step;
  - public history is a series of exports, not every development commit.
- **Planned:** an independent release verifier, so that publication doesn't depend on any one developer checkout.

## DD-11: Erasure that stays erased

- **Decision:** in the knowledge graph, each record's content is sealed under its own key. Erasure destroys the key and is recorded in an append-only ledger. The requirement is that no backup restored later can bring the content back. Two independent recovery keys, each able to recover alone, are held outside the account.
- **Alternatives:** deleting rows and relying on backups expiring.
- **Why:** a right to erasure that a restore can undo isn't a right. Recovery and erasure have to be designed together.
- **Trade-offs:**
  - key management;
  - recovery drills;
  - the owner holds recovery keys offline.
- **Status:** experimental. The requirement is tested on synthetic data; the knowledge graph doesn't hold the owner's records, so it isn't yet a guarantee for them.

## DD-12: Companions with their own boundaries

- **Decision:** companion applications are separate projects with their own security boundaries:
  - **LifeDeck Admin** manages the owner's administrative sessions from an iPhone or iPad. It has no public endpoint, keeps its keys in the device's secure hardware, signs every request, and asks for Face ID for every change.
  - **LifeDeck OpenClaw** showed an agent reading a deliberately limited guest view, unable to change anything.
  - **The public website and demo** are built on synthetic data, have no access to the owner's instance, and are deployed by roles that can change only their own site.
- **Alternatives:** building these into the platform.
- **Why:** each companion has a different threat model. Separate boundaries keep a flaw in one from reaching the others or the owner's records.
- **Trade-offs:** more projects to maintain, and some duplication.

## DD-13: Reconcile economic events, not documents

- **Decision:** a payment notice, a statement transaction, a receipt and a booking can all describe one expense. The evidence is kept separately, and every report is calculated from unique, reconciled events. Posted financial transactions are authoritative for payment amounts; a substantiated provisional payment stands in until one is posted. Relationships the owner confirms can decide whose expense it was.
- **Alternatives:**
  - adding up bills and charges;
  - accepting matches for a particular merchant without independent evidence;
  - deleting documents that look like duplicates;
  - leaving the authoritative calculation to a language model.
- **Why:**
  - accurate records can overlap, repeat, refer to different accounts or leave out meaning;
  - spending, cash needs and obligations are different measures, and one total can't answer for all three.
- **Trade-offs:**
  - explicit uncertainty, and reconciliation work;
  - account coverage has to be tracked;
  - the owner is sometimes asked to review;
  - completeness checks don't establish every category or purpose.
- **Status:** partly implemented. Bills kept apart from payments are in the public preview. Statement checks and counting a card-paid bill once are deployed in the owner's instance, source not yet public. So, since 29 December 2026, are reports calculated from transactions first; their account coverage is incomplete.
- **In depth:** [the finance model](/architecture/data/model/#finance) and the [financial reconciliation showcase](/showcases/financial-reconciliation/).
