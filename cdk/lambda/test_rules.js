// node --test cdk/lambda/test_rules.js -- versioned rules, learned
// preferences and the candidate miner (rules.js, rulestore.js; Phase 2
// Release C): stable ids and immutable versions, bitemporal reads, the
// three-decision threshold, the Evidence Firewall on every candidate, owner
// decisions and their journal records, concurrent versions, the one-time
// re-authorization review, suggestion-only behaviour, and a restore. The
// intel table is an in-memory stand-in that evaluates the condition,
// filter and update expressions sent; no AWS calls.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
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
const rules = require("./rules");
const evidence = require("./evidence");
const { newId, isId } = require("./ids");
const { journal, fromAttr, toAttr } = require("./journal");
const { rulestore } = require("./rulestore");

const OWNER = "owner-1";
const PK = { S: `USER#${OWNER}` };
const K = "billing@example.com|utility_bill|$";
const intel = journal(dynamo, OWNER);
let inbox = new Map();
const store = () => rulestore({ dynamo, table: "intel", owner: OWNER, intel, accountLabels: async () => ({ acct_electric: "Electric", acct_gas: "Gas" }),
  inboxRows: async () => inbox });
const plain = it => { const { PK: _p, SK: _s, ...rest } = fromAttr({ M: it }); return rest; };
const items = prefix => [...table.values()].filter(it => it.SK.S.startsWith(prefix)).map(plain);
const reset = () => { table = new Map(); failTransactions = false; };

// Journal decisions as the journal stores them (plain), and their EVID# refs.
let n = 0;
const at = (days, minutes = 0) => new Date(Date.UTC(2026, 10, 1) + days * 864e5 + minutes * 60000).toISOString();
const decision = (over = {}) => {
  const id = `d_${String(++n).padStart(6, "0")}`;
  const decidedAt = over.decidedAt || at(n);
  const itemId = over.itemId || `item-${n}`;
  return { decisionId: id, itemId, action: "approve-to-utility", outcome: "approved", actor: "owner", trusted: true, decidedAt, recordedAt: decidedAt,
    evidence: { historyKey: K, itemId, receivedAt: decidedAt, eventType: "utility_bill" }, result: { choice: { utilityAccountId: "acct_electric" } }, ...over };
};
const electric = { choice: { utilityAccountId: "acct_electric" } };
// Seed the journal and the evidence index (folded, as a rebuild would).
function seed(decisions) {
  for (const d of decisions) {
    const sk = `DECISION#${d.decidedAt}#${d.decisionId}`;
    table.set(`${PK.S}|${sk}`, { PK, SK: { S: sk }, ...toAttr(d).M });
  }
  table.set(`${PK.S}|EVIDGEN`, { PK, SK: { S: "EVIDGEN" }, current: { S: "g0001" }, seq: { N: "1" } });
  for (const rec of evidence.fold(decisions).values())
    table.set(`${PK.S}|EVID#g0001#${rec.historyKey}`, { PK, SK: { S: `EVID#g0001#${rec.historyKey}` }, gen: { S: "g0001" }, historyKey: { S: rec.historyKey },
      approved: { N: String(rec.approved) }, rejected: { N: String(rec.rejected) }, refs: toAttr(rec.refs), builtThrough: { S: rec.builtThrough } });
}
const mineFrom = (decisions, existing = new Map(), config = {}) => {
  const recs = [...evidence.fold(decisions).values()];
  return rules.mine({ records: recs, decisions: new Map(decisions.map(d => [d.decisionId, d])), rules: existing, labels: { acct_electric: "Electric" }, config });
};
const owner = (decisionId = "d_owner") => ({ actor: "owner", decisionId });
const scope = { historyKey: K };
const bill = { kind: "bill", target: { type: "utility", id: "acct_electric" } };

// ── Identity and versions ──────────────────────────────────────────────────
test("rule ids are typed, sortable by time and never repeat", () => {
  const a = newId("rul", Date.parse("2026-01-01")), b = newId("rul", Date.parse("2026-06-01"));
  assert.ok(isId(a, "rul") && isId(b, "rul") && !isId(a, "ent"));
  assert.ok(a < b);
  assert.equal(new Set(Array.from({ length: 2000 }, () => newId("rul"))).size, 2000);
  assert.throws(() => newId("rule"));
});

test("only an owner decision moves a rule to suggested; the miner and agents can only propose", () => {
  const ctx = { ruleId: newId("rul"), now: at(1) };
  const cand = rules.nextVersion(null, "propose", { scope, action: bill }, { ...ctx, actor: "system:miner" });
  assert.equal(cand.status, "candidate");
  assert.deepEqual(cand.authority, { level: "none" });
  const agent = rules.nextVersion(null, "propose", { scope, action: bill }, { ...ctx, actor: "agent:mail-01" });
  assert.equal(agent.status, "candidate");
  for (const actor of ["system:miner", "agent:mail-01", "automatic", "system"])
    assert.throws(() => rules.nextVersion(cand, "accept", {}, { ...ctx, actor, decisionId: "d_x" }), /Only your own recorded decision/, actor);
  assert.throws(() => rules.nextVersion(cand, "accept", {}, { ...ctx, actor: "owner" }), /Only your own recorded decision/, "owner without a decision");
  assert.throws(() => rules.nextVersion(null, "author", { scope, action: bill }, { ...ctx, actor: "agent:mail-01", decisionId: "d_x" }), /Only your own/);
  assert.throws(() => rules.nextVersion(null, "propose", { scope, action: bill }, { ...ctx, actor: "owner" }), /Only the miner or an agent/);
  const ok = rules.nextVersion(cand, "accept", {}, { ...ctx, actor: "owner", decisionId: "d_1" });
  assert.equal(ok.status, "suggested");
  assert.deepEqual(ok.authority, { level: "explicit", decisionId: "d_1", by: "owner" });
  assert.equal(ok.provenance.trusted, false, "a rule is never evidence");
});

test("promotion to active and automatic execution are refused in Release C", () => {
  assert.equal(rules.ACTIVATION_ENABLED, false);
  const ctx = { ruleId: newId("rul"), now: at(1) };
  const s = rules.nextVersion(null, "author", { scope, action: { kind: "dismiss" } }, { ...ctx, ...owner() });
  assert.throws(() => rules.nextVersion(s, "promote", {}, { ...ctx, ...owner() }), /Release D\/E/);
  assert.equal(rules.verifyRules({ heads: [], versions: [{ ...s, status: "active" }] }).problems.some(p => /active before activation/.test(p)), true);
});

test("versions are immutable, hash-chained, and a change of scope or action changes the bound hash", () => {
  const ctx = { ruleId: newId("rul"), now: at(1) };
  const v1 = rules.nextVersion(null, "author", { scope, action: bill }, { ...ctx, ...owner("d_1") });
  const frozen = JSON.stringify(v1);
  const v2 = rules.nextVersion(v1, "modify", { scope: { ...scope, amountMax: 200 }, action: bill }, { ...ctx, ...owner("d_2"), now: at(2) });
  assert.equal(JSON.stringify(v1), frozen, "the old version is untouched");
  assert.equal(v2.version, 2);
  assert.equal(v2.prevHash, v1.hash);
  assert.notEqual(v2.scopeHash, v1.scopeHash);
  assert.equal(rules.hashOf(v2), v2.hash);
  const v3 = rules.nextVersion(v2, "modify", { scope: v2.scope, action: bill, note: "same content" }, { ...ctx, ...owner("d_3"), now: at(3) });
  assert.equal(v3.scopeHash, v2.scopeHash, "the same scope and action keep the bound hash");
  assert.deepEqual(rules.verifyRules({ heads: [rules.headOf(v3)], versions: [v1, v2, v3] }).problems, []);
});

