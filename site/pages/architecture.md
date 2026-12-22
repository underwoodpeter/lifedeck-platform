---
title: Architecture and design
description: How LifeDeck is built as a personal intelligence architecture: one owner, one account, human authority over every decision, model independence, and recovery that respects erasure.
path: /architecture/
---

# Architecture and design

LifeDeck is a personal intelligence architecture, not a collection of app features. Each instance belongs to one owner and runs in that owner's own cloud account, with no LifeDeck service in between. Information from outside becomes a proposal the owner decides on, never a change by itself. Only the owner's explicit decisions count as evidence for learning. AI models are interchangeable parts called inside the owner's account. Recovery is designed so that an erasure stays erased.

These pages describe how that is built, what is implemented today, and what isn't yet. They follow the [founding principles](/principles/) and the [security and privacy model](/security/).

## How to read the status of each part

Every diagram marks each part with an outline and a word, never by colour alone:

- **Implemented:** in the public preview release ({{link:platform-v010|lifedeck-platform v0.1.0}}) and in the owner's deployment.
- **Deployed, source not yet public:** running in the owner's deployment (releases v0.1.1 and v0.1.2, December 2026). The source will be published in a later public release.
- **Experimental:** implemented but deliberately limited: running in shadow mode (it records what it would do and does nothing), or holding synthetic data only.
- **Disabled:** present in the code and switched off.
- **Planned:** designed or intended, not implemented. Nothing planned is presented here as a protection.

Each diagram names the source it was drawn from and the date it was last checked against that source.

## LifeDeck in context

![LifeDeck in context: the owner's devices, the LifeDeck instance in the owner's own AWS account with its AI models, backups and experimental knowledge graph, and the separate public website, demo and OpenClaw showcase, which hold no personal data.](/architecture/diagrams/context.svg)

*Source: {{link:platform-v010|lifedeck-platform v0.1.0}} (`5822b9f`, 13 December 2026); the public sites from lifedeck-platform `e8cb8e2`; {{link:admin-v100|LifeDeck Admin v1.0.0}}; {{link:openclaw-source|OpenClaw tag challenge-demo}} (`a0c69b7`). Checked against source: 22 December 2026.*

**Text description.** The owner uses the web app and, optionally, LifeDeck Admin on an iPhone or iPad. The LifeDeck instance runs entirely in the owner's own AWS account: the app, its API, its data, its Inbox, its backups, and AI models called inside the same account. An optional mail agent on the owner's computer sends proposals to the Inbox; it can't change records. LifeDeck Admin talks only to the owner's own computer over a private network, never to a public endpoint. The public website and the public demo are separate, hold no personal data and have no connection to any instance. The OpenClaw showcase is a frozen competition submission that ran against a separate demonstration instance.

## The architecture, part by part

- **[The instance](/architecture/instance/):** the runtime of one owner's deployment, and its access and privacy boundaries.
- **[Data](/architecture/data/):** record integrity with a single writer, and backups, recovery and erasure.
- **[Intelligence](/architecture/intelligence/):** decisions, learning and automation under the owner's authority, and model independence.
- **[Delivery](/architecture/delivery/):** from public source to the owner's production, and how public code is kept free of private data.
- **[Design decisions](/architecture/decisions/):** the significant choices, the alternatives considered, the reasons and the trade-offs.

## LifeDeck projects

- **LifeDeck Platform** ({{link:repo-platform|lifedeck-platform}}): the open-source platform these pages describe. Its public release is a preview: interfaces and storage formats may still change.
- **LifeDeck Admin** ([project page](/projects/lifedeck-admin/), {{link:repo-admin|source}}): an iPhone and iPad companion for the owner's MFA-protected administrative sessions, with no public endpoint.
- **LifeDeck OpenClaw** ([showcase](/showcases/openclaw/), {{link:repo-openclaw|source}}): a competition submission in which an agent reads a deliberately limited guest view and can't change anything. It is frozen as submitted.
- **Future architecture** ({{link:future-architecture|planning document}}): directions under consideration. Nothing in it is implemented or scheduled unless these pages say so.
