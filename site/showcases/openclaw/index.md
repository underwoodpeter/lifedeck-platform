---
title: OpenClaw travel readiness
description: An OpenClaw agent, confined by NVIDIA OpenShell, that reads LifeDeck as a read-only guest and checks whether a family is ready for a trip.
kind: Competition submission
date: December 2026
status: Entry in the OpenClaw Challenge, Round 2
summary: An AI agent that checks a family's trip readiness from LifeDeck as a read-only guest, confined by NVIDIA OpenShell.
---
# OpenClaw travel readiness

One question, "Are we ready for our upcoming vacation to Japan?", answered by an [OpenClaw](https://github.com/underwoodpeter/lifedeck-openclaw) agent that reads LifeDeck as a guest. It doesn't say what to check: the agent works out what matters from the records. In the demonstration's synthetic household it found:
- a passport that expires in the middle of the trip;
- a tree-nut allergy on file, with the outbound flight booked with standard meals;
- no record of how the family gets to the airport.

It recommends; it doesn't act. It books nothing, sends nothing and changes nothing, and it couldn't if it tried.

## What it demonstrates about LifeDeck

This is one demonstration of the architecture, not its purpose. It shows four of LifeDeck's [founding principles](/principles/) working with an agent LifeDeck doesn't control:

- **Human authority.** The agent proposes; nothing is executed without the owner. Its access is read-only by design.
- **Minimum necessary disclosure.** The agent is a guest, not the owner, and sees only what the guest view allows. Health information takes two explicit decisions by the owner, and the agent received one approved dietary line, not the allergy record, its severity, reaction, medication or history.
- **Replaceable agents.** The agent holds nothing that would be lost by removing it. Everything it knows comes from LifeDeck, on each request.
- **Replaceable intelligence.** The agent's model runs behind its own runtime; LifeDeck's records and decisions don't depend on it.

Independently of the agent's behaviour, NVIDIA OpenShell confines every tool the agent runs: the sandbox may only read from LifeDeck, every write method and every other host is refused at the network layer, and the guest's credential never enters the sandbox.

## See it for yourself

{{demo}}- **Interactive demo:** [demo.lifedeckai.org](https://demo.lifedeckai.org/) is LifeDeck's real interface on the demonstration's synthetic household, running entirely in your browser. It lets you check the three findings against the records, and switch to an illustrative guest view. It doesn't run OpenClaw or OpenShell, makes no AI call, and enforces no authorization; the demonstration did.{{coming-soon}}- **Interactive demo — coming soon.** LifeDeck's real interface on the demonstration's synthetic household, running entirely in your browser, so you can check the three findings against the records and switch to an illustrative guest view. It won't run OpenClaw or OpenShell, make any AI call, or enforce authorization; the demonstration did.{{/demo}}
- **Source code:** [lifedeck-openclaw](https://github.com/underwoodpeter/lifedeck-openclaw), MIT, frozen for judging at the tag `challenge-demo`, with the OpenShell policy, the skill, the verification scripts and the recorded evidence.

## Limitations

- The demonstration used two LifeDeck changes that are not yet in a public release: the allowlist guest view and structured allergies. They are in independent security review. Until they are released, the end-to-end demonstration can't be reproduced from public code alone.
- All data in the demonstration and the demo is synthetic. Nobody in the household is real.

## Historical records

The original competition submission will be preserved here, exactly as submitted, once it is published.

{{records}}
