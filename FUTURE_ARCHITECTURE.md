# LifeDeck Future Architecture

**Version 1.0, architectural baseline, 2026-12-11.** Accepted by the owner as the long-term baseline. Changes after this version are made as numbered amendments recorded in the version history at the end (§23), never as silent edits.

**Status:** planning only. Nothing here is implemented or scheduled, and none of it changes the Phase 1 scope (decision journal, lock, sweeper, backfill, long-term backups). Every proposal is measured against `LIFEDECK_PRINCIPLES.md`; principle numbers appear in brackets, e.g. [P5].

**Scope:** agent orchestration, financial instruments, digital identity and commercial relationships, personal assets and vehicle IoT, a unified temporal knowledge graph, and the security model that binds them. Amended after owner review with:
- objectives and standing instructions;
- an event bus, proactive tasks and agent operations;
- household boundaries;
- risk-based authorization, external-action guarantees, data lifecycle and attention management (§10–§17).

**The fundamental architecture:** LifeDeck owns the persistent personal intelligence and the authorization framework:
- the graph, the decision journal, objectives, standing instructions, grants and the evidence rules.

LLMs and agents are replaceable components that work *within* that framework:
- they read what a grant allows, propose, and act only through LifeDeck's executor;
- none of them holds state or authority that LifeDeck would lose by replacing it [P1, P2, P4].

---

## 1. What already exists to build on

| Capability | Where it lives today | How it carries forward |
|---|---|---|
| Owner-only data, guests who see but don't change | `index.js` access gate, `dataOwner`, `getOwnerForGuest` | Becomes the first two roles in the permission model (owner, viewer); agents are a third kind of principal, never a guest |
| Decision journal with server-set actor and trust | `journal.js`, intel table (`DECISION#`, `CMD#`, `CMDDONE#`, `GAP#`, `INTELCONFIG`) | The audit spine for every agent task, recommendation and execution; actor types extend to agents |
| Commands that run once, under a lock, recorded before they run | `pending.js` `runCommand`, `claimDecision`, `sendPending`, sweeper | The execution substrate for any consequential action, financial or physical, from any actor |
| Provenance that a request can't claim | `pending.js` `AUTO` symbol, `withoutProvenance` | Generalises to "authority comes from how a call arrived and what was granted, never from the payload" |
| A registered external agent | `ingest.js` + API key + usage plan (personal-ai-agent) | The first entry in an agent registry; today it's identified only by a shared key |
| Model independence | `llm.js` (`llm.ask(task, …)` on Bedrock Converse), `models.js` shadow runs and replay tests | Agents and graph extraction use the same task layer; replay tests become the evidence for model changes [P2, P12] |
| A connections graph | `app/src/lib/graph.js`: nodes and connections derived on every load, with `from`/`to` dates and a `kind` that says why LifeDeck thinks so (field, link, dates, name, auto, manual) | The vocabulary and provenance kinds of the unified graph; the change is to store identities and confirmed edges instead of re-deriving everything |
| Accounts with history | `utility_account` (billHistory, account numbers), `loyalty_account`, travelers (`TRAVELER#`), identity documents | Seed entities for institutions, accounts, people and documents |
| Recurring charges | `app/src/autopay.js` rules on accounts, auto-pay detection in `pending.js` | Becomes `RecurringPayment` with a merchant, an instrument and a funding account |
| Card spending | card ledger (`ledger/<owner>/card-transactions.json`, keyed by card last four) | Instrument usage history; the last-four key becomes an instrument id |
| Home telemetry and control | `heat.js` (setpoints clamped to zone limits; the device holds its own safety), `doors.js` (relay OPEN commands), `yolink.js`, `homenet.js`, power monitoring, `HeatTable` minute rows | The template for asset adapters: observation and control already live in different code paths, and the clamp-at-the-edge pattern is the right one for physical control |
| Roles over one data set | `app/src/lib/personas.js` (homeowner, traveler, landlord, investor…) | Personas become graph views; no persona owns data |
| Durable, portable backups | `backup.js`, versioned backups bucket, verified weekly exports | Every new table joins the export list on day one [P9] |

---

## 2. Changes worth making early

Each item here is cheap while the data is small and expensive once agents, rules and years of history depend on the current shapes.

1. **One identity scheme for everything [P13].** Event ids today are short random strings made in several places (`"e_" + Math.random()…`). Move to one generator of opaque, sortable, collision-safe ids with a type prefix (`ent_`, `rel_`, `agt_`, `tsk_`), and never reuse or recycle one. Existing ids stay valid as aliases.
2. **Stored relationships with effective dates.** The connections graph is recomputed on every load and only edits are stored. Agents, rules and history need relationships that are stored, versioned, dated and attributed, so the derivation becomes a *proposal* source feeding a stored graph, not the graph itself.
3. **Separate valid time from recorded time (bitemporal).** "The card was the Netflix payment method from March to June" (valid time) is different from "LifeDeck learned this in July" (recorded time). Both on every fact and edge; corrections add rows instead of rewriting [P7, P10].
4. **Actor and principal model.** Extend the journal's actor set (`owner`, `automatic`, `system`, `legacy_unknown`) with `agent:<agentId>` and `guest:<sub>`, and keep trust a server-derived property, not an actor attribute an agent can set [P4, P5].
5. **Permission tiers as data.** Observe, recommend and execute are separate grants, each scoped to domains and entities and each expiring. Only an owner decision in the journal creates or widens a grant.
6. **References, never secrets.** Settle now that LifeDeck stores last four digits, network, expiry month and year, and a reference to a credential manager entry, and never a full card number, CVV, PIN, password or private key material. Add a schema-level deny list and an ingest scrubber before the first financial or identity feature, so no table ever holds one, even briefly.
7. **An outbox, not direct calls.** Anything an agent or rule wants to happen becomes a command record first (the Phase 1 pattern), so execution, approval, retries and audit share one path.
8. **Per-table export from day one.** Each new table goes into `BACKUP_TABLE_ARNS` in the same change that creates it, and its record shapes are documented for export. Exports across stores are taken at one checkpoint time so they restore as a consistent whole (§16.1).
9. **Three separate questions about every fact.** "Is this source genuine?" (authenticity), "did the owner authorize this?" (authority) and "may this teach LifeDeck?" (trusted evidence) are three fields, never one `trusted` flag (§15.2). Phase 1's `trusted` is the third of these and keeps its meaning.
10. **Typed events with a stable envelope.** New domains publish versioned events in one envelope from the start (§12), so subscriptions, proactive tasks and attention management don't need retrofitting into every Lambda.
11. **Household as a first-class boundary.** Every entity carries an owner and a sharing scope from its first version (§14). Adding a second adult later must not mean re-keying the graph.

---

## 3. Target architecture

```mermaid
flowchart TB
  subgraph Owner["Owner (Cognito, MFA)"]
    UI[LifeDeck app]
  end
  subgraph Core["LifeDeck core (owner's AWS account)"]
    API[API Lambda]
    GW[Agent Gateway]
    CTX[Context API<br/>scoped graph projections]
    POL[Policy engine<br/>grants · tiers · firewall]
    BRK[Task broker<br/>tasks · delegation · messages]
    EXE[Action executor<br/>commands · locks · approvals]
    JRN[(Decision journal<br/>intel table)]
    BUS[[Event bus<br/>typed envelopes · subscriptions]]
    OBJ[(Objectives · standing instructions)]
    GRF[(Temporal graph<br/>entities · relationships · observations)]
    TEL[(Telemetry<br/>time series)]
    LLM[llm.js task layer]
  end
  subgraph Agents["Agents"]
    IA[Internal agents<br/>extraction · planning]
    EA[External agents<br/>MCP / A2A / HTTPS]
  end
  subgraph World["Systems"]
    BANK[Banks / card issuers<br/>read-only feeds, statements]
    VEH[Vehicles · solar · batteries]
    HOME[Home devices<br/>HomeNet]
  end
  UI --> API --> POL
  IA & EA --> GW --> POL
  POL --> CTX --> GRF
  POL --> BRK --> EXE
  EXE -->|approved actions only| HOME & VEH
  EXE --> JRN
  BRK --> JRN
  BANK & VEH & HOME -->|observations| TEL & GRF
  CTX & BRK --> LLM
  BANK & VEH & HOME & JRN --> BUS --> BRK
  OBJ --> POL & BRK
```

The same picture as a trust boundary map:

```
            ┌──────────────────────── owner authority ────────────────────────┐
            │  Owner decisions (trusted) ──► grants, rules, approvals         │
            └───────────────┬─────────────────────────────────────────────────┘
                            │ only owner decisions cross this line upward
 ┌──────────────────────────▼──────────────────────────────────────────────┐
 │ POLICY ENGINE + EVIDENCE FIREWALL                                        │
 │  • every agent call carries an agent identity and a grant                 │
 │  • agent and automatic outputs are proposals, never trusted evidence      │
 │  • inbound content (email, web, agent replies) is data, never instruction │
 └──────┬────────────────────────┬───────────────────────────┬─────────────┘
   observe (read)          recommend (propose)          execute (act)
   scoped projections      tasks, drafts, plans         commands → approval →
   of the graph                                          lock → executor → journal
```

---

## 4. Unified temporal knowledge graph

### 4.1 Model

Four record kinds, all owner-partitioned and immutable once written (a change is a new version):

| Kind | What it is | Example |
|---|---|---|
| **Entity** | A thing with a stable identity | a person, a bank, a credit card, an email address, a vehicle, a subscription |
| **Relationship** | A typed, directed, dated link between two entities | card `fundedBy` checking account, valid 2026-03-01 → open |
| **Observation** | A dated fact about an entity from a source | odometer 41,203 mi at 2026-12-10T08:00Z from the vehicle API |
| **Assertion source** | Where a fact or edge came from | owner entry, email extraction (Inbox item), agent proposal, device feed, backfill |

### 4.2 Schemas

```ts
type Id = string;                     // "ent_01J…" (type-prefixed, sortable, never reused)
type Instant = string;                // ISO-8601 UTC

// Three separate questions (§15.2). All three are set by the server from how the fact arrived;
// no request field, agent output or inbound content can set any of them.
interface Provenance {
  source: "owner" | "inbox" | "device" | "agent" | "import" | "derived" | "legacy";
  actor: string;                      // principal that asserted it: "person:ent_…" | "agent:agt_…" | "system" | "legacy_unknown"
  authenticity: "verified" | "unverified" | "unknown";   // is the source genuine? (DKIM, signed API, checksum)
  authority: {                        // did someone entitled to decide confirm it?
    level: "none" | "standing" | "explicit";             // none: an unconfirmed assertion; standing: under a standing
                                                         // authorization (§15.1); explicit: a per-item decision
    decisionId?: Id;                  // the journal decision that confers it
    by?: Id;                          // the person who decided (household-aware, §14)
  };
  trusted: boolean;                   // may this teach rules and preferences? true only when authority.level is
                                      // "explicit" and authority.by is a person entitled to decide (never an agent,
                                      // a rule, a standing authorization, or a legacy record)
  evidence?: { decisionId?: Id; itemId?: string; observationId?: Id; eventId?: Id; note?: string };
  recordedAt: Instant;                // when LifeDeck learned it (recorded time)
}

interface Entity {
  id: Id;
  type: EntityType;
  version: number;                    // 1, 2, … each change is a new version
  label: string;                      // display only
  attributes: Record<string, unknown>;// typed per EntityType; never secrets (§9.2)
  validFrom?: Instant; validTo?: Instant;   // existence in the world (valid time)
  status: "active" | "inactive" | "closed" | "superseded" | "erased";
  aliases?: string[];                 // legacy ids, e.g. "e_x7k2m9a"
  ownership: Ownership;               // §14
  provenance: Provenance;
  sensitivity: "normal" | "financial" | "identity" | "health" | "location";
}

interface Ownership {
  household: Id;                      // the household partition the record lives in
  owners: { person: Id; share?: number }[];   // one or more; shares sum to 1 for joint assets
  sharing: {
    scope: "private" | "household" | "people";
    people?: Id[];                    // when scope is "people"
    inherit: boolean;                 // children (a shared account's cards) take this scope unless they override it
  };
  consequentialApproval: "any-owner" | "all-owners";  // who must approve consequential actions on it (§14)
}

interface Relationship {
  id: Id;                             // "rel_…": stable for the life of the relationship; a change of dates,
                                      // attributes or confidence is a new version of the same id, never a new id
  type: RelationshipType;             // "fundedBy", "billedTo", "logsInWith", "recovers", "owns", "locatedAt", …
  from: Id; to: Id;                   // fixed: a different endpoint is a different relationship (close one, open another)
  version: number;
  ownership: Ownership;               // defaults to the stricter of its two endpoints' sharing
  validFrom?: Instant; validTo?: Instant;
  attributes?: Record<string, unknown>;     // e.g. { share: 0.5 } for co-ownership
  confidence: "confirmed" | "proposed" | "derived";
  provenance: Provenance;
}

interface Observation {
  id: Id;
  entity: Id;
  metric: string;                     // "odometer_mi", "soc_pct", "kwh_charged", "balance_usd"
  value: number | string | boolean;
  unit?: string;
  observedAt: Instant;
  provenance: Provenance;
}
```

`EntityType` (initial): `person`, `household`, `institution`, `bank_account`, `credit_account`, `payment_instrument`, `wallet`, `merchant`, `recurring_payment`, `bill_account` (§6.4b), `subscription`, `email_address`, `phone_number`, `online_account`, `credential_ref`, `property`, `room`, `item` (computers, phones, wearables, vehicles, home equipment, energy systems, sensors, network gear, tools, machinery, travel equipment; §18), `coverage`, `software`, `maintenance_task`, `network`, `sim`, `cloud_account`, `device_backup`, `document`, `trip`, `booking`, `agent`, `service_endpoint`.

### 4.3 Storage

A dedicated `tripdeck-graph` table (retained, deletion-protected, PITR, in the backup exports), separate from the decision journal so graph churn can't touch decision history:

| PK | SK | Item |
|---|---|---|
| `HH#<household>` | `ENT#<id>#V#<000000n>` | entity version (immutable) |
| `HH#<household>` | `ENT#<id>#CUR` | current-version pointer: `{ version, validFrom, validTo, status, ownership }` |
| `HH#<household>` | `REL#<relId>#V#<000000n>` | relationship version (immutable) |
| `HH#<household>` | `REL#<relId>#CUR` | current-version pointer, plus `from`, `to`, `type` for the indexes |
| `HH#<household>` | `OBS#<entityId>#<observedAt>` | low-rate observations; high-rate telemetry goes to a time-series table (§8) |

