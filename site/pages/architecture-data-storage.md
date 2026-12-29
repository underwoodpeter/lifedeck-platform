---
title: Storage and governance models
description: LifeDeck's temporal knowledge graph, its governance and evidence model, and its reference implementation on Amazon DynamoDB.
path: /architecture/data/storage/
---

# Storage and governance models

This page shows:
- **the experimental temporal knowledge graph;**
- **the governance and evidence model**, which records who decided what, and on what authority;
- **the reference implementation** on Amazon DynamoDB.

The conceptual and domain models are on [the data model](/architecture/data/model/) page.

## The temporal knowledge graph

![Temporal knowledge graph: entities with stable ids have hash-chained versions with valid and recorded time; each version's personal content is sealed under its own data key; aliases resolve to one entity; typed, dated relationships and dated observations; an erasure destroys data keys and is written to an append-only ledger. All experimental.](/architecture/diagrams/data-graph.svg)

*Source: {{link:platform-v010|lifedeck-platform v0.1.0}} (`5822b9f`, 13 December 2026): the knowledge graph foundation, its key ring and erasure. Checked against source: 22 December 2026. Full size: [light](/architecture/diagrams/data-graph.svg) · [dark](/architecture/diagrams/data-graph.dark.svg).*

**Text description.** The knowledge graph is experimental and holds synthetic data only.
- **Entities:** an entity has a stable id, a type that never changes, and a status. It has one or more versions, hash-chained, each with valid time (when it was true in the world) and recorded time (when LifeDeck learned it).
- **Sealed content:** each version's personal content is sealed under its own data key.
- **Aliases:** legacy ids and identifiers resolve to one entity at a time.
- **Relationships:** a relationship is typed, directed and dated, joins two entities, and is versioned like an entity. Another endpoint is another relationship.
- **Observations:** dated facts about an entity.
- **Erasure:** an erasure destroys the data keys of what it removes and is written to an append-only ledger. The design requires that a restored backup can't bring the content back.

**What this does not claim:** these are experimental requirements, tested on synthetic data, not guarantees for the owner's records, which the graph doesn't hold yet.

## Governance, authority and evidence

![Governance, authority and evidence: a proposal is acted on by commands; a command that is done results in one decision with its actor and authority and one permanent completion, while failed, abandoned or held commands have none; automatic kinds switched on by the owner authorize routine decisions; only explicit owner decisions become evidence, which supports rule suggestions; approved rules plan execution in shadow only.](/architecture/diagrams/data-governance.svg)

*Source: {{link:platform-v010|lifedeck-platform v0.1.0}} (`5822b9f`, 13 December 2026): the decision journal, automatic handling, the Evidence Firewall, rules and governed execution in shadow. Checked against source: 22 December 2026. Full size: [light](/architecture/diagrams/data-governance.svg) · [dark](/architecture/diagrams/data-governance.dark.svg).*

**Text description.**
- **Proposals and commands:** a proposal (an Inbox item) is acted on by zero or more commands, each one action under a lock.
- **Commands:** a command is claimed once under its id, by a write-ahead record, and runs under the item's lock, which expires so a stuck lock can be recovered. It ends done, failed, abandoned or held for review.
- **Execution guarantee:** at most once, not exactly once.
  - **Retries:** retrying with the same id never runs the command again; it returns the recorded result. A retry after a failure is a new command.
  - **No duplicate commits:** a command's decision and completion are committed together and conditionally, so one command never commits more than one decision.
  - **Interruptions:** a command interrupted by a timeout or crash is settled later without rerunning anything. Work found finished is recorded as done (recovered), untouched work as abandoned, and partial work is held for the owner's review, never silently repeated.
- **Decisions:** only a command that is done results in a decision (zero or one per command), which records its actor (the owner, automatic or system) and its authority. Each decision has one permanent, minimal completion record, deleted with the decision under owner erasure. An undo is a new decision that supersedes the earlier one.
- **Automatic kinds:** switched on by the owner, they authorize routine automatic decisions.
- **Evidence:** a decision becomes evidence only if it is an explicit owner decision. Automatic outcomes and delegated authority never do.
- **Rules:** evidence supports rule suggestions after repeated decisions. A suggestion becomes a versioned, reversible rule only when the owner approves it.
- **Execution:** execution plans for rules run in shadow only. They record what they would do and execute nothing.

The model keeps three questions apart:
- **Authenticity:** is the source genuine?
- **Authority:** was it decided by someone entitled to decide?
- **Evidence:** may it teach the system?

Authorization to act never establishes that something is true. See [the Evidence Firewall](/architecture/evidence-firewall/).

**Claims and derived reports.** A confirmation applies to the transaction it was made about, such as "someone else funded this purchase", and not to the merchant or to later purchases. Reports are projections: they are calculated from records and confirmed claims, can be rebuilt, and are never a second source of truth. This describes the design. The experimental graph holds synthetic data only, so no real financial claims are stored in it. See [DD-13](/architecture/decisions/#dd-13-reconcile-economic-events-not-documents).

## Reference implementation on Amazon DynamoDB

![Reference implementation on Amazon DynamoDB: an owner-partitioned record table of versioned items with conditional writes and deletion markers; an Inbox table indexed by status; a retained journal table; an experimental graph table with indexes over every version and a separate key table never in long-term exports; object storage for files; a time-series table for home telemetry; point-in-time recovery and weekly hash-checked exports.](/architecture/diagrams/data-dynamodb.svg)

*Source: {{link:platform-v010|lifedeck-platform v0.1.0}} (`5822b9f`, 13 December 2026): the infrastructure template and the storage modules. Checked against source: 22 December 2026. Full size: [light](/architecture/diagrams/data-dynamodb.svg) · [dark](/architecture/diagrams/data-dynamodb.dark.svg).*

**Text description.** How the layers are stored in the reference implementation, at a high level:
- **Records:** an owner-partitioned table of versioned items, with conditional writes and deletion markers.
- **Proposals:** an Inbox table, with an index by status.
- **Decisions, evidence, rules and execution:** a retained journal table.
- **The experimental graph:** its own table of entity and relationship versions, with indexes over every version for outgoing links, incoming links and entities by type. Its data keys are in a separate table that is never included in long-term exports.
- **Files and images:** object storage, reached through short-lived signed links.
- **Home telemetry:** a time-series table whose readings expire.
- **Backups:** every table has point-in-time recovery, and weekly exports are checked against a manifest of hashes. Backups can still contain records deleted after they were taken. Only the experimental graph's sealed content is designed to stay unreadable after erasure, and that is tested on synthetic data only.

**What this does not claim:**
- This is one implementation of the logical model, not the model itself. Another implementation could store the same layers differently.
- The detailed schema, key formats and field-level dictionary are kept in the owner's private engineering documentation.

**Related:** [the data model](/architecture/data/model/), [record integrity and recovery](/architecture/data/), [managed services](/architecture/decisions/#dd-02-managed-serverless-services).
