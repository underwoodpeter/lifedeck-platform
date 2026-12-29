---
title: Security and privacy model
description: How LifeDeck controls data, access, AI and automation, and the known limitations of the current release.
path: /security/
---
# Security and privacy model

This page describes the public release, **v0.1.0**. It says what LifeDeck does today, including its known limitations. Where a later release changes something, that is said too.

## Your account, your data

- **Self-hosted, one owner per instance.** Every LifeDeck instance is deployed into its owner's own AWS account. There is no LifeDeck service, no central database and no vendor with access to your instance.
- **Data, compute and keys stay in your account.** Records live in your DynamoDB tables and files in your S3 buckets, in the region you deploy to.
- **AI inference runs on Amazon Bedrock, through your own AWS account.** LifeDeck sends model requests only to Amazon Bedrock, under your account's permissions. It has no account with, and sends nothing directly to, any model's maker (in v0.1.0, Anthropic and Amazon). How Bedrock handles requests is governed by AWS's terms for Bedrock, not by LifeDeck. v0.1.0 uses Bedrock's US cross-region inference profiles, so a model request may be processed in another AWS Region in the United States; your stored data stays where you deployed it.
- **Your configuration stays out of the code.** Anything specific to you, such as your own finance rules, lives in private configuration, never in the source repository.

## Signing in and access

- **Sign-in** uses Amazon Cognito in your account. API Gateway checks the token on every request, and the user is always taken from the token, never from the request.
- **New accounts get nothing.** Anyone who can reach an instance can create an account, but until the owner shares with it, it sees only an "access pending" screen, and the API refuses everything else.
- **Guests in v0.1.0 can read everything.** A guest the owner shares with can read all of the owner's records (events, travelers, documents, visas), but can't change them. Administrative features, AI models and home features stay owner-only. **This is a known limitation.** The owner's own deployment serves its owner only: guest sharing has been switched off there since v0.1.1 (December 2026, source not yet public) and stays off until it is rebuilt.
- **Calendar link.** The optional calendar subscription URL contains a random 192-bit token, and anyone who has the URL can read the feed. Treat it like a password. Regenerating it revokes the old link.

## AI and automation

