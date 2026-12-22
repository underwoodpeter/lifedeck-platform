---
title: The data model
description: LifeDeck's conceptual and logical data models: three logical layers, and entity-relationship models for people, travel, finance, health and the home, with what is implemented today and what is planned.
path: /architecture/data/model/
---

# The data model

LifeDeck's data is organised by meaning, not by how it happens to be stored. This page shows the conceptual model and the logical models for each domain. [Storage and governance](/architecture/data/storage/) shows the knowledge graph, the governance and evidence model, and the reference implementation.

Every entity and relationship is marked *implemented*, *deployed* (source not yet public), *experimental* or *planned*, in words. The models show where LifeDeck is going as well as where it is, and the planned parts are not claims about today.

## Three logical layers

![Three logical layers: a Personal Knowledge Graph of subjects, relationships over time and identifiers (experimental); a Personal Record Store of dated records, observations and files (implemented); a Governance and Evidence Journal of proposals, decisions, evidence and rules (implemented).](/architecture/diagrams/data-layers.svg)

*Source: {{link:platform-v010|lifedeck-platform v0.1.0}} (`5822b9f`, 13 December 2026): records, the journal, evidence and the knowledge graph foundation. The layer structure is the owner's data architecture direction (December 2026). Checked against source: 22 December 2026. Full size: [light](/architecture/diagrams/data-layers.svg) · [dark](/architecture/diagrams/data-layers.dark.svg).*

**Text description.** LifeDeck's data has three logical responsibilities. They need not be three databases.
- **The Personal Knowledge Graph** holds subjects (people, organisations, accounts, places and things), their identifiers and their relationships over time. It is experimental and holds synthetic data only.
- **The Personal Record Store** holds dated records (travel, appointments, bills, payments, documents), observations such as home readings, and files. It is implemented.
- **The Governance and Evidence Journal** holds proposals, decisions with their actor and authority, and the evidence and rules learned from explicit owner decisions. It is implemented.

Decisions change records and, in the experimental graph, subjects. Records referring to subjects by a stable id, instead of by text, is planned.

**The principle behind it:** one authoritative source for every entity and fact. Views, caches and indexes are rebuilt from their source and are never written to on their own.

## How to read the models

