// The temporal knowledge graph (Phase 3, FUTURE_ARCHITECTURE §4, §18): one
// table (tripdeck-graph), reached only through the storage-neutral
// GraphStore below, so a move to another store changes this module alone.
// Stage 3.0 is the foundation: synthetic fixtures only; nothing imports
// personal records, changes a rule subject or serves context to an agent.
//
// Items, all under PK = HH#<household>:
//   ENT#<id>#V#<n>        an entity version: the envelope (ids, type, dates,
//                         status, ownership, provenance, contentHash,
//                         prevHash, hash). Immutable.
//   ENTC#<id>#V#<n>       that version's content (label, attributes, salt):
//                         the personal part, kept apart so erasure can remove
//                         it while the hash chain still verifies
//   ENT#<id>#CUR          { version, hash }: the conditional-write point
//   REL#<relId>#V#<n>, RELC#<relId>#V#<n>, REL#<relId>#CUR
//                         the same for a relationship (from, to and type fixed
//                         for its life: another endpoint is another relationship)
//   ALIAS#<ns>#<value>#V#<n>, ALIAS#<ns>#<value>#CUR
//                         a legacy id or identifier -> entity, dated; one
//                         entity per alias at a time
//   OBS#<entityId>#<observedAt>#<obsId>, OBSC#…   an observation and its value
//   ERASURE#<erasureId>   what an owner-requested erasure removed (ids only)
//
// Indexes cover every version, not only the current one, so a historical
// traversal finds relationships that were closed or have since changed:
//   GSI1 g1pk = HH#<hh>#FROM#<from>  g1sk = <type>#<relId>#<n>  (outgoing; aliases too)
//   GSI2 g2pk = HH#<hh>#TO#<to>      g2sk = <type>#<relId>#<n>  (incoming)
//   GSI3 g3pk = HH#<hh>#TYPE#<type>  g3sk = <id>#<n>            (entities by type)
//
// Time: every version has valid time (validFrom, validTo: true in the world),
// recorded time (recordedAt: when LifeDeck learned it) and the source's own
// date (sourceAt: when the source said it, kept apart from the import date).
// A read asOf { validAt, knownAt } takes, among the versions recorded by
// knownAt whose valid interval holds validAt, the latest recorded: a later
// correction wins only where its interval overlaps.
//
// Provenance is set here from the write's context, never from the draft:
// source, actor, authenticity (is the source genuine), confidence (observed
// from a verified source, confirmed by an explicit decision, derived, or
// proposed) and authority (did someone entitled to decide confirm it) are
// separate. "confirmed" needs a journal decision that establishes this very
// fact. No graph fact is ever learning evidence.
const crypto = require("crypto");
const { canonical, sha256 } = require("./evaluation");
const { newId: mint, isId } = require("./ids");

const ENTITY_TYPES = ["person", "household", "institution", "bank_account", "credit_account", "payment_instrument", "wallet", "merchant", "recurring_payment", "bill_account",
  "subscription", "income_source", "loyalty_membership", "email_address", "phone_number", "online_account", "credential_ref", "property", "room", "item",
  "coverage", "software", "maintenance_task", "network", "sim", "cloud_account", "device_backup", "document", "trip", "booking", "agent", "service_endpoint",
  "system"];   // a logical system (a heating zone, the home's power): Stage 3.3, never an item
// Who stands in what relation to something is kept apart: owning it is not
// administering, keeping, using, paying for or having access to it.
const RELATIONSHIP_TYPES = ["memberOf", "decidesFor", "delegatesTo", "administers", "custodianOf", "uses", "assignedTo", "paysFor", "hasAccessTo", "cardholderOf",
  "issuedBy", "drawsOn", "paidVia", "fundedBy", "virtualOf", "restrictedTo", "supersedes", "sameAs", "billedTo", "chargedTo", "providedBy", "dependsOn",
  "poweredBy", "connectsTo", "routedBy", "pairedWith", "signedInto", "runs", "licensedBy", "holds", "authenticatesFor", "recoversVia", "hasSim", "provides",
  "holdsInstrument", "backedUpTo", "storedIn", "monitoredBy", "controlledBy", "serves", "coveredBy", "paidBy", "fallbackFor", "recoveredBy",
  "replacementSource", "locatedAt", "purchasedFrom", "paidWith", "evidencedBy", "documentedBy", "logsInWith", "recovers",
  // A card's holder (who the issuer issued it to), a membership's member, and
  // rewards earned by a credit account: each its own fact, never ownership.
  "holdsMembership", "earnsRewards", "authorizedUserOf"];
const SOURCES = ["owner", "inbox", "device", "agent", "import", "derived", "system", "legacy"];
const CONFIDENCE = ["observed", "confirmed", "derived", "proposed"];
const SENSITIVITY = ["normal", "financial", "identity", "health", "location"];
const STATUSES = ["active", "inactive", "closed", "superseded", "erased"];
const OPEN = "9999-12-31T23:59:59.999Z";

class GraphError extends Error { constructor(status, message) { super(message); this.status = status; } }
const fail = (status, message) => { throw new GraphError(status, message); };
const pad = n => String(n).padStart(7, "0");
const iso = (v, what) => { if (v == null) return null; const t = Date.parse(v); if (!Number.isFinite(t)) fail(400, `${what} is not a date`); return new Date(t).toISOString(); };

