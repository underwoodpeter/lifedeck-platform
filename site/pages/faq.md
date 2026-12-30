---
title: Frequently asked questions
description: Short answers about LifeDeck, each saying what is published today and what is still an experimental design or a plan.
path: /faq/
---
# Frequently asked questions

Each answer says what is **published** (released and usable today), what is a **preview** (published, but still changing), what is an **experimental design** (being built, not released) and what is only a **plan**. Every link here comes from the {{link:resources|resource directory}}.

## About LifeDeck

### What is LifeDeck?

LifeDeck is a personal intelligence architecture you own. It keeps the records of a life in one place (trips, documents, policies, bills and cash flow, loyalty programs, personal items, the home's network and power, and medical history), learns from its owner's own decisions, and acts on nothing without the owner's authority. Each instance runs in its owner's own AWS account.

**Status:** preview. The public release is v0.1.0 ({{link:platform-v010|release notes and downloads}}). Interfaces and storage formats may still change, and several capabilities (the knowledge graph and governed automation) run in shadow only.

### Who is developing LifeDeck?

{{byline}}

LifeDeck is designed and maintained by one person, as an open-source project. There is no company or team behind it.

### Is LifeDeck a commercial product or SaaS?

No. LifeDeck is open-source software (MIT licence) that you deploy and operate yourself. There is no account to sign up for, nothing to buy, no subscription and no one operating it on your behalf. This website sells nothing and collects nothing.

### What is personal intelligence?

A system that understands a person's own life, from their own records and their own decisions, and helps them act on it, while staying theirs. In LifeDeck that means: your records and everything it learns belong to you and stay exportable; it learns only from decisions you made yourself; AI models are replaceable tools rather than the place your knowledge lives; and anything consequential stays your decision. The {{link:principles|founding principles}} set this out in full.

## Privacy, security and AI

### How does LifeDeck protect personal information?

- **Your account, not a service.** Each instance runs in its owner's own AWS account: data, compute and keys stay there, and AI inference runs on Amazon Bedrock through that account. There is no LifeDeck service, central database or vendor with access.
- **Minimum necessary disclosure.** Identifiers are masked and secrets removed before text goes to an AI model, and the API shows identifiers only as their last four characters unless you ask. Images and PDFs can't be masked yet, so the platform sends them to a model only with your authorization for that request. The separate, unpublished mail companion has its own path to models, with [its own checks](/security/#incoming-information).
- **Integrity and recovery.** Every record change goes through one versioned writer, so a stale save can't overwrite a newer one or bring back a deleted record, and backups are checked and monitored. Whether an import was complete is a separate question, with its own checks.
- **Erasure integrity (experimental).** Erasing knowledge-graph content destroys its key, and the design requires that no backup can bring it back. The knowledge graph holds synthetic data only in v0.1.0, so this isn't yet a protection for your records.
- **Public code is checked for personal data.** Every public release is scanned for personal values and secrets, built and tested on synthetic data alone, and refused on any finding. A scan lowers the risk; it can't prove that nothing was missed.

**A known limitation of v0.1.0:** a guest you share with can read all of your records. The owner's own deployment has had guest sharing switched off since v0.1.1 (source not yet public), until it is rebuilt. The {{link:security-model|security and privacy model}} describes all of this, with its limitations.

### Can AI agents make changes without authorization?

No. By default, everything extracted from email waits in an Inbox for your decision, and LifeDeck learns only from the decisions you made yourself, never from its own automated actions.

- **Automatic handling is yours to switch on.** You can let LifeDeck handle specific kinds of routine Inbox items that match your own earlier decisions. A master switch stops it, every action is journaled and can be undone, and safety alerts, security notices, requests to act and financial alerts are never handled automatically.
- **Broader governed automation runs in shadow only.** It records what it would have done, and does nothing.
- **Outside agents are guests.** In the {{link:openclaw|OpenClaw showcase}}, the agent reads LifeDeck as a read-only guest; it recommends and cannot act.

### Is LifeDeck tied to a particular AI model?

No. Every AI call goes through one model-neutral layer (Amazon Bedrock's Converse API, through your own AWS account). v0.1.0 lists Anthropic's Claude Sonnet and Haiku and Amazon's Nova Pro and Ergo, and any listed model can take any task. You choose the model for each task in settings, and can compare a candidate in shadow, on the same requests, before trusting it. What LifeDeck has learned lives in your records and decisions, not in a model.

## Personal knowledge and finances

### Why isn't storing documents and using a large language model enough?

Documents may omit context and describe overlapping parts of one event. A model can propose relationships, but useful personal intelligence also needs durable records, verified relationships, owner-confirmed explanations, uncertainty and a history of corrections. The owner should be able to retain those facts when the model changes. The article [Why Accurate Personal Data Is Not Enough](/articles/why-accurate-personal-data-is-not-enough/) makes the case in full.

### Can LifeDeck distinguish a payment from personal spending?

In its design, yes: a payment can be a purchase, a transfer, the settlement of an obligation, or spending that someone else funded. The public preview keeps bills apart from their payments. Reports that apply the distinction are deployed in the owner's instance, source not yet public, with incomplete coverage; the [financial reconciliation showcase](/showcases/financial-reconciliation/) gives the dated status. LifeDeck is not a complete accounting or tax service.

### What happens when a receipt and card charge describe the same purchase?

The reconciliation design keeps both records, links the evidence and counts the purchase once. A posted transaction determines the payment amount; a receipt supplies purchase context. Unclear relationships should remain visible for review. Legitimate repeated payments must never be discarded merely because their amounts and dates match.

### What if only I know why a payment was made?

An explicit owner explanation can establish the missing personal context, such as third-party funding. It should be recorded with the specific event, provenance and scope, and remain correctable. It does not authorize an AI to apply the same explanation to unrelated transactions.

### Are the financial showcase and interactive demo the same thing?

No. The [showcase](/showcases/financial-reconciliation/) is a written illustration with invented figures, based on private development experience. The {{link:demo|browser demo}} is a separate interface demonstration. Neither shows that a feature is publicly available: check the named release before relying on one.

## Companion projects and designs

### What is LifeDeck Admin?

An iPhone and iPad app, with a small backend on your own Mac, for signing in to MFA-protected AWS command-line sessions with Face ID and Apple Passwords AutoFill. It is a separate, optional companion project: LifeDeck doesn't need it.

**Status:** published, version 1.0.0, MIT. See {{link:admin|the LifeDeck Admin page}}, its {{link:repo-admin|source}} and its {{link:security-admin|security notes}}, including the limits of its trust boundary.

### What is LifeDeck OpenClaw?

A competition submission to the OpenClaw Challenge: an OpenClaw agent, confined by NVIDIA OpenShell, that answers "Are we ready for our trip?" by reading LifeDeck as a read-only guest. It found a passport expiring mid-trip, an allergy without a matching meal request and no transport to the airport, and recommended rather than acted.

**Status:** frozen, preserved as submitted. It relies on two LifeDeck changes (the allowlist guest view and structured allergies) that are in security review and not yet in a public release, so it can't be reproduced from public code alone. See {{link:openclaw|the showcase}}, its {{link:openclaw-source|source}} and the {{link:demo|interactive demo}} on its synthetic household.

### What is LifeDeck Ingestion?

The way information reaches LifeDeck.

**Implemented and published today:** the platform's side. v0.1.0 has an interface that accepts proposed items, and the Inbox where they wait for your decision.

**Used privately, not published:** an optional email companion, a separate project, which extracts bookings and bills from mail and sends them to that interface.

Before any model, that companion keeps recognized financial statements, and PDFs it can't fully read, away from AI.

**How it works:** [Input Processing and Information Governance](/architecture/input-processing/) explains the architecture and the status of each part.

**Architectural objectives (experimental, not released):** making intake an independent part of LifeDeck, so that every incoming item is bound to its owner, a retry is told apart from a genuine correction, informational mail is kept out of the way, and anything that may involve money, a change, a cancellation or a deadline is always brought to you. Decisions would stay with you. These are objectives of a design under development: none of it is implemented in a public release, and its detailed design is not published. Parts of it run in the owner's own deployment.

## Open source and resources

### Which components are open source?

All published components are open source, under the MIT licence:

- {{link:repo-platform}}: LifeDeck itself (the app, its infrastructure, the release tools and this website). **Preview**, v0.1.0.
- {{link:repo-admin}}: LifeDeck Admin. **Published**, 1.0.0.
- {{link:repo-openclaw}}: the OpenClaw submission. **Frozen.**

The optional email pipeline is a separate project and is not published.

### Where can I see the architecture, source code, articles and demonstrations?

The {{link:resources|resource directory}} lists every public LifeDeck link by category. In short: the {{link:principles|founding principles}}, the {{link:architecture|architecture overview}}, the {{link:security-model|security and privacy model}}, the {{link:repo-platform|source code}}, {{link:articles|articles}}, {{link:showcases|showcases}} and the {{link:demo|interactive demo}}. The {{link:future-architecture|future architecture}} is a planning document: nothing in it is implemented or scheduled.

### How can I report a security vulnerability?

Privately, through GitHub's private vulnerability reporting, where only the maintainer can see the report: {{link:report-platform|report a vulnerability in LifeDeck}} (also for the OpenClaw submission) or {{link:report-admin|in LifeDeck Admin}}. Reporting needs a GitHub account. Please don't post details in a public issue. {{link:security-platform|SECURITY.md}} says what to include and what to expect.