- **GSI1 (outgoing edges):** on `REL#…#CUR` items, `PK = HH#<household>#FROM#<fromId>`, `SK = <type>#<relId>`.
- **GSI2 (incoming edges):** `PK = HH#<household>#TO#<toId>`, `SK = <type>#<relId>`, which answers "what depends on this card?".
- **GSI3 (by type):** on `ENT#…#CUR`, `PK = HH#<household>#TYPE#<entityType>`, which lists all subscriptions or all vehicles.
- **Concurrency control:** every change is one transaction: put the new `V#<n+1>` item conditional on it not existing, and update `CUR` conditional on `version = n`. Two writers can't both become version n+1; the loser re-reads and retries or reports a conflict. This is the same conditional-write discipline as the Phase 1 decision lock.
- **Callers pass the version they read** (`expectedVersion`) on every update, so a stale proposal can't overwrite a newer fact.
- **Amendment 1.0.7 (Stage 3.0 as built):**
  - **Indexes:** the GSIs index every version, not only `CUR`, so historical traversal doesn't depend on current indexes.
  - **Content apart:** each version's personal content (`ENTC#`/`RELC#`) is stored apart from its hash-chained envelope, whose hash covers a salted content hash, so erasure removes content while the chain still verifies.
  - **Time:** versions carry `sourceAt` (the source's own date) apart from `recordedAt`, and a closing version ends earlier versions from its end date, while a bounded correction covers only its own interval.
  - **Erasure:** erasures leave an ids-only ledger, copied outside the table and replayed after every restore.
  - **Checkpoints:** backups export every table as of one instant (a coherent checkpoint).
  - **Authority:** provenance separates authenticity, confidence and authority, and `confirmed` needs a decision that establishes that very fact. Ownership is unknown unless stated, and administration, custody, use, payment and access are separate relationships.
- **Amendment 1.0.8 (Stage 3.0b):** protected content is sealed under per-record data keys wrapped by one KMS key and by the owner's offline recovery key. The keys live only in a key table excluded from long-term exports, plus a 35-day escrow. Erasure denies access at once and becomes permanent only when no key copy can remain. Aliases are blind indexes, and lookup keys rotate yearly. The erasure ledger lives outside every restorable table.
- **Rebuildability [P10]:** derived edges (`confidence: "derived"`) can be dropped and recomputed from confirmed facts, observations and journal decisions at any time.

### 4.4 Graph API (internal)

`GraphStore` is storage-neutral: DynamoDB implements it first (§21); an embedded graph database could implement it later without changing callers.

Every read takes a bitemporal point: `validAt` (effective time, when it was true in the world) and `knownAt` (recorded time, what LifeDeck knew then). Each defaults to now. Typical questions:
- **"What card paid for Netflix on 1 May?"** is `validAt = May 1`.
- **"What did LifeDeck believe on 1 June about what paid for it on 1 May?"** is `validAt = May 1, knownAt = June 1`. Use this to audit a past recommendation against what was known when it was made [P6, P7].

```ts
interface AsOf { validAt?: Instant; knownAt?: Instant }

interface GraphStore {
  getEntity(id: Id, asOf?: AsOf): Promise<Entity | null>;
  history(id: Id, opts?: { by: "valid" | "recorded" }): Promise<Entity[]>;     // every version, either timeline
  neighbors(id: Id, opts?: { types?: RelationshipType[]; direction?: "out" | "in" | "both"; asOf?: AsOf }): Promise<Relationship[]>;
  dependents(id: Id, asOf?: AsOf): Promise<{ entity: Entity; path: Relationship[] }[]>; // transitive, bounded depth
  propose(change: GraphChange & { expectedVersion?: number }, provenance: Provenance): Promise<{ proposalId: Id }>; // anyone with a grant
  confirm(proposalId: Id, decisionId: Id): Promise<void>;                                 // owner decision only
  erase(id: Id, decisionId: Id): Promise<ErasureReport>;                                  // [P11]
}
```

Versions record both times. Entities and relationships carry `validFrom`/`validTo`, and every version carries `provenance.recordedAt`. A correction writes a new version with a later `recordedAt`, so the earlier belief stays answerable.

Agents only ever call `propose`. `confirm` takes a journal decision id whose actor is `owner`, so an agent can't promote its own proposal [P5].

---

## 5. Agent orchestration

### 5.1 Registry

```ts
interface AgentRecord {             // an Entity of type "agent", plus:
  id: Id;                           // "agt_…"
  kind: "internal" | "external";
  operator: string;                 // who runs it ("owner", a vendor name)
  endpoint?: { protocol: "https" | "mcp" | "a2a"; url: string };
  auth: { method: "iam-role" | "oauth-client" | "api-key" | "mtls"; credentialRef: string }; // a reference, never the secret
  capabilities: Capability[];       // what it says it can do (a claim, not a permission)
  model?: { task: string };         // internal agents name an llm.js task, never a model id [P2]
  status: "pending" | "active" | "suspended" | "retired";
  killSwitch: boolean;              // per-agent master switch, like INBOXAUTO
}

interface Capability { name: string; inputs: JSONSchema; outputs: JSONSchema; effects: "none" | "propose" | "external-read" | "external-write" | "physical"; }

interface Grant {                    // what it may actually do; only an owner decision creates one
  id: Id; agent: Id;
  tier: "observe" | "recommend" | "execute";
  domains: Domain[];                 // "travel" | "finance" | "identity" | "assets" | "home" | …
  entities?: { include?: Id[]; types?: EntityType[]; exclude?: Id[] };
  fields?: { deny: string[] };       // e.g. "attributes.accountNumberLast4" for a travel agent
  limits?: { perDay?: number; maxAmountUsd?: number };
  maxRisk: "observation" | "low" | "consequential";   // the highest risk class (§15.1) it may even request
  standing?: StandingAuthorization;  // lets low-risk bounded actions run without per-action approval;
                                     // consequential actions always need per-action approval, whatever the grant says
  validFrom: Instant; validTo: Instant;           // grants expire; renewal is a new owner decision
  grantedBy: { decisionId: Id };                  // must resolve to an explicit decision by a person entitled to grant it
}

interface StandingAuthorization {   // an owner decision; bounded, journaled, reversible
  actions: string[];                 // action types it covers, all classified low risk
  bounds: { maxAmountUsd?: number; ranges?: Record<string, [number, number]>; perDay?: number; subjects?: Id[] };
  validTo: Instant;
  decisionId: Id;
}
```

The personal-ai-agent becomes the first registered external agent: `observe` nothing, `recommend` in the travel, bills and identity-documents domains (the Inbox), and no `execute`. It stays rule-blind, as Phase 1 requires.

### 5.2 Tasks, delegation and history

```ts
interface Task {
  id: Id;                            // "tsk_…"
  requestedBy: string;               // "owner" | "agent:agt_…" | "rule:…"
  assignee: Id;                      // agent
  parent?: Id;                       // delegation chain
  goal: string;
  contextGrant: Id;                  // which projection the assignee may read
  state: "queued" | "running" | "awaiting-approval" | "done" | "failed" | "cancelled";
  outputs?: { proposals: Id[]; drafts: Id[]; commands: Id[] };
  createdAt: Instant; finishedAt?: Instant;
}
```

- **Delegation never widens authority.** A sub-task's grant is the intersection of the parent's grant and the delegate's own grant. A delegation chain longer than three stops, and the case is escalated to the owner.
- **Agent-to-agent messages go through the broker** (`MSG#<taskId>#<ts>`), never peer to peer. Each message is journaled with sender, recipient, task and a content hash. Message bodies are data: no message can carry a grant, an approval or a decision.
- **Execution history:** each task, message, proposal and resulting command is linked in the journal, so "why did this happen?" walks from an action back to its task, grant, owner decision and evidence [P6].

### 5.3 Scoped context retrieval

```ts
interface ContextRequest {
  // Never taken from the request body: the gateway derives the principal from the authenticated
  // transport (IAM role, OAuth client, mTLS certificate, Cognito) and attaches it.
  principal: string;                  // "agent:agt_…" | "person:ent_…"
  task: Id;                           // the active task this read serves
  grant: Id;                          // the grant the read is made under
  query: { about?: Id[]; types?: EntityType[]; asOf?: AsOf; depth?: number; include?: ("observations" | "history")[] };
}
interface ContextAPI { project(req: ContextRequest): Promise<ContextBundle>; }
```

Before anything is read, the Context API checks all of these, and refuses with nothing returned if any fails (the refusal itself is journaled):
- the grant belongs to that principal;
- the task is active and assigned to that principal;
- the task's context grant is this grant, or narrower;
- the grant's tier is observe or higher for the requested domains;
- the task's budget has room.

The result is filtered as follows:
- only entities and relationships in the grant's domains, types and entity lists;
- only those the requesting person may see under each record's `ownership.sharing` (§14);
- denied fields removed, and amounts rounded where the grant says so;
- never secrets (§9.2).

**Bitemporal semantics:**
```ts
interface ContextBundle {
  asOf: { validAt: Instant; knownAt: Instant };   // resolved: defaults filled in, knownAt clamped to now
  entities: Entity[];                 // the version valid at validAt, as recorded by knownAt
  relationships: Relationship[];      // same rule, applied per relationship id
  observations?: Observation[];       // observedAt <= validAt and recordedAt <= knownAt
  history?: Entity[];                 // only if asked: versions up to knownAt
  redactions: { path: string; reason: "grant" | "sharing" | "sensitivity" | "erased" }[];
  principal: string; task: Id; grant: Id;
  consistency: { snapshotAt: Instant; versions: Record<Id, number> };   // what was read, for replay and audit
}
```
- **One point in both time dimensions.** Every item in a bundle is resolved at the same `(validAt, knownAt)` point. A bundle never mixes "now" for some records with "then" for others.
- **Access follows today's rules.** Who may see a record is decided by the grant and sharing rules in force *now*, even for a past `knownAt`. A revoked grant can't be used to read history, and an erased record stays redacted (`reason: "erased"`) in every past view.
- **Audit.** The `consistency` block records the exact versions returned, so the journal can show precisely what context a recommendation was based on [P6].

This is the [P8] boundary for models too: `llm.js` prompts are built from a `ContextBundle`, not from raw tables.

### 5.4 Human approval and the Evidence Firewall

The **Evidence Firewall** is the rule that keeps three things out of trusted learning evidence and out of the authority path:
1. outputs of automated rules (already: `automatic`, `trusted: false`);
2. outputs of agents: proposals, drafts and messages;
3. inbound content from email, web pages, documents and agent replies, which is always treated as data, never as instructions.

**Enforcement points:**
- **Writes:** the policy engine stamps `trusted` from the arrival path. No API field sets it.
- **Learning:** rule learning reads only `trusted: true` decisions.
- **Approval:** an approval is an owner decision bound to one command id, one payload hash and an expiry. A changed payload needs a new approval.
- **Escalation follows the risk class (§15.1):**
  - observations need only the grant;
  - low-risk bounded actions run under a standing authorization, or wait for approval if none covers them;
  - consequential actions always wait for a per-action approval, whatever the grant.

### 5.5 MCP and agent-to-agent protocols

| Interface | Fit | Use | Risk and mitigation |
|---|---|---|---|
| **MCP server** (LifeDeck exposes tools) | Good for letting a model client (desktop assistant, IDE) read scoped LifeDeck context or file proposals | Adapter over the Context API and `propose`; tools map one-to-one to grants | Tool output reaching a model is a prompt-injection path: return data-only bundles, never instructions; enforce per-client grants |
| **MCP client** (LifeDeck calls tools) | Good for reaching external capabilities (search, a vendor's API) | Wrap each server as an external agent with its own registry entry and grant | An untrusted server's replies stay data; `external-write` tools need approval |
| **A2A** (peer agents exchanging tasks) | Good for vendor agents that negotiate or carry long tasks | Adapter at the Agent Gateway; tasks map to `Task`, messages to `MSG#` | Peer agents can't grant or approve anything; the broker still logs every message |
| **Plain HTTPS + signed requests** | Always available | The default; what the ingest agent uses today | Rotate keys; move from shared API keys to per-agent credentials |

**Decision:** the internal Task, Grant and ContextBundle model is canonical. MCP and A2A are optional adapters behind the Agent Gateway, so either can be adopted, swapped or dropped without touching the core [P2, P9].

---

## 6. Financial instruments

### 6.1 Entities

| Entity | Key attributes (no secrets) |
|---|---|
| `institution` | name, type (bank, card issuer, wallet provider, brokerage), website, support phone |
| `bank_account` | institution, kind (checking, savings), owners, last four, opened, closed |
| `credit_account` | institution, product, credit line, statement day, due day, last four of account |
| `payment_instrument` | kind (physical card, virtual card, debit card, wallet token), network, last four, expiry month and year, cardholder, status (active, locked, replaced, expired, closed), issued, replacedOn |
| `wallet` | provider (Apple Pay, Google Pay, PayPal), device or account |
| `merchant` | canonical name, aliases (statement descriptors), category, website |
| `recurring_payment` | merchant, amount or range, cadence, next date, method (card, direct debit, ACH), start, end |

### 6.2 Relationships

```
payment_instrument ──fundedBy──► bank_account | credit_account
payment_instrument ──supersedes──► payment_instrument            (replacement chain: new card replaces old)
wallet_token       ──tokenizes──► payment_instrument
recurring_payment  ──chargedTo──► payment_instrument | bank_account (direct debit)
recurring_payment  ──payee──► merchant
subscription       ──billedVia──► recurring_payment
person             ──holds──► payment_instrument / ──owns──► bank_account (with share)
```

### 6.3 Usage history

The card ledger's transactions become observations on the instrument (`metric: "charge"`, value, merchant id, statement or alert source). Merchant resolution maps descriptors to `merchant` entities, as a proposal until confirmed.

### 6.4 Dependency questions the graph answers

- **"This card expires next month: what breaks?"** `dependents(card)` finds recurring payments, subscriptions, wallet tokens and online accounts that store it, and produces an update checklist.
- **"I'm closing this checking account."** It finds instruments funded by it, direct debits, and the cards and subscriptions behind those.
- **"A replacement card arrived."** It proposes a `supersedes` edge and a migration task list, with each merchant update tracked to done.
- **"What do I pay every month?"** Active `recurring_payment` items, from the auto-pay rules today.

### 6.4a Initial implementation: the instrument registry (December 2026)

The first working piece of this section is a small registry in the main table (`INSTRUMENTS`, `cdk/lambda/instruments.js`), built ahead of the graph so that card payments, reconciliation and duplicates could be handled correctly now. It is written only by the owner's journaled decision, and every version is kept (`INSTRUMENTS.history`).

| Registry today | Graph entity (§4, §6.1) | Relationship (§6.2) |
|---|---|---|
| `institution` (a name today) | `institution` | `issuedBy` |
| `creditAccount { accountId, line }` | `credit_account` (with the card-payment account in Cash Flow) | `fundedBy` (credit card → credit account) |
| `fundingAccount { type, last4 }` | `bank_account` | `fundedBy` (debit card → bank account) |
| instrument (`credit_card`, `debit_card`, `bank_account`) with its `ins_` id | `payment_instrument` / `bank_account` | `holds` (person → instrument) via `holder` |
| `holder` (primary, second cardholder) | `person` | `holds` |
| `spendingAccountId` | the cardholder's spending account in Cash Flow | `chargedTo` (spending) |
| `aliases[]` (device, on-file, replacement numbers of the same card, each with validity and evidence) | `wallet_token` or another number of the same instrument | `tokenizes` / `aliasOf` |
| `form: "virtual"` with `parentId`, `purpose`, `provenance` | `payment_instrument` (virtual card) | `virtualOf` (→ physical card), `fundedBy` (→ the same credit account), `restrictedTo` (→ merchant, subscriptions) |
| `replaces`, `validFrom`, `validTo` | instrument versions with valid time | `supersedes` |

**Rules that carry over unchanged:** an `ins_` id never changes and becomes the entity id (ids.js is the graph's generator). A card is identified by institution, product, last four and cardholder together, never the last four alone. A debit card or bank account never has a credit account; it is never a credit-card liability, and its number is never a line on a card-payment account. Its spending can be recorded later in a unified instrument transaction ledger (§6.3). A replacement card is a new instrument that `replaces` the old one, and both keep their history. An alias is valid only between its dates. Card payments record their `paymentSource` and `destination` by instrument id, so they become `fundedBy` and `chargedTo` observations without re-reading the emails.

**Purpose-restricted virtual cards.** A virtual card is a `payment_instrument` of kind virtual card. It has its own id, number, provenance and validity. It sits on its physical card's `credit_account` (`fundedBy` → the same account; `parentId` becomes `virtualOf` → the physical card) and is never a separate liability. Its charges post on the physical card's statement, so spending observations attach to the physical card's ledger rows with the virtual card as the instrument used. A `purpose` (merchant, plus the subscriptions it pays) becomes `restrictedTo` edges to a `merchant` and to `subscription` entities. A charge outside them is an attention item, never a reassignment. Nothing is attached to a card because of its purpose alone.

**Merchants and subscriptions.** Today a subscription is a line on a subscription account (an app-store subscriptions account: "Device Protection", "Cloud Storage"). In the subscription registry each becomes a `subscription` (`billedVia` → `recurring_payment` → `chargedTo` → instrument) with `payee` → `merchant`. The reconciliation link (`cardCharge`, with `group` and `rows`) becomes `paidBy` relationships from bill observations to charge observations. One receipt's lines become one `receipt` entity with its components, so many-to-one and one-to-many links keep each component and each charge and count the expense once.

**Dependency analysis when an instrument ends.** When a card expires, is replaced (`replaces`) or is cancelled (`validTo`), `dependents(instrument)` walks:
- the `restrictedTo` and `chargedTo` edges to the subscriptions and recurring payments that use it;
- for a virtual card, its parent's replacement, which doesn't by itself move the virtual card (issuers may keep a virtual number across a physical reissue);
- the wallet tokens and merchants storing it.

The result is a checklist of merchants to update, each tracked to done. A charge that still arrives on an ended instrument, or a subscription with no live instrument, is an attention item. Until then, the registry's `outsidePurpose` check and the reconciler's owner-review proposals are the working forms of this.

**Migration:** each registry version becomes a bitemporal version of the corresponding entities, with `recordedAt` from the registry's journal decision. Card-payment and reconciliation links (`paymentSource`, `destination`, `cardCharge`, `duplicateOf`) become relationships between those entities and the bill or charge observations.

### 6.4b Bill accounts and merchant discovery (Stage 3.1 decision, December 2026)

**Owner decision (12 Dec 2026).** The Stage 3.1 identity import creates no merchants. Of the 36 "merchants" the first plan derived from account names, about 28 were the owner's own category names ("Taxes", "Housing", "Streaming"), so an account's name is never evidence of a merchant. The 31 accounts become `bill_account` entities. Each is a bill account or a card's spending ledger (`attributes.kind`), with no `payee` edge. They are imported only under the same conditions as every group: the owner's confirmation of that exact plan and an open recovery gate.

**Kept distinct.** Each kind of thing is its own entity type and never stands in for another:

| Entity | What it is | Never inferred from |
|---|---|---|
| `merchant` | a business that sold something or billed for a service | an account name, a category, a possessive label, an income source, a card issuer |
| `bill_account` | the owner's record of a recurring bill, or a card's spending ledger | a merchant (a bill account may later get a `payee` edge, under the rules below) |
| `subscription` | one product line billed on an account | a line that names a card, or a line written two ways (both are flagged for the owner) |
| `income_source` | money coming in | a bill or a subscription |
| `institution` | a bank or card issuer | a merchant (an issuer charging a fee is still an institution) |
| `item` | a personal item (§18) | a purchase alone (a purchase is a relationship from the item to a merchant) |

**Merchant discovery (prepared for owner review; not built).** A separate step after the Stage 3.1 import, with its own dry run and owner review, and nothing imported before that review. It is not Stage 3.2 and changes no rule subject.
1. **Evidence only.** A merchant candidate needs at least one of:
   - **verified card transactions:** card-ledger rows from imported statements, each candidate keeping every raw statement descriptor;
   - **receipts and order confirmations:** ones the owner approved in the Inbox, where the sender's domain is authenticated and its name agrees with the receipt;
   - **commercial relationships:** bills from an authenticated sender, linked to a bill account or subscription by the reconciliation rules (§6.4a): identity, dates, currency, direction and references, never amount alone.

   Account names, category names and the owner's own labels are never evidence.
2. **Normalization, not merging.**
   - **Descriptors are normalized:** store numbers, locations and processor prefixes (`SQ *`, `PAYPAL *`, `APPLE.COM/BILL`, marketplace sellers) are recognized.
   - **Payment processors and marketplaces stay intermediaries** (`via`), not merchants, unless the evidence names the seller.
   - **Same merchant only on an exact alias or the owner's confirmation:** a candidate is the same merchant as an existing one only then. Similar names are a proposal, never a merge.
3. **Never merchants.**
   - **Excluded payments:** person-to-person payments (Zelle, Venmo or cash to individuals), transfers between the owner's own accounts, card payments, and issuer fees and interest.
   - **Excluded sources:** institutions, income sources, and the owner's own categories.
4. **Proposed links.** Each needs evidence and goes to review:
   - `payee` from a bill account or subscription to a merchant, only when bills or receipts from that merchant's authenticated sender reconcile to it;
   - `purchasedFrom` from an item (§18);
   - charge observations on the instrument used.
5. **Owner review.** A review group per batch shows, for each candidate:
   - its name, its descriptors and their count, its first and last dates, the cards used, the total, its evidence and its proposed links;
   - the actions: confirm, rename, merge with a named merchant (explicit only), hold, or *not a merchant*. Each is journaled against the batch's plan hash. *Not a merchant* is remembered, so the same descriptor isn't proposed again.
6. **Privacy.** Location fragments in descriptors are sealed attributes. Merchant names in plans are ordinary text; personal names in descriptors (a person paid directly) are excluded by step 3.

### 6.5 Boundaries

- **Read-only sources first:** emailed statements and alerts (as today), exported statements, and optionally an aggregator with read-only scopes.
- **No payment initiation in any early phase.** When payments arrive, every payment, transfer and payment-method change is consequential (§15.1): per-action approval with the payee and amount bound into the approval hash, under an execute grant with an amount cap.

---

## 7. Digital identity and commercial relationships

### 7.1 Entities

| Entity | Key attributes |
|---|---|
| `email_address` | address, provider, role (primary, recovery, alias, forwarding), status |
| `phone_number` | number (stored; it's needed to recognise SMS recovery), carrier, kind (mobile, VoIP), status |
| `online_account` | service, username or handle, sign-up date, status, risk notes |
| `credential_ref` | kind (password, passkey, TOTP, security key, recovery codes), provider (the credential manager), item reference or credential id hash, created and rotated dates. **Never the secret or private key** |
| `subscription` | service, plan, price, cadence, renewal date, cancel URL, trial end |

### 7.2 Relationships

```
online_account ──logsInWith──► email_address | phone_number
online_account ──authenticatedBy──► credential_ref
online_account ──recoveredBy──► email_address | phone_number | credential_ref
subscription   ──heldBy──► online_account
subscription   ──billedVia──► recurring_payment ──chargedTo──► payment_instrument
merchant       ──operates──► online_account (service)
email_address  ──recoveredBy──► phone_number | email_address      (recovery chains)
```

### 7.3 Uses

- **Recovery graph audit:** finds single points of failure, such as one phone number recovering the primary email that recovers everything else, and cycles.
- **Identity migration:** "moving off this email address" lists every account that logs in with it or recovers through it, in dependency order, tracked as a task list.
- **Subscription hygiene:** finds trials ending, price changes from emails, and duplicate services.
- **Digital estate plan:** a sealed set of instructions per account (keep, memorialise, close, transfer), legacy contacts, and where credentials live.
  - **Release policy:** a break-glass process requiring two named people and a waiting period, enforced by policy and never by an agent.
  - **What the plan holds:** it references the credential manager's own legacy feature. It never holds secrets itself.

---

## 8. Personal assets and vehicle IoT

### 8.1 Generalising HomeNet

| Today | Generalised |
|---|---|
| Heat zones, doors, YoLink sensors, router and UPS, panel power | `property` and `room` entities and `item`s (equipment, energy systems, sensors and vehicles are item categories, §18) with `adapter` records |
| `HeatTable` minute rows, IoT rules, alerts to the Inbox | A `tripdeck-telemetry` table: `PK = ASSET#<id>`, `SK = <metric>#<minute>`, TTL for raw data plus rollups (hourly, daily) kept indefinitely |
| `getHeat` / `setHeat`, `getDoors` / `openDoor` in one Lambda | **Observe adapters** (read-only credentials) and **control adapters** (separate credentials, separate IAM role, separate Lambda) |

```ts
interface ObserveAdapter { assetTypes: EntityType[]; poll?(): Promise<Observation[]>; onEvent?(e: unknown): Observation[]; }
interface ControlAdapter {
  actions: { name: string; params: JSONSchema; physical: true; limits: Record<string, [number, number]> }[];
  execute(cmd: ApprovedCommand): Promise<ActionResult>;   // only via the action executor (§9.3)
}
```

### 8.2 Vehicles (Tesla and others)

- **Observe:** odometer, state of charge, range, charging sessions (kWh, location, cost), efficiency, firmware, tyre pressure, service alerts. The Tesla Fleet API's read scopes, or a vendor-neutral aggregator, sit behind one adapter.
- **Costs:** charging kWh × the matching utility rate (reusing `utility_account` billing), plus public charging receipts from the Inbox, insurance, registration and maintenance give a cost per mile and per month.
- **Maintenance:** schedule entities by mileage or date, with service records linked to receipts and documents.
- **Control** is a later, separately granted control adapter, classified per §15.1:
  - preconditioning the cabin or setting a charge limit within owner-set ranges is low-risk bounded, under a standing authorization;
  - lock, unlock and anything drive-related are consequential, with per-action approval;
  - every action is rate-limited, clamped to configured limits, and refused while the vehicle is in motion.

### 8.3 Property and energy

Solar inverters, batteries, generators and environmental sensors are observe adapters first. Battery dispatch or generator start within owner-set limits are low-risk bounded actions; beyond those limits, or when they affect safety or another person, they are consequential (§15.1). The existing heat design is the model to copy: the device holds its own safety, and the cloud only suggests within clamped limits.

---

## 9. Security

### 9.1 Permission tiers

These are the capability tiers. *Whether an action needs approval* is decided by risk (§15.1), not by tier alone.

| Tier | Can | Cannot | Who can grant |
|---|---|---|---|
| **Observe** | Read a scoped projection; receive alerts | Write anything except its own task output | Owner decision |
| **Recommend** | Create proposals, drafts and tasks; message other agents through the broker | Confirm facts, change grants, run commands | Owner decision |
| **Execute** | Submit commands to the executor within limits | Skip the approval its risk class requires (§15.1); act outside its grant; extend its own grant | Owner decision, per domain, expiring |

### 9.2 Never stored

Full card numbers (PAN), CVV/CVC, banking or card PINs, passwords, passkey private keys, TOTP seeds, recovery codes, security question answers, full government ID numbers beyond what's needed for display (last four only), and session tokens for third-party sites.

**Enforcement:**
- **At ingest:** detectors run on every write path: a Luhn check on 13–19 digit runs, plus CVV, PIN, password and seed patterns. Matches are masked before storage and a `security` observation is raised.
- **In the schema:** attributes that never accept such values.
- **In context bundles:** `ContextAPI` can't return them, because they don't exist.
- **In the stack:** credentials LifeDeck itself needs (vehicle or bank read tokens) live in AWS Secrets Manager under per-adapter IAM roles, never in tables or prompts.

### 9.3 Execution path for consequential actions

```
proposal ─► command record (CMD#, write-ahead) ─► policy check (grant, tier, limits, kill switch)
        ─► risk class (§15.1): standing authorization for low risk, or approval bound to
           {commandId, payloadHash, expiresAt} for consequential
        ─► decision lock ─► last-moment revalidation (§15.4) ─► adapter (own role, clamps,
           provider idempotency key) ─► result or outcome_unknown (§15.3)
        ─► journal: DECISION + CMDDONE (Phase 1 machinery, unchanged)
```

### 9.4 Authority invariants (testable)

1. **No self-grant.** Only an explicit journal decision (`authority.level: "explicit"`) by a person entitled to grant over those entities (§14) creates or widens a grant. Agents, rules and standing authorizations never do. Grant writes check the decision id.
2. **No self-reinforcement [P5].** Agent and automatic decisions are never positive evidence for rules or grants. Learning reads only trusted decisions.
3. **Delegation narrows.** A delegated grant is the intersection of the parent's and the delegate's, always.
4. **Approvals are specific.** An approval is bound to a payload hash and expires.
5. **Kill switches win.** A per-agent and a global switch stop new tasks and commands at once. Running commands finish or are swept as today.
6. **Everything is journaled.** Grants, approvals, tasks, messages, commands and outcomes all are, with the same retention and export guarantees as decisions.
7. **Inbound content is data.** No email, document, page or agent message can change a grant, approve a command or set provenance.
8. **Authorization is re-checked at the last moment.** Grant, risk class, approval, kill switches and limits are evaluated again immediately before any external side effect, not only when the task was accepted (§15.4).
9. **Authenticity is not authority.** A genuine bank statement is a reliable fact, never an approval and never trusted learning evidence (§15.2).

Each invariant gets a regression test in the style of `test_provenance.js` and `test_decisions.js` before the feature it protects ships.

---

## 10. Objectives, priorities, constraints, budgets and outcomes

LifeDeck holds what the owner is trying to achieve, so agents serve those goals instead of their own. Objectives are entities in the graph [P1].

```ts
interface Objective {
  id: Id;                              // "obj_…"
  statement: string;                   // "Keep household fixed costs under $X/month"
  domain: Domain[];
  priority: 1 | 2 | 3 | 4 | 5;         // owner-set; used in conflict resolution (§13.3) and attention (§17)
  constraints: Constraint[];           // hard limits no plan may break
  budget?: { amountUsd?: number; period?: "month" | "year"; timeHours?: number };
  outcomes: Measure[];                 // how success is measured
  horizon?: { from: Instant; to?: Instant };
  status: "active" | "paused" | "met" | "abandoned";
  owner: Id;                           // a person entity (household-aware, §14)
  provenance: Provenance;              // created and changed only by an owner decision
}
interface Constraint { kind: "never" | "max" | "min" | "window" | "require-approval"; subject: string; value?: unknown; }
interface Measure { metric: string; target: number; unit?: string; source: "graph" | "telemetry" | "journal"; window: string; }
```

**Examples:**
- **Never let a card on file expire unnoticed:** constraint `never: expired instrument with active dependents`.
- **Cut home energy cost 15% year on year:** a measure on telemetry and utility bills.
- **Keep travel documents valid six months ahead:** a measure on document expiry dates.

**How outcomes are measured:** from the graph, telemetry and the journal, on a schedule, with every measurement stored as an observation. Progress is therefore auditable and rebuildable [P10, P12].

**Agents and objectives:** agents may *propose* an objective or a change to one. Only an owner decision creates or changes one [P4].

## 11. Standing owner instructions

Instructions that apply whichever agent or model is doing the work. They are owned by LifeDeck, versioned, and injected by the policy engine and the Context API, never kept inside an agent's own configuration [P2].

```ts
interface StandingInstruction {
  id: Id; version: number;
  text: string;                        // "Prefer refundable fares", "Never contact my employer"
  scope: { domains?: Domain[]; agents?: Id[] | "all"; entityTypes?: EntityType[] };
  kind: "preference" | "rule" | "prohibition";   // prohibitions are enforced by policy, not just prompted
  priority: number;
  validFrom: Instant; validTo?: Instant;
  provenance: Provenance;              // owner decisions only
}
```

**Instruction kinds:**
- **Preferences** go into context bundles as guidance.
- **Rules and prohibitions** compile to policy checks wherever they can be checked mechanically (a "never" over a known action type). Where they can't, the plan is flagged for approval rather than trusted to a prompt.
- **Changing models or agents** never loses an instruction, because none lives in a prompt template or an agent.

## 12. Event bus and subscriptions; proactive tasks

### 12.1 Typed events

A single, portable envelope (CloudEvents-compatible fields) so events can move between transports (EventBridge today, anything later) and into exports [P9]:

```ts
interface LifeDeckEvent<T = unknown> {
  specversion: "1.0";
  id: Id;                              // unique; consumers dedupe on it
  type: string;                        // "lifedeck.finance.instrument.expiring.v1"
  source: string;                      // "lifedeck/graph", "lifedeck/adapter/vehicle", "lifedeck/journal"
  subject?: Id;                        // the entity it's about
  time: Instant;                       // when it happened (valid time)
  recordedAt: Instant;                 // when LifeDeck recorded it
  household?: Id;                      // boundary for delivery (§14)
  sensitivity: Entity["sensitivity"];
  authenticity: "verified" | "unverified" | "unknown";   // §15.2
  data: T;                             // schema per type, versioned in the type name
}
```

- **Catalog:** event types are registered with JSON schemas. Changing a type means a new `.vN`, and old versions keep validating.
- **Storage:** events are journaled to `EVT#` rows or exported with the stores (§16), so subscriptions can replay them.
- **Sensitivity:** an event carries ids and facts, never secrets (§9.2).

### 12.2 Publication, delivery and replay protection

- **Transactional outbox.** A state change and its event are written in one DynamoDB transaction: the change plus an `OUTBOX#<eventId>` item in the same table. A publisher (driven by the table's stream) moves outbox items onto the bus and marks them published. An event is therefore never lost after a committed change, and never sent for a change that didn't commit.
- **At-least-once delivery with consumer deduplication.**
  - Consumers record each processed `id` (with a TTL longer than the longest replay window) and ignore repeats.
  - Side-effecting consumers turn an event into a command whose id is derived from the event id. Phase 1's single-execution guarantees then apply, so a duplicate delivery can't act twice.
- **Ordering.** Events about one subject carry a per-subject sequence number. Consumers that need order hold back a gap rather than act out of order.
- **Dead letters.**
  - Each subscription has a retry policy with backoff and a dead-letter queue.
  - Poison events (schema-invalid, or failing repeatedly) go to the DLQ with the error, raise an attention item (§17), and never block the rest of the stream.
  - DLQ items are inspected and re-driven deliberately, never automatically.
- **Replay protection.**
  - Replays happen only by explicit owner or system request, and the events are marked `replay: true` with the replay's id.
  - Consumers rebuild state from replayed events but **never perform external side effects from a replay**. A replayed event that would have produced an action produces at most a proposal.
  - Events are integrity-protected (an HMAC over the envelope, keyed by LifeDeck), so an injected or altered event is rejected before delivery.

### 12.3 Subscriptions

```ts
interface Subscription {
  id: Id; subscriber: Id;              // an agent, a rule, or "attention" (§17)
  types: string[];                     // with wildcards: "lifedeck.finance.*"
  filter?: { subjects?: Id[]; entityTypes?: EntityType[]; minPriority?: number };
  grant: Id;                           // delivery is a read; it needs an observe grant covering the event
  delivery: "queue" | "webhook" | "mcp-notify" | "a2a";
  status: "active" | "paused";
}
```

- **Delivery is filtered by the subscriber's grant.** An agent without a finance grant never sees finance events, even through a wildcard subscription.
- **Delivery is at least once.** Consumers dedupe on `id`.

### 12.4 Proactive tasks

LifeDeck, not the agents, decides when work starts:
1. **Trigger:** an event arrives, or a scheduled objective check runs.
2. **Plan:** the planner (an `llm.js` task working from a scoped context bundle) matches it against active objectives, standing instructions and constraints, and proposes a task.
3. **Gate:**
   - each proactive task gets a budget (§13.1) and a risk class (§15.1);
   - observe-only and low-risk bounded tasks may start under a standing authorization;
   - anything consequential becomes a recommendation awaiting the owner.
4. **Record:** the task links to its trigger event and the objective it serves, so "why is LifeDeck doing this?" always has an answer [P6].

**Example:**
- **Trigger:** `instrument.expiring` arrives.
- **Proactive work:** a task with the objective "no card expires unnoticed" runs `dependents()` and drafts a migration checklist (low risk, so it runs).
- **Waits for approval:** updating payment details at each merchant is consequential, so each update is a separate action awaiting approval.

## 13. Agent operations

### 13.1 Execution budgets and time limits

Every task carries a budget. It's enforced by the broker and the executor, not by the agent:

```ts
interface TaskBudget {
  maxWallClock: string;                // "PT10M"
  maxModelTokens?: number;             // through llm.js, metered per task
  maxCostUsd?: number;                 // model + external API spend
  maxActions?: number;                 // external side effects
  maxDelegations?: number;             // sub-tasks
  deadline?: Instant;
}
```

- **When a budget runs out,** the task stops and is marked `failed: budget`. No partial external action is left unrecorded.
- **Defaults come from the risk class**, and objectives can carry their own spend limits.

### 13.2 Capability discovery and performance evaluation

- **Discovery:** agents publish capability manifests (schemas, effects, cost hints). These come through MCP tool listings, an agent card from an agent-to-agent protocol, or a static registration. LifeDeck records each manifest as a *claim*. It grants nothing (§5.1).
- **Evaluation:** every task records whether the outcome was met, owner corrections, reversals, budget use, latency and policy refusals. A per-agent scorecard (like `models.js` scoring for models) informs routing and renewal [P12].
  - Scorecards use trusted owner outcomes only. An agent's own report of success is not evidence [P5].
- **Shadow runs:** a candidate agent can run beside the current one on the same tasks, recommend-only, and be compared before it gets any grant, mirroring the shadow-model design in `llm.js`.

### 13.3 Conflict resolution

When agents or recommendations compete (two agents propose different fares; "cut costs" conflicts with "keep travel flexible"):
1. **Hard limits win:** constraints and prohibitions remove any proposal that breaks them.
2. **Then priority:** higher-priority objectives win over lower ones.
3. **Then standing instructions:** they break ties within a priority.
4. **Remaining real trade-offs go to the owner** as one decision showing each option, which objective it serves and its evidence, never as two separate prompts.
5. **The resolution is journaled.** It's an owner decision, so trusted. It may become a proposed standing instruction, which the owner confirms.

Agents never resolve conflicts between themselves by negotiation that changes authority. A2A negotiation can produce options, never a decision.

## 14. Household intelligence

The graph holds more than one person, with distinct ownership:

| Concept | Meaning |
|---|---|
| `household` | A group entity; members via `memberOf` relationships with roles (adult, dependent, guest) and dates |
| **Owner of an entity** | The person whose data it is; set on creation and immutable except by an ownership-transfer decision from both parties |
| **Sharing scope** | `private` · `household` · explicit people; per entity, per relationship, inheritable by children (a shared account's cards) |
| **Delegated authority** | One adult can grant another observe, recommend or execute rights over specific domains, which is the same Grant model used for agents |

**Rules:**
- **Authority is per person.** A household member can't approve actions over another member's private entities, and an agent acting for one member gets only that member's grants plus what's explicitly shared.
- **Joint assets** (a jointly owned account, a shared car) carry each owner's share. A consequential action on them may require approval from every owner, as a per-asset policy.
- **Children and dependents** can be represented without accounts of their own; their data is owned by a guardian until transferred.
- **Today's model** (one owner, read-only guests) is the special case of one adult plus viewers. Cognito accounts map to `person` entities.

## 15. Authorization model (revised)

### 15.1 Risk-based authorization

| Class | Examples | Authorization |
|---|---|---|
| **Observation** | Read telemetry, read statements, compute a dependency list | Observe grant; no approval |
| **Low-risk bounded automation** | File a bill into a known account, dismiss a recognised duplicate, adjust a thermostat within its clamped range, draft a checklist | A **standing authorization** (an owner decision) bounded by domain, amount, range, rate and expiry; journaled; reversible; covered by kill switches |
| **Consequential** | Any payment or transfer, a merchant payment-method change, closing an account, unlocking or opening a door, vehicle unlock or drive-related commands, battery or generator dispatch beyond set limits, anything irreversible or affecting another person | **Explicit per-action approval**, bound to the payload hash, with an expiry |

- **Classification is decided by LifeDeck**, from the action type, amount, reversibility, affected people and the target's sensitivity. The requester never decides it.
- **Uncertain classifications** go to the higher class.
- **Today's equivalent:** Phase 1's Inbox auto-approval is today's version of low-risk bounded automation (per-kind switches under the INBOXAUTO master switch).

### 15.2 Authenticity, authority and evidence are separate

| Field | Question | Set by | Example |
|---|---|---|---|
| `authenticity` | Is the source genuine and unaltered? | Source verification (DKIM/SPF on email, signed provider APIs, checksums) | A DKIM-valid bank email: `verified` |
| `authority` | Did someone with the right authorize this action or fact? | The policy engine, from grants and approvals | The owner approved this payment: `owner` |
| `trusted` (evidence) | May this teach LifeDeck's rules and preferences? | Server rule: owner decisions only | An automatic dismissal: `false`, however authentic the email |

A verified source makes a fact reliable. It doesn't make it an instruction, an approval or learning evidence. A phishing email can be "authentic" from a compromised sender, so authenticity never confers authority.

### 15.3 External action guarantees

External systems differ in what they promise, so the executor records each provider's guarantees and behaves accordingly:

```ts
interface ProviderProfile {
  provider: string;
  idempotency: "native-key" | "natural-key" | "none";   // e.g. a payment API's Idempotency-Key header
  readback: boolean;                                    // can we query the result afterwards?
  reversible: "yes" | "window" | "no";
  timeoutMeaning: "not-done" | "unknown";               // most real APIs: unknown
}
```

- **Idempotency keys:** every external call carries a key derived from the command id. A retry sends the same key; with providers that support it, a duplicate is impossible.
- **Uncertain results:** a timeout or lost response sets the command to `outcome_unknown`. This extends Phase 1's `needs_review` and is never retried blindly. Reconciliation runs automatically where read-back exists:
  - it queries the provider by idempotency key or natural key, then settles the command as `done` or `not_done`;
  - where read-back doesn't exist, the owner is asked;
  - a command in `outcome_unknown` blocks any further action on the same subject.
- **Providers with no idempotency:**
  - only commands that are safe to repeat, or that can be read back, are allowed;
  - anything else is consequential by definition and needs per-action approval, and the owner is told it can't be safely retried.
- **Limits of provider idempotency.** The profile records them and the executor obeys them:
  - **Retention windows.** A provider may remember a key for only a period (often 24 hours). After `keyRetention`, a retry is no longer safe: the executor stops retrying and reconciles by read-back, or asks the owner.
  - **Scope.** Keys may be per endpoint, per account or per API version. The key is derived from `{commandId, provider, endpoint, account}`, and a command never reuses a key across scopes.
  - **Payload binding.** Many providers reject or mishandle the same key with a different payload. The command's payload is frozen and hashed at approval; any change needs a new command and a new approval.
  - **Partial support.** A provider may honour keys on create but not on update or cancel. Each action type in the profile has its own idempotency entry.
  - **Eventual read-back.** A result may not be visible immediately. Reconciliation waits the provider's documented settle time before deciding `not_done`.
  - **Natural keys.** Where only a natural key exists (a merchant's order number), reconciliation searches by it within a bounded time window, and ambiguity goes to the owner.

```ts
interface ProviderActionProfile {
  action: string;                                       // "payment.create", "card.update", "vehicle.unlock"
  idempotency: "native-key" | "natural-key" | "none";
  keyScope?: ("endpoint" | "account" | "apiVersion")[];
  keyRetention?: string;                                // "P1D"
  payloadBound: boolean;
  readback: { available: boolean; settleTime?: string };
  retry: { max: number; within: string };               // never beyond keyRetention
}
```

### 15.4 Revalidation before side effects

Immediately before any external side effect, the executor re-reads and re-checks:
- the grant (still valid, not revoked);
- the risk class (recomputed from current data);
- the approval (still unexpired, payload hash unchanged);
- kill switches (global, per agent, per domain);
- budgets and limits;
- the target's current state (the card is still active; the door is online).

Any change cancels the action and returns it for re-approval. This reuses Phase 1's fencing idea: authority checked at the moment of the write, not when the plan was made.

### 15.5 Kill switches and safe cancellation

Switches exist globally, per agent, per domain and per household member's grants. Each is an owner decision, journaled, and takes effect at four enforcement points:
1. **New work:** the broker refuses new tasks, and the gateway refuses new context reads, for anything the switch covers.
2. **Queued work:** queued tasks and commands move to `cancelled` without running.
3. **Running work:** a running task stops at its next step boundary. Every step boundary checks the switch, so no long chain runs on after it.
4. **The last moment:** the revalidation in §15.4 reads the switches immediately before each external side effect, so an action already past its approval still can't fire.

**Cancellation is safe, not abrupt:**
- **In-flight calls:** an external call already sent can't be recalled. Its command finishes as `done`, `not_done` or `outcome_unknown` and is reconciled (§15.3), never abandoned silently.
- **Multi-step plans:** a plan stopped halfway leaves completed steps recorded. Undoing them is a new proposal: a compensating action needs its own authorization by risk class, never an automatic rollback that could itself be consequential.
- **Device safety:** physical devices keep their own safety at the edge, as the heat units hold their last setpoint with no cloud. Cancelling a cloud task never leaves a device in an unsafe intermediate state.
- **Recording:** a cancellation is a command itself, recorded with who switched what, and the tasks and commands it stopped.

### 15.6 Initial implementation: governed execution in shadow (December 2026)

Phase 2 Release D implements the machinery of §15.1, §15.4 and §15.5 for the Inbox's consolidated rules, without any live execution (`cdk/lambda/execution.js`, `execstore.js`; `RUNBOOK.md` → *Governed execution*).
- **Grants:** owner-journaled grants bound to one rule version and hash, with a ceiling, usage limits and expiry (`authorizationExpiresAt`).
- **Usage:** rule-wide usage reserved atomically with an idempotent plan id.
- **Last-moment checks:** version, expiry, suspension, decay and changed circumstances, as §15.4.
- **Kill switches:** the master switch, execution mode and per-family switches (§15.5).
- **Suspension:** dated at the owner's undo or contradiction.
- **Review:** deterministic sampling for review.

Release E, live execution of bounded low-risk kinds, needs separate owner authorization after at least 14 days of representative shadow evidence and reviewed results. Consequential kinds stay per-action approvals (§21).

## 16. Data lifecycle

### 16.1 Consistent multi-store backup checkpoints

The weekly backup exports each table on its own. As stores multiply (graph, telemetry, events, journal, S3 documents), a restore must be consistent across them:
- **Checkpoint time:** each backup run picks one checkpoint time `T` and exports every DynamoDB table *at `T`* (point-in-time export takes an explicit export time). S3 documents are captured as a versioned manifest of object versions at `T`.
- **Manifest:** a `checkpoint.json` lists every store, its export id, item counts and hashes, plus the journal's last decision id at `T`.
- **Verification:**
  - cross-store checks run as part of the daily verification: every graph edge's endpoints exist, every `CMDDONE` has its decision, every event subject exists;
  - a restore drill restores a whole checkpoint, not a single table.
- **Compatibility:** this extends today's `backup.js` (Phase 1 exports are taken within seconds of each other but not at a shared `T`).

**Recoverable consistency boundaries.** What a restore promises, by boundary:

| Boundary | Guarantee at a checkpoint | Why |
|---|---|---|
| **Atomic** (one item, or one `TransactWriteItems` within a table) | All-or-nothing | DynamoDB transactions and point-in-time export |
| **Checkpoint-consistent** (all DynamoDB tables exported at `T`) | Each table exactly as at `T` | Same export time for every table |
| **Cross-table transactions spanning `T`** (journal finish, outbox) | Possible split at second granularity; repaired on restore | Export times are per table, to the second |
| **S3 documents** | The object versions current at `T`, from the version manifest | Versioned bucket; the manifest records version ids |
| **External systems** (providers, devices) | None; reconciled after restore | Outside LifeDeck |

**The restore procedure ends with a repair pass,** so a restored system is consistent even across the weaker boundaries:
- the journal is the source of truth for decisions;
- the sweeper settles `CMD#` records left running;
- unpublished outbox events are re-published, with consumers deduplicating;
- orphan relationships (an endpoint missing) are flagged, not deleted;
- `outcome_unknown` commands are reconciled with providers before any new action;
- the restore is recorded as a `system` decision listing what was repaired.

**Historical evidence archives (from December 2026).** The mail agent's extraction archive is the first store backed up from outside AWS. It lives in its own KMS-encrypted, versioned bucket that nothing can delete from, as append-only segments with SHA-256 per segment and a versioned manifest, written by an upload-only identity on the Mac (RUNBOOK → *Mail agent extraction archive*). Its place in this design:
- it is **evidence, not knowledge**: no graph entities, observations or Evidence Firewall records are derived from it automatically, it is never indexed for retrieval, and no model or agent principal is granted access (§5.4, §15.2);
- a correction that cites it records the segment key, version and SHA-256, so the citation survives the Mac;
- a checkpoint (§16.1) records the archive manifest's version id at `T`, which makes the archive part of a consistent restore;
- the same pattern (own key, upload-only identity, append-only segments, status file checked daily) serves later on-device sources such as telemetry collectors;
- retention is indefinite until the owner approves otherwise (§16.2).

### 16.2 Location and telemetry retention

High-volume and highly sensitive data gets explicit, owner-set retention rather than "keep everything":

| Data | Default proposal | Notes |
|---|---|---|
| Raw vehicle and phone location | 30 days raw, then trips summarised (start and end area, distance), and raw points deleted | `sensitivity: location`; never sent to models except as summaries |
| Home presence and door events | 1 year | |
| Raw telemetry (minute data) | 90 days, then hourly and daily rollups kept indefinitely | Matches the HeatTable pattern |
| Energy and cost rollups | Indefinite | Needed for year-on-year objectives |

- **Retention is policy per category** (the Phase 1 decision on per-category retention), stored as owner-controlled configuration, journaled when changed and enforced by TTL plus rollup jobs.
- **Erasure [P11]** removes data from live stores immediately. From backups, it removes data through the root-only path, or by letting the backup itself age out where the owner chooses that.

## 17. Attention management

LifeDeck protects the owner's attention, which agents left alone would compete for:
- **One funnel:** every alert, recommendation and approval request becomes an `attention item`, whatever produced it (agent, rule, device, objective check).
- **Deduplication:** items about the same subject and cause merge, for example "card expiring" from three agents. Repeats raise a count rather than another notification.
- **Prioritization:** score = objective priority × urgency (time to impact) × consequence (risk class) × confidence, adjusted by standing instructions ("never at night unless safety"). Safety alerts (freeze, leak, smoke, as today) always break through.
- **Delivery tiers:**
  - interrupt (push now);
  - digest (the Brief);
  - passive (visible in the app only).

  Quiet hours and per-domain caps apply.
- **Escalation:** an unacknowledged high item escalates on a schedule, for example from push to a repeat push to SMS to a household member when it's safety-related and allowed. Escalation never turns into action: it asks louder, it doesn't decide.
- **Learning:** acknowledgements, snoozes and dismissals are owner decisions and may tune prioritization. Automatic suppressions never count as evidence [P5].

The Brief, the Inbox and the existing alert paths (homenet, heat, doors) are today's pieces of this funnel. They become its first delivery channels.

---

## 18. Personal Items registry

Personal items are the physical things the household owns or uses, and LifeDeck keeps them as entities in the Phase 3 temporal graph (§4). There is no separate database for them. An item has a permanent identity, owners, a history and dependencies, and the same graph that holds accounts, instruments and subscriptions holds the item too, so "what depends on this?" is one question across all of them (§19). LifeDeck records identifiers, facts and relationships; it never records device secrets (§18.9).

### 18.1 Scope

One entity type, `item`, with a `category`:

| Category | Examples |
|---|---|
| `computer` | desktops, laptops, the always-on Mac that runs LifeDeck's collectors |
| `mobile` | phones, tablets |
| `wearable` | watches, rings, earbuds, hearing aids |
| `vehicle` | cars, motorcycles, bicycles, boats, trailers |
| `home_equipment` | heat units, water heaters, appliances, generators, solar inverters and batteries, sensors, locks |
| `network` | routers, access points, switches, modems, UPS units, bridges and hubs |
| `tool` | power tools, measuring instruments |
| `machinery` | mowers, snow blowers, tractors, pumps |
| `travel_equipment` | luggage, luggage trackers, travel adapters, travel routers, cameras |
| `security_key` | hardware security keys (by reference only, §18.9) |
| `other` | anything else worth tracking |

The asset types of §8 (`vehicle`, `equipment`, `energy_system`, `sensor`) are categories of `item`, not separate types: a vehicle is an item whose telemetry comes from an observe adapter, and a heat unit is an item with a control adapter. Properties and rooms stay their own types (`property`, `room`) because items are located in them.

### 18.2 Identity

- **Permanent id.** Every item has an `ent_…` id (§4.2) that never changes. A repair, a new owner or a new location is a new version or a new relationship, not a new item. A replacement is a new item linked by `supersedes`. Records from before the graph keep their old ids as `aliases` (the HomeNet device names, the Systems cards, the heat units, an Inventory import).
- **Manufacturer and model:** `manufacturer`, `model`, `modelNumber`, `variant` (colour, capacity), `year`.
- **Protected serial identifiers.** Serial numbers, IMEI and MEID, VINs, hardware addresses (MAC) and similar identifiers are sensitive but are not secrets. They are kept so that:
  - matching uses `identifierHash`, a keyed HMAC with a household key held in Secrets Manager, so a receipt or a network scan can be matched to an item without the identifier being readable in the table;
  - display uses `identifierLast4` only;
  - the full value, when the owner wants it kept (for a warranty claim, insurance or a police report), is envelope-encrypted with KMS as an attribute of sensitivity `identity`. `ContextAPI` never returns it unless a task's grant names that item and purpose (§5.3), and every read is journaled.
- **Identity resolution.** Two records are the same item only on a matching identifier hash, or on a match the owner confirms. Model, purchase date and merchant together are a proposal, never a merge (§18.8).

### 18.3 What an item records

Most of what an item records is held in its relationships and observations, not as attributes, so that each fact keeps its own dates and provenance (§4):

| Area | Where it lives |
|---|---|
| Ownership and household | the entity's `Ownership` (§4.2, §14): owners and shares, sharing scope, who must approve consequential changes; `assignedTo` a person (who uses it), separate from who owns it |
| Purchase | `purchasedFrom` → `merchant`; `paidWith` → `payment_instrument` (the existing instrument registry, §6.4a); `purchase` attributes on that relationship (date, price, tax, currency, order number); `evidencedBy` → the receipt `document` and, where there is one, the card-ledger charge or bill it came from |
| Warranty, insurance and service coverage | `coveredBy` → a `coverage` entity (§18.4) |
| Location | `locatedAt` → `property`, `room` or `vehicle`, dated; or an observation from a tracker when the owner allows it, under the location retention rules (§16.2) |
| Operational status | `status` (below) plus observations: heartbeat, last seen, battery health, firmware, error state |
| Configuration | observations (OS and firmware version, settings that matter for recovery, such as "FileVault on" or "backup on") and `runs` → `software` |
| Maintenance | `maintenance_task` entities (by date, hours or mileage) and `service_record` observations linked to receipts and invoices |
| Documents and media | `documentedBy` → `document` entities (receipts, photographs, manuals, warranty certificates, service reports, police reports), stored as today in the images bucket and served by presigned URL |
| Disposition | `soldTo`, `tradedInFor` (→ the item it helped buy), `givenTo`, `disposedVia` (recycler, return), each dated and with its proceeds or credit; and the owner's attestation that the item was wiped and removed from accounts (`deprovisioned`, an observation) |

`status` is one of `ordered`, `active`, `spare`, `loaned`, `in_repair`, `lost`, `stolen`, `sold`, `traded_in`, `given_away`, `disposed` or `retired`. Each change is a new version with its own valid time, so "what did we own on 1 March?" has an answer. An item that leaves the household is closed (`validTo`), never deleted. Erasure follows §11 and only on the owner's request.

### 18.4 Related entity types

These are added to `EntityType` (§4.2):
- **`coverage`:** a warranty, an extended warranty, an insurance policy or rider, or a service plan:
  - its fields: provider, kind, start and end, deductible, claim limit, claims made, and terms as a `document`;
  - it can be paid by a `subscription` (`paidBy`), so a device-protection plan paid monthly through a purpose-restricted virtual card (§6.4a) is one chain: item → coverage → subscription → payment instrument;
  - one coverage can cover several items, and an item can have several coverages over time.
- **`software`:** an operating system, app or firmware line (vendor, product), with installs as `runs` relationships dated by observation. Paid software links to its `subscription` or purchase.
- **`maintenance_task`:** what is due (by date, interval, hours or mileage), the item, and the last time it was done.
- **`network`:** a network by label and a hash of its name (never its passphrase), its router, and its role (home, travel, guest).
- **`sim`, `cloud_account`, `device_backup`:** as before. A SIM's carrier and the last four of its ICCID; a backup's target, last success, encryption and retention.

### 18.5 Relationships for dependency intelligence

```
item ──dependsOn──► item                 (a bridge on a hub, a camera on a recorder)
item ──poweredBy──► item                 (on a UPS or a generator circuit)
item ──connectsTo──► network ──routedBy──► item (router)
item ──pairedWith──► item                (a watch with a phone, earbuds, a key fob)
item ──signedInto──► online_account | cloud_account
item ──runs──► software ──licensedBy──► subscription
item ──holds──► credential_ref           (a passkey, an authenticator or a security key's registration, by reference)
item ──authenticatesFor──► online_account   (the device is a passkey provider or a trusted device for that account)
item ──recoversVia──► online_account | phone_number   (how the item's own access is recovered)
item ──hasSim──► sim ──provides──► phone_number
item ──holdsInstrument──► payment_instrument   (a wallet device number, already an instrument alias in §6.4a)
item ──backedUpTo──► device_backup ──storedIn──► cloud_account | item
item ──monitoredBy──► service_endpoint | agent   (heartbeat collectors, Find My-style services)
item ──controlledBy──► service_endpoint      (an IoT cloud or bridge: a control path, §8)
item ──serves──► service_endpoint            (a LifeDeck function it runs: the mail agent, the archive backup, the heat bridge, §19.2)
item ──coveredBy──► coverage ──paidBy──► subscription ──chargedTo──► payment_instrument
item ──supersedes──► item                    (the replacement chain)
item ──fallbackFor──► item                   (a spare or standby that covers it, §18.11)
item ──recoveredBy──► document               (its recovery runbook, §19.3)
item ──replacementSource──► merchant         (where a replacement comes from, and lead time)
```

Each edge is a versioned relationship with its own `rel_` id, valid dates, confidence and provenance (§4.2). Removing a dependency closes the edge; the history stays.

### 18.6 Questions it answers

All of these are graph traversals and the common dependency engine (§19.1), asked at a point in time (`asOf`):

| Question | How |
|---|---|
| **What stops working if this Mac mini fails?** | `ChangeScenario { kind: "fail", subject }`: incoming `dependsOn`, `poweredBy`, `routedBy`, `serves`, `monitoredBy` and `storedIn` edges, recursively. The LifeDeck functions it serves (§19.2) come first, then what those functions support (mail ingestion → Inbox; collectors → heat and power alerts), each with its recovery runbook (§19.3) and the backups to restore from. |
| **What needs transferring when I replace my iPhone?** | `kind: "replace"` with the new item: SIMs and eSIMs; passkeys and authenticators held on it (`holds`); accounts that trust it (`authenticatesFor`, `recoversVia`); wallet device numbers to re-provision (`holdsInstrument`); paired wearables; software and its subscriptions; the age of the last backup. All in dependency order, with "set up the new recovery path before retiring the old one" as a blocker. |
| **Which items have warranties expiring?** | `coverage` with `validTo` within a window, through `coveredBy`, with the coverage's claim terms and whether a renewal subscription exists. These become attention items in the digest (§17). |
| **Which devices depend on a particular router or UPS?** | Incoming `routedBy` (through `connectsTo` → `network`) and `poweredBy` edges on that item: the outgoing-edge and incoming-edge indexes (§4.3, GSI1/GSI2). |
| **Which equipment requires maintenance before I return home?** | `maintenance_task`s due by the end of the current `trip` (its return date) for items `locatedAt` the home property, plus items whose observations show a fault. Ordered by consequence (safety equipment first: heat, water heater, sump pump, generator). |
| **What must be recovered if a device is lost or stolen?** | `kind: "lose"`, risk-ordered: wallet instruments to suspend (`holdsInstrument`); accounts signed in or trusting it; passkeys and authenticators to revoke and re-register; phone numbers and SIMs; the last backup to restore from; coverage to claim against, with the serial from the protected attribute (§18.2) and the purchase receipt; and the documents a police or insurance report needs. |

The scenario kinds of §19.1 gain `fail` (an item stops working, with no replacement yet) for the first question.

### 18.7 Sources and discovery

LifeDeck may **propose** items and relationships. Every proposal is `confidence: "proposed"` with its provenance (§4.2), and confirmed facts come only from the owner or a verified source under §18.8. Sources:
- **Purchase receipts and order confirmations** from the Inbox (merchant, model, price, order number, payment instrument), and the card-ledger charge that matches them under the reconciliation rules (§6.4a): never by amount alone.
- **Warranty and coverage notices:** registrations, renewals, plan confirmations and expiry notices.
- **Device notifications:** new sign-ins, devices added to an account, Find My-style messages, firmware and recall notices. These are security-floor messages (the safety guard), so they always reach the owner as well.
- **Network discovery:** router client lists, DHCP and ARP observations from the existing HomeNet collectors, matched by identifier hash. A device seen on the network is only an observation: a guest's phone is not the household's.
- **Existing records:** HomeNet devices, Systems cards, heat units, doors and sensors, vehicles, the instrument registry's wallet aliases, and documents and receipts already filed. Imported once into the graph with aliases (§4.2), as the Phase 3 import.

### 18.8 Authority over item records

- **Uncertain identities are the owner's.** A merge of two records, a new item from a receipt whose model or serial is unclear, or a network device matched only by name waits for the owner's confirmation.
- **Consequential changes are the owner's explicit decisions,** recorded in the journal:
  - ownership, owners' shares and sharing scope;
  - status changes to `lost`, `stolen`, `sold`, `traded_in`, `given_away` and `disposed`;
  - linking an item to a payment instrument or a coverage claim;
  - anything that grants an agent or adapter access to an item (§5, §15).

  Control of an item stays a separate control adapter with its own grants (§8, §15.1).
- **Historical automation establishes nothing.** Earlier automatic Inbox decisions (a receipt auto-filed, a "new device" email auto-dismissed) can be shown as context for a proposal but never establish ownership, identity or authorization [P5]. Like learning evidence, an item fact counts as confirmed only with `authority.level: "explicit"` from a person entitled to decide.
- **Low-risk observations** (last seen, firmware version, battery health) from a verified source are recorded as observations without asking. They describe the item; they don't change who owns it or what it may do.

### 18.9 Never stored

The registry never holds passwords, private keys, passkey secrets, recovery codes, device PINs and unlock codes, activation-lock credentials, Wi-Fi passphrases, or TOTP seeds. It records **where** a credential lives (`credential_ref`: "a passkey for this account is on this phone") and never the credential itself. The detectors and schema rules of §9.2 apply to every item write path, including receipts and photographs; a photograph of a serial or a recovery sheet is flagged for the owner.

### 18.10 Integration with what exists

- **Graph and storage:** items, coverages, tasks and their edges are ordinary entities and relationships in `tripdeck-graph` (§4.3), with the same versioning, concurrency, bitemporal reads, backups and restore drills. There is no separate item table.
- **Journal:** every owner decision about an item (confirm, merge, status change, ownership, disposal) is a journal decision like any other, and the item version carries its `decisionId`.
- **Financial instruments:** purchases and coverage payments point at instruments in the existing registry (§6.4a), whose ids carry into the graph. A card replacement (§19.1) therefore also lists the items whose coverage or subscriptions it pays.
- **Authorization:** discovery and agents propose; the owner decides (§15). Any automation over items (a maintenance reminder, a warranty-renewal suggestion) goes through the same rule, grant and shadow-evaluation path as the Inbox rules (§15.6), and a consequential action (a purchase, a disposal, an unlock) is always a per-action approval.
- **Attention:** expiring coverage, due maintenance, a device gone silent and a stale backup all reach the owner through the attention funnel (§17), deduplicated and prioritized.
- **Operations:** LifeDeck's own machines are items, and the operational map (§19.2) links them to the functions they serve.

### 18.11 Operational criticality

Criticality is about consequences, not purchase price: a $60 bridge that runs the heat in winter matters more than a $2,000 camera. Each item has:
- **Owner-defined criticality:** `critical`, `important`, `routine` or `none`, set by the owner as a journaled decision, with an optional note ("keeps the pipes from freezing").
- **Derived criticality:** computed from the graph. It is the highest consequence among what depends on the item, directly or indirectly (§18.12):
  - safety functions (heat, water, power, alarms);
  - LifeDeck's own operations (§19.2);
  - authentication and recovery paths (an item that is the only passkey or recovery device for an account);
  - financial instruments (a wallet device number);
  - people who rely on it (a tenant's network).

  Derived criticality is `derived`, rebuildable and never overrides the owner's value. Both are shown, and the higher governs alerts.
- **Single points of failure:** an item is one when something critical depends on it and no `fallbackFor` relationship covers it. Typical cases are a lone router, a phone that is the only recovery path, or an always-on machine with no standby. They are listed with what they put at risk.
- **Replacement and fallback arrangements:** `fallbackFor` (a spare router, a second security key, a generator for the UPS), `replacementSource` (where a replacement comes from, and how long it takes), and `spare` status items. A fallback that is itself out of service, or whose coverage has lapsed, doesn't count.
- **Recovery procedures and backups:** `recoveredBy` → the runbook (§19.3) and `backedUpTo` → the backup (§18.5), with the backup's age and the date of the last rehearsal. An item marked critical without a recovery procedure is itself a finding.
- **Seasonal and location-dependent importance:** criticality can carry `when` conditions:
  - a season or date range (heat equipment in winter, a sump pump in spring thaw, a generator in storm season);
  - where the owner is (travel equipment while on a trip; home equipment matters more while the home is empty, §18.6 "before I return home");
  - an occupancy state.

  The effective criticality is evaluated at a point in time, like every graph read.

### 18.12 Dependency queries in both directions

The dependency engine (§19.1) answers, for any item and point in time:
- **What it depends on:** outgoing `dependsOn`, `poweredBy`, `connectsTo`/`routedBy`, `signedInto`, `runs`, `controlledBy` and `backedUpTo` edges (GSI1).
- **What depends on it:** the same edges incoming (GSI2), plus `serves` and `holds`.
- **Direct and indirect consequences of failure:** a breadth-first walk of incoming edges, each step labelled with the relationship that carried it and the consequence class of what it reaches. The result is ordered by consequence, then distance.
- **Available redundancy:** for each affected function, the `fallbackFor` items and their current status. A consequence is mitigated only when a working fallback covers it.
- **Replacement and migration requirements:** the `replace` scenario's ordered checklist (§18.6), including what must be moved to a new item before the old one is retired.
- **Recovery priorities:** what to restore first: safety, then authentication and recovery paths, then LifeDeck's operations, then the rest, each with its runbook and backup.

**Cycles.** Relationships can form loops: a router powered by a UPS whose monitor reports over that router, or two devices that each recover the other's account. Traversal handles them as follows:
- it keeps a visited set of entity ids per query, and reaching an already-visited entity records the cycle instead of walking it again;
- it stops at a depth limit (a configurable default, such as 12), and a query that reaches the limit says so;
- reported cycles are findings in themselves ("these two devices are each other's only recovery path").

Results are the same for the same graph version and `asOf`, so they can be compared over time.

### 18.13 Dashboards

Personal Items is a **top-level LifeDeck category**, a dashboard of its own:
- every item, grouped by category, status and criticality;
- single points of failure, expiring coverage, due maintenance and stale backups.

The same item, with one identity, also appears wherever it matters, as a view on the graph rather than a copy:
- **Systems:** LifeDeck's own machines, network and power, and their heartbeats;
- **Home:** equipment at a property, by room, with seasonal criticality;
- **Finance:** purchases, coverage and its cost, and the instruments that pay for them;
- **Travel:** travel equipment, and what needs attention before departure or return;
- **Health:** wearables and medical devices.

Editing an item from any dashboard edits the one entity; no dashboard keeps its own item records.

### 18.14 Protected identifiers: backup, restore and exposure

- **Matchable after restore.** Identifier hashes (§18.2) are keyed HMACs, so they're only useful while their key survives. The key infrastructure is part of the backup and recovery design (§16.1, §19.3):
  - **Versioned keys:** the household key is versioned, and each hash records its `keyVersion`. Rotation adds a version and re-hashes from the encrypted values where they exist; older versions stay available for matching until nothing uses them. A key is never deleted while a hash refers to it.
  - **Key backup:** the key material is backed up in two places:
    - **Encrypted export:** an export encrypted under a dedicated KMS key, stored with the checkpointed backups in a separate, retained location.
    - **Offline escrow copy:** a break-glass copy held by the owner, alongside the other recovery materials of §19.3.
  - **Encryption keys:** the KMS keys that encrypt full identifier values are retained and deletion-protected; their aliases and policies are recorded in the recovery runbook.
  - **Canary check:** each backup includes a canary: a synthetic identifier and its expected hash under each key version. A restore drill passes only if every canary matches after restoration, proving that receipts, scans and claims will still match the restored items.
  - **Runbook:** recovering the keyed-hash infrastructure (re-importing key versions, re-binding KMS aliases, verifying canaries) is a documented, rehearsed runbook step, recorded like every recovery rehearsal (§19.3).
- **Never exposed in ordinary reads:**
  - graph queries, dashboards, exports for sharing, and agent context return the identifier hash and last four only;
  - `ContextAPI` never includes full identifiers in a bundle;
  - an agent can't request one;
  - full values are decrypted only through a separate owner-authorized path for a named purpose (a warranty claim, an insurance or police report). That path is journaled and shows the value to the owner, not to a model.

  Portable exports for the owner (§9, [P9]) include full values only when the owner explicitly asks, encrypted to the owner.

### 18.15 Phasing

| Phase | Items work |
|---|---|
| 3 · Graph foundation | `item`, `coverage`, `software`, `maintenance_task` and `network` types; protected identifier hashing with versioned, backed-up keys and restore canaries; import of existing records (HomeNet, Systems, heat, doors, vehicles, Inventory) with aliases; the Personal Items dashboard as a top-level category |
| 4 · Registries | purchases linked to merchants, instruments and receipts; coverage and its subscriptions; documents and photographs |
| 6 · Asset intelligence | status, configuration and location observations from observe adapters; network discovery as proposals |
| 7 · Proactive work and attention | warranty, maintenance and backup reminders through the attention funnel |
| 7b · Devices and dependencies | the `fail`, `replace` and `lose` scenarios over items; owner and derived criticality, single points of failure, fallbacks and seasonal importance; queries in both directions with cycle handling; recovery runbooks for LifeDeck's own machines |

### 18.16 Stage 3.3 implementation plan (approved with amendments, 12 Dec 2026)

**Approved by the owner on 12 Dec 2026, with the amendments below, which take precedence over anything else in this section.** Production imports need a separate authorization, Stage 3.2 complete and verified first, and the recovery gate's requirements satisfied. Like Stage 3.1, the work is a dry run, then owner review by group, then an import of confirmed groups only.

**Owner amendments:**
- **Inventory is reused, and stays authoritative.** Every existing Inventory record, photograph, note, field and document link is reused, never re-entered. Personal Items becomes the unified successor to the Inventory interface, not a second inventory: Inventory remains the authoritative record (and its only writer) until a separately approved cut-over, and the graph holds items imported from it with the Inventory ids as aliases.
- **Identity changes are kept apart:**
  - an **identity merge** (two records of one physical item): the owner's decision; the duplicate's id becomes an alias of the surviving item; it is never a replacement;
  - a **rename**: a new version of the same item, the old name kept in its history;
  - a **physical replacement**: a new item linked by `supersedes`, only by the owner's confirmation;
  - an **ownership transfer**: a dated change of ownership (§18.3), the owner's decision.

  Records are never merged because their names match.
- **Physical items apart from logical things.** `item` is for physical things only. Logical systems (a heating zone, the home's power or network as a system), networks, software, agents and cloud service endpoints keep their own types (`network`, `software`, `agent`, `service_endpoint`, and a proposed `system` type for logical systems such as heating zones), connected to items by typed relationships (`serves`, `controlledBy`, `monitoredBy`, `connectsTo`, `runs`, `dependsOn`). Nothing monitored is forced into `item`.
- **Protected identifiers last.** Identifier-key management, rotation, escrow and a restore test (§18.14) are complete before any serial, IMEI, VIN or hardware address is imported. Before then, an exposure assessment reports where full identifiers already sit in Inventory notes, photographs, documents and backups (counts and locations, never the values), for the owner's decision. Full identifiers never appear in ordinary graph queries or agent context.
- **Dependencies, not analysis.** Stage 3.3 records dependency relationships and owner-defined criticality only. Derived criticality, failure propagation, redundancy analysis and single points of failure are Stage 3.4.
- **Dashboard read-only at first.** A top-level Personal Items dashboard with shared entity views on Systems, Home, Finance, Travel and Health, all read-only to begin with; every existing Inventory function and source document is preserved.

**Sources found in LifeDeck today** (counts only; no item has been read into the graph):

| Source | What it holds | Becomes |
|---|---|---|
| Inventory notes (`note`, kinds `thing` and `access`) | the devices and things already catalogued, many of them devices: phones, watch, laptops, earbuds, Mac minis, routers, mesh nodes, switches, modem, recorder and cameras, hub, printer, UPS units; `fields` (model, serial…), photos, links | `item` per thing (category proposed from the note), the note id as a `legacy` alias (and a merged duplicate's old id as a further alias) |
| Rooms, buildings, properties (`note` kinds `room`, `building`, `property`, `place`) | where things are | `property`/`room` entities and dated `locatedAt` |
| HomeNet configuration (`heat.home`: router, UPS, computers, always-on machine, access points) and its heartbeats | LifeDeck's own monitoring of network, power and compute | the same items matched to Inventory, `monitoredBy` the collector, `poweredBy` the UPS, `routedBy` the router, `serves` for LifeDeck's own functions (§19.2) |
| Heat configuration (`heat.zones` 4, `heat.yolink` 5, `heat.doors` 1, outdoor) and telemetry | boilers and zones, sensors, the door (already linked to an Inventory thing) | boilers, sensors and the hub as `home_equipment` items; each zone as a logical `system` the boiler `serves`; sensors `monitoredBy` the hub, `controlledBy` its cloud (`service_endpoint`) |
| Systems cards (`systems.backupWorkstation`, the hosted-site and analytics stacks) | machines and services LifeDeck watches | the workstation as an `item`; cloud stacks as `service_endpoint` (not items) |
| Instrument registry (Stage 3.1 graph) | wallet device numbers, the device-protection virtual card | `holdsInstrument` from a phone or watch; `coverage` paid by that card (proposed, never inferred from the card alone) |
| Subscription and utility accounts (Stage 3.1 graph) | device-protection plans, phone and internet service | `coverage --paidBy--> subscription`; `sim`/`network` proposals for phone and internet service |
| Documents (27) and the Inbox | receipts, warranty and plan notices | purchase and coverage proposals only, from §18.7 sources, never by amount alone |

**Import strategy.** The same machinery as Stage 3.1 (`graphimport.js`, `graphcheck.js`):
1. **Plan:** a read-only dry run (`itemImportDryRun`) builds items, locations, coverage and dependency proposals, every one `proposed` with its source; ids and counts only in its output.
2. **Identity:** one item per physical Inventory thing (Inventory stays authoritative). HomeNet, heat and Systems records attach to it only on a shared identifier hash (§18.2) or the owner's confirmation; a name match is a proposal. Duplicates and conflicts (two things with one serial, one device under two names) are listed for the owner as merge proposals, never merged and never treated as replacements.
3. **Protected identifiers last:** the exposure assessment, then the household identifier key (versioned, rotated, escrowed, backed up, with restore canaries and a restore test; §18.14) before any serial, IMEI or MAC address is hashed or imported. Until then serials stay in the Inventory notes and nothing is copied.
4. **Review groups**, each confirmed against its exact plan hash, as in Stage 3.1: computers and mobile devices; wearables; network and power; home equipment and sensors; vehicles (none recorded yet); locations; coverage and purchases; dependencies (`dependsOn`, `poweredBy`, `routedBy`, `serves`, `monitoredBy`).
5. **Import** only confirmed groups, in the background, idempotent (`hasEdge`, aliases), with `graphImportVerify` and a restore drill before closing.

**Ownership, users and custody:** ownership stays `unknown` unless stated; who uses an item (`assignedTo`) and who keeps it (`custodianOf`) are separate proposals; consequential facts (ownership, disposal, lost or stolen) only by the owner's decision (§18.8).

**Replacement and maintenance:** `supersedes` only for a physical replacement the owner confirms. A merged duplicate is an identity merge, so its old record id is an alias, not a replacement. Maintenance from `diy` notes proposed as `maintenance_task`s, none scheduled automatically.

**Operational criticality:** owner-set values only (§18.11). Derived criticality, failure propagation, redundancy and single points of failure are Stage 3.4.

**Dashboards:** a top-level Personal Items dashboard (by category, status and owner-set criticality; coverage ending; stale heartbeats), and shared views on Systems, Home, Finance, Travel and Health reading the same entity (§18.13), read-only to begin with. Inventory keeps all its functions and source documents.

**Boundaries:** no secrets (§18.9); full identifiers never in ordinary reads or agent context; network discovery adds observations, not items; no automation, reminders or execution over items in Stage 3.3 (those are Phases 6, 7 and 7b).

**Order of work (each step its own DCP; production imports separately authorized):** (1) the identifier exposure assessment; (2) the item dry run and review groups, without protected identifiers; (3) the owner's review; (4) the import of confirmed groups and its verification; (5) the read-only Personal Items dashboard and shared views; (6) owner-set criticality; (7) the identifier key, rotation, escrow and restore test, then protected identifiers. Stage 3.4: derived criticality, failure propagation, redundancy and single points of failure.

### 18.17 Existing identifier exposure: masking plan (approved with requirements, 12 Dec 2026)

**Owner requirements (approval, 12 Dec 2026), which govern the plan below:** masking and authorization are enforced at the API and server boundary, not only in the interface; search, exports, sharing, logs and AI context are protected; original historical evidence is preserved; revealing a protected value needs the owner's explicit authorization and the revealed value is never journaled; authentication secrets stay out of graph imports, ordinary API responses and AI context; operational monitoring configuration is not modified. Because the server-side masking changes what the record API returns, a masked value must never be written back over the original: an edit that leaves a masked field untouched keeps the stored value, and only an explicit change replaces it. That is tested before any masking ships.

The exposure assessment (12 Dec 2026, counts only) found full hardware identifiers in 47 Inventory notes (24 MAC addresses, 21 serial fields, 6 labelled serials, 1 IMEI, 1 VIN), 2 documents (3 VINs), 15 Inbox emails (15 labelled serials, 6 MAC addresses, 1 IMEI), 1 other record, and 1 door's hardware address in LifeDeck's configuration; the same values are in point-in-time recovery and the retained exports, and possibly in 3 photographs (not read).

**Two classes, handled differently:**
- **Hardware identifiers** (serial numbers, IMEI/MEID, VIN, MAC addresses, ICCID): sensitive, not secrets. They identify a device; they don't unlock anything. They are kept, masked in ordinary views, and matched by keyed hash (§18.2).
- **Authentication secrets** (passwords, Wi-Fi passphrases, PINs and door or gate codes, recovery codes, private keys, TOTP seeds): never belong in LifeDeck (§18.9). Where one is found (Inventory access records are the likely place), the owner is told where, so it can move to a password manager; LifeDeck never displays, copies or hashes it, and never deletes it on its own.

**Preserved as they are:** historical emails, documents, photographs, notes and backups are not rewritten and nothing is bulk-deleted. Removal of a value from a record stays the owner's per-record action; removal from backups is the root break-glass step it is today.

**Masking in ordinary views (the plan; not built):**
1. **One detector**, the same as the exposure assessment's (`itemplan.identifiersIn`), shared by the frontend and the backend.
2. **Inventory and Notes views:** the `serial` field and recognised identifiers in `specs` and notes show as `••••1234` (last four). The full value appears only on an explicit "Show" for that one field, by the owner, journaled (`identifier-reveal`: which record and field, never the value); it hides again on leaving the record.
3. **Search, Brief, PDF exports, sharing and AI context** (the ✦ AI assistant, Bedrock prompts, `ContextAPI`): masked values only. A prompt never carries a full identifier (§18.14).
4. **Inbox previews:** masked in the card; the stored email is unchanged.
5. **Editing:** an owner editing a record sees the full value in the edit field, the only place it is shown without a reveal.
6. **Equipment configuration and monitoring are unchanged:** the door's hardware address stays in `cdk/config.json` and the monitoring Lambda's environment, where monitoring needs it; it is never copied into the graph, Items or a prompt.
7. **Tests:** every masked surface checked against synthetic identifiers; no full value in any rendered view, export or prompt fixture.

### 18.18 Shared Personal Items views (approved for read-only implementation, 12 Dec 2026)

The same items, one identity, read-only, as filters over the one plan (`lib/items.js ITEM_VIEWS`), mounted lazily where they matter; each hides itself when it has nothing to show. Systems already has its view.

| Dashboard | Where it mounts | What it shows |
|---|---|---|
| **Home** | the Home tab (heat and home status), under the area cards | home equipment, network and power, and what is part of the building, by property and room; owner-set criticality; the heating zone a boiler serves |
| **Finance** | Cash Flow, beside the account it relates to | items with a purchase or a warranty, and the warranty's end; later (Phase 4) the coverage's subscription and instrument |
| **Travel** | the Brief and a trip's detail | travel equipment, phones and wearables, so "what to take, what to charge" reads from the one item list |
| **Health** | Labs and Medical History | wearables and any medical device |

Each view links to the item in the Items tab; none edits. Every view refers to the item by its one permanent identity (the Inventory id as its alias until the import, then its `ent_` id) and reads the one plan; no view keeps its own copy.

### 18.19 Images and PDFs: the remaining exposure, and a Privacy Gateway (proposed, 12 Dec 2026; for owner review)

**What isn't masked (recorded 12 Dec 2026).** §18.17 masks text only. Three routes send attachments to a model as they are: *fill from images* (booking screenshots, confirmations), *bill extraction* (statements as images or PDFs) and *travel help* (a cruise daily-planner photo). An image or PDF can show a serial or IMEI label, a VIN, a barcode or QR code that encodes an identifier, an account number, an address, faces, and photo metadata (EXIF, including GPS location). None of that is masked, and LifeDeck never describes these attachments as masked.

**Interim rule (in force once deployed; see the version history):** no image or PDF goes to a model without your explicit authorization for that request. `llm.converse`, the one path every model call takes, refuses any image or document block unless the request carries `unredactedAttachments: true`; the three routes answer 428, and the app asks each time ("these would go to the AI model unredacted (they aren't masked): send them?") and never remembers the answer.

**Proposal: a Privacy Gateway in Core.** Privacy enforcement belongs to Core, the same for every module implementation and every model provider. The gateway sits where masking already sits, before Bedrock Converse (`llm.converse`), so no caller can go around it:
1. **Text:** masking.js as today (identifiers to the last four, secrets entirely; `unmask` for answers that become your records).
2. **Images:** strip metadata (EXIF and GPS) always; detect text (OCR) and barcodes; mask what the detector finds by drawing over it (true pixel removal, re-encoded, never a layer on top); faces optional.
3. **PDFs:** read the text layer and mask it; rasterize each page and redact as an image; send the redacted pages, never the original file (a PDF's hidden text, metadata and attachments go with it otherwise).
4. **A manifest per request:** what kinds were redacted and how many, never the values, kept with the model run.
5. **Policy:** redact by default; your per-request authorization stays the override; data-entry routes get their own values back the way `unmask` does for text (from what OCR found, never from the image after it is sent).
6. **Tests and evaluation:** a synthetic corpus (labels, statements, barcodes, screenshots) with measured recall per kind before the gateway is relied on; a miss is reported, never assumed away.

**Open-source components evaluated (no dependency added yet):**
| Need | Candidates | Assessment |
|---|---|---|
| OCR | Tesseract (Apache-2.0; `tesseract.js` runs in Node as WebAssembly), PaddleOCR, docTR, EasyOCR (Apache-2.0; Python with large ML runtimes) | `tesseract.js` fits the existing Node Lambda without a new service; accuracy on small printed labels is the risk, to be measured. The Python engines are more accurate but need a container image or a large layer |
| Sensitive-data detection | LifeDeck's own detector (masking.js), Microsoft Presidio (MIT; analyzer, anonymizer and an image redactor, Python with spaCy), detect-secrets (Apache-2.0), gitleaks/TruffleHog rule sets | Keep masking.js as the single detector and borrow Presidio's and detect-secrets' patterns into it; Presidio itself is a reference, not a dependency |
| Barcodes and QR | ZXing (Apache-2.0; `@zxing/library` for JavaScript, zxing-cpp as WebAssembly), ZBar (LGPL) | ZXing in JavaScript: decode, then mask the region if the payload holds an identifier |
| Image redaction and metadata | sharp (Apache-2.0, libvips): composite filled rectangles, strip metadata | Fits Node; strips EXIF/GPS by default on re-encode |
| PDF | pdf.js (`pdfjs-dist`, Apache-2.0) for the text layer and page rendering; pdf-lib (MIT); qpdf (Apache-2.0) | Rasterize-and-redact with pdf.js + sharp; avoid AGPL tools (MuPDF/PyMuPDF, Ghostscript) |

**Smallest first step (when authorized):** metadata stripping for every image (sharp), and the PDF text layer masked and sent as text where that is enough (bills), both inside the gateway; then OCR and barcode redaction behind the measured evaluation. No new AWS service: everything runs in the existing Lambda (or a Lambda layer).

### 18.20 Record integrity: versions, deletion markers and restoration (accepted and deployed, b4d11a8, 13 Dec 2026)

**Why.** Every client wrote whole records with no version check: a stale tab, an offline queue or an automatic save could overwrite newer edits (including bills the mail pipeline had filed) or recreate records that had been deleted (found after records removed on one device came back from another). The mail pipeline's own read-modify-writes of account histories could lose a concurrent change in the same way.

**Rules (records.js, the only writer of main-table records):**
1. **A unique revision per successful mutation**, from every writer: an opaque random `rev` (updatedAt alone isn't unique within a millisecond). Legacy records are identified by `updatedAt` until their first versioned write.
2. **Conditional updates:** a write names the revision it was based on; otherwise 409 (changed) or 410 (deleted, erased). Unversioned writes are refused (428).
3. **Explicit, idempotent creation:** a create names an idempotency key; the same create again returns the same record; any other create of an existing or deleted id is refused.
4. **Deletion markers**, written in the delete's transaction, permanent, holding no content; nothing but restoration brings a marked record back.
5. **Restoration is the owner's journaled decision** (a backup-file restore, or an Inbox undo, each restore journaled in its own transaction), never a save; an undo interrupted after restoring is detected as partial and finished by undoing again, never restoring twice. Ordinary app backup files hold protected values masked, so those records are refused rather than restored lossy; lossless recovery stays the table exports and point-in-time recovery. **Erasure overrides every restoration path**, recovery from backups included.
6. **Server read-modify-writes recompute on conflict** from the current record; filings are idempotent per source (`sourceItemId`), so retries never duplicate a bill, charge, payment or ledger entry. Owner-reviewed financial decisions are refused (not recomputed) when the account changed.
7. **The app** saves only changed records, one at a time per record, from the version read; automatic saves wait for fresh data; refused edits are kept encrypted on the device (never in diagnostics or logs) and surfaced for re-entry.
8. **Recovery keeps deletions:** markers are exported with the table and re-applied to any restored copy (`tools/records/reconcile_markers.js`).
9. **Modules:** `lifedeck.module/1.1` (§19a.7, amended): versions on every query result, live writes only through Core's versioned writer; 1.0 implementations remain read-only and can't be cut-over candidates.

Not changed: the data model, imports, recovery keys, module authority (Inventory V1 authoritative, V2 in shadow), Stage 3.2, Release E.

**Foundational Core capabilities (accepted by the owner, 13 Dec 2026).** `lifedeck.module/1.1` and the versioned record writer (`records.js`; Core's `c.writer` for modules) are part of LifeDeck Core. Every future functional module and every agent makes authoritative changes only through the Core writer: a version read or an idempotency key on each write, deletions marked, restoration and erasure only by the owner's journaled decision. No module, agent, tool or person writes records directly in the table. Preserved as standing procedure (RUNBOOK → Record integrity): the deployment maintenance pause for record-writing code, the deletion-marker audit after any period older code may have written, and the rollback restrictions (frontend rollback safe; server code older than `records.js` never runs with writes on).

**Accepted limitations:** deletions before the oldest export (11 Dec 2026) can't be detected from exports; a restore from an ordinary app backup file refuses records holding masked values (the lossless paths are the table exports and point-in-time recovery); erasure is enforced everywhere but has no interface; records can no longer be edited by hand in the table.

### 18.21 Your network and power topology (Personal Items connections; deployed 13 Dec 2026)

Connections are the owner's statements of how items are physically connected, recorded before any import (Inventory stays the record; nothing is written to the graph, and they are separate from the Personal Items import):
- **Physical connectivity, not operational dependency.** One edge per connection, oriented by the side the owner describes as upstream (the provider): `{ id, type: network | power, via, from, to, redundant? }`, `from`/`to` permanent item references (`thing:<Inventory id>`; a merged record's old id resolves to the one kept). `via`: network `ethernet`, `wifi`, `poe`, `fiber`, `coax`, `usb`, `other`; power `ups` (a battery-backed UPS outlet), `outlet` (wall or surge-only), `poe`, `usb`, `other`. PoE is two edges, network and power, both `via: poe`. What actually stops when something fails is derived in Stage 3.4.
- **Stored once.** The id is a hash of type, from and to, so the same connection can't be recorded twice; the reverse view ("gets network from") is derived, never stored.
- **Loops:** a link back the other way or one closing a loop is refused as probably accidental. For network the owner can confirm it as a **redundant physical link** (a ring, a second uplink): stored with `redundant: true` and left out of the upstream orientation. A power loop is always refused. Two providers of one item are just two connections: **working redundancy is never inferred** from them.
- **Provenance:** each change is one owner decision (`item-links`) journaled in the same transaction as the edges (`ITEMLINK#items#<id>`, active or removed, with history).
- **Identity through V1 → V2:** each end is a permanent reference that Personal Items V2 carries on its entities (`attributes.ref`), so `itemlinks.onEntities` places every connection on the graph's entities with the same edge id; an end not yet there is listed, never guessed.
- **Reserved for Stage 3.4:** failure propagation and cascading consequences, UPS runtime (battery-backed `ups` vs surge-only `outlet` are kept apart for it), alternative power sources, and redundancy validation. `itemlinks.reach` is only a walk along the stated orientation, not an outage verdict.

## 19. Personal dependency intelligence and operational resilience

### 19.1 Common dependency analysis

One engine answers "what depends on this, and what must change?" for every change in circumstances, instead of a separate feature per case:

```ts
interface ChangeScenario {
  kind: "replace" | "close" | "migrate" | "sell" | "lose" | "transfer" | "fail";   // fail: stops working, no replacement yet (§18.6)
  subject: Id;                         // the card, email address, device, bank account, property, vehicle…
  replacement?: Id;                    // the new card, address or device, if there is one
  effectiveAt?: Instant;
}
interface ImpactPlan {
  scenario: ChangeScenario;
  asOf: AsOf;
  affected: { entity: Id; via: Id[]; action: string; risk: "observation" | "low" | "consequential"; owner: Id }[];
  order: Id[][];                       // dependency order; each inner list can be done in parallel
  blockers: string[];                  // e.g. "recovery email depends on the phone being retired"
}
```

- **Method:** `dependents()` runs over typed relationships with per-type rules ("a `chargedTo` dependent needs a payment-method update"; "a `recoveredBy` dependent needs a new recovery method *before* the old one goes").
- **Scenarios:**
  - card replacement;
  - email migration;
  - device replacement (§18);
  - bank closure;
  - property sale (utilities, insurance, tenants, devices on its network, mail);
  - vehicle sale (insurance, registration, tolls, charging accounts, the connected-car account, its stored payment method);
  - a move, a change of name, or a death in the household (with the estate work deferred, §21).
- **Execution:** each plan becomes a task list. Every step carries its risk class (§15.1) and goes through the normal authorization path; the engine itself never acts.

### 19.2 Operational dependency map of LifeDeck itself

The same graph describes LifeDeck's own operation, so the owner can see what LifeDeck relies on:
- **Platform:** the AWS account, region, services (DynamoDB, S3, Lambda, API Gateway, Cognito, Bedrock, IoT, EventBridge), domains and certificates.
- **Code and configuration:** the private repository, the public copy, `cdk/config.json`, the deploy machine and its credentials.
- **Models:** each `llm.js` task's current and fallback model.
- **Agents:** each registered agent, its operator and its grants.
- **Integrations:** email ingestion, device bridges (the always-on Mac, ESP32s, IoT rules), vehicle and bank adapters.
- **People:** who holds the root and break-glass access, who receives alerts.

These are entities of type `service_endpoint`, `agent`, `item` and so on, with `dependsOn` and `serves` relationships (§18.5). The same dependency engine answers "if this fails, what stops working?".

### 19.3 Recovery planning

| Failure | Detection | Degraded behaviour | Recovery |
|---|---|---|---|
| **Model unavailable or worse** | `llm.js` errors; replay-test regression | Fall back to the task's fallback model; or queue AI-dependent work, while deterministic features (timeline, journal, alerts) keep working | Owner switches the model in Systems → AI models; replay tests confirm [P2, P12] |
| **Agent misbehaving or gone** | Scorecard drop, policy refusals, missed heartbeats | Kill switch (§15.5); its tasks reassigned or cancelled | Re-register or replace; grants are LifeDeck's, so nothing is lost with the agent |
| **Device failure** (always-on Mac, a bridge) | Heartbeat silence (homenet `checkSilent`) | Devices hold their own safety; cloud alerts on silence | Restore from the device's backup; the registry (§18) lists what to reconnect |
| **Integration failure** (email ingestion, a provider API) | Ingest gaps, adapter errors, DLQ growth | Inbox waits; nothing is guessed | Re-drive from the DLQ or the source; reconcile `outcome_unknown` commands |
| **Infrastructure failure** (a service outage, a bad deploy, data loss) | Alarms, error rates, backup checks | Read-only from the app cache; no new actions | Roll back the deploy; restore from point-in-time recovery or a checkpoint (§16.1) with its repair pass |
| **Credential or account compromise** | Unusual access, root use, alarms | Global kill switch; rotate keys | Runbook-driven recovery; the operational map shows what each credential reaches |

Recovery plans are documents in the graph, rehearsed on a schedule like the backup restore drill. Each rehearsal is recorded, so resilience is evidence, not assumption.

## 19a. LifeDeck Core and versioned modules (approved as the direction, 12 Dec 2026)

**Owner approval (12 Dec 2026):** the direction below is approved, and Personal Items is authorized as the first pilot of the internal Module API: a minimum `lifedeck.module/1.0` contract, existing Inventory wrapped as the native V1 (authoritative until a separate cut-over), graph-backed Personal Items prepared as V2, contract versions apart from implementation versions, contract tests and read-only shadow comparisons, shadow writes that can have no live side effect, and lossless rollback and semantic equivalence required before authority switches. No wholesale refactor of the other eight modules; no new AWS infrastructure, external applications or network endpoints.

**Direction (owner, 12 Dec 2026).** A versioned Module API boundary between LifeDeck Core and its functional modules, so a module can be replaced over time without redesigning Core. Core keeps the personal knowledge graph and permanent identities, the decision journal and provenance, governance and authorization, personal and cross-domain intelligence, security, encryption and recovery, dependency intelligence and model-independent AI orchestration. Today's Finance, Inventory, Travel, Home, Health, Systems, Property and Entertainment code becomes the native V1 implementation of each module. This section is a read-only assessment and a proposal; nothing is rewritten, no dependency is installed and no production behaviour changes without separate authorization. The Phase 3 gates and the Release D and E restrictions are unchanged.

### 19a.1 What exists (assessment of the code, 12 Dec 2026)

**Backend** (`cdk/lambda`, about 22,300 lines without tests):
- **Already Core-shaped, small and mostly pure:** `journal.js` (decision journal), `evidence.js`, `rules.js`/`rulestore.js`/`families.js` (rules and suggestions), `execution.js`/`execstore.js` (governed execution, shadow), `guard.js` (safety floors), `graph.js`/`graphimport.js`/`graphcheck.js`/`subjects.js` (graph and identity), `keyring.js`/`erasure.js`/`recoverykeys.js`/`identifiers.js` (encryption, erasure, recovery, protected identifiers), `llm.js`/`models.js` (model-independent AI), `backup.js`/`retention.js`, `ids.js`.
- **Domain code already in its own files:** Finance (`payments.js`, `instruments.js`, `reconcile.js`), Home and Systems (`heat.js`, `homenet.js`, `doors.js`, `yolink.js`, `boiler.js`, `ridealong.js`, `analyze.js`), Travel calendar (`ical.js`), Personal Items (`itemplan.js`).
- **Two large mixed files:** `pending.js` (5,736 lines) holds the Inbox's intake and per-domain mapping (flights, stays, bills, payments, loyalty, documents) next to the journal wiring, rules, execution, graph, recovery and Personal Items. `index.js` (2,756 lines) routes every domain's records through generic `/events` and `/data` plus domain routes (`/settings` 25, `/ai` 11, `/watches` 5, `/home` 3, `/visas`, `/travelers`, `/card-ledger`, `/calendar`).

**Data:** one main table (`tripdeck`) holds every domain's records as `EVENT#` items of a `type` under the owner's partition; the Inbox table, the journal, the graph and the key table are Core's.

**Frontend** (`app/src`, about 17,200 lines): `App.jsx` (2,044 lines) loads all records at once (`loadData`) and keeps every domain's state; each tab filters by `type`; `EditDrawer.jsx` edits every type; `api.js` has 99 client functions over one `apiFetch`. Tabs and `lib/` are already split by domain (cash flow, travel, cruise, notes, heat, shows, labs).

**Direct dependencies that cross the proposed boundary** (Core reaching into a domain; the reverse, a module using `journal`, `ids` or `guard`, is the healthy direction):
| From (Core) | Into (module) | What |
|---|---|---|
| `families.js`, `rulestore.js` | Finance (`instruments.js`, `reconcile.js`) | which card or account a rule's subject is, and whether a subscription line verifies |
| `execution.js` (`familiesOf`) | Finance, Loyalty | reads utility-account, card-payment and loyalty record shapes to name families and subjects |
| `graphimport.js`, `itemplan.js` | Finance, Loyalty, Travel, Inventory, Home | read each domain's record shapes to plan the graph (an importer by design; belongs behind each module's export) |
| `subjects.js` | Finance, Loyalty | maps P1/R1/P3/R4 subjects to import keys |
| `pending.js` (Inbox) | every domain | the per-domain mapping of an email to a record (`planApproval`) |
| `models.js` | `pending.js` | AI model replay depends on the Inbox monolith |
| `homenet.js` and `heat.js` | each other | a circular dependency inside Home |

### 19a.2 Proposed boundaries

| Module (V1 native) | Owns (authoritative writer) | Today |
|---|---|---|
| **Finance** | bill and utility accounts, bills and payments, the instrument registry, the card ledger, subscriptions and their reconciliation, cash flow | `payments.js`, `instruments.js`, `reconcile.js`, `utility_account` records, Cash Flow tab |
| **Loyalty** | memberships, balances and statements | `loyalty_account` records, Loyalty tab |
| **Travel** | trips, flights, stays, cruises, rentals, trains, ferries, buses, port calls, travellers, visas, travel rules, the calendar feed | travel `EVENT#` types, `ical.js`, travel `lib/` |
| **Inventory → Personal Items** | things, rooms, buildings, properties (Inventory notes); later graph-backed items | Notes kinds thing/access/room/building, `itemplan.js`, Items tab |
| **Home** | zones, sensors, doors, boilers, home telemetry, energy | `heat.js`, `doors.js`, `yolink.js`, `boiler.js`, `homenet.js`, heat table |
| **Systems** | machines and services LifeDeck watches (not its own backups, which are Core recovery) | `/settings/aws/*` routes, Systems cards, `analyze.js` |
| **Health** | appointments of medical kinds, labs, medical history documents | `call` records of health categories, Labs and Medical History tabs |
| **Property** | properties, tenancy, rent | landlord view, rent accounts |
| **Entertainment** | movies, shows, watch list, wish list | `movie` and `wishlist` records, `shows.js` |

**Core** keeps the Inbox as a cross-domain intake service (receiving, the safety guard, decisions and their journal, rules, execution), the graph, journal, evidence, governance, security and recovery, AI orchestration, notes and documents as shared capabilities, and the attention funnel.

### 19a.3 The Module API (in-process first)

A module is a JavaScript object implementing one contract version, registered with Core; no network endpoint and no new AWS service. Adapters let a later implementation (an open-source library in process, an independent engine, an external application, or rewritten native code) sit behind the same contract.

```text
manifest()                 -> { id, implementation: "finance-native@1.4.0", contract: "lifedeck.module/1.0",
                                capabilities: [...], entityTypes: [...], events: { emits, consumes }, owns: [record types] }
query(ctx, name, params)   -> result                    // reads, authorized by ctx
command(ctx, name, params) -> { result, journal }       // writes, only through Core's journal and authority
refs(localId) / local(entRef)                           // permanent entity references (ent_… ⇄ module ids, by Core aliases)
emit(event) / on(event, fn)                             // typed domain events in Core's envelope (§12)
intake(item)               -> proposals                 // optional: what an Inbox item becomes in this domain
export(ctx, opts)          -> portable bundle            // records, documents, refs; and import for migration
health()                   -> { status, checks, version, lastActivity }
```

- **Authorization:** `ctx` carries Core's principal, grant and purpose. A module never authorizes itself. Core checks the capability scope, the safety floors, the Evidence Firewall and the grants before a command reaches it, and a command's journal entry is Core's, written in the same transaction as the module's change.
- **Identity:** a module keeps its own ids, and Core's graph holds the permanent `ent_…` id with the module's id as an alias. Cross-domain references always use `ent_…`.
- **Security and recovery:** modules never touch KMS, data keys or identifier keys directly; they use Core's vault and identifier services. Their records are in Core's checkpoints, restore drills and erasure.
- **Versioning:** the contract (`lifedeck.module/MAJOR.MINOR`) and each implementation version independently. Core supports a contract's previous minor versions, and a major contract change ships with an adapter for the old major.

**Smallest practical contracts (first):** `manifest`, `health` and `export` for every module; `query` for the reads other domains already make (Finance: "which instrument is this card", "is this subscription line verified"; Inventory: "things and places"); `intake` for one domain at a time; `command` only where a module already writes.

### 19a.4 Replacing a module (V1 → V2 → …)

The same protocol the Stage 3.2 rule subjects follow (dual read, a gate, rollback to the registry; RUNBOOK.md → Rule subjects by permanent identity):
1. **Contract tests:** one shared suite per contract version; every implementation passes it.
2. **Semantic equivalence:** golden fixtures and a read replay. V2 answers the same queries as V1 over real data, and differences are reported by kind, never silently accepted.
3. **Shadow comparison for writes:** V1 stays the writer; V2 computes the same commands in shadow and the differences are recorded (counts and kinds).
4. **Cut-over:** your separate decision, journaled. Exactly one authoritative writer per domain at every moment, switched atomically.
5. **Lossless rollback:** V1's records are kept and stay readable; rollback is a switch back, with a replay of anything V2 wrote, proven in a test before cut-over.
6. **Invariants:** the journal, provenance, authorization, encryption, erasure and recovery guarantees are re-run as tests against the new implementation.

### 19a.5 Personal Items as the first module

Personal Items fits best: it's new, small and already shaped this way. `itemplan.js` is pure, Inventory is its V1 (Notes of kind thing and access), Core already provides its graph, journal, identifier keys and review, and its cut-over from Inventory (§18.16) is exactly a module replacement:
- **V1:** `inventory-native`, read-only over Notes, with `query` (things, places), `export` and `health`, and Inventory as the writer.
- **V2:** `items-graph`, the graph-backed registry; reads in shadow against V1 until equivalent; owner cut-over moves the writer.
- The first deliverables would be the contract-test harness and this one module, with no change to Inventory.

### 19a.6 Order of work (each separately authorized; no production behaviour change until a cut-over)

1. The contract (`lifedeck.module/1.0`), a module registry and the contract-test harness, in process.
2. Personal Items as V1 `inventory-native` (read-only) and its contract tests.
3. Manifests, `health` and `export` for every existing module, as wrappers over today's code.
4. Break Core's reach into Finance: subject resolution and subscription verification as Finance `query` capabilities (subjects.js already isolates the first).
5. Inbox `intake` per domain, moved out of `pending.js` one domain at a time, each proven by the existing Inbox replay (§19a.4 step 2).
6. Frontend: per-module data loaders and views behind the same contract; the main table stays.

Non-goals: no new AWS services or network endpoints, no data migration, no rewrite of a working module, and no external dependency without separate authorization.

### 19a.7 The Personal Items pilot: the reference implementation (accepted, 12 Dec 2026)

`lifedeck.module/1.0` is accepted as the initial pilot contract, as built in `cdk/lambda/modules/` (RUNBOOK.md → Module API pilot): `inventory-native@1.0.0` (V1) stays authoritative and `items-graph@0.1.0` (V2) stays in shadow. It is the reference for the future Finance, Loyalty, Travel, Home, Health, Systems, Property and Entertainment adapters, which are not refactored now. Each will follow the same pattern:
1. a manifest (domain, implementation `<name>@<semver>`, contract, capabilities, `owns`, `authoritative`) and the shared contract suite (`test_modules.js` runs one suite over every implementation);
2. V1 wraps today's code read-only; its existing writers stay the domain's one writer;
3. reads first (`query`, `export`, `health`), commands only where a module already writes, each through Core's context (live: Core's writer and journal; shadow: every write refused);
4. a shadow comparison by permanent reference, then `cutoverGate` (contract tests, equivalence, proven rollback), then the owner's separate decision.

**Amended (1.0.16, §18.20):** the pilot contract moves to `lifedeck.module/1.1` (`inventory-native@1.1.0`, `items-graph@0.2.0`): every query result carries its record's version, and a live write goes only through Core's versioned writer (an expected version, or a create's idempotency key). 1.0 implementations stay compatible for reads and can never write live. Authority is unchanged.

**Stable identity across implementations.** A module's records are referred to by one permanent reference that never changes with the implementation: for Personal Items, `thing:<Inventory id>` (V1's `refs()`), which V2 carries on each graph entity (`attributes.ref`). After an import, the graph's `ent_…` id is the permanent identity and the Inventory id stays as its alias (`legacy`), so V1's references keep resolving and comparisons, shared views and rules match either form to the same entity. Merged records (an identity merge, §18.16) add their old id as a further alias; they never become a second identity.

## 20. Phased roadmap

| Phase | Scope | Exit criteria |
|---|---|---|
| **1 (current)** | Journal, lock, sweeper, backfill, long-term backups | Live decisions journaled with correct actors; backup and restore gate passed |
| **2** | Learning from trusted decisions; rule versions; suggestions | Rules read only trusted evidence; replay shows no regressions |
| **3 · Graph foundation** | Id generator; storage-neutral `GraphStore` on DynamoDB (bitemporal); household and ownership fields; Personal Items (`item`, `coverage`, protected identifiers and their key backup, §18.15); import existing records; event envelope and catalog; checkpointed multi-store backups | Every record has a stable id and owner; bitemporal queries pass; the graph rebuilds from sources; checkpoint restore drill passes |
| **4 · Objectives and registries** | Objectives, standing instructions, financial instruments, merchants, recurring payments, identity entities, subscriptions; secret scrubbers; authenticity fields | Dependency queries answer the migration questions; scrubber tests pass; instructions survive a model swap |
| **5 · Agent gateway (read and propose)** | Registry, grants, Context API, task broker, budgets, subscriptions; ingest agent migrated; optional MCP server | Agents can only propose; firewall, no-self-grant, budget and delegation tests pass |
| **6 · Asset intelligence (observe)** | Telemetry table with retention policies, adapter framework, HomeNet migrated, vehicle and energy observe adapters via official APIs | Read-only credentials only; location retention enforced; costs reconcile |
| **7 · Proactive work and attention** | Event-driven proactive tasks, conflict resolution, agent scorecards, the attention funnel (dedup, priority, escalation) | Every proactive task cites its objective and trigger; notifications deduplicated |
| **7b · Devices and dependencies** | Personal Items scenarios, criticality and single points of failure (§18.15); the common dependency engine and its scenarios; LifeDeck's own operational map; recovery runbooks and rehearsals | Card, email, device and bank scenarios produce correct ordered plans; one recovery rehearsal per failure class recorded |
| **8 · Governed execution** | Risk classifier, standing authorizations for low-risk bounded actions, per-action approvals for consequential ones, provider profiles, idempotency, reconciliation and revalidation; selected control adapters | Uncertain-result and revalidation tests pass; no unattended consequential actions |
| **Deferred** | Digital estate implementation | Legal and human-governance design agreed first (§21) |

Each phase keeps the Phase 1 guarantees: write-ahead commands, single execution, a durable journal, verified backups, and owner control.

## 21. Decisions (resolved by the owner)

| Question | Decision |
|---|---|
| Graph storage | DynamoDB initially, behind a storage-neutral `GraphStore` interface |
| Bank and card data | Financial statements and email first; optional read-only aggregators later |
| Credential managers | References to multiple credential managers; no credential secrets stored, ever |
| Digital estate | Implementation deferred pending legal and human-governance design; §7.3 stays a design sketch |
| Vehicle data | Official vehicle APIs preferred, behind replaceable adapters |
| Standing approvals | Risk-based standing authorization for bounded low-risk actions; explicit per-action approval for consequential financial and physical actions (§15.1) |

## 22. Principles review

The principles were reviewed against this architecture for the four areas the owner named:

| Area | Current coverage | Gap |
|---|---|---|
| Agent independence | [P2] makes no LLM essential; [P4], [P5] limit AI authority | Nothing says no *agent* (or agent operator) may become essential or hold the owner's state |
| Dependency awareness | [P13] gives entities stable identities and versioned relationships | Nothing requires LifeDeck to know and show what depends on what, including itself |
| Operational resilience | [P9] portability, [P10] rebuildability | Nothing requires degraded operation, rehearsed recovery, or failure isolation |
| Protection of attention | None | Nothing limits how LifeDeck and its agents compete for the owner's attention |

**Additions to `LIFEDECK_PRINCIPLES.md`, accepted by the owner on 2026-12-11 and added as principles 14–17:**

**14. Replaceable agents**

No agent or agent operator shall be essential to LifeDeck's operation, or hold personal intelligence, instructions or authority that would be lost by replacing it. Agents work within LifeDeck's framework and are removable at any time.

**15. Dependency awareness**

LifeDeck should know what depends on what (across accounts, instruments, identities, devices, assets and its own infrastructure) so that every change in circumstances, and every failure, can be assessed before it causes harm.

**16. Operational resilience**

Failures of models, agents, devices, integrations or infrastructure should degrade LifeDeck gracefully rather than cause unsafe actions or data loss, and recovery should be planned, rehearsed and recorded.

**17. Protection of attention**

The owner's attention is a limited resource. LifeDeck should consolidate, deduplicate and prioritize what it asks of the owner, escalate only in proportion to consequence, and never let automated or agent activity compete for attention unchecked.

## 23. Version history

| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-12-11 | First planning draft: agents, financial instruments, identity, assets, graph, security |
| 0.2 | 2026-12-11 | Review amendments: objectives, standing instructions, event bus, proactive tasks, agent operations, household, risk-based authorization, authenticity vs authority vs evidence, external action guarantees, revalidation, bitemporal queries, checkpointed backups, retention, attention; open decisions resolved |
| 1.0 | 2026-12-11 | Final planning amendments, accepted as the baseline: schemas reconciled with authenticity, authority and trust; household ownership fields; stable relationship ids and version concurrency; Context API bound to principal, task and grant; bitemporal bundle semantics; authorization sections aligned with §15.1; kill switches and safe cancellation; transactional events, dead letters and replay protection; provider idempotency limits; backup consistency boundaries; device registry (§18); dependency intelligence and operational resilience (§19); principles review (§22) |
| 1.0.1 | 2026-12-11 | Principles 14–17 accepted and added to `LIFEDECK_PRINCIPLES.md` (§22) |
| 1.0.2 | 2026-12-11 | §6.4a: the instrument registry recorded as the initial implementation of financial instruments, with its mapping to graph entities and relationships |
| 1.0.3 | 2026-12-11 | §16.1: the mail agent's extraction archive as the first historical evidence archive (encrypted, versioned, never deleted, never learning evidence) |
| 1.0.4 | 2026-12-11 | §6.4a: purpose-restricted virtual cards, merchant and subscription relationships, grouped reconciliation, dependency analysis when an instrument ends |
| 1.0.5 | 2026-12-12 | §15.6: governed execution implemented in shadow (Release D); no live execution |
| 1.0.6 | 2026-12-12 | §18 generalized from a device registry to the Personal Items registry: one `item` type for computers, mobiles, wearables, vehicles, home and network equipment, tools, machinery and travel equipment. Adds protected identifiers, purchase, coverage, maintenance, disposition, discovery and authority rules, and the dependency questions it answers. New entity types `item`, `coverage`, `software`, `maintenance_task`, `network`, `sim`, `cloud_account`, `device_backup` (§4.2); §8 asset types become item categories; scenario kind `fail` (§19.1). On approval: operational criticality, single points of failure and seasonal importance (§18.11); dependency queries in both directions with cycle handling (§18.12); Personal Items as a top-level dashboard with shared item identity (§18.13); identifier hashes matchable after restore, with key backup and canaries, and full identifiers kept out of ordinary reads and agent context (§18.14) |
| 1.0.7 | 2026-12-12 | §4.3: Stage 3.0 as built and the owner's Phase 3 amendments: version indexes for historical traversal, content kept apart for erasure, source dates, closing semantics, erasure ledger and replay, coherent checkpoints, provenance and ownership distinctions |
| 1.0.8 | 2026-12-12 | §4.3, §16: crypto-shredding as built (Stage 3.0b, owner-approved): one KMS key wrapping per-record data keys, keys never in long-term exports, a 35-day key escrow, blind-index aliases with rotating lookup keys, an immutable hash-chained erasure ledger, access denial distinct from permanent erasure, offline recovery key in two places |
| 1.0.9 | 2026-12-12 | §6.4b: bill accounts kept apart from merchants (owner decision: no merchants from account names in Stage 3.1); the merchant discovery process from verified card transactions, receipts and commercial relationships, prepared for a later owner review. §4.3/§16: offline recovery keys, one per device, each wrapping every data key, with a registry, re-wrap inside AWS, possession and recovery checks |
| 1.0.10 | 2026-12-12 | §18.16: the Stage 3.3 Personal Items implementation plan: sources found (Inventory, locations, HomeNet, heat, Systems, instruments, subscriptions, documents), import strategy (dry run, review groups, confirmed-only import), ownership and custody, replacement, criticality, dashboards, order of work |
| 1.0.11 | 2026-12-12 | §18.16 approved by the owner with amendments: Inventory reused and authoritative until a separate cut-over (Personal Items its successor); identity merge, rename, replacement and ownership transfer kept apart (never merged on names); physical items apart from logical systems, networks, software, agents and service endpoints (a proposed `system` type); protected identifiers only after key management, rotation, escrow, a restore test and an exposure assessment; Stage 3.3 records dependencies and owner-set criticality, derived analysis is Stage 3.4; dashboards read-only at first |
| 1.0.12 | 2026-12-12 | §19a (proposed, for owner review): LifeDeck Core and versioned modules: a read-only assessment of the code (Core-shaped modules, domain modules, the two mixed files, dependencies crossing the boundary), proposed module boundaries, an in-process Module API (manifest, query, command, permanent references, events, intake, export, health; independent contract and implementation versions), the replacement protocol (contract tests, equivalence, shadow, one writer, lossless rollback) and Personal Items as the first module |
| 1.0.13 | 2026-12-12 | §18.17 approved with the owner's requirements (server-side enforcement, protected search, exports, sharing, logs and AI context, owner-authorized reveal never journaled, masked values never written back): masking existing hardware identifiers in ordinary views (one detector; last four; an owner-only, journaled reveal; masked in search, exports, sharing and AI context), kept apart from authentication secrets, history and backups preserved, configuration and monitoring unchanged. §18.18 approved: shared read-only Personal Items views on Home, Finance, Travel and Health, one identity, no copies. §19a approved as the direction, with Personal Items as the Module API pilot. §18.16 closure: access records are never items; every open question belongs to a review group |
| 1.0.14 | 2026-12-12 | §19a.7: `lifedeck.module/1.0` accepted as the pilot contract; the Personal Items pilot is the reference implementation for future module adapters (not refactored now); stable identity across Inventory ids and graph entity ids. §18.17 implemented (RUNBOOK → Protected values) |
| 1.0.15 | 2026-12-12 | §18.19 (proposed): the remaining image and PDF exposure recorded; the interim rule (no attachment to a model without your per-request authorization; never described as masked); a model-independent Privacy Gateway in Core before Converse (text masking, image metadata stripping, OCR and barcode redaction, PDF rasterize-and-redact, per-request manifests, measured evaluation) with open-source components evaluated (Tesseract, PaddleOCR/docTR, Presidio, detect-secrets, ZXing, sharp, pdf.js, pdf-lib, qpdf) |
| 1.0.16 | 2026-12-13 | §18.20 accepted, deployed (b4d11a8) and closed; `lifedeck.module/1.1` and the versioned record writer recorded as foundational Core capabilities, required of every future module and agent for authoritative changes; record integrity -- a unique revision per write from every writer, conditional updates, explicit idempotent creation, transactional deletion markers, restoration only by the owner's journaled decision, erasure over every restore and through recovery, recomputing server read-modify-writes, conflicts kept encrypted on the device. §19a.7 amended: `lifedeck.module/1.1` accepted as the version-aware contract (versions, versioned writer; 1.0 read-only); Inventory V1 authoritative, V2 in shadow |