// ── Pure: provenance, ownership, versions ─────────────────────────────────
// The fact a write is about, as a decision names it ("entity:<id>",
// "relationship:<relId>", "alias:<ns>:<value>", "erase:<id>").
const factKey = (kind, id) => `${kind}:${id}`;

// ctx (server-built, never from a request body): { principal: { kind:
// "person"|"system"|"agent", id }, source, authenticity, confidence,
// decision?: { decisionId, actor, authority: { level, by }, establishes:
// [factKey] } }. Returns the provenance, or why the write is refused.
function provenanceOf(ctx, fact, at) {
  if (!ctx?.principal?.kind || !ctx.principal.id) fail(400, "a write needs its principal (set by the server)");
  if (!SOURCES.includes(ctx.source)) fail(400, `source is one of ${SOURCES.join(", ")}`);
  const authenticity = ["verified", "unverified", "unknown"].includes(ctx.authenticity) ? ctx.authenticity : "unknown";
  const confidence = ctx.confidence || "proposed";
  if (!CONFIDENCE.includes(confidence)) fail(400, `confidence is one of ${CONFIDENCE.join(", ")}`);
  const d = ctx.decision || null;
  let authority = { level: "none", by: ctx.principal.kind === "person" ? ctx.principal.id : null };
  if (confidence === "confirmed") {
    // Confirmed only by an explicit decision of a person entitled to decide,
    // that establishes this fact: an automatic, legacy or unrelated decision never does.
    if (!d || d.actor !== "owner" || d.authority?.level !== "explicit") fail(403, "only an explicit owner decision confirms a fact");
    if (!(d.establishes || []).includes(fact)) fail(403, `decision ${d.decisionId} doesn't establish ${fact}`);
    authority = { level: "explicit", decisionId: d.decisionId, by: d.authority.by || ctx.principal.id };
  }
  if (confidence === "observed" && !(authenticity === "verified" && ["device", "import", "inbox"].includes(ctx.source)))
    fail(400, "observed means a verified source (device, import or Inbox) said it");
  if (confidence === "derived" && ctx.source !== "derived") fail(400, "a derived fact comes from the derived source");
  return { source: ctx.source, actor: `${ctx.principal.kind}:${ctx.principal.id}`, authenticity, confidence, authority, decisionId: d?.decisionId || null,
    recordedAt: at, learningEvidence: false };
}

// Ownership: unknown unless stated. Sharing defaults to private; owners are
// null (unknown) until a verified source or an explicit decision says who
// owns it, never the administrator by default.
function ownershipOf(o = {}) {
  const sharing = ["private", "household", "people"].includes(o.sharing) ? o.sharing : "private";
  const owners = Array.isArray(o.owners) && o.owners.length ? o.owners.map(x => ({ person: x.person, share: x.share ?? null, basis: x.basis || "asserted" })) : null;
  if (owners?.some(x => !isId(x.person, "ent"))) fail(400, "owners are person entity ids");
  if (owners && owners.some(x => x.share != null) && Math.abs(owners.reduce((n, x) => n + (x.share || 0), 0) - 1) > 1e-9) fail(400, "owners' shares sum to 1");
  const status = owners ? (o.status === "disputed" ? "disputed" : "known") : "unknown";
  return { status, owners, sharing, people: sharing === "people" ? (o.people || []) : [], subjectPerson: o.subjectPerson || null,
    consequentialApproval: o.consequentialApproval === "all-owners" ? "all-owners" : "any-owner" };
}

// May this person decide about this entity? A household administrator
// decides about household things, not about another member's own
// information: that needs the member, or the member's delegation.
// delegations: [{ from: personId, to: personId }] in force.
function mayDecide(person, entity, { administers = false, delegations = [] } = {}) {
  const o = entity.ownership || ownershipOf();
  if (o.subjectPerson && o.subjectPerson !== person) return delegations.some(d => d.from === o.subjectPerson && d.to === person);
  if (o.owners?.some(x => x.person === person)) return true;
  if (o.sharing === "private" && o.subjectPerson === person) return true;
  return administers && o.sharing !== "people" && !o.subjectPerson;
}

const hashOf = env => { const { hash: _h, ...rest } = env; return sha256(canonical(rest)); };
// A content hash salted per version: erasing the content leaves nothing to guess it back from.
const contentHashOf = content => sha256(canonical(content));

// Which version is in force at validAt, as known at knownAt. A version
// states the record over [validFrom, validTo); where several do, the later
// recorded wins. A closing version (status "closed", or an alias given an
// end) also says the record no longer holds from its validTo on, so it ends
// everything recorded before it from then, while a bounded correction
// covers only its own interval.
const closes = v => v.status === "closed" || v.closed === true;
function inForce(versions, { validAt, knownAt } = {}, now) {
  const va = validAt || now, ka = knownAt || now;
  const known = versions.filter(v => v.recordedAt <= ka);
  const latest = xs => xs.sort((a, b) => b.recordedAt.localeCompare(a.recordedAt) || b.version - a.version)[0] || null;
  const holding = latest(known.filter(v => (v.validFrom || "") <= va && va < (v.validTo || OPEN)));
  const ended = latest(known.filter(v => closes(v) && v.validTo && v.validTo <= va));
  if (ended && (!holding || ended.recordedAt > holding.recordedAt || (ended.recordedAt === holding.recordedAt && ended.version > holding.version))) return null;
  return holding;
}

