---
title: Data
htmlTitle: Data architecture: record integrity and recovery · LifeDeck
description: Record integrity through a single writer with revisions and deletion markers; backups, recovery and erasure that stays erased.
path: /architecture/data/
---

# Data

LifeDeck's data is the owner's history: it has to survive concurrent devices, retries, older app versions, restores and mistakes, for decades. Two designs carry that: one writer for records, and recovery that never undoes an erasure.

The data itself is modelled on two further pages:
- **[The data model](/architecture/data/model/):** three logical layers, and entity-relationship models for people, travel, finance, health and the home, today and as targeted.
- **[Storage and governance](/architecture/data/storage/):** the temporal knowledge graph, the governance and evidence model, and the reference implementation on Amazon DynamoDB.

## Record integrity: one writer

![Record integrity: the web app, Inbox approvals, experimental rules and automation, and tools all write through records.js, which gives every write a unique revision, conditional updates, idempotent creates and deletion markers, and allows restore only by a journaled decision; an audit test checks that no writer bypasses it.](/architecture/diagrams/records.svg)

*Source: {{link:platform-v010|lifedeck-platform v0.1.0}} (`5822b9f`, 13 December 2026): `cdk/lambda/records.js`, its tests and the app's sync. Checked against source: 22 December 2026. Full size: [light](/architecture/diagrams/records.svg) · [dark](/architecture/diagrams/records.dark.svg).*

**Text description.** Every change to a record goes through one module, `records.js`, whether it comes from the app, an Inbox approval, a rule, a tool or an import. That module:
- gives every write a unique revision;
- makes updates conditional on the revision they started from;
- makes creates idempotent, so a lost response can be retried;
- writes a deletion marker in the same transaction as a delete.

A stale save can't bring a deleted record back. A restore happens only through a journaled owner decision, and an erasure always wins over a restore. A test audits the code base so that no writer goes around the module.

The app keeps the revision it last saw and sends it back. A refusal is kept as a conflict, never retried blindly.

**What this does not claim:** guarded writes protect records from stale, repeated or conflicting saves. They don't show that an import was complete. For financial statements that takes separate checks:
- the statement's own arithmetic adds up;
- each opening balance continues from the previous closing balance, and gaps in coverage are reported;
- genuinely identical transactions are all kept;
- importing the same statement again changes nothing.

A successful parse is not a successful reconciliation. These checks run in the owner's deployment for one card issuer's statements; their source is not yet public. Other accounts aren't covered yet.

**Why it looks like this:** [one writer for records](/architecture/decisions/#dd-03-one-writer-for-records).

## Backups, recovery and erasure

![Backups, recovery and erasure: weekly exports with manifest checks and a staleness alarm, point-in-time recovery, and in the experimental knowledge graph, sealed content with a key per record, erasure by key destruction recorded in an append-only ledger, restores designed never to resurrect erased content, and two independent recovery keys; all experimental, on synthetic data.](/architecture/diagrams/recovery.svg)

*Source: {{link:platform-v010|lifedeck-platform v0.1.0}} (`5822b9f`, 13 December 2026): backups, the knowledge-graph foundation, erasure and recovery keys. Checked against source: 22 December 2026. Full size: [light](/architecture/diagrams/recovery.svg) · [dark](/architecture/diagrams/recovery.dark.svg).*

**Text description.** Tables are exported to long-term storage weekly. Each export is checked against a manifest of hashes, and an alarm fires if backups go stale. Tables also keep point-in-time recovery.

In the experimental knowledge graph, each record's content is sealed under its own data key, and those keys are wrapped by a cloud-managed key. Erasing a record destroys its key and is written to an append-only erasure ledger. The design requires that a backup restored later can't bring the content back.

Two independent recovery keys, each able to recover alone, are held outside the cloud account, and a recovery check verifies them. The graph currently holds synthetic data only.

**What this does not claim:** these are architectural requirements, not yet guarantees for the owner's data. The knowledge graph doesn't hold the owner's records. Its sealing, erasure and recovery are tested and have been exercised in drills on synthetic data only. The main tables' backups don't use per-record keys.

**Why it looks like this:** [erasure that stays erased](/architecture/decisions/#dd-11-erasure-that-stays-erased).