- **Model independence.** Every AI call goes through one model-neutral layer (Bedrock's Converse API). The owner chooses which model handles which task, in settings, and can compare a candidate model in shadow before trusting it.
- **Minimum necessary disclosure.** Before any text is sent to a model, the model layer masks the protected values in it: full hardware identifiers to their last four characters, and secrets such as passwords and access codes entirely. Originals are put back only into the answer shown to the owner, from that request's own values. Images and PDFs can't be masked yet, so they go to a model only with the owner's explicit authorization for that request. The same masking applies to what the API returns: identifiers are shown as their last four characters and secrets not at all, unless the owner asks to reveal them.
- **What these controls don't cover.** They belong to the platform's own model layer. The optional mail companion is a separate, unpublished project with its own path to models on Amazon Bedrock. Since 28 December 2026, the version the owner runs recognizes card, bank and brokerage statements on the owner's computer, before any model, and keeps their contents from models (deployed, source not yet public). It recognizes supported layouts only: an unusual layout can be missed, and a missed statement can still reach a model. A scanned or locked PDF is held back only when its name or its email identifies it as a statement, and images, such as screenshots, aren't checked. It can also hold back a document that isn't a statement. A short description (institution, type, last four digits and period) goes to the Inbox like any other item, and can reach a model there.
- **Your own AWS account is still the cloud.** Running in your account keeps your data under your control; it doesn't mean that no cloud service processes it. A question you ask about your records sends the model a text version of the records in the view you ask from, which can include financial ones.
- **AI proposes; you decide.** Items extracted from email wait in an Inbox for the owner's approval, unless the owner has switched on automatic handling for that kind of routine item. That handling stops at a master switch, is journaled and can be undone, and never applies to safety alerts, security notices, requests to act or financial alerts. Learning comes only from the owner's explicit decisions, never from the system's own automated actions. Governed automation exists only in shadow mode in this release: it records what it would have done, and does nothing.
- **Every decision is journaled.** Inbox decisions are recorded with who made them, on what authority and with what command, so they can be explained and reviewed.

## Integrity, recovery and erasure

- **Stale saves can't overwrite or resurrect records.** Every change goes through one versioned writer: a unique revision per write, conditional updates, and deletion markers that stop a stale device from bringing a deleted record back. This protects writes; whether an import captured everything is [checked separately](/architecture/data/#record-integrity-one-writer).
- **Backups (implemented)** use point-in-time recovery (35 days) and weekly exports kept in your account, checked against a manifest of hashes, with an alarm if they go stale. These backups can still contain records deleted after the backup was taken.
- **Erasure integrity (experimental).** In the knowledge graph, content is sealed under per-record keys. Erasing a record destroys its key (crypto-shredding) and is recorded in an append-only ledger, and the design requires that a restored backup can't bring the content back. Two independent recovery keys protect against losing access. In v0.1.0 the knowledge graph holds synthetic data only, so this is tested on synthetic data and isn't yet a protection for your records.
- **Deleting the stack doesn't delete your data.** The tables, the files bucket and the user pool are retained if the infrastructure is removed; deleting them is a deliberate, separate step.

## The release process

- **Public code is checked for personal data.** Every public release is produced by a release tool that scans the code for personal values and secrets, builds and tests the copy on synthetic data alone, and refuses on any finding. This lowers the risk; passing a scan isn't proof that no private data is there.
- **Continuous integration has no AWS credentials** and no production configuration. Every test suite runs on synthetic data.
- **Releases are versioned tags,** each with a manifest of the storage formats it reads and writes and the oldest release it can roll back to.

## This website and the demo

- **No cookies, no tracking scripts, no third parties.** This site sets no cookies, runs no scripts, loads nothing from any other domain (no external fonts) and does no fingerprinting; the demo sets no cookies and loads nothing from any other domain either.
- **Visit statistics, from the web service's own records.** To see how this site and the demo are used, the web service (Amazon CloudFront) keeps a short record of each request: the time, the page or file requested, the response and its size, the site name, the browser identification, and the country CloudFront derives from the connection. **Your network address, your network operator, the page you came from, query strings and cookies are never recorded.** A storage lifecycle rule removes these records three days after they are written; the storage service carries out such removals in the background, so one may complete somewhat later. Before then, they are reduced to daily totals (page views, downloads, countries, automated traffic and errors). The totals name only this site's own pages and files, never any other address requested, and hold no information about individual visitors. Only the site's owner can see them, and nothing is shared with anyone. Operation is also watched through aggregate error counts and a monthly cost budget.
{{demo}}- **The demo runs entirely in your browser.** [demo.lifedeckai.org](https://demo.lifedeckai.org/) shows a synthetic household, keeps your changes in your browser's own storage, and makes no sign-in, backend or AI request. It is separate from this site, with its own storage, and has no access to any real LifeDeck instance. Public demonstrations are intended to use synthetic data, and what is published is subject to privacy review. Isolation is a boundary on access; it doesn't by itself prove that example content is free of personal identifiers.{{coming-soon}}- **Interactive demo — coming soon.** When it is published, the demo will run entirely in your browser: synthetic data only, kept in your browser's own storage, with no sign-in, backend or AI request. It will be separate from this site, with its own storage, and have no access to any real LifeDeck data.{{/demo}}

## Reporting a vulnerability

Please report vulnerabilities privately, through GitHub's private vulnerability reporting: [report a vulnerability](https://github.com/underwoodpeter/lifedeck-platform/security/advisories/new) on the lifedeck-platform repository. Only the maintainer can see the report. Please don't post details in a public issue. See [SECURITY.md](https://github.com/underwoodpeter/lifedeck-platform/blob/main/SECURITY.md) for what to include and what to expect.