test("owner-authored rules are told apart from evidence-learned ones", () => {
  const ctx = { ruleId: newId("rul"), now: at(1) };
  const learned = rules.nextVersion(null, "propose", { scope, action: bill, evidence: { decisionIds: ["d_a"] } }, { ...ctx, actor: "system:miner" });
  assert.equal(learned.origin, "learned");
  assert.equal(learned.provenance.source, "derived");
  const accepted = rules.nextVersion(learned, "accept", {}, { ...ctx, ...owner() });
  assert.equal(accepted.origin, "learned", "accepting keeps what it was learned from");
  assert.deepEqual(accepted.evidence, learned.evidence);
  const changed = rules.nextVersion(learned, "modify", { scope, action: { kind: "bill", target: { type: "utility", id: "acct_gas" } } }, { ...ctx, ...owner() });
  assert.equal(changed.origin, "owner", "a different action than the evidence shows is yours, not learned");
  const narrowed = rules.nextVersion(learned, "modify", { scope: { ...scope, amountMax: 500 }, action: bill }, { ...ctx, ...owner() });
  assert.equal(narrowed.origin, "owner");
  const written = rules.nextVersion(null, "author", { scope, action: bill }, { ...ctx, ...owner() });
  assert.equal(written.origin, "owner");
  assert.equal(written.provenance.source, "owner");
});

test("consequential kinds are classed so and can only be suggested", () => {
  for (const k of ["approve", "update", "cancel", "book_draft", "trip"]) assert.equal(rules.riskOf(k), "consequential", k);
  for (const k of ["dismiss", "bill", "loyalty", "trip_cost"]) assert.equal(rules.riskOf(k), "low", k);
  assert.throws(() => rules.normAction({ kind: "pay_bill" }), /unknown action/);
  assert.throws(() => rules.normAction({ kind: "dismiss", target: { type: "utility", id: "x" } }), /takes no/);
});

// ── Bitemporal ─────────────────────────────────────────────────────────────
test("bitemporal: the version in force on a date, as known at a later date", () => {
  const ruleId = newId("rul");
  const v1 = rules.nextVersion(null, "author", { scope, action: bill, validFrom: "2026-01-01T00:00:00.000Z" }, { ruleId, ...owner("d_1"), now: "2026-01-05T00:00:00.000Z" });
  const v2 = rules.nextVersion(v1, "modify", { scope: { ...scope, amountMax: 100 }, action: bill, validFrom: "2026-03-01T00:00:00.000Z" }, { ruleId, ...owner("d_2"), now: "2026-03-02T00:00:00.000Z" });
  const v3 = rules.nextVersion(v2, "retire", { validTo: "2026-05-01T00:00:00.000Z" }, { ruleId, ...owner("d_3"), now: "2026-05-02T00:00:00.000Z" });
  const vs = [v1, v2, v3];
  const q = (validAt, knownAt) => rules.ruleAt(vs, { validAt, knownAt }, "2026-12-01T00:00:00.000Z");
  assert.deepEqual([q("2026-02-01T00:00:00.000Z").version, q("2026-02-01T00:00:00.000Z").inForce], [1, true], "February: the first version");
  assert.deepEqual([q("2026-04-01T00:00:00.000Z").version, q("2026-04-01T00:00:00.000Z").inForce], [3, true], "April: retired later, but in force then");
  assert.equal(q("2026-04-01T00:00:00.000Z").rule.scope.amountMax, 100);
  assert.equal(q("2026-06-01T00:00:00.000Z").inForce, false, "June: retired");
  assert.equal(q("2026-06-01T00:00:00.000Z", "2026-04-01T00:00:00.000Z").inForce, true, "as known in April, still in force in June");
  assert.equal(q("2026-04-01T00:00:00.000Z", "2026-02-01T00:00:00.000Z").rule.scope.amountMax, null, "as known in February, April had no limit yet");
  assert.equal(q("2025-12-01T00:00:00.000Z").version, null, "before it existed");
});

// ── History, confidence and authorization stay apart ───────────────────────
test("authorization expiry changes no history or confidence, and decay changes no authorization", () => {
  const ruleId = newId("rul");
  const v = rules.nextVersion(null, "author", { scope, action: bill }, { ruleId, ...owner(), now: at(1) });
  assert.deepEqual(rules.authorization(v), { state: "none", expiresAt: null }, "a suggested rule holds no authorization");
  const active = { ...v, status: "active", authorizationExpiresAt: at(10) };   // shape Release D will write
  assert.equal(rules.authorization(active, at(5)).state, "valid");
  assert.equal(rules.authorization(active, at(11)).state, "expired");
  assert.equal(rules.hashOf(v), v.hash, "reading authorization writes nothing");
  const rec = evidence.fold([decision({ decidedAt: at(1) })]).get(K);
  assert.ok(evidence.confidence(rec, Date.parse(at(400))).approved < evidence.confidence(rec, Date.parse(at(2))).approved, "confidence decays");
  assert.equal(rules.authorization(active, at(5)).state, "valid", "decay leaves authorization alone");
  assert.equal(rec.approved, 1, "and history");
});

test("no rule record ever carries the TTL attribute", () => {
  const v = rules.nextVersion(null, "author", { scope, action: bill }, { ruleId: newId("rul"), ...owner(), now: at(1) });
  assert.equal("expiresAt" in v, false);
  assert.equal("expiresAt" in rules.headOf(v), false);
  assert.equal(v.authorizationExpiresAt, null, "authorization uses authorizationExpiresAt, set only at promotion");
  assert.equal(rules.verifyRules({ heads: [], versions: [{ ...v, expiresAt: 1 }] }).problems.some(p => /expiresAt/.test(p)), true);
});

// ── The miner ──────────────────────────────────────────────────────────────
test("three independent, agreeing owner decisions propose a candidate, explained from the journal", () => {
  const ds = [decision({ decidedAt: at(3) }), decision({ decidedAt: at(31) }), decision({ decidedAt: at(38) })];
  const { ops } = mineFrom(ds);
  assert.equal(ops.length, 1);
  const [op] = ops;
  assert.equal(op.op, "propose");
  assert.deepEqual(op.action, { kind: "bill", target: { type: "utility", id: "acct_electric", segment: null, label: "Electric" } });
  assert.deepEqual(op.evidence.decisionIds, ds.map(d => d.decisionId));
  assert.equal(op.explanation.text, "You approved 3 of 3 utility bill emails from billing@example.com with an amount, filed to Electric, on 4 Nov 2026, 2 Dec 2026 and 9 Dec 2026.");
  assert.deepEqual(op.explanation.refs.map(r => [r.decisionId, r.at]), ds.map(d => [d.decisionId, d.decidedAt]), "each date links to its journal decision");
});

test("two decisions never produce a candidate, and the threshold can't go below three", () => {
  assert.equal(mineFrom([decision(), decision()]).ops.length, 0);
  assert.equal(mineFrom([decision(), decision(), decision()], new Map(), { minAgreeing: 1 }).ops.length, 1, "minAgreeing 1 still needs 3");
  assert.equal(mineFrom([decision(), decision(), decision()], new Map(), { minAgreeing: 4 }).ops.length, 0, "but can be raised");
});

test("dependent decisions don't count: the same burst, the same item, merged duplicates and retries", () => {
  const burst = [decision({ decidedAt: at(50, 0) }), decision({ decidedAt: at(50, 10) }), decision({ decidedAt: at(50, 20) })];
  assert.equal(mineFrom(burst).ops.length, 0, "within an hour of each other");
  const same = [decision({ decidedAt: at(60), itemId: "one" }), decision({ decidedAt: at(61), itemId: "one" }), decision({ decidedAt: at(62), itemId: "one" })];
  assert.equal(mineFrom(same).ops.length, 0, "one Inbox item (a merged duplicate, a retry)");
  const d = decision({ decidedAt: at(70) });
  assert.equal(mineFrom([d, d, d, decision({ decidedAt: at(71) })]).ops.length, 0, "one decision id counts once");
});

test("one unresolved contradiction blocks a candidate; three newer agreeing decisions resolve it", () => {
  const before = [decision({ decidedAt: at(80) }), decision({ decidedAt: at(81) })];
  const contra = decision({ decidedAt: at(82), outcome: "rejected", action: "reject", result: {} });
  const after2 = [decision({ decidedAt: at(83) }), decision({ decidedAt: at(84) })];
  assert.equal(mineFrom([...before, contra, ...after2]).ops.length, 0, "a rejection after the first of the three");
  const after3 = [...after2, decision({ decidedAt: at(85) })];
  const { ops } = mineFrom([...before, contra, ...after3]);
  assert.equal(ops.length, 1);
  assert.deepEqual(ops[0].evidence.decisionIds, after3.map(x => x.decisionId), "only the decisions after it");
  assert.match(ops[0].explanation.text, /You approved 5 of 6 .* You decided otherwise on 22 Jan 2027, before these\./);
  const gas = decision({ decidedAt: at(86), result: { choice: { utilityAccountId: "acct_gas" } } });
  assert.equal(mineFrom([...before, contra, ...after3, gas]).ops.length, 0, "a filing to another account disagrees");
});

