---
title: LifeDeck
description: A personal intelligence architecture founded on individual ownership, privacy, data sovereignty and model independence.
path: /
---
# A personal intelligence architecture you own

{{byline}}

LifeDeck keeps the records of a life in one place: trips, documents, policies, bills and cash flow, loyalty programs, personal items, the home's network and power, and medical history. It learns from its owner's own decisions, and nothing acts on the owner's behalf without their authority.

![AI models change. Your personal intelligence endures.](/concepts/intelligence-endures.svg)

It is built on four commitments:

- **Individual ownership.** Your records, your accumulated knowledge and the decisions you have taught it belong to you, and stay exportable, recoverable and transferable.
- **Privacy.** Each instance runs in its owner's own AWS account. There is no LifeDeck service in between, and no one else holds a copy.
- **Data sovereignty.** Your data, compute and keys stay in your account, under your control, stored in the region you choose.
- **Model independence.** AI models sit behind one model-neutral layer. Any listed model can take any task, models can be compared before they are trusted, and none is essential to keeping what LifeDeck has learned.

![How personal information becomes personal intelligence](/concepts/information-to-intelligence.svg)

## Beyond personal information

Personal data records what happened. Personal knowledge adds context and meaning. Personal intelligence combines them to help an individual make better decisions.

A credit card statement can accurately record a payment but cannot necessarily establish whose expense it was, why it was made or whether it consumed the owner's own funds. The answer may require a receipt, an earlier transaction, a relationship or something only the individual knows.

LifeDeck does not merely store personal intelligence. It governs how external information becomes trusted personal knowledge while preserving the owner's authority: [see how](/architecture/input-processing/).

LifeDeck is an exploration of how that understanding can be preserved, corrected and reused independently of any particular AI model. A document is not a conclusion, an inference is not a confirmed fact, and permission to act is not permission to learn a new rule.

Read [Why AI Should Not Be the First Reader of Your Personal Data](/articles/why-ai-should-not-be-the-first-reader-of-your-personal-data/), [Why Accurate Personal Data Is Not Enough](/articles/why-accurate-personal-data-is-not-enough/) and the [financial reconciliation showcase](/showcases/financial-reconciliation/).

## What it is, and what it is not

LifeDeck is open-source software (MIT licence) that you deploy and operate yourself. It is **not** a commercial product, a subscription service or a hosted SaaS offering: there is no account to sign up for here, nothing to buy, and no one operating it on your behalf.

The current public release, **v0.1.0**, is a preview. Interfaces and storage formats may still change, and several capabilities (the knowledge graph and governed automation) run in shadow only.

## Read more

- [Founding principles](/principles/): the seventeen principles LifeDeck is built to hold to.
- [Showcases](/showcases/): demonstrations, research projects and competition submissions built on the architecture, each one demonstration of it rather than its purpose.
- [Security and privacy model](/security/): how data, access, AI and automation are controlled, and the known limitations.
- [Articles](/articles/): published writing about LifeDeck.
- {{link:faq|Frequently asked questions}}: short answers, telling what is published from what is still a design or a plan.
- {{link:resources|Resources}}: every public LifeDeck link, by category.

## Try it, or run it

{{demo}}- **Interactive demo:** [demo.lifedeckai.org](https://demo.lifedeckai.org/) runs entirely in your browser on a synthetic household, the one from the [OpenClaw showcase](/showcases/openclaw/). There is no sign-in, no backend and no AI call.{{coming-soon}}- **Interactive demo — coming soon.** It will run entirely in your browser on synthetic data, the household from the [OpenClaw showcase](/showcases/openclaw/), with no sign-in, no backend and no AI call.{{/demo}}
- **Source code:** [github.com/underwoodpeter/lifedeck-platform](https://github.com/underwoodpeter/lifedeck-platform), with the self-hosting guide in its README.
