---
title: Delivery
htmlTitle: Delivery: from source to production · LifeDeck
description: From public source to the owner's production: credential-free builds, owner-approved publishing, rollback by storage compatibility, and a public export that keeps private data out.
path: /architecture/delivery/
---

# Delivery

How code reaches production matters as much as the code. LifeDeck keeps developer tools, including AI coding agents, away from production credentials. The owner approves exactly what changes. Public code is generic, and is checked before it leaves private development.

## From source to production

![From source to production in five numbered stages: 1 a release tag of lifedeck-platform, whose public code comes from private development through the scanned public export; 2 a credential-free build with the private configuration; 3 the owner's review and signed approval; 4 the separate publisher, which also applies the rollback rules and runs in owner-opened release windows; 5 the owner's instance. A planned independent release verifier.](/architecture/diagrams/delivery.svg)

*Source: {{link:platform-v010|lifedeck-platform v0.1.0}} (`5822b9f`, 13 December 2026): release manifests, rollback rules and the public export. The build, owner review, publisher and release windows are from the owner's deployment, v0.1.1 and v0.1.2 (source not yet public). Checked against source: 22 December 2026. Full size: [light](/architecture/diagrams/delivery.svg) · [dark](/architecture/diagrams/delivery.dark.svg).*

**Text description.** The workflow has five numbered stages.
1. **Release tag:** generic code is released from the public lifedeck-platform repository as a tag. Each tag carries a manifest of the storage formats it reads and writes, and the oldest release it can roll back to. Public code originates in the owner's private development repository and reaches the public repository only through the public export: one new commit at a time, with privacy, secret, identity and history scans.
2. **Build:** a release is built from the tag and the deployment's private, encrypted configuration, without any cloud credentials, into a deterministic bundle.
3. **Owner review:** the owner reviews the exact change set and signs an approval.
4. **Publisher:** a separate publisher, which developers and agents can't change, backs up data, pauses writes, deploys exactly what was approved, verifies the deployed code and reopens writes.
5. **The owner's instance** runs the verified release.

Routine releases can run inside a release window the owner opens. A rollback also goes through the publisher, which applies the rollback rules: storage compatibility, never just an older tag. An independent release verifier and app-only publication are planned.

**What this does not claim:** passing the export's scans lowers the risk of publishing something private; it isn't proof that nothing private is there, and generated files such as built app bundles need the same review as source. The independent release verifier isn't installed. Today's protection of public repositories is the scanning gate on every publishing checkout, and repository settings that require a pull request with passing checks.

**Before anything is replaced (tested, not claimed for every component):** a check identifies what production is actually running, from the running software itself and not from a branch name or the newest folder. It refuses a release that isn't built on that version, so an older base can't silently undo a fix. Returning to the previous version after a failed start has been tested, but a simulated rollback isn't a restoration test on real infrastructure.

**Why it looks like this:** [an owner-approved publisher](/architecture/decisions/#dd-09-an-owner-approved-publisher), [public code, private configuration](/architecture/decisions/#dd-10-public-code-private-configuration).