test("an undo blocks a candidate", () => {
  const ds = [decision({ decidedAt: at(90) }), decision({ decidedAt: at(91) }), decision({ decidedAt: at(92) })];
  const undo = { decisionId: "d_undo", itemId: ds[2].itemId, action: "undo", outcome: "undone", actor: "owner", trusted: true, decidedAt: at(93), recordedAt: at(93),
    supersedes: { decisionId: ds[2].decisionId, historyKey: K, outcome: "approved", eligible: true }, evidence: {}, result: {} };
  const journalView = [ds[0], ds[1], { ...ds[2], supersededBy: "d_undo" }, undo];
  assert.equal(mineFrom(journalView).ops.length, 0);
});

test("the Evidence Firewall runs on every candidate: automatic, system, agent and legacy decisions are never positive evidence", () => {
  const good = [decision({ decidedAt: at(100) }), decision({ decidedAt: at(101) })];
  for (const [why, over] of [["automatic", { actor: "automatic", trusted: false }], ["system", { actor: "system", trusted: false }],
    ["agent", { actor: "agent:mail-01", trusted: false }], ["legacy_unknown", { actor: "legacy_unknown", trusted: false, legacy: true }],
    ["a recognizer", { autoRecognizer: "duplicate" }], ["a reviewed acknowledgement", { action: "reviewed", outcome: "reviewed" }]]) {
    const third = decision({ decidedAt: at(102), ...over });
    assert.equal(mineFrom([...good, third]).ops.length, 0, why);
  }
  // A forged index reference: an EVID# ref whose journal decision isn't eligible.
  const ds = [...good, decision({ decidedAt: at(103) })];
  const recs = [...evidence.fold(ds).values()];
  const journalSays = new Map(ds.map(d => [d.decisionId, d]));
  journalSays.set(ds[2].decisionId, { ...ds[2], actor: "automatic", trusted: false });
  const r = rules.mine({ records: recs, decisions: journalSays, rules: new Map() });
  assert.equal(r.ops.length, 0);
  assert.equal(r.report.dropped, 1);
  journalSays.delete(ds[2].decisionId);
  assert.equal(rules.mine({ records: recs, decisions: journalSays, rules: new Map() }).ops.length, 0, "a ref with no journal decision");
});

test("mining respects your decisions: suggested rules are never touched; deferred and rejected need newer evidence", () => {
  const ds = [decision({ decidedAt: at(110) }), decision({ decidedAt: at(111) }), decision({ decidedAt: at(112) })];
  const [op] = mineFrom(ds).ops;
  const ctx = { ruleId: newId("rul"), now: at(113) };
  const cand = rules.nextVersion(null, "propose", op, { ...ctx, actor: "system:miner" });
  const key = cand.patternKey;
  assert.equal(mineFrom(ds, new Map([[key, cand]])).ops.length, 0, "the same evidence: nothing to write");
  const later = [...ds, decision({ decidedAt: at(120) })];
  assert.equal(mineFrom(later, new Map([[key, cand]])).ops[0].op, "refresh", "new evidence refreshes a candidate");
  const suggested = rules.nextVersion(cand, "accept", {}, { ...ctx, ...owner() });
  assert.equal(mineFrom(later, new Map([[key, suggested]])).ops.length, 0, "never over your accepted rule");
  const deferred = rules.nextVersion(cand, "defer", {}, { ...ctx, ...owner() });
  assert.equal(mineFrom(ds, new Map([[key, deferred]])).ops.length, 0, "Not now: quiet");
  assert.equal(mineFrom(later, new Map([[key, deferred]])).ops[0].op, "refresh", "until new evidence arrives");
  const rejected = rules.nextVersion(cand, "reject", {}, { ...ctx, ...owner() });
  assert.equal(mineFrom(later, new Map([[key, rejected]])).ops.length, 0, "one newer decision isn't enough after a rejection");
  const three = [...ds, decision({ decidedAt: at(130) }), decision({ decidedAt: at(131) }), decision({ decidedAt: at(132) })];
  assert.equal(mineFrom(three, new Map([[key, rejected]])).ops[0].op, "refresh", "three newer are");
  const contra = [...ds, decision({ decidedAt: at(140), outcome: "rejected", action: "reject", result: {} })];
  assert.deepEqual(mineFrom(contra, new Map([[key, cand]])).ops.map(o => o.op), ["withdraw"], "a proposal the evidence stopped supporting is withdrawn");
  assert.deepEqual(mineFrom(contra, new Map([[key, suggested]])).ops, [], "but never your accepted rule (safeguards are Release D)");
});

// ── The re-authorization review ────────────────────────────────────────────
test("the review lists what automation did, apart from recognitions, and never as evidence", () => {
  const auto = (over) => decision({ actor: "automatic", trusted: false, autoKind: "dismiss", outcome: "rejected", action: "reject", ...over });
  const ds = [auto({ legacy: true }), auto({ legacy: true }), auto({}), auto({ autoKind: "bill", outcome: "approved", action: "approve-to-utility", evidence: { historyKey: "x@example.com|unknown|$" } }),
    auto({ autoRecognizer: "duplicate", evidence: { historyKey: "dup@example.com|unknown|$" } }), decision({})];
  const r = rules.reauthPatterns(ds);
  assert.deepEqual(r.patterns.map(p => [p.historyKey, p.autoKind, p.count, p.legacy, p.live]), [[K, "dismiss", 3, 2, 1], ["x@example.com|unknown|$", "bill", 1, 0, 1]]);
  assert.deepEqual(r.recognized.map(p => [p.recognizer, p.count]), [["duplicate", 1]]);
  assert.equal(r.patterns[0].decision, null);
  for (const d of ds.filter(d => d.actor === "automatic")) assert.equal(evidence.eligible(d), false);
  const kept = rules.nextVersion(null, "author", { scope, action: { kind: "dismiss" }, reauth: { historyKey: K, autoKind: "dismiss" } }, { ruleId: newId("rul"), ...owner(), now: at(1) });
  assert.equal(rules.reauthPatterns(ds, new Map([[kept.patternKey, kept]])).patterns[0].decision.status, "suggested");
});

