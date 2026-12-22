---
title: Delivery
description: From public source to the owner's production: credential-free builds, owner-approved publishing, rollback by storage compatibility, and a public export that keeps private data out.
path: /architecture/delivery/
---

# Delivery

How code reaches production matters as much as the code. LifeDeck keeps developer tools, including AI coding agents, away from production credentials. The owner approves exactly what changes. Public code is generic, and is checked before it leaves private development.

## From source to production

![From source to production: the public lifedeck-platform repository and a private, encrypted deployment configuration; a credential-free build; the owner's review and signed approval; a separate publisher that backs up, pauses writes, deploys exactly what was approved, verifies and reopens; release windows for routine releases; rollback rules; the public export with its scans; and a planned independent release verifier.](/architecture/diagrams/delivery.svg)

*Source: {{link:platform-v010|lifedeck-platform v0.1.0}} (`5822b9f`, 13 December 2026): release manifests, rollback rules and the public export. The build, owner review, publisher and release windows are from the owner's deployment, v0.1.1 and v0.1.2 (source not yet public). Checked against source: 22 December 2026.*

**Text description.**
1. **Source:** generic code lives in the public lifedeck-platform repository and is released as tags. Each tag carries a manifest of the storage formats it reads and writes, and the oldest release it can roll back to.
2. **Configuration:** a deployment's own configuration is private and encrypted.
3. **Build:** a release is built without any cloud credentials, into a deterministic bundle.
4. **Approval:** the owner reviews the exact change set and signs an approval.
5. **Publishing:** a separate publisher, which developers and agents can't change, then backs up data, pauses writes, deploys exactly what was approved, verifies the deployed code and reopens writes.
6. **Routine releases:** these can run inside a release window the owner opens.
7. **Rollback:** a rollback requires storage compatibility, never just an older tag.
8. **Public code:** it is exported from private development with privacy, secret, identity and history scans.

An independent release verifier and app-only publication are planned.

**What this does not claim:** the independent release verifier isn't installed. Today's protection of public repositories is the scanning gate on every publishing checkout, and repository settings that require a pull request with passing checks.

**Why it looks like this:** [an owner-approved publisher](/architecture/decisions/#dd-09-an-owner-approved-publisher), [public code, private configuration](/architecture/decisions/#dd-10-public-code-private-configuration).
