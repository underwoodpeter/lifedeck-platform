---
title: Intelligence
htmlTitle: Intelligence: decisions, learning and model independence · LifeDeck
description: How LifeDeck learns and automates under the owner's authority, and how it keeps AI models interchangeable, with inference through the owner's own AWS account.
path: /architecture/intelligence/
---

# Intelligence

LifeDeck's intelligence is built to stay subordinate to its owner. Proposals wait for the owner. Learning uses only the owner's explicit decisions. Automation earns trust in shadow before it can act. Models are replaceable parts behind one layer, never sources of authority.

## Decisions, learning and automation

![Decisions, learning and automation: companion sources produce Inbox proposals; the safety guard keeps safety, security, money and required action in front of the owner; the owner decides; decisions are journaled; the Evidence Firewall admits only explicit owner decisions; rule suggestions need the owner's approval; governed execution runs in shadow only; live execution is planned.](/architecture/diagrams/authority.svg)

*Source: {{link:platform-v010|lifedeck-platform v0.1.0}} (`5822b9f`, 13 December 2026): the Inbox, safety guard, decision journal, Evidence Firewall, rules and governed execution in shadow. Checked against source: 22 December 2026. Full size: [light](/architecture/diagrams/authority.svg) · [dark](/architecture/diagrams/authority.dark.svg).*

**Text description.**
- **Proposals, not changes:** information from companion sources becomes an Inbox proposal. It changes nothing until the owner decides, or until the owner has switched on automatic handling for that kind of routine item.
- **The safety guard:** a deterministic guard keeps anything about safety, security, money or required action in front of the owner.
- **The owner's decisions:** the owner approves, rejects or undoes. Each decision runs under a lock and is recorded permanently in the decision journal.
- **Evidence for learning:** only those explicit owner decisions count. The Evidence Firewall excludes automatic outcomes and model output.
- **Rules:** from that evidence, a miner proposes rules, which stay suggestions until the owner approves them.
- **Execution:** governed execution of approved rules runs in shadow only. It records what it would have done and executes nothing. Live execution is planned and needs its own approval.

**What this does not claim:** governed execution of rules acts on nothing today; it is experimental and shadow-only. Separately, the owner can switch on automatic handling for specific kinds of routine Inbox items that match their own earlier decisions. A master switch stops it, every action is journaled and can be undone, its outcomes are never evidence, and safety, security, action-required and financial items are never handled automatically.

**The principle in depth:** [the Evidence Firewall](/architecture/evidence-firewall/).

**Why it looks like this:** [proposals, not actions](/architecture/decisions/#dd-04-proposals-not-actions), [the Evidence Firewall](/architecture/decisions/#dd-05-the-evidence-firewall), [automation earns trust in shadow](/architecture/decisions/#dd-06-automation-earns-trust-in-shadow).

## Model independence and the AI boundary

![Model independence: every AI task goes through one model layer, which masks protected values in the text before anything is sent and sends images and PDFs only with the owner's authorization, to Bedrock's model-neutral Converse API through the owner's AWS account, with the owner's choice of model per task, a shadow model for comparison and evaluation datasets; answers are parsed as data, never as instructions.](/architecture/diagrams/models.svg)

*Source: {{link:platform-v010|lifedeck-platform v0.1.0}} (`5822b9f`, 13 December 2026): the model layer, model settings, evaluation datasets and masking. Checked against source: 22 December 2026. Full size: [light](/architecture/diagrams/models.svg) · [dark](/architecture/diagrams/models.dark.svg).*

**Text description.**
- **One model layer:** every AI task (review, extraction, questions) calls one model layer. It uses Amazon Bedrock's model-neutral Converse API through the owner's own AWS account, so any listed model can take any task. v0.1.0 uses Bedrock's US cross-region inference profiles, so a request may be processed in another AWS Region in the United States.
- **The owner chooses:** which model runs each task is the owner's setting.
- **Shadow comparison:** a shadow model can answer the same requests for comparison, without its answers being used.
- **Evaluation:** datasets with frozen versions and held-out cases measure models before a change.
- **Masking, in the model layer:** before any text is sent to a model, the model layer masks the protected values in it: full hardware identifiers to their last four characters, and authentication secrets entirely. Images and PDFs can't be masked yet, so they go to a model only with the owner's explicit authorization for that request. This covers the platform's own model layer, not a separate mail companion, which has [its own checks](/security/#incoming-information).
- **Calculations stay deterministic:** a model can suggest that two records belong together. Totals, matching rules and completeness checks are ordinary code, and an owner's confirmation of one case doesn't become a general rule by itself ([DD-13](/architecture/decisions/#dd-13-reconcile-economic-events-not-documents)).
- **Answers are data:** a model's answer is parsed as data, never followed as an instruction. Masked values in an answer are put back only from that request's own originals.

**Why it looks like this:** [model independence](/architecture/decisions/#dd-07-model-independence).