// ── The store ──────────────────────────────────────────────────────────────
test("a change lands with its journal decision in one transaction; rule decisions are never evidence", async () => {
  reset();
  const s = store();
  const v = await s.change(null, "author", { scope, action: bill, explanation: { text: "You wrote this." } }, { actor: "owner" });
  const decs = items("DECISION#");
  assert.equal(decs.length, 1);
  assert.equal(decs[0].decisionId, v.authority.decisionId);
  assert.deepEqual([decs[0].action, decs[0].outcome, decs[0].actor, decs[0].category, decs[0].result.ruleId], ["rule-author", "authored", "owner", "rules", v.ruleId]);
  assert.equal(evidence.eligible(decs[0]), false);
  assert.equal(evidence.effectOf(decs[0]), null);
  assert.deepEqual(items("RULE#").map(h => [h.ruleId, h.version, h.status]), [[v.ruleId, 1, "suggested"]]);
  assert.equal(items("RULEKEY#")[0].ruleId, v.ruleId);
  const rej = await s.change(v.ruleId, "retire", {}, { actor: "owner", expectedVersion: 1 });
  assert.equal(items("DECISION#").find(d => d.decisionId === rej.authority.decisionId).outcome, "retired");
  await assert.rejects(() => intel.decisionPut({ action: "rule-x", outcome: "rejected", actor: "owner", trusted: true, category: "rules" }), /can't have outcome/);
  assert.deepEqual((await s.verify()).problems, []);
});

test("concurrent version writes: exactly one wins, and the loser records no decision", async () => {
  reset();
  const s = store();
  const v1 = await s.change(null, "author", { scope, action: bill }, { actor: "owner" });
  const tries = await Promise.allSettled([
    s.change(v1.ruleId, "modify", { scope: { ...scope, amountMax: 100 }, action: bill }, { actor: "owner", expectedVersion: 1 }),
    s.change(v1.ruleId, "modify", { scope: { ...scope, amountMax: 200 }, action: bill }, { actor: "owner", expectedVersion: 1 }),
    s.change(v1.ruleId, "retire", {}, { actor: "owner", expectedVersion: 1 }),
  ]);
  assert.equal(tries.filter(t => t.status === "fulfilled").length, 1);
  for (const t of tries.filter(t => t.status === "rejected")) assert.equal(t.reason.status, 409);
  assert.equal(items("RULEV#").length, 2);
  assert.equal(items("DECISION#").length, 2, "the losers' decisions never landed");
  const stale = await s.change(v1.ruleId, "retire", {}, { actor: "owner", expectedVersion: 1 }).catch(e => e);
  assert.equal(stale.status, 409, "a stale expectedVersion is refused");
  assert.deepEqual((await s.verify()).problems, []);
});

test("refused changes write nothing: capture off, the journal down, an agent accepting", async () => {
  reset();
  const s = store();
  const cand = await s.change(null, "propose", { scope, action: bill, evidence: { decisionIds: [] } }, { actor: "agent:mail-01" });
  const before = table.size;
  table.set(`${PK.S}|INTELCONFIG`, { PK, SK: { S: "INTELCONFIG" }, capture: { BOOL: false } });
  const off = await s.change(cand.ruleId, "accept", {}, { actor: "owner", expectedVersion: 1 }).catch(e => e);
  assert.equal(off.status, 409);
  table.delete(`${PK.S}|INTELCONFIG`);
  assert.equal(table.size, before);
  failTransactions = true;
  await assert.rejects(() => s.change(cand.ruleId, "accept", {}, { actor: "owner", expectedVersion: 1 }));
  failTransactions = false;
  assert.equal(table.size, before);
  const agent = await s.change(cand.ruleId, "accept", {}, { actor: "agent:mail-01", expectedVersion: 1 }).catch(e => e);
  assert.equal(agent.status, 403);
  assert.equal(table.size, before, "nothing recorded for a refused change");
  const dup = await s.change(null, "author", { scope, action: bill }, { actor: "owner" }).catch(e => e);
  assert.equal(dup.status, 409, "one rule per pattern and action");
  assert.equal(dup.extra.ruleId, cand.ruleId);
});

test("mining in the store: candidates only, idempotent, and concurrent runs make one rule", async () => {
  reset();
  const ds = [decision({ decidedAt: at(200) }), decision({ decidedAt: at(201) }), decision({ decidedAt: at(202) })];
  seed(ds);
  const s = store();
  const [a, b] = await Promise.all([s.mine(), s.mine()]);
  assert.equal(a.wrote.propose + b.wrote.propose, 1);
  const heads = items("RULE#");
  assert.equal(heads.length, 1);
  assert.equal(heads[0].status, "candidate");
  const cand = items("RULEV#")[0];
  assert.deepEqual(cand.authority, { level: "none" });
  assert.equal(items("DECISION#").find(d => d.decisionId === cand.change.decisionId).actor, "system:miner");
  const again = await s.mine();
  assert.deepEqual(again.wrote, { propose: 0, refresh: 0, withdraw: 0 });
  const sched = await s.mine({ scheduled: true });
  assert.equal(sched.wrote.propose, 0);
  assert.equal((await s.mine({ scheduled: true })).skipped, "ran within the hour");
  const view = await s.overview();
  assert.equal(view.suggestions.length, 1);
  assert.equal(view.suggestions[0].evidenceNow.supported, true);
  assert.equal(view.activation, false);
});

test("routes: accept, modify, defer, reject and retire record your decisions; promotion is refused", async () => {
  reset();
  seed([decision({ decidedAt: at(300) }), decision({ decidedAt: at(301) }), decision({ decidedAt: at(302) })]);
  const s = store();
  await s.mine();
  const id = items("RULE#")[0].ruleId;
  const post = (p, body) => s.handle("POST", `/pending/rules/${p}`, body, {});
  assert.equal((await post(`${id}/accept`, {})).status, 400, "expectedVersion is required");
  assert.equal((await post(`${id}/defer`, { expectedVersion: 1 })).body.status, "deferred");
  const mod = await post(`${id}/modify`, { expectedVersion: 2, scope: { amountMax: 300 } });
  assert.equal(mod.body.status, "suggested");
  assert.equal(mod.body.origin, "owner");
  assert.equal(mod.body.scope.amountMax, 300);
  assert.equal(mod.body.action.target.id, "acct_electric", "unchanged parts carry over");
  const promote = await post(`${id}/promote`, { expectedVersion: 3 });
  assert.equal(promote.status, 403);
  assert.equal((await post(`${id}/retire`, { expectedVersion: 3 })).body.status, "retired");
  const detail = await s.handle("GET", `/pending/rules/${id}`, null, { validAt: at(301) });
  assert.equal(detail.status, 200);
  assert.deepEqual(detail.body.versions.map(v => v.status), ["candidate", "deferred", "suggested", "retired"]);
  assert.deepEqual(detail.body.authorization, { state: "none", expiresAt: null });
  assert.equal(items("DECISION#").filter(d => d.category === "rules" && d.actor === "owner").length, 3);
  assert.equal(items("RULE").some(r => "expiresAt" in r), false);
  const wrote = await s.handle("POST", "/pending/rules", { scope: { historyKey: "news@example.com|unknown|" }, action: { kind: "dismiss" } }, {});
  assert.equal(wrote.status, 201);
  assert.equal(wrote.body.origin, "owner");
});

test("the review is grouped by domain, sender, action and destination, with examples kept after the Inbox rows expire", async () => {
  reset();
  assert.deepEqual(rules.senderOf("alerts@notification.capitalone.com/amazon|unknown|$"), { domain: "capitalone.com", sender: "alerts@notification.capitalone.com", merchant: "amazon", forwarded: false });
  assert.equal(rules.senderOf("news@mail.example.co.uk|unknown|").domain, "example.co.uk");
  assert.equal(rules.senderOf("fwd/apple|unknown|$").domain, "forwarded by you");
  const auto = (over) => decision({ actor: "automatic", trusted: false, autoKind: "bill", legacy: true, ...over });
  const ds = [auto({ decidedAt: at(500) }), auto({ decidedAt: at(501) }), auto({ decidedAt: at(502) }), auto({ decidedAt: at(503) })];
  seed(ds);
  inbox = new Map(ds.slice(1).map((d, i) => [d.itemId, { title: `Bill ${i}`, vendor: "Example Power", amount: 40 + i, choice: { utilityAccountId: i < 2 ? "acct_electric" : "acct_gas" } }]));
  const s = store();
  const prep = await s.prepareReview();
  assert.deepEqual([prep.patterns, prep.itemsFound, prep.written], [1, 3, 1]);
  assert.equal((await s.prepareReview()).written, 0, "nothing new: nothing written");
  inbox = new Map();   // the Inbox rows expire
  assert.equal((await s.prepareReview()).written, 0, "an emptier look never overwrites the snapshot");
  const [p] = (await s.overview()).review.patterns;
  assert.deepEqual([p.domain, p.sender, p.autoKind, p.count], ["example.com", "billing@example.com", "bill", 4]);
  assert.deepEqual(p.context.destinations.map(d => [d.label, d.count]), [["Electric", 2], ["Gas", 1]]);
  assert.deepEqual(p.context.examples.map(e => e.title), ["Bill 2", "Bill 1", "Bill 0"], "newest, middle, oldest");
  assert.equal(p.last, ds[3].decidedAt);
  assert.equal(p.decision, null, "preparing decides nothing");
  assert.equal(items("RULE").filter(r => !("derived" in r)).length, 0, "no rule, no head, no key");
  assert.equal(items("DECISION#").filter(d => d.category === "rules").length, 0, "and no decision");
  // Where an action went when no account was picked: what it changed.
  const viaUndo = rules.reviewContext([ds[0], ds[1]], new Map([[ds[0].itemId, { targets: [{ id: "ledger:0212", label: "Card spending ··0212" }], summary: "File $74" }],
    [ds[1].itemId, { targets: [{ id: "acct_gas" }] }]]), { acct_gas: "Gas" });
  assert.deepEqual(viaUndo.destinations.map(d => [d.id, d.label]), [["ledger:0212", "Card spending ··0212"], ["acct_gas", "Gas"]]);
  assert.equal(viaUndo.examples.find(e => e.decisionId === ds[0].decisionId).did, "File $74");
  assert.equal((await s.handle("POST", "/pending/rules/review", { decision: "keep", items: [{ historyKey: K, autoKind: "bill" }] }, {})).status, 404,
    "per-pattern keep/stop is retired: the consolidated review (test_families.js) replaces it");
});

test("Release C never changes how the Inbox decides: planning and the automatic run don't read rules", () => {
  const src = fs.readFileSync(path.join(__dirname, "pending.js"), "utf8");
  const body = name => { const i = src.indexOf(`function ${name}(`); return src.slice(i, src.indexOf("\n}\n", i)); };
  for (const fn of ["planApproval", "basePlan", "applyHistory", "autoRun", "shadowPlan", "firewallHistory"])
    assert.doesNotMatch(body(fn), /rulesStore|rulestore|require\("\.\/rules"\)/, fn);
});

test("restore: rules, their decisions and the evidence index come back whole from an export", async () => {
  reset();
  const ds = [decision({ decidedAt: at(400) }), decision({ decidedAt: at(401) }), decision({ decidedAt: at(402) })];
  seed(ds);
  const s = store();
  await s.mine();
  const id = items("RULE#")[0].ruleId;
  await s.change(id, "accept", {}, { actor: "owner", expectedVersion: 1 });
  await s.change(null, "author", { scope: { historyKey: "news@example.com|unknown|" }, action: { kind: "dismiss" } }, { actor: "owner" });
  // An export is DynamoDB JSON, one item per line; import it into an empty table.
  const exported = [...table.values()].map(it => JSON.stringify({ Item: it })).join("\n");
  const before = JSON.stringify(await s.overview());
  table = new Map(exported.split("\n").map(l => { const it = JSON.parse(l).Item; return [keyOf(it), it]; }));
  const restored = await s.verify();
  assert.deepEqual(restored.problems, []);
  assert.deepEqual([restored.rules, restored.versions], [2, 3]);
  assert.equal(JSON.stringify(await s.overview()), before, "the same rules, suggestions and review");
  assert.deepEqual((await intel.compareEvidence()).mismatched, [], "the index still equals a fold of the restored journal");
  // Tampering after the fact is caught.
  const vkey = [...table.keys()].find(k => k.includes("RULEV#"));
  table.get(vkey).status = { S: "active" };
  assert.ok((await s.verify()).problems.length > 0);
});

// ── Release C.1: consolidated rules (families.js) ──────────────────────────
const families = require("./families");
const REGISTRY = require("./instruments").validate([
  { id: "ins_01JZZZZZZZZZZZZZZZZZZZZZZA", type: "credit_card", institution: "Example Bank", product: "Gold", last4: "1111", holder: "primary", creditAccount: { accountId: "acct_card", line: "Gold ··1111" } },
  { id: "ins_01JZZZZZZZZZZZZZZZZZZZZZZB", type: "credit_card", institution: "Example Bank", product: "Gold", last4: "2222", holder: "second cardholder", creditAccount: { accountId: "acct_card", line: "Gold ··1111" } },
  { id: "ins_01JZZZZZZZZZZZZZZZZZZZZZZC", type: "credit_card", form: "virtual", institution: "Example Bank", product: "Gold", last4: "6000", holder: "primary", creditAccount: { accountId: "acct_card", line: "Gold ··1111" },
    parentId: "ins_01JZZZZZZZZZZZZZZZZZZZZZZA", purpose: { merchant: "Apple", lines: ["Care Plan"] } },
  { id: "ins_01JZZZZZZZZZZZZZZZZZZZZZZD", type: "credit_card", institution: "Example Bank", product: "Silver", last4: "3333", holder: "primary", creditAccount: { accountId: "acct_card", line: "Silver ··3333" } }]);
const fstore = (over = {}) => rulestore({ dynamo, table: "intel", owner: OWNER, intel, inboxRows: async () => inbox,
  accounts: async () => [{ id: "acct_card", type: "utility_account", label: "Example Card", cardPayments: true, lines: ["Gold", "Blue"] }, { id: "acct_electric", type: "utility_account", label: "Electric" },
    { id: "acct_rewards", type: "loyalty_account", label: "Example Rewards" },
    { id: "acct_apple", type: "utility_account", label: "Apple Subscriptions", provider: "Apple Subscriptions", billLines: ["Care Plan", "Cloud Storage"] },
    { id: "acct_stream", type: "utility_account", label: "Streamer", provider: "Streamer", billLines: ["Basic"] },
    { id: "acct_revenue", type: "utility_account", label: "Apple App Revenue", provider: "Apple App Revenue", direction: "income", billLines: ["App"] }],
  instrumentList: async () => ({ list: REGISTRY, version: 2 }),
  cardsSeen: async () => [{ last4: "1111", holders: ["1111"], rows: 40, last: "2026-12-01" }, { last4: "2222", holders: ["2222"], rows: 5, last: "2026-12-01" }], ...over });
const auto = (over) => decision({ actor: "automatic", trusted: false, legacy: true, ...over });
const CARD = "alerts@notification.example-bank.com";

test("historical decisions sort into the twelve families by what automation did", () => {
  const f = (over, row) => families.familyOf(auto(over), row);
  assert.equal(f({ autoKind: "dismiss", evidence: { historyKey: "home|task|" } }), "A1");
  assert.equal(f({ autoKind: "dismiss", evidence: { historyKey: "no-reply@sns.amazonaws.com|unknown|" } }), "A1");
  assert.equal(f({ autoKind: "bill", evidence: { historyKey: "x@notification.capitalone.com/grocer|unknown|$" } }, { summary: "📒 Add $5 at Grocer to card spending" }), "P1");
  assert.equal(f({ autoKind: "bill", evidence: { historyKey: "x@notification.capitalone.com/grocer|unknown|$" } }, null), "P1", "a card alert whose row is gone");
  assert.equal(f({ autoKind: "bill", evidence: { historyKey: "x@notification.capitalone.com/streamer|unknown|$" } }, { summary: "💵 Add $4.99 to Streaming" }), "P3");
  assert.equal(f({ autoKind: "bill", evidence: { historyKey: "x@notification.capitalone.com/capital one|utility_bill|$" } }, { summary: "💳 Card payment" }), "R1");
  assert.equal(f({ autoKind: "bill", evidence: { historyKey: "fidelity.alerts@fidelity.com|unknown|$" } }, { summary: "💳 Card payment" }), "R2");
  assert.equal(f({ autoKind: "bill", evidence: { historyKey: K } }, { summary: "💵 Add $40 to Electric" }), "R3");
  assert.equal(f({ autoKind: "loyalty", evidence: { historyKey: "x@rewards.example.com|loyalty_statement|" } }), "R4");
  assert.equal(f({ autoKind: "dismiss", evidence: { historyKey: K } }, { summary: "🔁 $40 is already filed" }), "P2");
  assert.equal(f({ autoKind: "dismiss", evidence: { historyKey: "x@example.com|unknown|" } }, { title: "New device signed in", summary: "🚫" }), "A2");
  assert.equal(f({ autoKind: "dismiss", evidence: { historyKey: "x@example.com|unknown|" } }, { title: "Payment Information Required", summary: "🚫" }), "A3");
  assert.equal(f({ autoKind: "dismiss", evidence: { historyKey: "x@example.com|unknown|" } }, { title: "Package Delivered", summary: "🚫" }), "A4");
  assert.equal(f({ autoKind: "update", evidence: { historyKey: "x@example.com|cruise|" } }), "B");
});

test("authoring a family: mandatory exclusions, retention, verified identities, ceilings; consequential stays a suggestion", () => {
  const P1 = families.BY_ID.get("P1"), A2 = families.BY_ID.get("A2"), A4 = families.BY_ID.get("A4"), B = families.BY_ID.get("B");
  const ok = { verified: { at: "t", how: "test" } };
  assert.match(families.checkAuthoring(P1, { mode: "authorize" }).errors.join(), /registered card.*amount ceiling/);
  assert.deepEqual(families.checkAuthoring(P1, { mode: "authorize", identities: { subject: { type: "instrument", id: "ins_x", ...ok } }, limits: { amountMax: 500 } }).errors, []);
  assert.match(families.checkAuthoring(P1, { mode: "suggestion" }).errors.join(), /registered card/, "every P1 decision is for one registered card");
  const P3 = families.BY_ID.get("P3");
  assert.match(families.checkAuthoring(P3, { mode: "authorize", identities: { subject: { type: "subscription", adapter: null, ...ok } }, limits: { amountMax: 100 } }).errors.join(), /adapter/,
    "a provider without an adapter stays a suggestion");
  assert.deepEqual(families.checkAuthoring(P3, { mode: "suggestion", identities: { subject: { type: "subscription", adapter: null, ...ok } } }).errors, []);
  const ex = families.checkAuthoring(P1, { mode: "suggestion", exclusions: [], identities: { subject: { id: "ins_x", ...ok } } }).exclusions;
  assert.deepEqual([...ex].sort(), [...families.MANDATORY].sort(), "exclusions can't be removed");
  assert.match(families.checkAuthoring(A2, { mode: "authorize", attention: { notify: "quiet" } }).errors.join(), /can't be "quiet"/);
  for (const id of ["A1", "A2"]) assert.match(families.checkAuthoring(families.BY_ID.get(id), { mode: "authorize", attention: { notify: "digest" } }).errors.join(), /can't be "digest"/,
    `${id}: safety and security reach you right away`);
  assert.match(families.checkAuthoring(A4, { mode: "authorize", attention: { notify: "quiet", retain: false } }).errors.join(), /always kept/);
  assert.deepEqual(families.checkAuthoring(A4, { mode: "authorize", attention: { notify: "quiet" } }).attention, { notify: "quiet", retain: true });
  assert.match(families.checkAuthoring(B, { mode: "authorize" }).errors.join(), /only be a suggestion/);
  // The version itself refuses what the check would.
  const ctx = { ruleId: newId("rul"), actor: "owner", decisionId: "d_1", now: at(1) };
  assert.throws(() => rules.nextVersion(null, "author", { scope: { family: "P1" }, action: { kind: "ledger" }, exclusions: ["safety"] }, ctx), /must exclude/);
  assert.throws(() => rules.nextVersion(null, "author", { scope: { family: "B" }, action: { kind: "update" }, exclusions: families.MANDATORY, promotable: true }, ctx), /only be a suggestion/);
  assert.throws(() => rules.nextVersion(null, "author", { scope: { family: "A4" }, action: { kind: "attention" }, exclusions: families.MANDATORY, attention: { notify: "quiet", retain: false } }, ctx), /always kept/);
  const v = rules.nextVersion(null, "author", { scope: { family: "P1" }, action: { kind: "ledger" }, exclusions: families.MANDATORY, limits: { amountMax: 500 },
    identities: { source: { type: "card", last4: "1111", ...ok } }, promotable: true }, ctx);
  assert.deepEqual([v.layer, v.origin, v.evidence, v.status, v.executes], ["processing", "owner", null, "suggested", false]);
  assert.ok(rules.verifyRules({ heads: [], versions: [{ ...v, executes: true, hash: undefined }] }).problems.some(p => /execution authority/.test(p)));
  const wider = rules.nextVersion(v, "modify", { scope: { family: "P1" }, action: { kind: "ledger" }, limits: { amountMax: 5000 } }, { ...ctx, decisionId: "d_2" });
  assert.notEqual(wider.scopeHash, v.scopeHash, "a new ceiling is a new authorization");
  assert.deepEqual(wider.exclusions, v.exclusions, "unchanged parts carry over");
});

test("matching: floors, no rule, conflicts and limits all go to you", () => {
  const rule = (id, over) => ({ ruleId: id, version: 1, status: "suggested", scope: { family: "P1" }, action: { kind: "ledger" }, conditions: {}, promotable: true, ...over });
  const item = { family: "P1", institution: "example-bank.com", last4: "1111", amount: 50 };
  assert.deepEqual(families.matchRules({ ...item, floor: "security" }, [rule("r1")]).result, "manual");
  assert.match(families.matchRules({ ...item, uncertain: true }, [rule("r1")]).why, /uncertain/);
  assert.equal(families.matchRules(item, []).result, "manual");
  assert.equal(families.matchRules(item, [rule("r1", { conditions: { institution: "example-bank.com", last4: "2222" } })]).result, "manual", "another card's rule doesn't cover it");
  assert.equal(families.matchRules(item, [rule("r1", { conditions: { last4: "1111" } })]).result, "manual", "the last four without the issuer match nothing");
  assert.equal(families.matchRules({ ...item, institution: "other-bank.com" }, [rule("r1", { conditions: { institution: "example-bank.com", last4: "1111" } })]).result, "manual",
    "same last four, another issuer");
  assert.equal(families.matchRules(item, [rule("r1", { conditions: { institution: "example-bank.com", last4: "1111" } })]).result, "suggest");
  assert.equal(families.matchRules(item, [rule("r1", { promotable: false })]).result, "suggest-only");
  assert.equal(families.matchRules({ ...item, amount: 900 }, [rule("r1", { limits: { amountMax: 500 } })]).result, "manual", "over the ceiling");
  const c = families.matchRules(item, [rule("r1", { identities: { destination: { accountId: "a" } } }), rule("r2", { identities: { destination: { accountId: "b" } } })]);
  assert.deepEqual([c.result, c.conflict], ["manual", true]);
  assert.equal(families.matchRules(item, [rule("r1", { status: "retired" })]).result, "manual", "a retired rule matches nothing");
});

test("the consolidated review: one card per family, patterns, conflicts and self-reinforcement, deciding nothing", async () => {
  reset();
  const ds = [auto({ autoKind: "bill", evidence: { historyKey: `${CARD}/grocer|unknown|$` }, decidedAt: at(600) }),
    auto({ autoKind: "bill", evidence: { historyKey: `${CARD}/grocer|unknown|$` }, decidedAt: at(601) }),
    auto({ autoKind: "dismiss", outcome: "rejected", evidence: { historyKey: "x@example.com|unknown|" }, decidedAt: at(602) }),
    auto({ autoKind: "dismiss", outcome: "rejected", evidence: { historyKey: "x@example.com|unknown|" }, decidedAt: at(603) }),
    decision({ outcome: "rejected", action: "reject", result: {}, evidence: { historyKey: "x@example.com|unknown|" }, decidedAt: at(599) })];
  seed(ds);
  inbox = new Map([[ds[0].itemId, { title: "Purchase — Grocer $5", summary: "📒 Add $5 at Grocer to card spending", targets: [{ id: "ledger:1111", label: "Card spending ··1111" }] }],
    [ds[1].itemId, { title: "Purchase — Grocer $6", summary: "🔁 $6 already in card spending from the other alert" }],
    [ds[2].itemId, { title: "New device signed in", summary: "🚫" }], [ds[3].itemId, { title: "Package delivered", summary: "🚫" }]]);
  const s = fstore();
  await s.prepareReview();
  inbox = new Map();   // rows expire; the snapshot remembers each decision's family
  const r = (await s.handle("GET", "/pending/rules/families", null, {})).body;
  assert.equal(r.families.length, 12);
  const get = id => r.families.find(f => f.id === id);
  assert.deepEqual([get("P1").decisions, get("P2").decisions, get("A2").decisions, get("A4").decisions], [1, 1, 1, 1]);
  assert.deepEqual(get("P1").patterns[0].alsoIn, ["P2"], "a pattern spanning two families is shown in both");
  assert.equal(get("P1").conflicts.length, 1);
  assert.deepEqual([get("A4").automaticDismissals, get("A4").ownDismissals], [2, 1], "how much of a streak was automatic");
  assert.deepEqual(r.cards.map(c => c.last4), ["1111", "2222"]);
  assert.equal(r.families.every(f => f.rule === null), true);
  assert.equal(items("RULE").filter(x => !("derived" in x)).length, 0, "reviewing creates no rule");
  assert.equal(items("DECISION#").filter(d => d.category === "rules").length, 0, "and records no decision");
});

test("authorizing a family needs verified identities; every decision is yours, journaled, and never evidence", async () => {
  reset();
  seed([auto({ autoKind: "bill", evidence: { historyKey: `${CARD}/grocer|unknown|$` } })]);
  const s = fstore();
  const post = (id, body) => s.handle("POST", `/pending/rules/families/${id}`, body, {});
  const before = table.size;
  assert.equal((await post("P1", { mode: "authorize", limits: { amountMax: 500 } })).status, 400, "no identity");
  assert.match((await post("P1", { mode: "authorize", limits: { amountMax: 500 }, subject: "ins_nope" })).body.error, /No registered credit card/);
  assert.match((await post("R3", { mode: "authorize", limits: { amountMax: 500 }, identities: { destination: { type: "account", id: "acct_nope" } } })).body.error, /doesn't exist/);
  assert.equal((await post("B", { mode: "authorize" })).status, 400);
  assert.equal((await post("Z9", { mode: "authorize" })).status, 404);
  assert.equal(table.size, before, "a refused authorization writes nothing");
  // P1, one registered card at a time; the virtual card posts as its physical card.
  const a = await post("P1", { mode: "authorize", limits: { amountMax: 500 }, subject: "ins_01JZZZZZZZZZZZZZZZZZZZZZZA" });
  assert.equal(a.status, 200, JSON.stringify(a.body));
  assert.deepEqual([a.body.status, a.body.origin, a.body.layer, a.body.promotable, a.body.evidence, a.body.executes], ["suggested", "owner", "processing", true, null, false]);
  assert.match(a.body.identities.subject.verified.how, /instrument registry v2: Gold ··1111, primary, posts as ··1111/);
  const v = await post("P1", { mode: "authorize", limits: { amountMax: 100 }, subject: "ins_01JZZZZZZZZZZZZZZZZZZZZZZC" });
  assert.equal(v.body.identities.subject.postsAs, "1111");
  assert.notEqual(v.body.ruleId, a.body.ruleId, "each card is its own rule, with its own ceiling");
  const second = await post("P1", { mode: "authorize", limits: { amountMax: 200 }, subject: "ins_01JZZZZZZZZZZZZZZZZZZZZZZB" });
  assert.equal(second.body.identities.subject.label, "Gold ··2222 (second cardholder, on Gold ··1111)", "a second cardholder's card is named by its own number");
  // R1, one credit account (both cardholders and the virtual card: one liability).
  const r1 = await post("R1", { mode: "authorize", limits: { amountMax: 25000 }, subject: "acct_card|Gold ··1111" });
  assert.deepEqual([r1.status, r1.body.identities.subject.instruments.length], [200, 3]);
  assert.match((await post("R1", { mode: "authorize", limits: { amountMax: 100 }, subject: "acct_card|Silver" })).body.error, /No registered credit account/);
  // P3, one subscription line; a provider without an adapter stays a suggestion.
  assert.equal((await post("P3", { mode: "authorize", limits: { amountMax: 100 }, subject: "acct_apple|Care Plan" })).body.identities.subject.adapter, "apple");
  assert.match((await post("P3", { mode: "authorize", limits: { amountMax: 100 }, subject: "acct_stream|Basic" })).body.error, /adapter/);
  assert.equal((await post("P3", { mode: "suggestion", subject: "acct_stream|Basic" })).status, 200);
  assert.match((await post("P3", { mode: "authorize", limits: { amountMax: 100 }, subject: "acct_revenue|App" })).body.error, /No subscription account/, "income is never a subscription");
  // R4, one member account.
  assert.equal((await post("R4", { mode: "authorize", subject: "acct_rewards" })).status, 200);
  const b = await post("B", { mode: "suggestion" });
  assert.deepEqual([b.body.status, b.body.promotable, b.body.riskClass], ["suggested", false, "consequential"]);
  const c = await post("A4", { mode: "authorize", attention: { notify: "quiet" } });
  assert.equal((await post("A1", { mode: "authorize", attention: { notify: "digest" } })).status, 400, "safety alerts can't wait for a digest");
  assert.deepEqual(c.body.attention, { notify: "quiet", retain: true });
  const stale = await post("P1", { mode: "authorize", expectedVersion: 7, limits: { amountMax: 900 }, subject: "ins_01JZZZZZZZZZZZZZZZZZZZZZZA" });
  assert.equal(stale.status, 409);
  const again = await post("P1", { mode: "authorize", expectedVersion: 1, limits: { amountMax: 900 }, subject: "ins_01JZZZZZZZZZZZZZZZZZZZZZZA" });
  assert.deepEqual([again.body.version, again.body.change.type, again.body.limits.amountMax], [2, "modify", 900]);
  const gone = await post("P1", { mode: "reject", expectedVersion: 2, subject: "ins_01JZZZZZZZZZZZZZZZZZZZZZZA" });
  assert.deepEqual([gone.body.status, gone.body.change.type], ["retired", "retire"]);
  const decs = items("DECISION#").filter(d => d.category === "rules");
  assert.equal(decs.length, 11);
  assert.equal(decs.every(d => d.actor === "owner" && !evidence.eligible(d)), true);
  assert.equal(evidence.fold(items("DECISION#")).size, 0, "no vote came of any of it");
  assert.deepEqual((await s.verify()).problems, []);
  const prev = (await s.handle("GET", "/pending/rules/families/preview", null, {})).body;
  assert.equal(prev.rules, 9);
  const review = (await s.handle("GET", "/pending/rules/families", null, {})).body;
  assert.equal(review.families.find(f => f.id === "P1").rules.length, 3, "the review shows each card's rule");
});

// ── Financial corrections (corrections.js) ─────────────────────────────────
const corrections = require("./corrections");
test("a card payment's scheduled and confirmed dates are kept apart; a scheduled notice never confirms", () => {
  const account = { id: "acct_card", provider: "Example Card", cardPayments: true, billHistory: [{ id: "p1", statementDate: "2026-11-05", totalAmount: 2000, paid: true, notes: "Paid 2026-12-09" }] };
  const base = { id: "fc-test-dates", accountId: "acct_card", billId: "p1", reason: "the 9 Dec receipt confirms another payment", sources: [{ type: "email", desc: "receipt" }] };
  const ok = { ...base, expect: { paid: true, notes: "Paid 2026-12-09", paymentDates: null }, set: { paid: null, notes: null,
    paymentDates: { scheduled: "2026-11-05", confirmed: "2026-11-06", evidence: [{ date: "2026-11-06", source: "issuer: payment received", completed: true }] } } };
  const p = corrections.plan(account, ok);
  assert.equal(p.ok, true, JSON.stringify(p.errors));
  assert.deepEqual(p.before, { paid: true, notes: "Paid 2026-12-09", paymentDates: null }, "the old values are kept");
  assert.equal(p.impact.countedInCashFlow, false);
  const bad = d => corrections.plan(account, { ...ok, set: { ...ok.set, paymentDates: d } }).errors.join();
  assert.match(bad({ scheduled: "2026-11-05", confirmed: "2026-11-06", evidence: [{ date: "2026-11-05", source: "issuer: payment scheduled", completed: false }] }), /never one/);
  assert.match(bad({ scheduled: "2026-11-05", confirmed: "2026-11-04", evidence: [{ date: "2026-11-04", source: "bank", completed: true }] }), /before it was scheduled/);
  assert.match(bad({ scheduled: "5 Nov" }), /YYYY-MM-DD/);
  assert.match(corrections.plan(account, { ...ok, set: { ...ok.set, paid: false } }).errors.join(), /paid is true, or null/);
});

test("a correction changes only what was reviewed, keeps the old values, and shows the month before and after", () => {
  const account = { id: "acct_tax", provider: "Property Tax", billHistory: [
    { id: "b1", statementDate: "2026-12-03", totalAmount: 1010, rateComponents: [{ label: "Tax", amount: 1000 }, { label: "Card fee", amount: 10 }], notes: "Paid" },
    { id: "b2", statementDate: "2026-12-20", totalAmount: 5 }] };
  const c = { id: "fc-test-fee", accountId: "acct_tax", billId: "b1", reason: "the card fee is already counted in card spending",
    sources: [{ type: "ledger", desc: "fee row" }], expect: { totalAmount: 1010, rateComponents: account.billHistory[0].rateComponents },
    set: { totalAmount: 1000, rateComponents: [{ label: "Tax", amount: 1000 }] } };
  const p = corrections.plan(account, c);
  assert.equal(p.ok, true);
  assert.deepEqual([p.impact.totalBefore, p.impact.totalAfter, p.impact.change, p.impact.countedInCashFlow], [1015, 1005, -10, true]);
  assert.deepEqual(p.before, { totalAmount: 1010, rateComponents: account.billHistory[0].rateComponents });
  const done = corrections.corrected(account.billHistory[0], c, "d_1", "2026-12-12T00:00:00Z");
  assert.deepEqual([done.totalAmount, done.corrections[0].before.totalAmount, done.corrections[0].decisionId, done.notes], [1000, 1010, "d_1", "Paid"]);
  assert.match(corrections.plan({ ...account, billHistory: [done, account.billHistory[1]] }, c).errors[0], /already applied/);
  assert.match(corrections.plan({ ...account, billHistory: [{ ...account.billHistory[0], totalAmount: 1011 }] }, c).errors[0], /changed since it was reviewed/);
  const reordered = { ...account, billHistory: [{ ...account.billHistory[0], rateComponents: [{ amount: 1000, label: "Tax" }, { amount: 10, label: "Card fee" }] }, account.billHistory[1]] };
  assert.equal(corrections.plan(reordered, c).ok, true, "key order in a stored map doesn't matter");
  assert.match(corrections.plan(account, { ...c, set: { statementDate: "2026-12-01" } }).errors.join(), /can't be corrected here/);
  assert.match(corrections.plan(account, { ...c, expect: {} }).errors.join(), /expect the current/);
  assert.match(corrections.plan(account, { ...c, sources: [] }).errors.join(), /source/);
  assert.equal(corrections.plan({ ...account, cardPayments: true }, c).impact.countedInCashFlow, false, "a card-payment account isn't counted in Cash Flow");
});

test("amended matching: attribution, purpose, verified links, related ceilings and combined families", () => {
  const rule = (id, over) => ({ ruleId: id, version: 1, status: "suggested", scope: { family: "P1", subject: "ins_a" }, action: { kind: "ledger" }, conditions: {}, promotable: true, limits: { amountMax: 100 }, ...over });
  const p1 = { family: "P1", subject: "ins_a", amount: 50 };
  assert.equal(families.matchRules(p1, [rule("r1")]).result, "suggest");
  assert.equal(families.matchRules({ ...p1, subject: "ins_b" }, [rule("r1")]).result, "manual", "another card's rule never covers it");
  assert.match(families.matchRules({ ...p1, attribution: "uncertain" }, [rule("r1")]).why, /isn't certain/);
  assert.match(families.matchRules({ ...p1, outsidePurpose: "··6000 pays Care Plan only" }, [rule("r1")]).why, /Care Plan only/);
  // P2 and P3 only from the reconciliation checks, and never past the linked record's ceiling.
  const p2rule = { ruleId: "r2", version: 1, status: "suggested", scope: { family: "P2" }, action: { kind: "link" }, conditions: {}, promotable: true };
  assert.match(families.matchRules({ family: "P2" }, [p2rule]).why, /not verified and unique/, "amount and date alone never link");
  assert.equal(families.matchRules({ family: "P2", verified: true, related: [p1] }, [p2rule, rule("r1")]).result, "suggest");
  assert.match(families.matchRules({ family: "P2", verified: true, related: [{ ...p1, amount: 500 }] }, [p2rule, rule("r1")]).why, /linked P1 record: over the 100 ceiling/);
  assert.match(families.matchRules({ family: "P2", verified: true, related: [{ ...p1, floor: "financial_alert" }] }, [p2rule, rule("r1")]).why, /excluded/);
  // Processing, routing and attention may all apply; two destinations or a booking change are yours.
  assert.equal(families.combine([{ family: "P1", result: "suggest", destination: "ledger:1111" }, { family: "A4", result: "suggest" }]).result, "suggest");
  assert.equal(families.combine([{ family: "P3", result: "suggest", destination: "acct_apple" }, { family: "R3", result: "suggest", destination: "acct_other" }]).conflict, true);
  assert.equal(families.combine([{ family: "B", result: "suggest", destination: "trip" }]).result, "suggest-only");
  // Safety and security outrank a quiet preference.
  const quiet = { ruleId: "q", version: 1, status: "suggested", scope: { family: "A4" }, action: { kind: "attention" }, attention: { notify: "quiet" }, conditions: {}, promotable: true };
  assert.equal(families.matchRules({ family: "A4", floor: "security" }, [quiet]).result, "manual");
  // Every amended definition states its exact conditions.
  for (const id of ["P1", "P2", "P3", "R1"]) assert.ok(families.BY_ID.get(id).conditions.length >= 3, id);
  assert.ok(families.BY_ID.get("P2").risks.some(r => /never establish a duplicate/.test(r)));
});

test("two credit accounts on one card-payment account: distinct subjects that never overlap", async () => {
  const subj = (f, last4, institution) => families.subjectOf(f, { last4, institution }, REGISTRY);
  // Both cardholders and the virtual card resolve to one credit account; the other line to its own.
  assert.deepEqual(["1111", "2222", "6000"].map(n => subj("R1", n, "otherbank.com")), Array(3).fill(null), "another issuer: not these cards");
  assert.deepEqual(["1111", "2222", "6000"].map(n => subj("R1", n, "examplebank.com")), Array(3).fill("acct_card|Gold ··1111"));
  assert.equal(subj("R1", "3333", "examplebank.com"), "acct_card|Silver ··3333");
  assert.equal(subj("P1", "2222", null), "ins_01JZZZZZZZZZZZZZZZZZZZZZZB");
  assert.equal(subj("R1", "9999", null), null, "an unknown card: no subject, so no rule");
  assert.equal(subj("R1", null, null), null);
  assert.equal(subj("R4", "1111", null), null, "only card families resolve from a card");
  const ids = REGISTRY.filter(i => i.type === "credit_card");
  const accts = require("./instruments").creditAccounts(REGISTRY);
  assert.equal(accts.length, 2);
  assert.equal(new Set(accts.flatMap(a => a.instruments)).size, ids.length, "every card on exactly one credit account");
  const rule = (subject, amountMax) => ({ ruleId: subject, version: 1, status: "suggested", scope: { family: "R1", subject }, action: { kind: "bill" }, conditions: {}, promotable: true, limits: { amountMax } });
  const rules = [rule("acct_card|Gold ··1111", 25000), rule("acct_card|Silver ··3333", 10000)];
  assert.equal(families.matchRules({ family: "R1", subject: "acct_card|Silver ··3333", amount: 12000 }, rules).why, "over the 10000 ceiling", "Silver's ceiling, never Gold's");
  assert.equal(families.matchRules({ family: "R1", subject: "acct_card|Gold ··1111", amount: 12000 }, rules).rule, "acct_card|Gold ··1111");
  assert.equal(families.matchRules({ family: "R1", subject: null, amount: 10 }, rules).result, "manual", "no subject, no rule");
  // Both authorized through the store: two rules, two ceilings.
  reset();
  const s = fstore();
  const post = (id, body) => s.handle("POST", `/pending/rules/families/${id}`, body, {});
  const g = await post("R1", { mode: "authorize", limits: { amountMax: 25000 }, subject: "acct_card|Gold ··1111" });
  const sv = await post("R1", { mode: "authorize", limits: { amountMax: 10000 }, subject: "acct_card|Silver ··3333" });
  assert.notEqual(g.body.ruleId, sv.body.ruleId);
  assert.deepEqual(sv.body.identities.subject.instruments, ["ins_01JZZZZZZZZZZZZZZZZZZZZZZD"]);
  assert.equal(g.body.identities.subject.instruments.includes("ins_01JZZZZZZZZZZZZZZZZZZZZZZD"), false);
});

test("a grouped subscription link: each part and the whole within the ceiling", () => {
  const p3 = { ruleId: "p3", version: 1, status: "suggested", scope: { family: "P3", subject: "acct_apple|Care Plan" }, action: { kind: "link" }, conditions: {}, promotable: true, limits: { amountMax: 100 } };
  const f = { family: "P3", subject: "acct_apple|Care Plan", verified: true };
  assert.equal(families.matchRules({ ...f, amount: 25.98, components: [19.99, 5.99] }, [p3]).result, "suggest");
  assert.match(families.matchRules({ ...f, amount: 120, components: [60, 60] }, [p3]).why, /over the 100 ceiling/, "the whole");
  assert.match(families.matchRules({ ...f, amount: 90, components: [150, -60] }, [p3]).why, /a part is over/, "a part");
});
