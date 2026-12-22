---
title: Intelligence
description: How LifeDeck learns and automates under the owner's authority, and how it keeps AI models interchangeable and inside the owner's account.
path: /architecture/intelligence/
---

# Intelligence

LifeDeck's intelligence is built to stay subordinate to its owner. Proposals wait for the owner. Learning uses only the owner's explicit decisions. Automation earns trust in shadow before it can act. Models are replaceable parts behind one layer, never sources of authority.

## Decisions, learning and automation

![Decisions, learning and automation: companion sources produce Inbox proposals; the safety guard keeps safety, security, money and required action in front of the owner; the owner decides; decisions are journaled; the Evidence Firewall admits only explicit owner decisions; rule suggestions need the owner's approval; governed execution runs in shadow only; live execution is planned.](/architecture/diagrams/authority.svg)

*Source: {{link:platform-v010|lifedeck-platform v0.1.0}} (`5822b9f`, 13 December 2026): the Inbox, safety guard, decision journal, Evidence Firewall, rules and governed execution in shadow. Checked against source: 22 December 2026. Full size: [light](/architecture/diagrams/authority.svg) · [dark](/architecture/diagrams/authority.dark.svg).*

**Text description.**
- **Proposals, not changes:** information from companion sources becomes an Inbox proposal, never a change.
- **The safety guard:** a deterministic guard keeps anything about safety, security, money or required action in front of the owner.
- **The owner's decisions:** the owner approves, rejects or undoes. Each decision runs under a lock and is recorded permanently in the decision journal.
- **Evidence for learning:** only those explicit owner decisions count. The Evidence Firewall excludes automatic outcomes and model output.
- **Rules:** from that evidence, a miner proposes rules, which stay suggestions until the owner approves them.
- **Execution:** governed execution of approved rules runs in shadow only. It records what it would have done and executes nothing. Live execution is planned and needs its own approval.

**What this does not claim:** nothing in LifeDeck acts on the owner's behalf today. Governed execution is experimental and shadow-only.

**The principle in depth:** [the Evidence Firewall](/architecture/evidence-firewall/).

**Why it looks like this:** [proposals, not actions](/architecture/decisions/#dd-04-proposals-not-actions), [the Evidence Firewall](/architecture/decisions/#dd-05-the-evidence-firewall), [automation earns trust in shadow](/architecture/decisions/#dd-06-automation-earns-trust-in-shadow).

## Model independence and the AI boundary

![Model independence: AI tasks and masked protected values pass through one model layer on Bedrock's model-neutral Converse API in the owner's account, with the owner's choice of model per task, a shadow model for comparison and evaluation datasets; answers are parsed as data, never as instructions.](/architecture/diagrams/models.svg)

*Source: {{link:platform-v010|lifedeck-platform v0.1.0}} (`5822b9f`, 13 December 2026): the model layer, model settings, evaluation datasets and masking. Checked against source: 22 December 2026. Full size: [light](/architecture/diagrams/models.svg) · [dark](/architecture/diagrams/models.dark.svg).*

**Text description.**
- **One model layer:** every AI task (review, extraction, questions) calls one model layer. It uses Amazon Bedrock's model-neutral Converse API in the owner's own account, so any listed model can take any task.
- **The owner chooses:** which model runs each task is the owner's setting.
- **Shadow comparison:** a shadow model can answer the same requests for comparison, without its answers being used.
- **Evaluation:** datasets with frozen versions and held-out cases measure models before a change.
- **Masking:** before a request leaves the app's data, protected values are masked, identifiers to their last four characters and secrets entirely.
- **Answers are data:** a model's answer is parsed as data, never followed as an instruction. Masked values are restored only where the answer left them unchanged.

**Why it looks like this:** [model independence](/architecture/decisions/#dd-07-model-independence).
