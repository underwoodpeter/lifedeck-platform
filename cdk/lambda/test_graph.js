// node --test cdk/lambda/test_graph.js -- the temporal knowledge graph's
// foundation (Phase 3 Stage 3.0, graph.js): permanent ids, immutable
// hash-chained versions, optimistic concurrency, bitemporal reads (retroactive
// corrections, future-effective facts, overlapping intervals, closed and
// changed relationships, historical aliases), server-set provenance and
// authority, ownership kept apart from administration and use, alias
// uniqueness, journal decisions in the same transaction, erasure that really
// removes content (and is replayed after a restore), and verification.
// Synthetic fixtures only; an in-memory table as in test_rules.js.
const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");

// ── A tiny DynamoDB expression evaluator (as in test_decisions.js) ─────────
function tokenize(src) {
  return src.match(/\(|\)|,|<>|<=|>=|=|<|>|[#:]?[A-Za-z_][\w.]*/g);
}
function evaluate(expr, item, names = {}, values = {}) {
  if (!expr) return true;
  const t = tokenize(expr); let i = 0;
  const peek = () => t[i], next = () => t[i++];
  const expect = tok => { const got = next(); if (got !== tok) throw new Error(`expected ${tok}, got ${got} in ${expr}`); };
  const operand = () => { const tok = next(); if (tok.startsWith(":")) return values[tok]; return item[tok.startsWith("#") ? names[tok] : tok]; };
  const scalar = v => v == null ? undefined : v.S ?? (v.N != null ? Number(v.N) : v.BOOL);
  const primary = () => {
    if (peek() === "(") { next(); const v = or(); expect(")"); return v; }
    if (["attribute_exists", "attribute_not_exists", "begins_with"].includes(peek())) {
      const fn = next(); expect("(");
      const a = operand();
      if (fn === "begins_with") { expect(","); const b = operand(); expect(")"); return !!a && String(a.S).startsWith(b.S); }
      expect(")");
      return fn === "attribute_exists" ? a !== undefined : a === undefined;
    }
    const a = scalar(operand()), op = next(), b = scalar(operand());
    if (a === undefined || b === undefined) return op === "<>";
    return { "=": a === b, "<>": a !== b, "<": a < b, "<=": a <= b, ">": a > b, ">=": a >= b }[op];
  };
  const not = () => { if (peek() === "NOT") { next(); return !not(); } return primary(); };
  const and = () => { let v = not(); while (peek() === "AND") { next(); const r = not(); v = v && r; } return v; };
  const or = () => { let v = and(); while (peek() === "OR") { next(); const r = and(); v = v || r; } return v; };
  const v = or();
  if (i !== t.length) throw new Error(`unparsed tail in ${expr}`);
  return v;
}
function applyUpdate(expr, item, names = {}, values = {}) {
  const name = n => n.startsWith("#") ? names[n] : n;
  for (const [, kw, body] of expr.matchAll(/(SET|REMOVE|ADD)\s+(.*?)(?=\s+(?:SET|REMOVE|ADD)\s|$)/g))
    for (const part of body.split(",").map(x => x.trim())) {
      if (kw === "SET") { const [k, v] = part.split("=").map(x => x.trim()); item[name(k)] = structuredClone(values[v]); }
      if (kw === "REMOVE") delete item[name(part)];
      if (kw === "ADD") { const [k, v] = part.split(/\s+/); item[name(k)] = { N: String(Number(item[name(k)]?.N || 0) + Number(values[v].N)) }; }
    }
}

// ── The intel table ────────────────────────────────────────────────────────
let table = new Map();
let failTransactions = false;
const tick = () => new Promise(r => setImmediate(r));
const cmd = n => class { constructor(input) { this.input = input; this.name = n; } };
const ccf = () => Object.assign(new Error("The conditional request failed"), { name: "ConditionalCheckFailedException" });
const keyOf = k => `${k.PK.S}|${k.SK.S}`;
const dynamo = { async send(c) {
  await tick();
  const i = c.input;
  if (c.name === "GetItem") { const it = table.get(keyOf(i.Key)); return it ? { Item: structuredClone(it) } : {}; }
  if (c.name === "Query") return { Items: [...table.values()].filter(it => evaluate(i.KeyConditionExpression, it, i.ExpressionAttributeNames, i.ExpressionAttributeValues)
    && evaluate(i.FilterExpression, it, i.ExpressionAttributeNames, i.ExpressionAttributeValues)).sort((a, b) => a.SK.S.localeCompare(b.SK.S)).map(x => structuredClone(x)) };
  if (c.name === "PutItem") {
    if (!evaluate(i.ConditionExpression, table.get(keyOf(i.Item)) || {}, i.ExpressionAttributeNames, i.ExpressionAttributeValues)) throw ccf();
    table.set(keyOf(i.Item), structuredClone(i.Item)); return {};
  }
  if (c.name === "UpdateItem") {
    const item = table.get(keyOf(i.Key)) || { PK: i.Key.PK, SK: i.Key.SK };
    if (!evaluate(i.ConditionExpression, item, i.ExpressionAttributeNames, i.ExpressionAttributeValues)) throw ccf();
    applyUpdate(i.UpdateExpression, item, i.ExpressionAttributeNames, i.ExpressionAttributeValues);
    table.set(keyOf(i.Key), item); return {};
  }
  if (c.name === "DeleteItem") { table.delete(keyOf(i.Key)); return {}; }
  if (c.name === "TransactWriteItems") {
    if (failTransactions) throw Object.assign(new Error("Throttled"), { name: "ProvisionedThroughputExceededException" });
    // All conditions first, then all writes: all or nothing.
    const ops = i.TransactItems.map(op => { const [kind, x] = Object.entries(op)[0]; return { kind, x, key: keyOf(x.Key || x.Item) }; });
    for (const o of ops)
      if (o.x.ConditionExpression && !evaluate(o.x.ConditionExpression, table.get(o.key) || {}, o.x.ExpressionAttributeNames, o.x.ExpressionAttributeValues))
        throw Object.assign(new Error("Transaction cancelled"), { name: "TransactionCanceledException" });
    for (const o of ops) {
      if (o.kind === "Put") table.set(o.key, structuredClone(o.x.Item));
      if (o.kind === "Delete") table.delete(o.key);
      if (o.kind === "Update") { const it = table.get(o.key) || { PK: o.x.Key.PK, SK: o.x.Key.SK }; applyUpdate(o.x.UpdateExpression, it, o.x.ExpressionAttributeNames, o.x.ExpressionAttributeValues); table.set(o.key, it); }
    }
    return {};
  }
  throw new Error(`unexpected ${c.name}`);
} };
const fakes = { "@aws-sdk/client-dynamodb": { DynamoDBClient: class {}, ...Object.fromEntries(["GetItemCommand", "QueryCommand", "PutItemCommand", "UpdateItemCommand",
  "DeleteItemCommand", "TransactWriteItemsCommand"].map(n => [n, cmd(n.replace(/Command$/, ""))])) } };
const load = Module._load;
Module._load = function (request, ...rest) { return fakes[request] || load.call(this, request, ...rest); };

process.env.INTEL_TABLE_NAME = "intel";
const { journal, fromAttr } = require("./journal");
const graph = require("./graph");
const evidence = require("./evidence");

const OWNER = "owner-1";
const intel = journal(dynamo, OWNER);
const reset = () => { table = new Map(); failTransactions = false; };
let clock = Date.parse("2026-12-12T00:00:00.000Z");
const tick1 = () => new Date(clock += 1000).toISOString();
// The erasure ledger outside the table (an immutable store in production).
let ledgerStore = new Map();
const erasures = require("./erasure").ledger({ sink: { list: async () => [...ledgerStore.values()].map(x => structuredClone(x)),
  put: async (name, e) => { if (ledgerStore.has(name)) throw new Error("exists"); ledgerStore.set(name, structuredClone(e)); } }, now: () => new Date(clock).toISOString() });
const store = (household = "synthetic") => graph.graphstore({ dynamo, table: "graph", household, now: tick1, erasures });
const PERSON = "ent_01JSYNTHETICPERS0NAAAAAAAA".replace(/[IL]/g, "1").replace(/O/g, "0").replace(/U/g, "V");
const system = { principal: { kind: "system", id: "stage-3.0-tests" }, source: "system", authenticity: "unknown", confidence: "proposed" };
const device = { principal: { kind: "system", id: "collector" }, source: "device", authenticity: "verified", confidence: "observed" };
// An explicit owner decision that establishes the named facts, journaled.
async function ownerDecision(establishes) {
  const dec = await intel.decisionPut({ action: "graph-confirm", outcome: "confirmed", actor: "owner", trusted: true, category: "graph", details: { establishes } });
  return { principal: { kind: "person", id: PERSON }, source: "owner", authenticity: "verified", confidence: "confirmed",
    decision: { decisionId: dec.decisionId, actor: "owner", authority: { level: "explicit", by: PERSON }, establishes }, journalPut: dec.put };
}
const rows = () => [...table.values()].filter(it => it.PK.S.startsWith("HH#")).map(it => ({ ...Object.fromEntries(Object.entries(it).filter(([k]) => !["PK", "SK"].includes(k)).map(([k, v]) => [k, fromAttr(v)])), _sk: it.SK.S }));

test("permanent ids, immutable hash-chained versions, optimistic concurrency, server-set provenance", async () => {
  reset();
  const g = store();
  const a = await g.putEntity({ type: "item", label: "Synthetic router", attributes: { category: "network" } }, system);
  assert.match(a.id, /^ent_[0-9A-Z]{26}$/);
  assert.deepEqual([a.version, a.provenance.confidence, a.provenance.learningEvidence, a.provenance.actor], [1, "proposed", false, "system:stage-3.0-tests"]);
  await assert.rejects(g.putEntity({ id: a.id, type: "item", label: "x" }, system), /expectedVersion is required/);
  await assert.rejects(g.putEntity({ type: "item", label: "x", provenance: { confidence: "confirmed" } }, system), /set by the server/);
  await assert.rejects(g.putEntity({ id: a.id, type: "person", label: "x", expectedVersion: 1 }, system), /type never changes/);
  // Two writers from version 1: exactly one becomes version 2.
  const r = await Promise.allSettled([1, 2].map(n => g.putEntity({ id: a.id, type: "item", label: `edit ${n}`, expectedVersion: 1 }, system)));
  assert.deepEqual(r.map(x => x.status).sort(), ["fulfilled", "rejected"]);
  assert.match(r.find(x => x.status === "rejected").reason.message, /changed/);
  const h = await g.history(a.id);
  assert.deepEqual(h.map(v => v.version), [1, 2]);
  assert.equal(h[1].prevHash, h[0].hash);
  assert.deepEqual((await g.verify()).problems, []);
});

test("provenance: authenticity, confidence and authority apart; only a decision that establishes the fact confirms it; never learning evidence", async () => {
  reset();
  const g = store();
  const id = "ent_01KSYNTHET1CAAAAAAAAAAAAAA";
  // An automatic or unrelated decision never confirms.
  const auto = { ...system, confidence: "confirmed", decision: { decisionId: "d_auto", actor: "automatic", authority: { level: "none" }, establishes: [`entity:${id}`] } };
  await assert.rejects(g.putEntity({ id, type: "item", label: "x" }, auto), /only an explicit owner decision/);
  const other = await ownerDecision(["entity:ent_01KSYNTHET1CBBBBBBBBBBBBBB"]);
  await assert.rejects(g.putEntity({ id, type: "item", label: "x" }, other), /doesn't establish entity:/);
  await assert.rejects(g.putEntity({ type: "item", label: "x" }, { ...system, confidence: "observed" }), /verified source/);
  const ok = await ownerDecision([`entity:${id}`]);
  const e = await g.putEntity({ id, type: "item", label: "Synthetic laptop", sourceAt: "2024-03-02" }, ok);
  assert.deepEqual([e.provenance.confidence, e.provenance.authority.level, e.provenance.authority.decisionId, e.provenance.authenticity], ["confirmed", "explicit", ok.decision.decisionId, "verified"]);
  assert.deepEqual([e.sourceAt.slice(0, 10), e.recordedAt.slice(0, 10)], ["2024-03-02", "2026-12-12"], "the source's date is kept apart from when it was recorded");
  const dec = [...table.values()].find(it => it.SK.S.startsWith("DECISION#"));
  assert.equal(evidence.eligible(Object.fromEntries(Object.entries(dec).map(([k, v]) => [k, fromAttr(v)]))), false, "a graph decision is never a learning vote");
  const obs = await g.putEntity({ type: "item", label: "seen on network" }, device);
  assert.deepEqual([obs.provenance.confidence, obs.provenance.authority.level], ["observed", "none"], "observed, but nobody confirmed it");
  assert.deepEqual((await g.verify({ decisionIds: new Set([ok.decision.decisionId]) })).problems, []);
  assert.match((await g.verify({ decisionIds: new Set() })).problems.join(), /not in the journal/);
});

test("the journal decision and the fact are one transaction: a refused write records neither", async () => {
  reset();
  const g = store();
  const id = "ent_01KSYNTHET1CCCCCCCCCCCCCCC";
  const first = await ownerDecision([`entity:${id}`]);
  await g.putEntity({ id, type: "item", label: "v1" }, first);
  const stale = await ownerDecision([`entity:${id}`]);
  await g.putEntity({ id, type: "item", label: "v2", expectedVersion: 1 }, await ownerDecision([`entity:${id}`]));
  await assert.rejects(g.putEntity({ id, type: "item", label: "v3", expectedVersion: 1 }, stale), /changed/);
  const decisions = [...table.values()].filter(it => it.SK.S.startsWith("DECISION#")).map(it => it.decisionId.S);
  assert.equal(decisions.includes(stale.decision.decisionId), false, "the stale write's decision was not recorded");
  assert.equal(decisions.length, 2);
});

test("bitemporal reads: retroactive corrections, future-effective facts, overlapping intervals", async () => {
  reset();
  const g = store();
  const e = await g.putEntity({ type: "item", label: "Pump", attributes: { status: "fine" }, validFrom: "2026-01-01" }, system);   // recorded 12 Dec
  const known1 = e.recordedAt;
  // A correction recorded later: it was really in repair from March to June.
  await g.putEntity({ id: e.id, type: "item", label: "Pump", attributes: { status: "in repair" }, validFrom: "2026-03-01", validTo: "2026-06-01", expectedVersion: 1 }, system);
  const at = (validAt, knownAt) => g.getEntity(e.id, { validAt: new Date(validAt).toISOString(), knownAt });
  assert.equal((await at("2026-04-01")).attributes.status, "in repair", "as known now");
  assert.equal((await at("2026-04-01", known1)).attributes.status, "fine", "as known before the correction");
  assert.equal((await at("2026-07-01")).attributes.status, "fine", "the correction only covers its own interval");
  // A future-effective fact: replaced next year.
  await g.putEntity({ id: e.id, type: "item", label: "Pump", attributes: { status: "replaced" }, validFrom: "2027-02-01", expectedVersion: 2 }, system);
  assert.equal((await at("2026-12-31")).attributes.status, "fine");
  assert.equal((await at("2027-03-01")).attributes.status, "replaced");
  // Overlap: where two versions both hold, the later recorded wins.
  await g.putEntity({ id: e.id, type: "item", label: "Pump", attributes: { status: "noisy" }, validFrom: "2026-05-01", validTo: "2026-08-01", expectedVersion: 3 }, system);
  assert.equal((await at("2026-05-15")).attributes.status, "noisy");
  assert.equal((await at("2026-04-15")).attributes.status, "in repair");
  assert.equal(await g.getEntity(e.id, { validAt: "2025-06-01T00:00:00.000Z" }), null, "before it existed");
});

test("historical traversal: closed relationships and changed endpoints stay findable at their time", async () => {
  reset();
  const g = store();
  const mk = label => g.putEntity({ type: "item", label, validFrom: "2026-01-01" }, system);
  const [camera, oldHub, newHub, ups] = await Promise.all(["camera", "old hub", "new hub", "ups"].map(mk));
  const r1 = await g.putRelationship({ type: "dependsOn", from: camera.id, to: oldHub.id, validFrom: "2026-01-01" }, system);
  await g.putRelationship({ type: "poweredBy", from: oldHub.id, to: ups.id, validFrom: "2026-01-01" }, system);
  // The camera moved to the new hub on 1 Oct: the old edge closes, a new one opens.
  await g.close("relationship", r1.id, "2026-10-01T00:00:00.000Z", system);
  await g.putRelationship({ type: "dependsOn", from: camera.id, to: newHub.id, validFrom: "2026-10-01" }, system);
  await assert.rejects(g.putRelationship({ relId: r1.id, type: "dependsOn", from: camera.id, to: newHub.id, expectedVersion: 2 }, system), /endpoints and type never change/);
  const to = async validAt => (await g.edges(camera.id, "out", { asOf: { validAt } })).map(r => r.to);
  assert.deepEqual(await to("2026-06-01T00:00:00.000Z"), [oldHub.id]);
  assert.deepEqual(await to("2026-11-01T00:00:00.000Z"), [newHub.id]);
  assert.deepEqual((await g.edges(oldHub.id, "in", { asOf: { validAt: "2026-06-01T00:00:00.000Z" } })).map(r => r.from), [camera.id], "incoming, at its time");
  assert.deepEqual(await g.edges(oldHub.id, "in"), [], "nothing depends on the old hub now");
  assert.deepEqual((await g.byType("item")).map(e => e.label).sort(), ["camera", "new hub", "old hub", "ups"], "index reads carry their content");
  assert.equal((await g.byType("item", { validAt: "2026-06-01T00:00:00.000Z" })).length, 4);
  const rel = (await g.edges(camera.id, "out"))[0];
  assert.deepEqual(rel.attributes, {}, "edges carry their content");
  assert.deepEqual((await g.verify()).problems, []);
});

test("aliases: one entity at a time, dated, resolvable as they were", async () => {
  reset();
  const g = store();
  const a = await g.putEntity({ type: "payment_instrument", label: "Card A" }, system);
  const b = await g.putEntity({ type: "payment_instrument", label: "Card B" }, system);
  await g.putAlias("legacy", "ins_TESTONE", a.id, system, { validFrom: "2026-01-01" });
  await assert.rejects(g.putAlias("legacy", "ins_TESTONE", b.id, system), /already names/);
  await assert.rejects(g.putAlias("legacy", "x#y", a.id, system), /without #/);
  const r = await Promise.allSettled([g.putAlias("legacy", "e_race", a.id, system), g.putAlias("legacy", "e_race", b.id, system)]);
  assert.equal(r.filter(x => x.status === "fulfilled").length, 1, "two writers, one alias");
  // Reassigned: closed for A on 1 Jun, then given to B.
  await g.putAlias("legacy", "ins_TESTONE", a.id, system, { validFrom: "2026-01-01", validTo: "2026-06-01" });
  await g.putAlias("legacy", "ins_TESTONE", b.id, system, { validFrom: "2026-06-01" });
  assert.equal(await g.resolve("legacy", "ins_TESTONE", { validAt: "2026-03-01T00:00:00.000Z" }), a.id);
  assert.equal(await g.resolve("legacy", "ins_TESTONE"), b.id);
  assert.deepEqual((await g.verify()).problems, []);
});

test("ownership: unknown unless stated, private by default; owning is not administering or using", () => {
  const o = graph.ownershipOf({});
  assert.deepEqual([o.status, o.owners, o.sharing], ["unknown", null, "private"], "never the administrator by default");
  assert.match(String((() => { try { graph.ownershipOf({ owners: [{ person: PERSON, share: 0.6 }, { person: PERSON, share: 0.6 }] }); } catch (e) { return e.message; } })()), /sum to 1/);
  const ADMIN = PERSON, MEMBER = "ent_01KSYNTHET1CMEMBERAAAAAAAA";
  const household = { ownership: graph.ownershipOf({ sharing: "household" }) };
  const membersOwn = { ownership: graph.ownershipOf({ sharing: "private", subjectPerson: MEMBER }) };
  assert.equal(graph.mayDecide(ADMIN, household, { administers: true }), true, "a household thing");
  assert.equal(graph.mayDecide(ADMIN, membersOwn, { administers: true }), false, "not another member's own information");
  assert.equal(graph.mayDecide(ADMIN, membersOwn, { administers: true, delegations: [{ from: MEMBER, to: ADMIN }] }), true, "unless the member delegates it");
  assert.equal(graph.mayDecide(MEMBER, membersOwn), true);
  assert.ok(graph.RELATIONSHIP_TYPES.includes("administers") && graph.RELATIONSHIP_TYPES.includes("custodianOf") && graph.RELATIONSHIP_TYPES.includes("uses")
    && graph.RELATIONSHIP_TYPES.includes("paysFor") && graph.RELATIONSHIP_TYPES.includes("hasAccessTo"), "administration, custody, use, payment and access are their own relationships");
});

test("erasure removes the content for good, keeps the chain verifiable, and is replayed after a restore", async () => {
  reset(); ledgerStore = new Map();
  const g = store();
  const person = await g.putEntity({ type: "person", label: "Synthetic Person", attributes: { note: "private detail" }, ownership: { sharing: "private" } }, system);
  const laptop = await g.putEntity({ type: "item", label: "Synthetic laptop" }, system);
  await g.putRelationship({ type: "uses", from: person.id, to: laptop.id, attributes: { since: "2025" } }, system);
  await g.putAlias("legacy", "e_synthperson", person.id, system);
  await g.putEntity({ id: person.id, type: "person", label: "Synthetic Person (renamed)", expectedVersion: 1 }, system);
  const backup = structuredClone(table);   // a backup taken before the erasure
  await assert.rejects(g.erase({ entityId: person.id }, system), /explicit decision/, "a non-synthetic household needs your decision");
  await assert.rejects(g.erase({ entityId: person.id }, await ownerDecision([`erase:${laptop.id}`])), /explicit decision/, "a decision for another record doesn't do");
  const ctx = await ownerDecision([`erase:${person.id}`]);
  const out = await g.erase({ entityId: person.id }, ctx);
  assert.equal(out.state, "access denied", "never claimed permanent at once");
  const ledgerCopies = (await erasures.entries()).entries;
  const leftover = JSON.stringify([...table.values()]);
  for (const s of ["Synthetic Person", "private detail", "e_synthperson", "\"since\""]) assert.equal(leftover.includes(s), false, `${s} is gone`);
  assert.equal((await g.getEntity(person.id)).status, "erased");
  assert.equal((await g.history(person.id)).every(v => v.label == null), true, "no version's content can be read back, even historically");
  assert.deepEqual(await g.edges(laptop.id, "in"), [], "its relationships are sealed");
  assert.equal(await g.resolve("legacy", "e_synthperson"), null);
  assert.deepEqual((await g.verify({ decisionIds: new Set([ctx.decision.decisionId]) })).problems, []);
  assert.deepEqual([ledgerCopies.length, ledgerCopies[0].entityIds, out.sealed], [1, [person.id], 2], "the ledger (ids only) is kept outside the table");
  assert.equal(JSON.stringify(ledgerCopies).includes("Synthetic"), false);
  // Restore the earlier backup: the content is back until the ledger is replayed.
  table = backup;
  assert.equal(JSON.stringify([...table.values()]).includes("private detail"), true);
  const r = await g.replayErasure(ledgerCopies);
  assert.ok(r.removed > 0 && r.sealed === 2);
  assert.equal(JSON.stringify([...table.values()]).includes("private detail"), false);
  assert.deepEqual((await g.verify({ ledgers: ledgerCopies })).problems, []);
  assert.deepEqual((await g.replayErasure(ledgerCopies)).removed, 0, "a second replay changes nothing");
});

test("verification finds tampering, broken chains, stale pointers and unremoved erased content", async () => {
  reset();
  const g = store();
  const e = await g.putEntity({ type: "item", label: "Synthetic sensor" }, system);
  await g.putEntity({ id: e.id, type: "item", label: "Synthetic sensor 2", expectedVersion: 1 }, system);
  assert.deepEqual((await g.verify()).problems, []);
  const k = [...table.keys()].find(x => x.includes(`ENT#${e.id}#V#0000001`));
  const saved = structuredClone(table.get(k));
  table.get(k).status = { S: "inactive" };
  assert.match((await g.verify()).problems.join(), /hash mismatch/);
  table.set(k, saved);
  const c = [...table.keys()].find(x => x.includes(`ENTC#${e.id}#V#0000002`));
  table.get(c).label = { S: "tampered" };
  assert.match((await g.verify()).problems.join(), /content missing/);
  const v = graph.verifyItems(rows(), { ledgers: [{ entityIds: [e.id], relIds: [] }] });
  assert.match(v.problems.join(), /erased by ledger but not sealed/);
});

test("the Phase 3 cost estimate: tagged and untagged apart; only this month's Phase 3 evaluation runs count", () => {
  const e = require("./phase3cost").estimate({ month: "2026-12", tableBytes: 50 * 1024 ** 2, writesThisMonth: 200000, readsThisMonth: 2000000,
    evalRuns: [{ task: "context-bundles", estimate: 1.2, startedAt: "2026-12-20T00:00:00Z" }, { task: "graph-queries", estimate: 0.3, startedAt: "2026-11-30T00:00:00Z" },
      { task: "route", estimate: 0.5, startedAt: "2026-12-11T00:00:00Z" }] });
  assert.equal(e.untagged.bedrockEvaluation, 1.2, "November's run and the Inbox routing task aren't Phase 3 this month");
  assert.equal(e.untagged.evaluationRuns, 1);
  assert.equal(e.tagged.writes, 0.5, "every write also lands in three indexes");
  assert.ok(e.total > 0 && e.total < 15 && e.approximate);
});

test("the identity import, planned: writes nothing, confirms only what a decision establishes, keeps personal details out, maps every rule subject", () => {
  const p = require("./graphimport").plan({
    events: [{ kind: "traveler", id: "t_1", name: "Real Name Here", dob: "1970-01-01", phone: "555" },
      { kind: "account", id: "e_card", provider: "Example Bank", cardPayments: true },
      { kind: "account", id: "e_apple", provider: "Apple Subscriptions", subscription: true, billLines: ["Care Plan", "Cloud 2TB", "Cloud with 2 TB", "Apple (Someone ...2222)"] },
      { kind: "account", id: "e_rev", provider: "App Revenue", direction: "income" },
      { kind: "account", id: "e_elec", provider: "Electric" }, { kind: "account", id: "e_spend", provider: "Someone's Gold" }, { kind: "account", id: "e_cat", provider: "Someone's Devices" },
      { kind: "membership", id: "e_m1", provider: "Example Air", hasNumber: true }, { kind: "membership", id: "e_m2", provider: "Example Air", hasNumber: false }],
    registry: { version: 2, instruments: [
      { id: "ins_A", type: "credit_card", institution: "Example Bank", product: "Gold", last4: "1111", holder: "primary", creditAccount: { accountId: "e_card", line: "Gold ··1111" } },
      { id: "ins_B", type: "credit_card", institution: "Example Bank", product: "Gold", last4: "2222", holder: "second cardholder", creditAccount: { accountId: "e_card", line: "Gold ··1111" }, spendingAccountId: "e_spend" }] },
    registryDecisions: [{ decisionId: "d_reg", decidedAt: "2026-12-11T00:00:00Z", instruments: ["ins_A"] }],
    rules: [{ ruleId: "r1", scope: { family: "R1", subject: "e_card|Gold ··1111" } }, { ruleId: "r2", scope: { family: "P3", subject: "e_apple|Care Plan" } },
      { ruleId: "r3", scope: { family: "R4", subject: "e_m1" } }, { ruleId: "r4", scope: { family: "P1", subject: "ins_B" } }, { ruleId: "r5", scope: { family: "A1" } }] });
  assert.equal(p.writes, 0);
  assert.equal(JSON.stringify(p).includes("Real Name Here") || JSON.stringify(p).includes("1970-01-01") || JSON.stringify(p).includes("555"), false, "no personal details in a dry run");
  const e = k => p.entities.find(x => x.key === k);
  assert.equal(e("ins:ins_A").provenance.class, "confirmed");
  assert.equal(e("ins:ins_B").provenance.class, "proposed", "a registry decision that doesn't name it doesn't confirm it");
  assert.equal(e("traveler:t_1").provenance.class, "proposed");
  assert.deepEqual(e("traveler:t_1").sealed, ["name", "dob", "phone"]);
  assert.deepEqual([e("account:e_rev").type, e("subscription:e_apple|Care Plan").type, e("account:e_elec").type], ["income_source", "subscription", "bill_account"]);
  assert.equal(p.entities.some(x => x.type === "merchant"), false, "an account's name never makes a merchant");
  assert.equal(p.relationships.some(r => r.type === "providedBy"), false);
  assert.ok(p.relationships.some(r => r.type === "chargedTo" && r.from === "account:e_spend" && r.to === "ins:ins_B"), "a card's spending ledger points at its card");
  assert.equal(p.entities.filter(x => x.type === "credit_account").length, 1, "two cards, one credit account");
  assert.deepEqual(p.ruleSubjects, { total: 4, resolve: 4, unresolved: [] });
  assert.deepEqual(p.conflicts.map(c => c.kind).sort(), ["cardholder unknown", "line names a card", "line written two ways", "line written two ways", "no member number", "same programme twice", "same programme twice"]);
  assert.equal(p.entities.filter(x => x.type === "subscription").length, 4, "lines are flagged, never merged or dropped");
});

test("the import: gated, only what you confirmed, unresolved never blocks the rest, idempotent", async () => {
  reset();
  const g = store("synthetic-import");
  const gi = require("./graphimport");
  const p = gi.plan({
    events: [{ kind: "traveler", id: "t_1" }, { kind: "traveler", id: "t_2" },
      { kind: "membership", id: "e_m1", provider: "Example Air", hasNumber: true, travelerId: "t_2" }, { kind: "membership", id: "e_m2", provider: "Example Rail", hasNumber: false }],
    registry: { version: 2, instruments: [
      { id: "ins_A", type: "credit_card", institution: "Example Bank", product: "Gold", last4: "1111", holder: "primary", creditAccount: { accountId: "e_card", line: "Gold ··1111" } },
      { id: "ins_B", type: "credit_card", institution: "Example Bank", product: "Gold", last4: "2222", holder: "second cardholder", creditAccount: { accountId: "e_card", line: "Gold ··1111" } }] },
    registryDecisions: [{ decisionId: "d_reg", decidedAt: "2026-12-11T00:00:00Z", instruments: ["ins_A", "ins_B"] }],
    cardholders: [{ instrumentId: "ins_B", travelerId: "t_2", evidence: ["spending account named for them"] }] });
  const gs = gi.groups(p);
  assert.deepEqual(gs.map(x => x.id), ["registry", "people", "memberships", "memberships-unnumbered"]);
  assert.ok(gs.find(x => x.id === "people").body.relationships.some(r => r.type === "cardholderOf"), "the cardholder link is reviewed with the people");
  const conf = new Map([["registry", { status: "confirmed", hash: gs[0].hash, decisionId: "d_rev1" }], ["people", { status: "confirmed", hash: gs[1].hash, decisionId: "d_rev2" }],
    ["memberships", { status: "confirmed", hash: "stale", decisionId: "d_rev3" }], ["memberships-unnumbered", { status: "held", note: "check with the household" }]]);
  const decide = async (grp, facts) => ownerDecision(facts);
  const sourceOf = async e => ({ label: e.type === "person" ? "Synthetic Person" : e.label, ownership: e.type === "person" ? { sharing: "private" } : undefined });
  await assert.rejects(gi.importGroups({ groups: gs, confirmations: conf, gate: { open: false }, g, sourceOf, decide }), /recovery gate/);
  const r = await gi.importGroups({ groups: gs, confirmations: conf, gate: { open: true }, g, sourceOf, decide });
  assert.deepEqual(r.map(x => [x.group, x.written ?? x.skipped]), [["registry", 4], ["people", 3], ["memberships", "the plan changed since you confirmed it: review it again"], ["memberships-unnumbered", "held: check with the household"]]);
  assert.equal(r.find(x => x.group === "people").relationships, 3, "household membership twice, and the cardholder link");
  const insB = await g.resolve("import", "ins:ins_B");
  const holders = await g.edges(insB, "in", { types: ["cardholderOf"] });
  assert.equal(holders.length, 1);
  assert.equal(holders[0].provenance.confidence, "confirmed");
  assert.equal((await g.getEntity(insB)).ownership.status, "unknown", "holding a card is not owning anything");
  const again = await gi.importGroups({ groups: gs, confirmations: conf, gate: { open: true }, g, sourceOf, decide });
  assert.deepEqual(again.filter(x => x.written != null).map(x => [x.group, x.written]), [["registry", 0], ["people", 0]], "a rerun writes nothing twice");
  assert.deepEqual(again.map(x => x.relationships ?? 0), [0, 0, 0, 0], "and adds no link twice");
  const dry = await gi.importGroups({ groups: gs, confirmations: conf, g, dryRun: true });
  assert.deepEqual(dry.filter(x => x.wouldWrite != null).map(x => [x.group, x.wouldWrite, x.wouldLink]), [["registry", 0, 0], ["people", 0, 0]], "a dry run after the import would write nothing");
  const fresh = store("synthetic-import-dry");
  const plannedDry = await gi.importGroups({ groups: gs, confirmations: conf, g: fresh, dryRun: true });
  assert.deepEqual(plannedDry.filter(x => x.wouldWrite != null).map(x => [x.group, x.wouldWrite]), [["registry", 4], ["people", 3]], "and on an empty graph says what it would write");
  assert.equal((await fresh.allItems()).length, 0, "a dry run writes nothing");
  assert.deepEqual(gi.duplicates(await g.allItems()).relationships, []);
  assert.deepEqual((await g.verify()).problems, []);
});

test("overlapping imports' leftovers: found from the envelopes, closed (kept in history), and a clean graph after", async () => {
  reset();
  const g = store("synthetic-overlap"), gi = require("./graphimport");
  const { newId } = require("./ids");
  const [a, b, orphan, keep, dup, other] = ["ent", "ent", "ent", "rel", "rel", "rel"].map(p => newId(p));
  const facts = [`entity:${a}`, `entity:${b}`, `entity:${orphan}`, `alias:import:${a}`, `alias:import:${b}`, `relationship:${keep}`, `relationship:${dup}`, `relationship:${other}`];
  const ctx = { ...(await ownerDecision(facts)), journalPut: undefined };
  await g.putEntity({ id: a, type: "person", label: "Synthetic A" }, ctx); await g.putEntity({ id: b, type: "credit_account", label: "Synthetic B" }, ctx);
  await g.putAlias("import", "traveler:t_a", a, ctx); await g.putAlias("import", "ins:b", b, ctx);
  await g.putRelationship({ relId: keep, type: "holds", from: a, to: b }, ctx);
  await g.putRelationship({ relId: dup, type: "holds", from: a, to: b }, ctx);          // the second run's copy
  await g.putRelationship({ relId: other, type: "uses", from: a, to: b }, ctx);         // a different link: kept
  await g.putEntity({ id: orphan, type: "bill_account", label: "Synthetic orphan" }, ctx); // no alias: the run stopped
  assert.equal(await g.hasEdge(a, "holds", b), true);
  assert.equal(await g.hasEdge(b, "holds", a), false);
  const all = await g.allItems();
  const d = gi.duplicates(all);
  assert.deepEqual(d.relationships.map(r => [r.relId, r.keeps]), [[dup, keep]]);
  assert.deepEqual(d.entities.map(e => e.entityId), [orphan]);
  const close = await ownerDecision([`relationship:${dup}`, `entity:${orphan}`]);
  await g.close("relationship", dup, "2026-12-12T18:00:00.000Z", close);
  await g.close("entity", orphan, "2026-12-12T18:00:00.000Z", { ...close, journalPut: undefined });
  const after = gi.duplicates(await g.allItems());
  assert.deepEqual([after.relationships, after.entities], [[], []]);
  assert.equal((await g.history(dup)).length, 2, "the duplicate is closed, its history kept");
  assert.equal(await g.hasEdge(a, "holds", b), true, "the first link stays");
  assert.ok((await g.edges(a, "out")).some(e => e.id === other));
  assert.deepEqual((await g.verify()).problems, []);
});

// ── Stage 3.1 closure checks and Stage 3.2 alias provenance (graphcheck.js) ─
// A read-only copy of the table as it stands: a "restored" graph.
function restoredCopy() {
  const snap = new Map([...table].map(([k, v]) => [k, structuredClone(v)]));
  return { snap, async send(c) {
    const i = c.input;
    if (c.name === "GetItem") { const it = snap.get(keyOf(i.Key)); return it ? { Item: structuredClone(it) } : {}; }
    if (c.name === "Query") return { Items: [...snap.values()].filter(it => evaluate(i.KeyConditionExpression, it, i.ExpressionAttributeNames, i.ExpressionAttributeValues)
      && evaluate(i.FilterExpression, it, i.ExpressionAttributeNames, i.ExpressionAttributeValues)).sort((a, b) => a.SK.S.localeCompare(b.SK.S)).map(x => structuredClone(x)) };
    throw new Error(`a restored copy is read-only: ${c.name}`);
  } };
}
const decisionIdsNow = () => new Set([...table.values()].filter(it => it.SK.S.startsWith("DECISION#")).map(it => it.decisionId.S));

test("closure check: a clean import verifies; a duplicate link, a missing alias or a stale confirmation is reported", async () => {
  reset();
  const g = store("synthetic-closure"), gi = require("./graphimport"), check = require("./graphcheck");
  const p = gi.plan({ events: [{ kind: "traveler", id: "t_1" }, { kind: "membership", id: "e_m1", provider: "Example Air", hasNumber: true, travelerId: "t_1" }],
    registry: { version: 1, instruments: [{ id: "ins_A", type: "credit_card", institution: "Example Bank", product: "Gold", last4: "1111", holder: "primary", creditAccount: { accountId: "e_card", line: "Gold ··1111" } }] },
    registryDecisions: [{ decisionId: "d_reg", decidedAt: "2026-12-11T00:00:00Z", instruments: ["ins_A"] }] });
  const gs = gi.groups(p);
  const conf = new Map(gs.map(x => [x.id, { status: "confirmed", hash: x.hash, decisionId: `d_${x.id}` }]));
  const before = await check.verifyImport({ plan: p, g, confirmationOf: async id => conf.get(id) });
  assert.ok(before.problems.some(x => /no alias/.test(x)), "nothing imported yet");
  await gi.importGroups({ groups: gs, confirmations: conf, gate: { open: true }, g, sourceOf: async e => ({ label: e.label }), decide: async (grp, facts) => ownerDecision(facts) });
  const ok = await check.verifyImport({ plan: p, g, confirmationOf: async id => conf.get(id) });
  assert.deepEqual(ok.problems, []);
  assert.deepEqual([ok.active.entities, ok.active.relationships, ok.aliasesResolved, ok.linksInForce], [p.entities.length, p.relationships.length, p.entities.length, p.relationships.length]);
  assert.ok(ok.rerun.every(r => !r.wouldWrite && !r.wouldLink));
  // a second copy of a planned link
  const r0 = p.relationships[0], from = await g.resolve("import", r0.from), to = await g.resolve("import", r0.to);
  const { newId } = require("./ids"), relId = newId("rel");
  await g.putRelationship({ relId, type: r0.type, from, to }, { ...(await ownerDecision([`relationship:${relId}`])) });
  const dup = await check.verifyImport({ plan: p, g, confirmationOf: async id => conf.get(id) });
  assert.ok(dup.problems.some(x => /duplicate links/.test(x)) && dup.problems.some(x => /active links/.test(x)));
  // a confirmation for an older plan
  const stale = await check.verifyImport({ plan: p, g, confirmationOf: async id => ({ ...conf.get(id), hash: "older" }) });
  assert.equal(stale.confirmationsCurrent, 0);
});

test("restore drill: a restored copy verifies and matches live item by item; tampering and a missing journal are found", async () => {
  reset();
  const g = store("synthetic-restore");
  const a = require("./ids").newId("ent");
  await g.putEntity({ id: a, type: "item", label: "Synthetic router" }, await ownerDecision([`entity:${a}`]));
  await g.putEntity({ id: a, type: "item", label: "Synthetic router", attributes: { status: "moved" }, expectedVersion: 1 }, await ownerDecision([`entity:${a}`]));
  const check = require("./graphcheck");
  const copy = restoredCopy();
  const restored = graph.graphstore({ dynamo: copy, table: "graph", household: "synthetic-restore", now: tick1, erasures });
  const same = await check.restoreCompare({ restored, live: g, decisionIds: decisionIdsNow() });
  assert.deepEqual([same.differ, same.onlyLive, same.problems, same.items === same.live], [0, 0, 0, true]);
  assert.equal(same.versions, 2, "history restored");
  // a tampered restored version, then a journal that lacks its decisions
  const k = [...copy.snap.keys()].find(x => /\|ENT#.*#V#0000002$/.test(x));
  const t = copy.snap.get(k); t.status = { S: "closed" };
  const bad = await check.restoreCompare({ restored, live: g, decisionIds: decisionIdsNow() });
  assert.equal(bad.differ, 1); assert.ok(bad.problems > 0);
  const noJournal = await check.restoreCompare({ restored: graph.graphstore({ dynamo: restoredCopy(), table: "graph", household: "synthetic-restore", now: tick1, erasures }), live: g, decisionIds: new Set() });
  assert.equal(noJournal.differ, 0);
  assert.ok(noJournal.problems > 0, "every provenance decision must be in the restored journal");
});

test("alias provenance: an alias your decision established is confirmed; a system one isn't", async () => {
  reset();
  const g = store("synthetic-aliases");
  const { newId } = require("./ids"), id = newId("ent");
  await g.putEntity({ id, type: "credit_account", label: "Synthetic Gold" }, { ...(await ownerDecision([`entity:${id}`])) });
  await g.putAlias("import", "credit:e_card|Gold", id, await ownerDecision([`alias:import:${id}`]));
  await g.putAlias("import", "credit:e_card|Gold (seen)", id, { ...system });
  assert.deepEqual(await g.resolveAlias("import", "credit:e_card|Gold"), { entityId: id, confirmed: true });
  assert.deepEqual(await g.resolveAlias("import", "credit:e_card|Gold (seen)"), { entityId: id, confirmed: false });
  assert.equal(await g.resolveAlias("import", "credit:e_card|Other"), null);
});
