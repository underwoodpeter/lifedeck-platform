---
title: Input Processing and Information Governance
description: How external information becomes trusted personal knowledge in LifeDeck: checked before any AI, proposed rather than applied, decided by the owner, and what is deployed today.
path: /architecture/input-processing/
---

# Input Processing and Information Governance

> LifeDeck does not merely store personal intelligence. It governs how external information becomes trusted personal knowledge while preserving the owner's authority.

**External information is evidence, not authority.** An email can show that a flight was booked, a statement that a payment was made. Neither can decide what LifeDeck records, what it does next, or what it learns. Anyone can send an email, a document can be wrong or incomplete, and a model can misread both. So information passes through two separate stages: processing, which works out what it says, and authorization, which decides what it changes.

![From external information to trusted personal knowledge](/architecture/flows/external-to-trusted.svg)

*Conceptual, as described on this page; [what is deployed today](#what-is-deployed-today) is listed below. Checked against source and deployment records: 30 December 2026. Full size: [light](/architecture/flows/external-to-trusted.svg) · [dark](/architecture/flows/external-to-trusted.dark.svg).*

**Text description.** Email, documents, APIs and sensors reach a privacy and security gateway before any AI. From there, information is read by fixed rules or, when needed, by an AI model. Anything unreadable or sensitive goes to quarantine, where no AI reads it. The readings are validated and reconciled, and arrive in the Proposal Inbox, together with a notice of what was quarantined. So far nothing has changed. Only a decision crosses the authority boundary: you accept, correct or reject, or have switched on a routine kind. The result is stored by one guarded writer, with its source, a journal entry and Undo. Learning uses only your explicit decisions and returns only suggestions.

## Processing: what does it say?

### 1. Acquire

Information arrives as email, documents, data from connected services, sensor readings, or what the owner types. Two kinds take a shorter way:
- **Manual entry** is already the owner's own act, so it needs no proposal. It goes straight to guarded persistence.
- **Sensor readings** are measurements. They are kept as home telemetry and can raise an alert, but they don't become proposals about the owner's life.

### 2. Identify the source and keep the original

Where something came from is recorded with it. The original stays where it was: reading an email never moves, marks or deletes it. When an interpretation turns out to be wrong, there is still something to check it against.

### 3. Decode, classify and filter, before any AI

Ordinary code opens the message and its attachments, however they were encoded, and works out what kind of thing it is. Offers and device notices are set aside. Financial statements are recognized here and taken out. **A file that can't be read isn't assumed to be harmless:** it is treated as possibly sensitive.

### 4. Disclose the minimum

A model gets only what its task needs. What it doesn't need is masked or removed, and what it must not see is never sent. The best protection for a document is not to send it.

### 5. Extract: rules first, models where they help

Fixed rules give the same answer every time, can be tested, and disclose nothing. They suit statements, known formats, totals and dates. Models are better with the endless variety of booking emails and notices. A model's answer is data to be checked, never an instruction to be followed.

### 6. Validate and reconcile

A reading is compared with what is already known. Does it describe a new event, or one on file? Do the dates and amounts make sense? An alert, a receipt and a statement line can describe one purchase, and two equal purchases can both be real. Matches need more evidence than an equal amount ([Contextual Reconciliation](/architecture/#contextual-reconciliation)).

### 7. Propose

The result is a proposal in the Inbox: what was understood, from which source, and what would change. **A proposal changes nothing.**

## Authorization: what may it change?

### 8. The owner decides

The owner accepts, corrects or rejects. They can also switch on automatic handling for a specific kind of routine item. That is a decision too: explicit, limited and revocable. It never covers safety, security, financial alerts or requests to act.

### 9. Persist under guard

One writer makes every change to a record, and refuses a stale or repeated write. What came through the Inbox keeps its source, and the journal records who decided and under what authority. The decision can be undone.

### 10. Learn from decisions only

The [Evidence Firewall](/architecture/evidence-firewall/) admits the owner's explicit decisions as evidence for learning, and nothing else: no model output, no imported data, no automatic result. What is learned comes back as a suggestion for the owner to decide on.

## Stable infrastructure, replaceable intelligence

Understanding mail is the part that changes most: new senders, new formats, better models. Holding the mailbox credentials, remembering what has been read and enforcing privacy should hardly change at all. If one program does everything, each improvement in understanding also puts continuity and privacy at risk.

The mail driver separates them. **It is built and tested, and passed an independent review, but it isn't installed.** It will be described as operational only after installation and acceptance on real mail.

![Stable infrastructure, replaceable intelligence](/architecture/flows/stable-driver.svg)

*Tested, not deployed. Source: the owner's private mail companion, `f5e48df` (30 December 2026), and its review record. Checked against source: 30 December 2026. Full size: [light](/architecture/flows/stable-driver.svg) · [dark](/architecture/flows/stable-driver.dark.svg).*

**Text description.** A permanent driver stands between the mailbox, the AI model and the Inbox on one side and replaceable workers on the other. The driver keeps the credentials, the reading position, the saved plans, duplicate protection and release control, and it enforces privacy itself. A worker gets checked content and returns proposals. It has no network, no credentials and no right to write. A new worker is tested from outside, stands by without reading mail, and runs only after the owner approves exactly that build. If it fails, the driver returns to a safe earlier release or suspends, and mail waits.

How understanding can improve without weakening the rest:

- **Continuity.** Active and standby workers share the driver's one reading position and its saved plans, so a switch is designed neither to skip an email nor to process one twice. Each item carries its own key, and the Inbox recognizes one it already has.
- **Privacy.** The driver checks every email before a worker sees it, and every request before a model does. A new worker can't change either check.
- **Owner authority.** Passing its tests makes a worker eligible, not active. Activating it takes the owner's approval of that exact build, and so does a manual rollback.
- **Safe failure.** The driver goes back by itself only to a release that is intact, tested, approved and not known to be vulnerable. If there is none, processing stops and mail waits in the mailbox.

**What it wouldn't protect against:** a computer that is itself compromised, or a statement the check doesn't recognize.

## What is deployed today

The words are those of the [architecture's status legend](/architecture/#how-to-read-the-status-of-each-part). "Implemented" and "Deployed" parts run in the owner's deployment; "Tested, not deployed" means implemented and awaiting deployment; "Experimental" is still under development; "Planned" is direction only.

| Stage | What exists | Status |
|---|---|---|
| Acquisition | Manual entry, the proposal interface, home telemetry | Implemented |
| Acquisition | The mail companion, a separate private project | Deployed, source not yet public |
| Original evidence | Mail read without moving, marking or deleting it; mailbox opened read-only | Deployed, source not yet public |
| Privacy filter for mail | Recognized financial statements, and PDFs that can't be fully read, kept from models | Deployed, source not yet public; [limits](/security/#incoming-information) |
| Masking | Identifiers and secrets masked in text the platform sends to a model; not applied by the mail companion | Implemented |
| Deterministic extraction | Statement transactions read and checked for completeness without a model; one card issuer | Deployed, source not yet public |
| Selective use of models | Booking and bill emails read by the model the owner chose | Deployed, source not yet public |
| Reconciliation | Bills kept apart from payments | Implemented |
| Reconciliation | A bill and its card charge counted once; spending calculated from transactions | Deployed, source not yet public; coverage incomplete |
| Proposal, decision, journal, Undo | The Inbox, safety guard, decision journal and single writer | Implemented |
| Learning | The Evidence Firewall and rule suggestions | Implemented |
| Learning | Acting on approved rules | Experimental (shadow only) |
| Repeat-safe submission | The Inbox side recognizes a keyed item it already has | Deployed, source not yet public; used once the driver is installed |
| Mail driver | Separate workers, driver-held privacy checks, standby, activation, rollback | Tested, not deployed |
| One gateway for every source | The same checks before any AI, whatever the source | Planned |

**What this does not claim:** that every source already passes through one gateway, that every sensitive document is recognized, or that a proposal is always right. That is why the owner decides.

**Related:** [Security and privacy model](/security/#incoming-information), [Why AI Should Not Be the First Reader of Your Personal Data](/articles/why-ai-should-not-be-the-first-reader-of-your-personal-data/), [proposals, not actions](/architecture/decisions/#dd-04-proposals-not-actions), [financial reconciliation showcase](/showcases/financial-reconciliation/).