// ── The store ──────────────────────────────────────────────────────────────
// vault (keyring.js): when given, every version's content is sealed under
// its record's own data key and aliases are blind indexes (an HMAC of the
// value under the household's lookup key), never the value. erasures
// (erasure.js ledger): the ledger outside every table; required to erase.
function graphstore({ dynamo, table, household = "default", now = () => new Date().toISOString(), cmds, vault = null, erasures = null }) {
  const { QueryCommand, GetItemCommand, TransactWriteItemsCommand, PutItemCommand, DeleteItemCommand } = cmds || require("@aws-sdk/client-dynamodb");
  const { toAttr, fromAttr } = require("./journal");
  const HH = `HH#${household}`;
  const PK = { S: HH };
  const item = (sk, obj) => ({ PK, SK: { S: sk }, ...toAttr(obj).M });
  const plain = it => { const { PK: _p, SK: _s, ...rest } = fromAttr({ M: it }); return rest; };
  const get = async sk => { const r = await dynamo.send(new GetItemCommand({ TableName: table, Key: { PK, SK: { S: sk } }, ConsistentRead: true })); return r.Item ? plain(r.Item) : null; };
  async function query(input) {
    const out = [];
    let ExclusiveStartKey;
    do {
      const r = await dynamo.send(new QueryCommand({ TableName: table, ...input, ExclusiveStartKey }));
      out.push(...(r.Items || []).map(plain));
      ExclusiveStartKey = r.LastEvaluatedKey;
    } while (ExclusiveStartKey);
    return out;
  }
  const byPrefix = (prefix, consistent = true) => query({ KeyConditionExpression: "PK = :pk AND begins_with(SK, :p)", ConsistentRead: consistent,
    ExpressionAttributeValues: { ":pk": PK, ":p": { S: prefix } } });
  // Content as stored: sealed under the record's own data key when there is
  // a vault; read back as null once that key is gone.
  const storeContent = async (unit, content) => vault ? { sealed: await vault.sealFor(unit, content) } : content;
  const readContent = async c => !c ? null : c.sealed ? (vault ? await vault.openFor(c.sealed) : null) : c;
  const byIndex = (index, pkName, pkValue, skName, skPrefix) => query({ IndexName: index, KeyConditionExpression: `${pkName} = :k${skPrefix ? ` AND begins_with(${skName}, :s)` : ""}`,
    ExpressionAttributeValues: { ":k": { S: pkValue }, ...(skPrefix ? { ":s": { S: skPrefix } } : {}) } });

  // One version (entity or relationship) and its content, the CUR point
  // moved conditionally, the journal decision (when there is one) in the
  // same transaction.
  async function writeVersion(kind, id, draft, ctx, extra = {}) {
    const at = now();
    const fact = factKey(kind, id);
    const prov = provenanceOf(ctx, fact, at);
    const P = kind === "entity" ? "ENT" : "REL";
    const cur = await get(`${P}#${id}#CUR`);
    const expected = draft.expectedVersion;
    if (cur && expected == null) fail(400, "expectedVersion is required to change an existing record");
    if (cur && Number(expected) !== cur.version) fail(409, `${id} changed since version ${expected} (now ${cur.version})`);
    if (!cur && expected != null && Number(expected) !== 0) fail(409, `${id} doesn't exist`);
    const prev = cur ? await get(`${P}#${id}#V#${pad(cur.version)}`) : null;
    const version = (cur?.version || 0) + 1;
    const content = { label: draft.label ?? null, attributes: draft.attributes || {}, salt: crypto.randomBytes(16).toString("hex") };
    const env = { kind, id, version, ...extra, status: draft.status || "active",
      validFrom: iso(draft.validFrom, "validFrom") || at, validTo: iso(draft.validTo, "validTo"), sourceAt: iso(draft.sourceAt, "sourceAt"), recordedAt: at,
      provenance: prov, contentHash: contentHashOf(content), prevHash: prev?.hash || null };
    if (env.validTo && env.validTo <= env.validFrom) fail(400, "validTo is after validFrom");
    if (!STATUSES.includes(env.status) || env.status === "erased") fail(400, `status is one of ${STATUSES.filter(s => s !== "erased").join(", ")}`);
    env.hash = hashOf(env);
    const idx = kind === "entity" ? { g3pk: `${HH}#TYPE#${env.type}`, g3sk: `${id}#${pad(version)}` }
      : { g1pk: `${HH}#FROM#${env.from}`, g1sk: `${env.type}#${id}#${pad(version)}`, g2pk: `${HH}#TO#${env.to}`, g2sk: `${env.type}#${id}#${pad(version)}` };
    const items = [
      { Put: { TableName: table, Item: item(`${P}#${id}#V#${pad(version)}`, { ...env, ...idx }), ConditionExpression: "attribute_not_exists(PK)" } },
      { Put: { TableName: table, Item: item(`${P}C#${id}#V#${pad(version)}`, await storeContent(id, content)), ConditionExpression: "attribute_not_exists(PK)" } },
      { Put: { TableName: table, Item: item(`${P}#${id}#CUR`, { version, hash: env.hash, status: env.status }),
        ...(cur ? { ConditionExpression: "version = :v", ExpressionAttributeValues: { ":v": { N: String(cur.version) } } } : { ConditionExpression: "attribute_not_exists(PK)" }) } },
      ...(ctx.journalPut ? [{ Put: ctx.journalPut }] : []),
    ];
    try { await dynamo.send(new TransactWriteItemsCommand({ TransactItems: items })); }
    catch (err) { if (err.name === "TransactionCanceledException") fail(409, `${id} changed meanwhile; read it again`); throw err; }
    return { ...env, label: content.label, attributes: content.attributes };
  }

  async function putEntity(draft, ctx) {
    if ("provenance" in draft || "authority" in draft || "recordedAt" in draft) fail(400, "provenance, authority and recordedAt are set by the server");
    const id = draft.id || mint("ent");
    if (!isId(id, "ent")) fail(400, "an entity id is ent_…");
    if (!ENTITY_TYPES.includes(draft.type)) fail(400, `no entity type ${draft.type}`);
    const cur = draft.id ? await get(`ENT#${id}#CUR`) : null;
    if (cur) { const prev = await get(`ENT#${id}#V#${pad(cur.version)}`); if (prev.type !== draft.type) fail(400, "an entity's type never changes"); if (prev.status === "erased") fail(409, "an erased entity can't change"); }
    const sensitivity = SENSITIVITY.includes(draft.sensitivity) ? draft.sensitivity : "normal";
    return writeVersion("entity", id, draft, ctx, { type: draft.type, ownership: ownershipOf(draft.ownership), sensitivity });
  }

  async function putRelationship(draft, ctx) {
    if ("provenance" in draft || "authority" in draft || "recordedAt" in draft) fail(400, "provenance, authority and recordedAt are set by the server");
    const relId = draft.relId || mint("rel");
    if (!isId(relId, "rel")) fail(400, "a relationship id is rel_…");
    if (!RELATIONSHIP_TYPES.includes(draft.type)) fail(400, `no relationship type ${draft.type}`);
    for (const end of [draft.from, draft.to]) if (!(await get(`ENT#${end}#CUR`))) fail(400, `no entity ${end}`);
    const cur = draft.relId ? await get(`REL#${relId}#CUR`) : null;
    if (cur) {
      const prev = await get(`REL#${relId}#V#${pad(cur.version)}`);
      if (prev.from !== draft.from || prev.to !== draft.to || prev.type !== draft.type) fail(400, "a relationship's endpoints and type never change: close it and open another");
    }
    return writeVersion("relationship", relId, draft, ctx, { type: draft.type, from: draft.from, to: draft.to });
  }

  // Closing keeps the record: a new version ending its validity.
  async function close(kind, id, validTo, ctx, expectedVersion) {
    const P = kind === "entity" ? "ENT" : "REL";
    const cur = await get(`${P}#${id}#CUR`) || fail(404, `no ${kind} ${id}`);
    const prev = await get(`${P}#${id}#V#${pad(cur.version)}`);
    const c = await readContent(await get(`${P}C#${id}#V#${pad(cur.version)}`));
    const draft = { ...prev, label: c?.label ?? null, attributes: c?.attributes || {}, validTo, status: "closed", expectedVersion: expectedVersion ?? cur.version };
    const { provenance: _p, recordedAt: _r, ...d } = draft;
    return kind === "entity" ? putEntity(d, ctx) : putRelationship({ ...d, relId: id }, ctx);
  }

  // ── Aliases ────────────────────────────────────────────────────────────
  // ALIAS#<ns>#<index>: at most one entity at a time (the CUR point is
  // conditional); a reassignment closes the old one first. With a vault the
  // index is a blind index (HMAC under the household's lookup key, its
  // version kept) and the value is sealed under the entity's data key, so
  // no key or export holds the value and erasing the entity erases it.
  const indexVersions = async () => vault ? await vault.lookupVersions() : [0];
  const indexOf = async (v, ns, value) => v ? await vault.blindIndex(v, ns, value) : String(value);
  async function putAlias(ns, value, entityId, ctx, { validFrom, validTo } = {}) {
    if (!/^[a-z][a-z0-9_-]{1,30}$/.test(ns)) fail(400, "an alias namespace is a short lowercase word");
    if (!value || /#/.test(String(value)) || String(value).length > 200) fail(400, "an alias value is 1-200 characters, without #");
    if (!(await get(`ENT#${entityId}#CUR`))) fail(400, `no entity ${entityId}`);
    let versions = await indexVersions();
    if (!versions.length) versions = [await vault.newLookupVersion()];
    const at = now();
    const prov = provenanceOf(ctx, factKey("alias", `${ns}:${entityId}`), at);
    // Under whichever lookup version already holds it (none: the newest), so
    // a rotation in progress never splits one alias in two.
    let keyVersion = versions[0], idx = await indexOf(keyVersion, ns, value), cur = null;
    for (const v of versions) {
      const i = await indexOf(v, ns, value), c = await get(`ALIAS#${ns}#${i}#CUR`);
      if (c && !cur) { cur = c; keyVersion = v; idx = i; }
    }
    if (cur && cur.entityId !== entityId && !cur.closed) fail(409, `that ${ns} alias already names ${cur.entityId}: close it first`);
    const base = `ALIAS#${ns}#${idx}`;
    const version = (cur?.version || 0) + 1;
    const v = { ns, idx, keyVersion, ...(vault ? { sealedValue: await vault.sealFor(entityId, { value: String(value) }) } : { value }), entityId, version,
      validFrom: iso(validFrom, "validFrom") || at, validTo: iso(validTo, "validTo"), closed: !!validTo, recordedAt: at, provenance: prov,
      g1pk: `${HH}#FROM#${entityId}`, g1sk: `alias#${ns}#${idx}#${pad(version)}` };
    await dynamo.send(new TransactWriteItemsCommand({ TransactItems: [
      { Put: { TableName: table, Item: item(`${base}#V#${pad(version)}`, v), ConditionExpression: "attribute_not_exists(PK)" } },
      { Put: { TableName: table, Item: item(`${base}#CUR`, { entityId, version, closed: !!v.validTo }),
        ...(cur ? { ConditionExpression: "version = :v", ExpressionAttributeValues: { ":v": { N: String(cur.version) } } } : { ConditionExpression: "attribute_not_exists(PK)" }) } },
      ...(ctx.journalPut ? [{ Put: ctx.journalPut }] : [])] }));
    return { ...v, value: String(value) };
  }
  // The alias in force and how it was established: { entityId, confirmed }
  // (confirmed: by your explicit decision).
  async function resolveAlias(ns, value, asOf = {}) {
    for (const v of await indexVersions()) {
      const vs = await byPrefix(`ALIAS#${ns}#${await indexOf(v, ns, value)}#V#`);
      if (!vs.length) continue;
      const a = inForce(vs, asOf, now());
      return a?.entityId ? { entityId: a.entityId, confirmed: a.provenance?.confidence === "confirmed" && a.provenance?.authority?.level === "explicit" } : null;
    }
    return null;
  }
  async function resolve(ns, value, asOf = {}) {
    for (const v of await indexVersions()) {
      const vs = await byPrefix(`ALIAS#${ns}#${await indexOf(v, ns, value)}#V#`);
      if (vs.length) return inForce(vs, asOf, now())?.entityId || null;
    }
    return null;
  }

  // Lookup-key rotation: a new version; every alias moved to its new index
  // with its whole history (no new identity, no lost match); the old index
  // entries deleted live; the old version retired and denied in the ledger,
  // so restored copies of it are refused and, after the window, no copy of
  // it exists: old index entries in exports can no longer be linked.
  async function rotateLookup(ctx) {
    if (!vault || !erasures) fail(400, "rotation needs the vault and the erasure ledger");
    const old = await vault.lookupVersions();
    const nv = await vault.newLookupVersion();
    const groups = new Map();
    for (const r of (await allItems()).filter(r => /^ALIAS#.*#V#\d+$/.test(r._sk) && r.keyVersion !== nv)) groups.set(`${r.ns}#${r.idx}`, [...(groups.get(`${r.ns}#${r.idx}`) || []), r]);
    let moved = 0, skipped = 0;
    for (const vs of groups.values()) {
      vs.sort((a, b) => a.version - b.version);
      const last = vs[vs.length - 1];
      const value = (await vault.openFor(last.sealedValue))?.value;
      if (value == null) { skipped++; continue; }          // its entity is erased: nothing to carry over
      const idx = await vault.blindIndex(nv, last.ns, value);
      const items = vs.map(r => { const { _sk: _s, ...rest } = r; return { Put: { TableName: table, Item: item(`ALIAS#${r.ns}#${idx}#V#${pad(r.version)}`, { ...rest, idx, keyVersion: nv, g1sk: `alias#${r.ns}#${idx}#${pad(r.version)}` }) } }; });
      items.push({ Put: { TableName: table, Item: item(`ALIAS#${last.ns}#${idx}#CUR`, { entityId: last.entityId, version: last.version, closed: !!last.closed }), ConditionExpression: "attribute_not_exists(PK)" } });
      await dynamo.send(new TransactWriteItemsCommand({ TransactItems: items }));
      for (const sk of await rawKeys(`ALIAS#${last.ns}#${last.idx}#`)) await dynamo.send(new DeleteItemCommand({ TableName: table, Key: { PK, SK: { S: sk } } }));
      moved++;
    }
    const units = old.map(v => vault.lookupUnit(v));
    if (units.length) {
      await erasures.append({ kind: "denial", erasureId: mint("era"), household, scope: { kind: "lookup-key", versions: old }, units, entityIds: [], relIds: [],
        authority: ctx?.decision?.authority?.level || "system", decisionId: ctx?.decision?.decisionId || null });
      for (const v of old) await vault.retireLookup(v);
      await vault.deny(units);
    }
    return { version: nv, moved, skipped, retired: old };
  }

  // ── Reads (all bitemporal) ─────────────────────────────────────────────
  async function versionsOf(P, id) {
    const [envs, stored] = await Promise.all([byPrefix(`${P}#${id}#V#`), byPrefix(`${P}C#${id}#V#`)]);
    const contents = (await Promise.all(stored.map(readContent))).filter(Boolean);
    const byHash = new Map(contents.map(x => [contentHashOf(x), x]));
    return envs.map(e => { const c = byHash.get(e.contentHash) || null; return { ...e, label: c?.label ?? null, attributes: c?.attributes ?? null }; });
  }
  // A version read from an index carries no content: fetch it, by its own
  // key, and only if its hash matches (erased content is simply absent).
  async function withContent(v) {
    const c = await readContent(await get(`${v.kind === "entity" ? "ENTC" : "RELC"}#${v.id}#V#${pad(v.version)}`));
    const ok = c && contentHashOf(c) === v.contentHash;
    return { ...v, label: ok ? c.label : null, attributes: ok ? c.attributes : null };
  }
  const getEntity = async (id, asOf = {}) => { const v = inForce(await versionsOf("ENT", id), asOf, now()); return v && v.status !== "erased" ? v : v ? { id, status: "erased", version: v.version } : null; };
  const history = async id => (await versionsOf(id.startsWith("rel_") ? "REL" : "ENT", id)).sort((a, b) => a.version - b.version);

  // Edges in force at asOf, from every version (closed and changed ones too).
  async function edges(id, dir = "out", { types, asOf = {} } = {}) {
    const rows = dir === "out" ? await byIndex("GSI1", "g1pk", `${HH}#FROM#${id}`) : await byIndex("GSI2", "g2pk", `${HH}#TO#${id}`);
    const rels = new Map();
    for (const r of rows.filter(r => r.kind === "relationship")) rels.set(r.id, [...(rels.get(r.id) || []), r]);
    const out = [];
    for (const vs of rels.values()) {
      const v = inForce(vs, asOf, now());
      if (v && v.status !== "erased" && (!types || types.includes(v.type))) out.push(v);
    }
    return Promise.all(out.map(withContent));
  }
  // Is there an active relationship of this type between these two now?
  // From the envelopes only (no content is opened).
  async function hasEdge(from, type, to) {
    const by = new Map();
    for (const r of await byIndex("GSI1", "g1pk", `${HH}#FROM#${from}`)) if (r.kind === "relationship" && r.type === type && r.to === to) by.set(r.id, [...(by.get(r.id) || []), r]);
    return [...by.values()].some(vs => inForce(vs, {}, now())?.status === "active");
  }
  async function byType(type, asOf = {}) {
    const rows = await byIndex("GSI3", "g3pk", `${HH}#TYPE#${type}`);
    const ents = new Map();
    for (const r of rows) ents.set(r.id, [...(ents.get(r.id) || []), r]);
    return Promise.all([...ents.values()].map(vs => inForce(vs, asOf, now())).filter(v => v && v.status !== "erased").map(withContent));
  }

  // ── Erasure (owner-requested, P11) ─────────────────────────────────────
  // scope: { entityId } or { personId }. A person's erasure covers the
  // person and every entity that is that person's own information
  // (ownership.subjectPerson), and every relationship touching them; things
  // the person merely co-owns or uses stay (only the relationship to the
  // person goes). In order: your decision, the ledger entry (outside every
  // table), the data keys deleted (access denied at once), then the live
  // content, observations and aliases removed and every record sealed with
  // an "erased" version (ids, type, dates: the minimum audit). Permanent
  // erasure is the ledger's later completion (erasure.js), never claimed here.
  // A synthetic household may be erased by the system, for drills; any
  // other needs your explicit decision for this very scope.
  async function erase(scope, ctx) {
    if (!erasures) fail(400, "erasure needs the erasure ledger");
    const target = scope.entityId || scope.personId || fail(400, "erase an entityId or a personId");
    const d = ctx.decision;
    const synthetic = household.startsWith("synthetic-") && ctx.principal?.kind === "system";
    if (!synthetic && !(d && d.actor === "owner" && d.authority?.level === "explicit" && (d.establishes || []).includes(factKey("erase", target)))) fail(403, "erasure needs your explicit decision for this entity or person");
    if (!(await get(`ENT#${target}#CUR`))) fail(404, `no entity ${target}`);
    let entityIds = [target];
    if (scope.personId) {
      const own = new Map();
      for (const r of (await allItems()).filter(r => /^ENT#[^#]+#V#/.test(r._sk))) if (!own.has(r.id) || own.get(r.id).version < r.version) own.set(r.id, r);
      entityIds = [target, ...[...own.values()].filter(v => v.id !== target && v.status !== "erased" && v.ownership?.subjectPerson === target).map(v => v.id)];
    }
    const relIds = new Set();
    for (const id of entityIds) for (const r of [...await byIndex("GSI1", "g1pk", `${HH}#FROM#${id}`), ...await byIndex("GSI2", "g2pk", `${HH}#TO#${id}`)]) if (r.kind === "relationship") relIds.add(r.id);
    if (ctx.journalPut) await dynamo.send(new PutItemCommand(ctx.journalPut));
    const entry = await erasures.append({ kind: "denial", erasureId: mint("era"), household, scope: { kind: scope.personId ? "person" : "entity", id: target },
      units: [...entityIds, ...relIds], entityIds, relIds: [...relIds], authority: synthetic ? "system (synthetic household)" : "explicit", decisionId: d?.decisionId || null });
    if (vault) await vault.deny(entry.units);
    const out = await apply(entry, ctx);
    return { erasureId: entry.erasureId, state: "access denied", entityIds, relIds: [...relIds], ...out };
  }

  // Remove everything a ledger names and seal each record with a final
  // "erased" version (ids, type and dates only). Idempotent: a replay after a
  // restore does only what is still missing.
  async function apply(ledger, ctx) {
    let removed = 0, sealed = 0;
    const del = async sk => { await dynamo.send(new DeleteItemCommand({ TableName: table, Key: { PK, SK: { S: sk } } })); removed++; };
    for (const id of ledger.entityIds) {
      for (const sk of [...await rawKeys(`ENTC#${id}#V#`), ...await rawKeys(`OBS#${id}#`), ...await rawKeys(`OBSC#${id}#`)]) await del(sk);
      const aliasKeys = [...new Set((await byIndex("GSI1", "g1pk", `${HH}#FROM#${id}`)).filter(r => r.ns).map(r => `ALIAS#${r.ns}#${r.idx ?? r.value}#`))];
      for (const k of aliasKeys) for (const sk of await rawKeys(k)) await del(sk);
    }
    for (const relId of ledger.relIds) for (const sk of await rawKeys(`RELC#${relId}#V#`)) await del(sk);
    for (const [P, id] of [...ledger.entityIds.map(id => ["ENT", id]), ...ledger.relIds.map(id => ["REL", id])]) if (await seal(P, id, ledger, ctx)) sealed++;
    if (!(await get(`ERASURE#${ledger.erasureId}`))) await dynamo.send(new PutItemCommand({ TableName: table, Item: item(`ERASURE#${ledger.erasureId}`,
      { erasureId: ledger.erasureId, entityIds: ledger.entityIds, relIds: ledger.relIds, decisionId: ledger.decisionId || null }) }));
    return { removed, sealed };
  }
  async function seal(P, id, ledger, ctx) {
    const cur = await get(`${P}#${id}#CUR`);
    if (!cur || cur.status === "erased") return false;
    const prev = await get(`${P}#${id}#V#${pad(cur.version)}`);
    const at = now();
    const { g1pk: _a, g1sk: _b, g2pk: _c, g2sk: _d, g3pk: _e, g3sk: _f, hash: _h, provenance: _p, contentHash: _ch, prevHash: _ph, ...keep } = prev;
    const env = { ...keep, version: cur.version + 1, status: "erased", ownership: P === "ENT" ? null : undefined, sourceAt: null, recordedAt: at,
      provenance: { source: ledger.authority && ledger.authority !== "explicit" ? "system" : "owner", actor: ctx?.principal ? `${ctx.principal.kind}:${ctx.principal.id}` : "system:replay", authenticity: "verified",
        confidence: ledger.authority && ledger.authority !== "explicit" ? "proposed" : "confirmed",
        authority: ledger.authority && ledger.authority !== "explicit" ? { level: "none", by: "system" } : { level: "explicit", decisionId: ledger.decisionId, by: ctx?.decision?.authority?.by || null },
        decisionId: ledger.decisionId || null, recordedAt: at, learningEvidence: false },
      contentHash: null, prevHash: prev.hash, erasure: ledger.erasureId };
    if (env.ownership === undefined) delete env.ownership;
    env.hash = hashOf(env);
    const idx = P === "ENT" ? { g3pk: prev.g3pk, g3sk: `${id}#${pad(env.version)}` } : { g1pk: prev.g1pk, g1sk: `${prev.type}#${id}#${pad(env.version)}`, g2pk: prev.g2pk, g2sk: `${prev.type}#${id}#${pad(env.version)}` };
    await dynamo.send(new TransactWriteItemsCommand({ TransactItems: [
      { Put: { TableName: table, Item: item(`${P}#${id}#V#${pad(env.version)}`, { ...env, ...idx }), ConditionExpression: "attribute_not_exists(PK)" } },
      { Put: { TableName: table, Item: item(`${P}#${id}#CUR`, { version: env.version, hash: env.hash, status: "erased" }), ConditionExpression: "version = :v", ExpressionAttributeValues: { ":v": { N: String(cur.version) } } } }] }));
    return true;
  }
  async function rawKeys(prefix) {
    const out = [];
    let ExclusiveStartKey;
    do {
      const r = await dynamo.send(new QueryCommand({ TableName: table, KeyConditionExpression: "PK = :pk AND begins_with(SK, :p)", ConsistentRead: true,
        ExpressionAttributeValues: { ":pk": PK, ":p": { S: prefix } }, ProjectionExpression: "SK", ExclusiveStartKey }));
      out.push(...(r.Items || []).map(x => x.SK.S));
      ExclusiveStartKey = r.LastEvaluatedKey;
    } while (ExclusiveStartKey);
    return out;
  }
  // After a restore: every erasure ever completed (from the immutable copy,
  // not only the restored table) is applied again.
  async function replayErasure(ledgers) {
    let removed = 0, sealed = 0;
    ledgers = ledgers.filter(l => (l.kind || "denial") === "denial" && (!l.household || l.household === household) && (l.entityIds?.length || l.relIds?.length));
    for (const l of ledgers) { const r = await apply(l, null); removed += r.removed; sealed += r.sealed; }
    return { ledgers: ledgers.length, removed, sealed };
  }

  // Every item of the household, with its sort key (for verify and drills).
  async function allItems() {
    const out = [];
    let ExclusiveStartKey;
    do {
      const r = await dynamo.send(new QueryCommand({ TableName: table, KeyConditionExpression: "PK = :pk", ConsistentRead: true, ExpressionAttributeValues: { ":pk": PK }, ExclusiveStartKey }));
      out.push(...(r.Items || []).map(it => ({ ...plain(it), _sk: it.SK.S })));
      ExclusiveStartKey = r.LastEvaluatedKey;
    } while (ExclusiveStartKey);
    return out;
  }

  // ── Integrity ──────────────────────────────────────────────────────────
  // ledgers: the erasure ledgers from outside the table (default: those in it).
  // Sealed content is opened to check its hash; content whose key is gone
  // counts as unreadable (right for erased records, a problem for others).
  async function verify({ decisionIds = null, ledgers = null } = {}) {
    const raw = await allItems();
    const rows = await Promise.all(raw.map(async r => r.sealed ? { ...((await readContent(r)) || { _unreadable: true }), _sk: r._sk } : r));
    if (!ledgers && erasures) ledgers = (await erasures.entries()).entries.filter(e => e.kind === "denial" && e.household === household);
    return verifyItems(rows, { decisionIds, ledgers: ledgers || rows.filter(r => r._sk.startsWith("ERASURE#")) });
  }

  return { putEntity, putRelationship, close, putAlias, resolve, resolveAlias, rotateLookup, getEntity, history, edges, hasEdge, byType, erase, replayErasure, verify, allItems };
}

// Every invariant, over a scan of the table (live or restored).
function verifyItems(rows, { decisionIds = null, ledgers = [] } = {}) {
  const problems = [];
  const erasedIds = new Set(ledgers.flatMap(l => [...l.entityIds, ...l.relIds]));
  const groups = new Map(), contents = new Map(), curs = new Map(), aliases = new Map(), aliasCurs = new Map(), unreadable = new Set();
  const sk = r => r._sk || "";
  for (const r of rows) {
    if ("expiresAt" in r) problems.push(`${sk(r)}: carries expiresAt`);
    if (/^(ENT|REL)#[^#]+#V#/.test(sk(r))) groups.set(r.id, [...(groups.get(r.id) || []), r]);
    else if (/^(ENT|REL)C#/.test(sk(r))) { if (r._unreadable) unreadable.add(sk(r).split("#")[1]); else contents.set(contentHashOf(strip(r)), sk(r).split("#")[1]); }
    else if (/^(ENT|REL)#[^#]+#CUR$/.test(sk(r))) curs.set(sk(r).split("#")[1], r);
    else if (/^ALIAS#.*#V#\d+$/.test(sk(r))) { const k = `${r.ns}#${r.idx ?? r.value}`; aliases.set(k, [...(aliases.get(k) || []), r]); }
    else if (/^ALIAS#.*#CUR$/.test(sk(r))) aliasCurs.set(sk(r).slice(6, -4), r);
  }
  const entityIds = new Set([...groups.values()].flat().filter(v => v.kind === "entity").map(v => v.id));
  for (const [id, vs] of groups) {
    vs.sort((a, b) => a.version - b.version);
    const erased = erasedIds.has(id) || vs.some(v => v.status === "erased");
    vs.forEach((v, i) => {
      if (v.version !== i + 1) problems.push(`${id}: version ${i + 1} missing`);
      if (hashOf(envelope(v)) !== v.hash) problems.push(`${id} v${v.version}: hash mismatch`);
      if ((i ? vs[i - 1].hash : null) !== v.prevHash) problems.push(`${id} v${v.version}: chain broken`);
      if (v.provenance?.learningEvidence !== false) problems.push(`${id} v${v.version}: marked as learning evidence`);
      if (v.provenance?.confidence === "confirmed" && !(v.provenance.authority?.level === "explicit" && v.provenance.authority.decisionId)) problems.push(`${id} v${v.version}: confirmed without a decision`);
      if (decisionIds && v.provenance?.decisionId && !decisionIds.has(v.provenance.decisionId)) problems.push(`${id} v${v.version}: decision ${v.provenance.decisionId} not in the journal`);
      if (v.contentHash && !contents.has(v.contentHash) && !erased) problems.push(`${id} v${v.version}: ${unreadable.has(id) ? "content key missing" : "content missing"}`);
      if (v.contentHash && contents.has(v.contentHash) && erased) problems.push(`${id} v${v.version}: erased content still present`);
      if (v.kind === "relationship" && (!entityIds.has(v.from) || !entityIds.has(v.to))) problems.push(`${id}: endpoint missing`);
    });
    const last = vs[vs.length - 1], cur = curs.get(id);
    if (!cur || cur.version !== last.version || cur.hash !== last.hash) problems.push(`${id}: current pointer doesn't match version ${last.version}`);
    if (erasedIds.has(id) && last.status !== "erased") problems.push(`${id}: erased by ledger but not sealed`);
  }
  for (const id of curs.keys()) if (!groups.has(id)) problems.push(`${id}: pointer without versions`);
  for (const [k, vs] of aliases) {
    vs.sort((a, b) => a.version - b.version);
    // Each entity's latest word on this alias: at most one may leave it open.
    const lastFor = new Map();
    for (const v of vs) lastFor.set(v.entityId, v);
    if ([...lastFor.values()].filter(v => !v.closed).length > 1) problems.push(`alias ${k}: open for more than one entity`);
    if (vs.some(v => erasedIds.has(v.entityId))) problems.push(`alias ${k}: still present for an erased entity`);
    const cur = aliasCurs.get(k), last = vs[vs.length - 1];
    if (!cur || cur.version !== last.version || cur.entityId !== last.entityId) problems.push(`alias ${k}: current pointer doesn't match`);
    if (!entityIds.has(last.entityId)) problems.push(`alias ${k}: points at a missing entity`);
  }
  return { entities: [...groups.values()].filter(vs => vs[0].kind === "entity").length, relationships: [...groups.values()].filter(vs => vs[0].kind === "relationship").length,
    versions: [...groups.values()].reduce((n, vs) => n + vs.length, 0), aliases: aliases.size, erasures: ledgers.length, problems };
}
const strip = ({ _sk: _s, ...r }) => r;
const envelope = ({ g1pk: _a, g1sk: _b, g2pk: _c, g2sk: _d, g3pk: _e, g3sk: _f, _sk: _s, label: _l, attributes: _t, ...env }) => env;

module.exports = { ENTITY_TYPES, RELATIONSHIP_TYPES, SOURCES, CONFIDENCE, GraphError, provenanceOf, ownershipOf, mayDecide, inForce, hashOf, contentHashOf, factKey,
  graphstore, verifyItems };
