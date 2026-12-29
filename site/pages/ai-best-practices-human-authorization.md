---
title: Human Authorization of AI Agents
htmlTitle: Human Authorization of AI Agents — LifeDeck
description: An architectural pattern for separating intelligence from authority. AI agents determine what needs to be done; the authority to permit it remains with the rightful decision-maker.
path: /ai-best-practices/human-authorization/
---

# Human Authorization of AI Agents

**An architectural pattern for separating intelligence from authority**

*Part of [AI Best Practices](/ai-best-practices/), principle 2: separate intelligence from authority. Status: living document, last reviewed 22 December 2026.*

> An AI agent may determine what needs to be done. The authority to permit it remains with the rightful decision-maker.

## The problem

As AI agents become increasingly capable of operating software, managing infrastructure and executing complex workflows, they require access to systems that may contain sensitive information or perform consequential operations.

Granting unrestricted authority to an intelligent agent creates unnecessary risk. Requiring constant human intervention, however, diminishes the practical benefits of automation.

A separate authorization layer provides an architectural approach to balancing these competing requirements.

## The architectural pattern

Separate the system into four independent responsibilities:

- **Intelligence:** the agent determines what operation is needed.
- **Authorization:** a human or explicitly delegated policy determines whether the operation is permitted.
- **Execution:** a controlled execution boundary independently verifies authorization and performs the operation.
- **Accountability:** requests, authorization decisions, execution attempts and outcomes are recorded, including rejected requests, expired approvals and failed executions.

An agent should not acquire additional authority merely because it can generate or describe an operation.

![Human authorization of AI agents: the proposed pattern separates intelligence, authorization and execution, with accountability (requests, decisions, execution attempts and outcomes) spanning all three, and the target invariant that no authorized execution path may bypass independent authorization; below it, LifeDeck Admin's Remote Operations, in development, with experimental agent requests, signed approvals and unprivileged execution that is consent rather than enforcement, an audit log that is evidence rather than proof, and enforced privileged execution planned.](/architecture/diagrams/pattern-human-authorization.svg)

*Source: the pattern as defined on this page and in [AI Best Practices](/ai-best-practices/) (website `76bfcef`, 22 December 2026); the lower part is LifeDeck Admin's Remote Operations, in development, source not yet public. Checked against source: 22 December 2026. Full size: [light](/architecture/diagrams/pattern-human-authorization.svg) · [dark](/architecture/diagrams/pattern-human-authorization.dark.svg).*

**Text description.** The upper part is the proposed reference architecture:
- **Intelligence:** an AI agent determines what operation is needed and requests it.
- **Authorization:** a human, or an explicitly delegated policy, decides whether that exact operation is permitted.
- **Execution:** a controlled execution boundary verifies the authorization independently before it acts.
- **Accountability,** spanning all three: requests, authorization decisions, execution attempts and outcomes are recorded, including rejected requests, expired approvals and failed executions.

**Target invariant:** no authorized execution path may bypass independent authorization. Material changes to an approved operation require renewed authorization. This is what the architecture requires; the experimental implementation below doesn't guarantee it yet.

The lower part shows how far LifeDeck Admin's Remote Operations goes today:
- **Experimental:** agent requests, approvals signed on the owner's phone after Face ID, and unprivileged execution. Approval there is consent and visibility, not an enforced boundary, because the agent runs as the same user; for the same reason, the audit log is evidence, not proof.
- **Planned:** independently enforced execution of explicitly registered privileged operations.

## Evidence-bound authorization

Authorization should apply to a specific operation rather than provide unrestricted permission.

Where appropriate, authorization should be bound to:

- the exact operation and its parameters;
- the identity of the approving authority;
- the target system and execution identity;
- relevant execution context and dependencies;
- the scope and duration of authorization;
- a unique request identifier preventing repeated execution.

Material changes to an approved operation require renewed authorization.

The execution boundary must independently enforce these requirements rather than relying solely on the agent or intermediary requesting the operation.

## Human-centered approval

Authorization should be accessible wherever the human decision-maker is located.

A mobile approval interface can provide the information necessary to make an informed decision without requiring direct access to the underlying computer or infrastructure.

The human should be able to inspect, approve, reject or cancel an operation. Higher-risk operations should receive proportionately stronger safeguards.

Biometric authentication and cryptographic signing can help establish that authorization originated from an enrolled device under the control of an authorized decision-maker.

## Beyond AI coding agents

This architectural pattern is applicable to many environments:

- software development and deployment;
- cloud infrastructure management;
- financial and administrative workflows;
- personal and organizational information management;
- home automation;
- enterprise operational systems.

The underlying principle remains consistent: the ability to reason about an operation does not imply the authority to perform it.

## LifeDeck as a reference implementation

LifeDeck Admin's Remote Operations module (in development; source not yet public) explores this pattern through remote command execution and human approval of AI-generated requests.

Its initial implementation supports unprivileged operations and signed approvals. Where an agent already possesses equivalent operating-system privileges, human approval provides workflow consent and visibility rather than an independently enforced security boundary.

A subsequent implementation phase is intended to introduce independently enforced authorization for explicitly registered privileged operations.

**The pattern and the implementation, side by side:**

| The pattern requires | LifeDeck Admin today |
|---|---|
| Authorization bound to the exact operation, target, identity, context, scope and a unique request | Implemented in the signed approval (experimental) |
| Renewed authorization for material changes | The operation is re-checked before it runs, and refused if it changed (experimental) |
| An execution boundary that enforces authorization independently | **Not yet:** unprivileged runs happen in the agent's own user account. Enforced privileged execution is planned |
| A trustworthy record | An audit log the agent's user account could edit: evidence, not proof |

The objective is to allow AI agents to remain productive while preserving meaningful human control over consequential actions.

This pattern is independent of LifeDeck and can be implemented using alternative applications, infrastructure providers, operating systems and AI platforms.

**Related:** [AI Best Practices](/ai-best-practices/), [the Evidence Firewall](/architecture/evidence-firewall/), [decisions, learning and automation](/architecture/intelligence/), [LifeDeck Admin](/projects/lifedeck-admin/), and a companion distinction, between knowing and being permitted, in the [financial reconciliation showcase](/showcases/financial-reconciliation/).

{{byline}}
