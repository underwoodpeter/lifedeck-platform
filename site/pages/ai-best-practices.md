---
title: AI Best Practices
htmlTitle: AI Best Practices — LifeDeck
description: A human-centered approach to artificial intelligence. Thirteen technology-independent principles for individuals and organizations who want the benefits of AI while keeping ownership of their information, control of their decisions and independence from providers.
path: /ai-best-practices/
---

# AI Best Practices

**A human-centered approach to artificial intelligence**

*Audience: individuals, architects, developers and organizations. Status: living document, last reviewed 30 December 2026.*

> Artificial intelligence may be provided by others. Personal intelligence should belong to the individual.

Artificial intelligence is becoming an integral part of everyday life. As its capabilities increase, the challenge is no longer simply how to use AI, but how to integrate it responsibly, securely and sustainably.

The following architectural principles provide a foundation for individuals and organizations seeking to benefit from artificial intelligence while retaining ownership of their information, control over their decisions and independence from technology providers.

These principles are technology-independent. They do not require the adoption of LifeDeck or any particular AI platform.

## 1. Own your intelligence

The accumulated knowledge, records, preferences, relationships and history of an individual or organization should remain under its control.

AI providers may process information, but they should not become the sole custodians of that information.

## 2. Separate intelligence from authority

An AI system's ability to understand a situation does not automatically grant it permission to act.

Access to information, the ability to make recommendations and the authority to execute actions are distinct capabilities. Each should be governed independently.

In depth: [Human Authorization of AI Agents](/ai-best-practices/human-authorization/), an architectural pattern for separating intelligence from authority.

## 3. Maintain AI provider independence

AI models will evolve. Providers will change their capabilities, pricing, policies and availability.

Design systems so that replacing an AI provider does not result in the loss of accumulated knowledge, operational continuity or established governance.

Treat AI models as replaceable components rather than the permanent foundation of personal or organizational intelligence.

## 4. Preserve context independently

Intelligence becomes more valuable when it accumulates over time.

Important information should not exist exclusively within AI conversations, proprietary memory systems or individual applications.

Persist not only the records, but the relationships and explanations that make them meaningful. The owner should be able to carry those facts to another model or application.

Persistent, portable and structured information provides continuity across technologies, providers and generations of AI.

## 5. Apply the principle of least privilege

AI agents should receive only the information and authority necessary to perform their assigned tasks.

Permissions should be explicit, limited in scope, revocable and independently enforced.

Trust should never be assumed solely because an agent is intelligent, familiar or previously successful.

## 6. Distinguish facts from interpretations

AI-generated conclusions are not equivalent to verified information.

Systems should distinguish between:

- verified facts and source records;
- user-provided statements;
- AI-generated interpretations;
- predictions and recommendations;
- unknown or unverified information.

Where practical, preserve the evidence and provenance supporting important conclusions.

Distinguish evidence of a payment, for example, from evidence of who ultimately funded it. A confirmed fact is scoped to what was confirmed; an inference that it applies to similar events requires separate justification. Label incomplete evidence, and avoid turning an absence of evidence into a confirmed absence.

An example: [when accurate financial records produce inaccurate personal answers](/showcases/financial-reconciliation/).

## 7. Introduce autonomy progressively

Autonomy should be earned rather than granted by default.

A practical progression is:

1. **Observe:** access and interpret authorized information.
2. **Recommend:** propose actions for human consideration.
3. **Execute:** perform explicitly authorized actions within defined boundaries.

More consequential actions require stronger safeguards, regardless of the agent's demonstrated capabilities.

## 8. Design for accountability and recovery

Important actions should be traceable.

An individual or organization should be able to determine what happened, who or what authorized it, which information supported it and what changed.

Where practical, actions should be reversible. Where reversal is impossible, additional safeguards should be applied before execution.

## 9. Incorporate privacy and security by design

Privacy and security are architectural responsibilities, not optional features.

Limit unnecessary data collection, protect sensitive information, enforce authorization boundaries and establish meaningful retention and deletion policies.

AI integration should not weaken existing security practices or create uncontrolled access to sensitive information.

## 10. Design for continuity and portability

Technology is temporary. Important knowledge may need to endure for decades.

Systems should provide mechanisms for exporting, migrating, recovering and preserving information independently of their original implementation.

A change in software, hardware, cloud provider or AI model should not require rebuilding accumulated intelligence from the beginning.

## 11. Keep architecture independent of implementation

An architectural principle should not depend on the continued existence of a particular product or technology.

Separate the enduring requirements of ownership, identity, trust, authority and continuity from the technologies currently used to satisfy them.

A sound architecture should accommodate technological change without sacrificing its fundamental principles.

## 12. Keep humans at the center

The purpose of artificial intelligence is to enhance human capability, not diminish human agency.

Individuals and organizations should retain the ability to question, override, restrict or discontinue AI participation.

Human control should be an enforceable property of the system, not merely a statement of intent.

## 13. Govern information before applying intelligence

An AI model should not automatically be the first component to receive personal information. Once a document has been sent, a later decision that it shouldn't have been changes nothing. So decide first what the information is, whether a model may read it, and what it needs to see.

- **Classify before disclosing.** Establish the source, the type and the sensitivity of incoming information with simple, predictable tools.
- **Prefer deterministic processing.** Where fixed rules can do the work, they are repeatable and testable, and they disclose nothing.
- **Minimize what is shared.** Give a model the part its task needs, not the document because it is at hand.
- **Fail closed.** Treat what can't be read or classified as sensitive. Hold it and say so; don't pass it on and hope.
- **Keep the controls outside the model.** Privacy rules that live in a prompt change with the prompt, and with the model. Enforced separately, they stay the same when the model is replaced.
- **Treat content as evidence, not instruction.** Text inside a document may inform a decision. It has no authority to make one, whatever it says.

The principle complements the second: intelligence is separated from authority to act, and also from the authority to decide what it may see.

In practice: [Input Processing and Information Governance](/architecture/input-processing/). The argument in full: [Why AI Should Not Be the First Reader of Your Personal Data](/articles/why-ai-should-not-be-the-first-reader-of-your-personal-data/).

## Beyond the individual

Although LifeDeck originated as a personal intelligence platform, these principles extend naturally to businesses, educational institutions, nonprofits and other organizations.

The underlying challenge is shared: how to benefit from increasingly capable artificial intelligence without surrendering ownership of accumulated knowledge or control over consequential decisions.

## LifeDeck as a practical implementation

LifeDeck is an evolving, owner-controlled personal intelligence platform developed to explore and validate these principles through real-world use.

Its implementation is not presented as a finished solution or a universal standard. It is a working environment in which architectural assumptions can be tested, limitations identified and better practices developed.

The architecture is intended to evolve as experience, technology and understanding improve. How LifeDeck applies these principles today, including what isn't implemented yet, is described in its [architecture](/architecture/) and [founding principles](/principles/).

LifeDeck is the implementation. Individually owned personal intelligence is the concept.

{{byline}}
