---
title: The Evidence Firewall
description: The architectural principle that decides what counts as evidence for learning in LifeDeck: only the owner's explicit decisions.
path: /architecture/evidence-firewall/
---

# The Evidence Firewall

A personal AI system that learns from its own output can turn its assumptions into facts. A wrong extraction is applied automatically. The automatic outcome then looks like a confirmed example, the next extraction leans on it, and the system grows more confident about something no one ever confirmed. In time it may treat its own habits as permission to act.

LifeDeck's answer is a named architectural principle: **only the owner's explicit decisions count as evidence for learning.** Everything else is kept and explained, but is never evidence and never authority.

![The Evidence Firewall, conceptual: the owner's explicit decisions are admitted as evidence; model output, automatic outcomes, agent actions and imported data are not evidence and never authority; admitted evidence feeds the evidence index and learning, which produces only suggestions that go back to the owner as decisions.](/architecture/diagrams/evidence-firewall.svg)

*Source: {{link:platform-v010|lifedeck-platform v0.1.0}} (`5822b9f`, 13 December 2026): the decision journal, the evidence index and the rule suggestions. A conceptual illustration: the parts shown are implemented; the drawing simplifies their flow. Checked against source: 22 December 2026. Full size: [light](/architecture/diagrams/evidence-firewall.svg) · [dark](/architecture/diagrams/evidence-firewall.dark.svg).*

**Text description.** Many things happen in LifeDeck:
- the owner approves, rejects or undoes Inbox items;
- models extract and suggest;
- automatic runs and rules act in shadow;
- agents and imports deliver data.

Only one of these passes the Evidence Firewall into the evidence that learning uses: the owner's explicit decisions, as recorded in the decision journal with who made them and under what authority. Model output, automatic outcomes, shadow results, agent actions and imported data are kept and explained, but are never evidence and never authority. Learning produces only suggestions, which return to the owner as decisions. This prevents AI-generated assumptions from becoming self-reinforcing facts.

## What passes, and what doesn't

| Source | Evidence for learning? | Why |
|---|---|---|
| The owner approves, rejects or undoes an item | **Yes** | An explicit human decision, journaled with its authority |
| A model's extraction or suggestion | No | A model's opinion, which may be wrong |
| An automatic run, or a rule in shadow | No | The system's own action: counting it would let the system reinforce itself |
| An agent's or companion's action | No | It has no authority of its own |
| Imported or ingested data | No | Information, not a decision |

## Facts, authority and learning

"Not evidence for learning" doesn't mean "not evidence of anything". Three things stay apart:

- **A document can support a fact.** A statement shows that a payment was made. It doesn't authorize an action, and it isn't an example from which automation may learn to do more.
- **The owner's explicit decision can establish context** for the case it addresses, such as who funded a purchase. It holds within that scope: a correction to one event never becomes a rule for the whole merchant.
- **Matching isn't rejecting.** Linking a receipt to the payment it describes doesn't mean the owner dismissed the receipt, and must not be learned as a dismissal.

Confirmed context is reused within its scope, and conflicting new evidence goes back to the owner. The [financial reconciliation showcase](/showcases/financial-reconciliation/) shows why this matters.

## How it is built

- **The decision journal** records every Inbox decision with its actor and authority, and a permanent completion record. It is the only source of evidence.
- **The evidence index** is derived from the journal and can be rebuilt from it at any time. It counts only decisions whose actor is the owner and whose authority is explicit.
- **The Authority Boundary.** Automatic actions are recorded by the server, never claimed by a request: no client can mark its own action as the owner's.
- **Learning produces suggestions only.** A suggested rule becomes active only by the owner's decision.
- **Tests** check each of these: only explicit owner decisions count; undo, independence and decay; automatic decisions only through the automatic path, never from a request body.

**Status:** implemented in the public preview release. Governed execution of approved rules is experimental and runs in shadow only. Separately, the owner can switch on automatic handling for specific kinds of routine Inbox items that match their own earlier decisions. A master switch stops it, every action is journaled and can be undone, its outcomes are never evidence, and safety, security, action-required and financial items are never handled automatically.

**Related:**
- **Design decisions:** [the Evidence Firewall](/architecture/decisions/#dd-05-the-evidence-firewall), [proposals, not actions](/architecture/decisions/#dd-04-proposals-not-actions), [automation earns trust in shadow](/architecture/decisions/#dd-06-automation-earns-trust-in-shadow).
- **The full flow:** [decisions, learning and automation](/architecture/intelligence/).
- **Before a decision:** [how external information becomes a proposal](/architecture/input-processing/).
