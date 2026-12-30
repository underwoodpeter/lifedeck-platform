---
title: The instance
htmlTitle: The instance: runtime and access boundaries · LifeDeck
description: The runtime of one LifeDeck deployment, in its owner's own AWS account, and its access and privacy boundaries.
path: /architecture/instance/
---

# The instance

One LifeDeck instance serves one owner. It is a set of managed services in the owner's own AWS account: there are no servers to maintain, and no LifeDeck service in between that could see the data. The same code deploys anywhere: everything specific to one owner (identities, optional home devices, finance rules) lives in that deployment's private configuration, not in the code.

## Runtime

![Runtime architecture of an instance: CloudFront serves the web app; API Gateway admits owner routes with the sign-in token and companion routes with a companion key; the owner-only check in every owner route before the API and Inbox functions; the ingest function, which submits proposals and never decides; records, Inbox, decision journal and experimental knowledge-graph tables; images by signed links; Amazon Bedrock through the model layer; a scheduler and email alerts.](/architecture/diagrams/runtime.svg)

*Source: {{link:platform-v010|lifedeck-platform v0.1.0}} (`5822b9f`, 13 December 2026); the owner-only access check from the owner's deployment, v0.1.1 and later (source not yet public). Checked against source: 22 December 2026. Full size: [light](/architecture/diagrams/runtime.svg) · [dark](/architecture/diagrams/runtime.dark.svg).*

**Text description.** A request from the web app reaches CloudFront, which serves the app from a private bucket, and API Gateway. There are two separate ways in. Owner routes need the owner's sign-in token, checked at the gateway before any code runs. Companion routes need a companion's key instead, and reach only the ingest function. Three functions sit behind the gateway:
- **the API:** records, settings and AI features;
- **the Inbox:** proposals, decisions and a scheduled automatic run;
- **the ingest function:** reached only with a companion's key. It submits proposals to the Inbox, reads their outcomes and the model setting, and reports model runs. The key never carries the owner's authority: it can't decide on proposals or reach owner routes.

In the API and Inbox functions, every owner route identifies the owner positively and refuses everyone else before any lookup. That check is deployed in the owner's instance and will be published in a later release.

Data lives in DynamoDB tables for records, the Inbox and the decision journal, plus experimental knowledge-graph tables. Images go directly between the browser and storage through short-lived signed links, so they never pass through the functions. AI calls go through a model layer to Amazon Bedrock, through the owner's own AWS account. A scheduler runs the Inbox and backups, and alerts go to the owner by email.

**Why it looks like this:** [one owner, one account](/architecture/decisions/#dd-01-one-owner-one-account), [managed services](/architecture/decisions/#dd-02-managed-serverless-services).

## Access and privacy boundaries

![Access and privacy boundaries: sign-in checked first; owner-only access (deployed, source not yet public); guest sharing disabled; protected values masked; images by signed links; AI inference on Amazon Bedrock through the owner's account; LifeDeck Share planned; the website and demo in separate stacks; LifeDeck Admin with no public endpoint.](/architecture/diagrams/access.svg)

*Source: {{link:platform-v010|lifedeck-platform v0.1.0}} (`5822b9f`, 13 December 2026); owner-only access and disabled guest sharing from the owner's deployment, v0.1.1 and later (source not yet public); {{link:admin-v100|LifeDeck Admin v1.0.0}}. Checked against source: 22 December 2026. Full size: [light](/architecture/diagrams/access.svg) · [dark](/architecture/diagrams/access.dark.svg).*

**Text description.** Each LifeDeck instance runs in its owner's own AWS account, with no LifeDeck service in between. The owner signs in, and API Gateway checks the token before any code runs. Every route then identifies the owner positively and refuses every other account before any lookup.

That owner-only check is deployed in the owner's instance and will be published in a later release. The public preview release still contains the original guest sharing, with its limitation documented on the [security page](/security/) and in the [FAQ](/faq/). Guest sharing is disabled until a guest view built from allowlists passes independent review.

Protected values are masked in what the API returns and, in the model layer, in the text models see; images and PDFs go to a model only with the owner's authorization for that request. Those are the platform's controls; a separate mail companion has its own path to models, described in the [security model](/security/#incoming-information). AI inference runs on Amazon Bedrock through the owner's own AWS account, with no separate AI provider account or key. The public website and demo are separate stacks with their own restricted roles, are built on synthetic data, and can't reach the owner's instance. LifeDeck Admin has no public endpoint: it reaches the owner's computer over a private network, and signs every request with keys that never leave the device.

**What this does not claim:**
- Guest sharing in the public preview release is not fixed there. It is switched off in the owner's deployment.
- LifeDeck Share, an isolated sharing module, is planned, not built.

**Why it looks like this:** [owner-only until sharing is rebuilt](/architecture/decisions/#dd-08-owner-only-until-sharing-is-rebuilt), [companions with their own boundaries](/architecture/decisions/#dd-12-companions-with-their-own-boundaries).
