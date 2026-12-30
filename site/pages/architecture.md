---
title: Architecture and design
description: LifeDeck is an independent, owner-controlled personal intelligence architecture. Its principles, its reference implementations, and the evidence behind them.
path: /architecture/
---

# Architecture and design

LifeDeck is an owner-controlled personal intelligence architecture, not simply a collection of application features.

> Artificial intelligence may be provided by others. Personal intelligence should belong to the individual.

{{byline}}

### Owner sovereignty

Each instance belongs to its owner and runs in the owner's own cloud account.

### Intelligence separate from authority

External information is evidence, not authority. It becomes a proposal, never an unauthorized change: [input processing](/architecture/input-processing/).

### Evidence-based learning

Only the owner's explicit decisions count as evidence for learning: [the Evidence Firewall](/architecture/evidence-firewall/).

### Model independence

AI models are interchangeable components. Inference runs on Amazon Bedrock through the owner's own AWS account.

### Data integrity and recovery

Every record has one guarded writer. Recovery is designed never to undo an erasure; that part is experimental, tested on synthetic data only.

## LifeDeck in context

![LifeDeck in context: the owner's devices, the LifeDeck instance in the owner's own AWS account with AI inference on Amazon Bedrock, backups and the experimental knowledge graph, and the public website, demo and OpenClaw showcase, which are built on synthetic data and have no connection to the owner's private instance.](/architecture/diagrams/context.svg)

*Source: {{link:platform-v010|lifedeck-platform v0.1.0}} (`5822b9f`, 13 December 2026); the public sites from lifedeck-platform `e8cb8e2`; {{link:admin-v100|LifeDeck Admin v1.0.0}}; {{link:openclaw-source|OpenClaw tag challenge-demo}} (`a0c69b7`). Checked against source: 22 December 2026. Full size: [light](/architecture/diagrams/context.svg) · [dark](/architecture/diagrams/context.dark.svg).*

**Text description.** The owner uses the web app and, optionally, LifeDeck Admin on an iPhone or iPad. The LifeDeck instance runs entirely in the owner's own AWS account: the app, its API, its data, its Inbox, its backups, and AI inference on Amazon Bedrock through the owner's own AWS account. An optional mail agent on the owner's computer sends proposals to the Inbox with a companion key, never the owner's authority; it doesn't decide on them or change records. LifeDeck Admin talks only to the owner's own computer over a private network, never to a public endpoint. The public website, the public demo and the OpenClaw showcase are built on synthetic data and have no connection to the owner's private instance. The OpenClaw showcase is a frozen competition submission that ran against its own separate demonstration instance.

## An architecture with reference implementations

LifeDeck is first an architecture. Its software projects are implementations of it, and the architecture is meant to stay stable while they evolve.

**1. The LifeDeck architecture:** principles, conceptual models, governance, information architecture and design decisions. That is these pages, the [founding principles](/principles/) and the [design decisions](/architecture/decisions/).

**2. Reference implementations:**

- **LifeDeck Platform** ({{link:repo-platform|lifedeck-platform}}): personal intelligence. Its public release is a preview, so interfaces and storage formats may still change.
- **LifeDeck Admin** ([project page](/projects/lifedeck-admin/)): operational control. An iPhone and iPad companion for the owner's administrative sessions, with no public endpoint.
- **LifeDeck OpenClaw** ([showcase](/showcases/openclaw/)): agent integration. An agent reads a deliberately limited guest view and can't change anything. It is frozen as submitted.

**3. Evidence and validation:** demonstrations ({{link:demo|interactive demo}}, [showcases](/showcases/)), [security reviews and known limitations](/security/), regression tests in each repository, release history, and [technical articles](/articles/).

LifeDeck is an independent project. It isn't a commercial product or service, it holds no formal certification, and no provider whose services it uses has reviewed or endorsed it.

## Architectural vocabulary

These concepts are the architecture's requirements. They aren't all guarantees yet: how far each is implemented is stated on the linked pages. Governed Execution is experimental and runs in shadow only; Erasure Integrity is experimental and tested on synthetic data only. Each concept links to where it is described and to the decisions behind it.

| Concept | Purpose | Where |
|---|---|---|
| **Owner Sovereignty** | Ownership of data, infrastructure and authority | [The instance](/architecture/instance/), [DD-01](/architecture/decisions/#dd-01-one-owner-one-account) |
| **Information Governance** | Decides what external information is, who may read it and what it may change, before intelligence is applied | [Input processing](/architecture/input-processing/), [DD-04](/architecture/decisions/#dd-04-proposals-not-actions) |
| **Evidence Firewall** | Controls what qualifies as learning evidence | [The Evidence Firewall](/architecture/evidence-firewall/), [DD-05](/architecture/decisions/#dd-05-the-evidence-firewall) |
| **Authority Boundary** | Separates intelligence from permission to act | [Intelligence](/architecture/intelligence/), [DD-04](/architecture/decisions/#dd-04-proposals-not-actions) |
| **Governed Execution** | Controls consequential actions | [Intelligence](/architecture/intelligence/), [DD-06](/architecture/decisions/#dd-06-automation-earns-trust-in-shadow) |
| **Model Independence** | Prevents dependence on a particular AI provider | [Intelligence](/architecture/intelligence/#model-independence-and-the-ai-boundary), [DD-07](/architecture/decisions/#dd-07-model-independence) |
| **Erasure Integrity** | Prevents recovery from resurrecting erased information | [Data](/architecture/data/#backups-recovery-and-erasure), [DD-11](/architecture/decisions/#dd-11-erasure-that-stays-erased) |
| **Contextual Reconciliation** | Resolves overlapping records into one event, and answers each question from it | [Below](#contextual-reconciliation), [DD-13](/architecture/decisions/#dd-13-reconcile-economic-events-not-documents) |
| **Owner-Controlled Publication** | Separates software development from deployment authority | [Delivery](/architecture/delivery/), [DD-09](/architecture/decisions/#dd-09-an-owner-approved-publisher) |

### Contextual Reconciliation

**Purpose:** keep several independent records of one economic or personal event, resolve how they relate, and derive the right answer for the question being asked.

**What it requires:**
- **Stable identity** for an event, a payment instrument and a funding account, including aliases and replacements.
- **Original sources kept,** unless the owner erases them. Real repeated events are never confused with retries.
- **Kinds of claim kept apart:** facts, proposed relationships, owner-confirmed assertions, estimates and unresolved conflicts.
- **Authority per claim:** a posted statement establishes a payment; an invoice establishes an obligation; the owner can establish intent, beneficial ownership or third-party funding.
- **Matching on adequate evidence,** never on amount or merchant alone, allowing for partial and combined payments, rewards and refunds.
- **Interpretation by purpose:** personal expense, liability settlement, income, internal transfer, tax or spending funded by someone else.
- **Views that can be rebuilt** deterministically, labelled with their coverage and any provisional values. A repeated import neither drops nor invents events.
- **Decisions with their history:** scope, time, source and reason. A correction supersedes an assertion; it doesn't rewrite the source.
- **Explicit scope** before a confirmed fact becomes a general rule.
- **Minimal disclosure to models:** deterministic checks and owner review work without any model.

**Status:** an architecture requirement, only partly implemented. The [financial reconciliation showcase](/showcases/financial-reconciliation/) says which parts are in the public preview and which are deployed privately. It doesn't mean that the experimental knowledge graph holds personal records.

**Planned:** a LifeDeck Architecture Reference, versioned independently of the software releases, built on this vocabulary.

## How to read the status of each part

Every diagram marks each part with an outline style **and** a word, never by colour alone:

- **Implemented:** in the public preview release ({{link:platform-v010|lifedeck-platform v0.1.0}}) and in the owner's deployment.
- **Deployed, source not yet public:** running in the owner's deployment (releases v0.1.1 and v0.1.2, December 2026). The source will be published in a later public release.
- **Tested, not deployed:** built and tested in private development, not yet running in the owner's deployment or in a public release. The [mail driver](/architecture/input-processing/#stable-infrastructure-replaceable-intelligence) is one, and its diagram says so.
- **Experimental:** implemented but deliberately limited: running in shadow mode (it records what it would do and does nothing), or holding synthetic data only.
- **Disabled:** present in the code and switched off.
- **Planned:** designed or intended, not implemented. Nothing planned is presented as a protection.
- **Context:** shown for orientation, with no status of its own: people, devices, cloud services and other parts described elsewhere. Drawn with a light grey fill and a thin outline, and named in every legend.

Each diagram names the source it was drawn from and the date it was last checked against that source.

## The architecture, part by part

- **[The instance](/architecture/instance/):** the runtime of one owner's deployment, and its access and privacy boundaries.
- **[Input processing and information governance](/architecture/input-processing/):** how external information is checked, read, proposed and decided on before it becomes knowledge, and the design of a mail driver with replaceable workers.
- **[Data](/architecture/data/):** record integrity with a single writer, and backups, recovery and erasure.
  - **[The data model](/architecture/data/model/):** three logical layers and the entity-relationship models by domain.
  - **[Storage and governance](/architecture/data/storage/):** the temporal knowledge graph, governance and evidence, and the DynamoDB reference implementation.
- **[Intelligence](/architecture/intelligence/):** decisions, learning and automation under the owner's authority, and model independence.
- **[The Evidence Firewall](/architecture/evidence-firewall/):** the principle that decides what counts as evidence for learning.
- **[Delivery](/architecture/delivery/):** from public source to the owner's production, and how public code is kept free of private data.
- **[Design decisions](/architecture/decisions/):** thirteen significant choices, the alternatives considered, the reasons and the trade-offs.
- **Future architecture:** directions under consideration are kept in a separate {{link:future-architecture|planning document}}. Nothing in it is implemented or scheduled unless these pages say so.

## Diagram downloads

Every diagram is a standalone SVG, in a light and a dark version, with its own title and description inside:

- LifeDeck in context: [light](/architecture/diagrams/context.svg) · [dark](/architecture/diagrams/context.dark.svg)
- From external information to trusted personal knowledge (conceptual): [light](/architecture/flows/external-to-trusted.svg) · [dark](/architecture/flows/external-to-trusted.dark.svg)
- Stable infrastructure, replaceable intelligence (tested, not deployed): [light](/architecture/flows/stable-driver.svg) · [dark](/architecture/flows/stable-driver.dark.svg)
- Runtime architecture of an instance: [light](/architecture/diagrams/runtime.svg) · [dark](/architecture/diagrams/runtime.dark.svg)
- Access and privacy boundaries: [light](/architecture/diagrams/access.svg) · [dark](/architecture/diagrams/access.dark.svg)
- Record integrity: one writer: [light](/architecture/diagrams/records.svg) · [dark](/architecture/diagrams/records.dark.svg)
- Backups, recovery and erasure: [light](/architecture/diagrams/recovery.svg) · [dark](/architecture/diagrams/recovery.dark.svg)
- Decisions, learning and automation: [light](/architecture/diagrams/authority.svg) · [dark](/architecture/diagrams/authority.dark.svg)
- Model independence and the AI boundary: [light](/architecture/diagrams/models.svg) · [dark](/architecture/diagrams/models.dark.svg)
- The Evidence Firewall (conceptual): [light](/architecture/diagrams/evidence-firewall.svg) · [dark](/architecture/diagrams/evidence-firewall.dark.svg)
- From source to production: [light](/architecture/diagrams/delivery.svg) · [dark](/architecture/diagrams/delivery.dark.svg)
- Three logical layers: [light](/architecture/diagrams/data-layers.svg) · [dark](/architecture/diagrams/data-layers.dark.svg)
- How to read the data models: [light](/architecture/diagrams/data-notation.svg) · [dark](/architecture/diagrams/data-notation.dark.svg)
- People and identity documents: [light](/architecture/diagrams/data-people.svg) · [dark](/architecture/diagrams/data-people.dark.svg)
- Travel and reservations: [light](/architecture/diagrams/data-travel.svg) · [dark](/architecture/diagrams/data-travel.dark.svg)
- Finance: [light](/architecture/diagrams/data-finance.svg) · [dark](/architecture/diagrams/data-finance.dark.svg)
- Health (mostly planned): [light](/architecture/diagrams/data-health.svg) · [dark](/architecture/diagrams/data-health.dark.svg)
- Property, vehicles and home: [light](/architecture/diagrams/data-home.svg) · [dark](/architecture/diagrams/data-home.dark.svg)
- Temporal knowledge graph: [light](/architecture/diagrams/data-graph.svg) · [dark](/architecture/diagrams/data-graph.dark.svg)
- Governance, authority and evidence: [light](/architecture/diagrams/data-governance.svg) · [dark](/architecture/diagrams/data-governance.dark.svg)
- Contextual reconciliation (conceptual): [light](/architecture/diagrams/pattern-reconciliation.svg) · [dark](/architecture/diagrams/pattern-reconciliation.dark.svg)
- Reference implementation on Amazon DynamoDB: [light](/architecture/diagrams/data-dynamodb.svg) · [dark](/architecture/diagrams/data-dynamodb.dark.svg)