![How to read the data models: crow's-foot symbols for exactly one, zero or one, one or more and zero or more; a solid line for a relationship recorded today and a dashed line for a planned one.](/architecture/diagrams/data-notation.svg)

*Source: standard crow's-foot entity-relationship notation, as drawn by this site's diagram source. Checked against source: 22 December 2026. Full size: [light](/architecture/diagrams/data-notation.svg) · [dark](/architecture/diagrams/data-notation.dark.svg).*

**Text description.** A line joins two entities, and the symbols at each end say how many of that entity take part:
- **two bars:** exactly one;
- **a bar and a circle:** zero or one;
- **a crow's foot with a bar:** one or more;
- **a crow's foot with a circle:** zero or more.

A dashed line is a planned relationship that isn't recorded as a link today.

## People and identity documents

![People and identity documents: a person holds zero or more identity documents and is granted zero or more visas; persons belong to households (experimental); a visa issued against a passport is planned.](/architecture/diagrams/data-people.svg)

*Source: {{link:platform-v010|lifedeck-platform v0.1.0}} (`5822b9f`, 13 December 2026): travellers, documents, visas and the graph's households. Checked against source: 22 December 2026. Full size: [light](/architecture/diagrams/data-people.svg) · [dark](/architecture/diagrams/data-people.dark.svg).*

**Text description.**
- **Identity documents:** a person (a traveller or household member) holds zero or more identity documents, such as passports, driving licences, trusted-traveller cards and vaccination records. Each document belongs to exactly one person.
- **Visas:** a person is granted zero or more visas or entry permissions, each belonging to one person.
- **Households:** persons belong to households, which record who decides for whom. Households are experimental.
- **Planned:** linking a visa to the passport it was issued against.

**What this does not claim:** today a passport can be recorded twice, inside the person and as a document. Making the document the one authoritative record is planned.

## Travel and reservations

![Travel and reservations: a travel event involves people, includes port calls on a cruise and has reservations (deployed), each with units such as cabins; reservations are paid through bills; stored trips and suppliers are planned.](/architecture/diagrams/data-travel.svg)

*Source: {{link:platform-v010|lifedeck-platform v0.1.0}} (`5822b9f`, 13 December 2026) for travel events and port calls; reservations from the owner's deployment (December 2026, source not yet public). Checked against source: 22 December 2026. Full size: [light](/architecture/diagrams/data-travel.svg) · [dark](/architecture/diagrams/data-travel.dark.svg).*

**Text description.**
- **Travel events:** a travel event (a flight, stay, rental, rail journey, ferry, cruise or bus) involves zero or more people. A cruise includes one port call per day.
- **Reservations:** a travel event has zero or more reservations, the commercial bookings. Each has one or more units (a cabin, room or seat) assigned to people, and is linked to its deposit and final-payment bills.
  - **Status:** deployed in the owner's instance for cruises, with source not yet public. Other kinds are planned.
- **Planned:**
  - **Trips:** a trip is worked out from dates today. Storing it, when something needs to link to it, is planned.
  - **Suppliers:** a supplier as its own entity is planned.

## Finance

![Finance: a person is the cardholder of payment instruments that draw on funding accounts; bills are settled by payments made with instruments; subscriptions are charged to instruments; recorded links from bills to accounts and from accounts to institutions are planned.](/architecture/diagrams/data-finance.svg)

*Source: {{link:platform-v010|lifedeck-platform v0.1.0}} (`5822b9f`, 13 December 2026): bills and payments, payment instruments, subscription reconciliation and loyalty accounts. Checked against source: 22 December 2026. Full size: [light](/architecture/diagrams/data-finance.svg) · [dark](/architecture/diagrams/data-finance.dark.svg).*

**Text description.**
- **Instruments:** a person is the cardholder of zero or more payment instruments (cards and bank accounts; virtual cards are linked to their card). Each instrument draws on exactly one funding account, a checking account or a credit line; several cardholders can share one account.
- **Bills and payments:** a bill is the obligation, kept apart from the payments made against it. A bill is settled by zero or more payments. Each payment is made with zero or one instrument (cash has none), and payments are never matched to bills by amount alone.
- **Other records:** subscriptions are reconciled with their receipts and charged to an instrument. Loyalty accounts record a programme, its member and its balance.
- **Planned:**
  - **Bill to account:** a bill is issued for an account; today that link is matched by name, and a recorded link is planned.
  - **Institutions:** as their own entity.

## Health (mostly planned)

![Health: appointments, coverage and benefit notices exist today; providers, conditions, medication use, observations and results, and allergies are planned as structured entities following HL7 FHIR concepts.](/architecture/diagrams/data-health.svg)

*Source: {{link:platform-v010|lifedeck-platform v0.1.0}} (`5822b9f`, 13 December 2026) for appointments, health insurance and benefit notices; the structured entities are the owner's health data design (December 2026, not implemented). Checked against source: 22 December 2026. Full size: [light](/architecture/diagrams/data-health.svg) · [dark](/architecture/diagrams/data-health.dark.svg).*

**Text description.**
- **Today:** health is held as appointments, health documents, benefit notices, and lab values recorded on appointments.
- **Planned, structured entities following HL7 FHIR concepts:**
  - **About the person:** zero or more appointments (each with one provider), conditions (each with a verification status), medication uses (medicines and supplements), observations and results, and allergies.
  - **Coverage:** a coverage (health insurance) explains zero or more benefit notices, each about one person.
  - **Also planned:** immunizations, health documents and health devices.
- **Codes:** from LOINC, SNOMED CT, RxNorm and CVX, only where a document provides them, never from a guess.

**What this does not claim:**
- Structured health entities aren't implemented.
- LifeDeck isn't a medical record system, and gives no clinical advice.

Health is the most restricted class of information:
- disclosure is purpose-specific;
- there is no guest, agent or model access by default.

## Property, vehicles and home

![Property, vehicles and home: a property (experimental) contains rooms and is served by utility accounts; personal items are located at a property, linked by network and power and report readings; vehicles, with their insurance and registration links, are planned.](/architecture/diagrams/data-home.svg)

*Source: {{link:platform-v010|lifedeck-platform v0.1.0}} (`5822b9f`, 13 December 2026): utility accounts, personal items and their connections, home readings, and the graph's properties and rooms. Checked against source: 22 December 2026. Full size: [light](/architecture/diagrams/data-home.svg) · [dark](/architecture/diagrams/data-home.dark.svg).*

**Text description.**
- **Property:** a place. It is experimental in the graph and held as text in records today. It contains rooms.
- **Utility accounts:** a utility account (power, water, internet) serves a property. Today that is text; a recorded link is planned.
- **Personal items:** devices and appliances are located at a property, connected to each other by network and power links, and report readings (home telemetry, which expires).
- **Vehicles:** a vehicle as its own entity is planned, linked to the policies that insure it and the document that registers it. Today vehicle insurance is a policy, and registration is a document.

## Today and the target

| | Today | Target |
|---|---|---|
| **Subjects** (people, accounts, places, things) | Mostly text inside records; a stable identity only in the experimental graph | Each subject has one permanent identity, and records refer to it |
| **One source of truth** | A few concepts are recorded in more than one place (passports, payment cards, personal items) | One authoritative representation each; the others are views |
| **Relationships** | Some recorded (instruments, item connections, reservations); others matched by text | Every cross-domain link is a typed, dated relationship with defined cardinality, deletion behaviour and enforcement |
| **Integrity** | One writer for records, with revisions and deletion markers; references between records aren't checked | Writers refuse, or explicitly mark, references to missing subjects; orphans are detected |
| **Time** | Records carry event dates and a recorded change time; the graph is bitemporal | Valid time and recorded time everywhere they matter |
| **Provenance** | Every Inbox decision is journaled; records don't carry per-change provenance | Per-change provenance, distinguishing derived from source and inferred from verified |
| **Erasure** | Crypto-erasure in the experimental graph; deletion markers elsewhere, and backups keep deleted records | Every store declares its erasure mechanism, and erasure carries across projections, journals and backups |
| **Health** | Appointments, documents and benefit notices | Structured, coded, purpose-restricted health entities |

The target is a direction, not a schedule. Each step needs its own design and approval, and moves one domain at a time without disrupting what works today.

**Related:**
- [storage and governance models](/architecture/data/storage/);
- [record integrity and recovery](/architecture/data/);
- the design decisions on [one writer for records](/architecture/decisions/#dd-03-one-writer-for-records) and [erasure that stays erased](/architecture/decisions/#dd-11-erasure-that-stays-erased).
