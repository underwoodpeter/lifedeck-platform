// node --test cdk/lambda/test_erasure.js -- crypto-shredding for the graph
// (Phase 3 Stage 3.0b; keyring.js, erasure.js, graph.js): content sealed
// under per-record data keys wrapped by one key-encryption key; entity and
// person erasure (co-owned things kept); access denial vs permanent erasure;
// restoring a backup made before an erasure; no resurrection of erased keys
// through restore, migration or offline recovery; key-escrow expiry;
// lookup-key rotation; recovery into a replacement environment; history and
// metadata after erasure. Synthetic data, a local KEK, in-memory tables.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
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

// The key table: one key attribute (K).
let keys = new Map();
const keyCmd = n => class { constructor(input) { this.input = input; this.name = n; } };
const keyDynamo = { async send(c) {
  const i = c.input;
  if (c.name === "GetItem") { const it = keys.get(i.Key.K.S); return it ? { Item: structuredClone(it) } : {}; }
  if (c.name === "PutItem") { if (i.ConditionExpression && keys.has(i.Item.K.S)) throw Object.assign(new Error("exists"), { name: "ConditionalCheckFailedException" }); keys.set(i.Item.K.S, structuredClone(i.Item)); return {}; }
  if (c.name === "DeleteItem") { keys.delete(i.Key.K.S); return {}; }
  if (c.name === "UpdateItem") {
    const it = keys.get(i.Key.K.S);
    if (!it || it.recovery.S !== i.ExpressionAttributeValues[":o"].S) throw Object.assign(new Error("condition"), { name: "ConditionalCheckFailedException" });
    keys.set(i.Key.K.S, { ...it, recovery: i.ExpressionAttributeValues[":n"] }); return {};
  }
  if (c.name === "Scan") return { Items: [...keys.values()].map(x => structuredClone(x)) };
  throw new Error(`unexpected ${c.name}`);
} };
const keyCmds = { GetItemCommand: keyCmd("GetItem"), PutItemCommand: keyCmd("PutItem"), DeleteItemCommand: keyCmd("DeleteItem"), ScanCommand: keyCmd("Scan"), QueryCommand: keyCmd("Query"),
  UpdateItemCommand: keyCmd("UpdateItem") };

process.env.INTEL_TABLE_NAME = "intel";
const graph = require("./graph");
const keyring = require("./keyring");
const erasure = require("./erasure");

let clock = Date.parse("2026-12-12T00:00:00.000Z");
const step = () => new Date(clock += 1000).toISOString();
const recovery = crypto.generateKeyPairSync("x25519");
const RECOVERY_PUB = recovery.publicKey.export({ format: "der", type: "spki" }).toString("base64");
let ledgerStore, kek, erasures;
function fresh() {
  table = new Map(); keys = new Map(); ledgerStore = new Map(); kek = keyring.localKek(crypto.randomBytes(32), "kek-a");
  erasures = erasure.ledger({ sink: { list: async () => [...ledgerStore.values()].map(x => structuredClone(x)),
    put: async (name, e) => { if (ledgerStore.has(name)) throw new Error("exists"); ledgerStore.set(name, structuredClone(e)); } }, now: () => new Date(clock).toISOString() });
}
const vaultFor = (k = kek, household = "synthetic-erasure") => keyring.keyring({ dynamo: keyDynamo, table: "keys", kek: k, recoveryPublicKey: RECOVERY_PUB, cmds: keyCmds,
  erased: () => erasures.refused(), scope: household, now: () => new Date(clock).toISOString() });
const store = (vault = vaultFor(), household = "synthetic-erasure") => graph.graphstore({ dynamo, table: "graph", household, now: step, vault, erasures });
const system = { principal: { kind: "system", id: "erasure-tests" }, source: "system", authenticity: "unknown", confidence: "proposed" };
const plainText = () => JSON.stringify([...table.values()]) + JSON.stringify([...keys.values()]);

// A synthetic household: two people, one's own notes, a laptop they co-own, a router.
async function seed(g) {
  const ana = await g.putEntity({ type: "person", label: "Synthetic Ana", attributes: { born: "1980-01-01" } }, system);
  await g.putEntity({ id: ana.id, type: "person", label: "Synthetic Ana", attributes: { born: "1980-01-02" }, ownership: { subjectPerson: ana.id }, expectedVersion: 1 }, system);
  const ben = await g.putEntity({ type: "person", label: "Synthetic Ben", ownership: { subjectPerson: null } }, system);
  const diary = await g.putEntity({ type: "document", label: "Synthetic diary of Ana", attributes: { text: "very private" }, ownership: { subjectPerson: ana.id, sharing: "private" } }, system);
  const laptop = await g.putEntity({ type: "item", label: "Synthetic shared laptop", ownership: { owners: [{ person: ana.id, share: 0.5 }, { person: ben.id, share: 0.5 }], sharing: "household" } }, system);
  const router = await g.putEntity({ type: "item", label: "Synthetic router" }, system);
  const uses = await g.putRelationship({ type: "uses", from: ana.id, to: laptop.id, attributes: { since: "2025" } }, system);
  const link = await g.putRelationship({ type: "connectsTo", from: laptop.id, to: router.id }, system);
  const derived = await g.putRelationship({ type: "dependsOn", from: diary.id, to: laptop.id }, { ...system, source: "derived", confidence: "derived" });
  await g.putAlias("email", "ana@example.invalid", ana.id, system);
  await g.putAlias("serial", "SN-ROUTER-0001", router.id, system);
  return { ana, ben, diary, laptop, router, uses, link, derived };
}

test("content is sealed: no plaintext in the graph or the key table; aliases are blind indexes", async () => {
  fresh();
  const g = store();
  const s = await seed(g);
  for (const word of ["Synthetic Ana", "very private", "1980-01-0", "ana@example.invalid", "SN-ROUTER-0001", "\"since\""]) assert.equal(plainText().includes(word), false, `${word} isn't stored in clear`);
  assert.equal((await g.getEntity(s.diary.id)).attributes.text, "very private", "but reads back through its key");
  assert.equal(await g.resolve("email", "ana@example.invalid"), s.ana.id);
  assert.ok([...keys.keys()].every(k => /^(DEK#|LOOKUP#)/.test(k)), "the key table holds only wrapped keys");
  assert.ok([...keys.values()].every(it => it.recovery && it.kek), "every key is wrapped twice: the KEK and the offline recovery key");
  assert.deepEqual((await g.verify()).problems, []);
});

test("entity erasure: access denied at once, unrelated records untouched, history and audit kept", async () => {
  fresh();
  const g = store();
  const s = await seed(g);
  const out = await g.erase({ entityId: s.router.id }, system);
  assert.equal(out.state, "access denied");
  assert.deepEqual(new Set(out.relIds), new Set([s.link.id]));
  assert.equal(plainText().includes(s.router.id) && !keys.has(`DEK#${s.router.id}`), true, "the id stays as audit; its key is gone");
  assert.equal((await g.getEntity(s.router.id)).status, "erased");
  assert.equal(await g.resolve("serial", "SN-ROUTER-0001"), null, "its alias is gone");
  assert.equal((await g.getEntity(s.laptop.id)).label, "Synthetic shared laptop", "the laptop is untouched");
  assert.equal((await g.history(s.ana.id)).length, 2, "other histories intact");
  assert.deepEqual((await g.verify()).problems, [], "the chains still verify, the router's included");
  const st = await erasures.status();
  assert.equal(st.erasures[0].state, "access denied", "not yet permanent: key copies may remain in recovery and escrow");
});

test("person erasure: their own information goes; what they co-own stays, minus their link", async () => {
  fresh();
  const g = store();
  const s = await seed(g);
  const out = await g.erase({ personId: s.ana.id }, system);
  assert.deepEqual(new Set(out.entityIds), new Set([s.ana.id, s.diary.id]), "the person and their own diary");
  assert.ok(out.relIds.includes(s.uses.id) && out.relIds.includes(s.derived.id), "their relationships and the derived fact from their diary");
  assert.equal(out.relIds.includes(s.link.id), false);
  assert.equal((await g.getEntity(s.laptop.id)).label, "Synthetic shared laptop", "the co-owned laptop stays");
  assert.deepEqual((await g.getEntity(s.laptop.id)).ownership.owners.map(o => o.share), [0.5, 0.5], "its ownership record is unchanged (an id, not content)");
  assert.equal((await g.getEntity(s.ben.id)).label, "Synthetic Ben");
  assert.deepEqual(await g.edges(s.laptop.id, "in"), [], "nothing about Ana points at it any more");
  assert.equal(await g.resolve("email", "ana@example.invalid"), null);
  assert.deepEqual((await g.verify()).problems, []);
});

test("a backup from before the erasure: restored, it still can't be read, and a replay removes the ciphertext", async () => {
  fresh();
  const g = store();
  const s = await seed(g);
  const graphBackup = structuredClone(table), keyBackup = structuredClone(keys);   // checkpoint and key-table recovery, before
  await g.erase({ personId: s.ana.id }, system);
  table = graphBackup; keys = keyBackup;                                            // both restored to before the erasure
  const g2 = store(vaultFor());                                                     // a fresh process: nothing cached
  assert.equal(keys.has(`DEK#${s.ana.id}`), true, "the restored key table holds Ana's key again");
  assert.equal((await g2.getEntity(s.diary.id)).label, null, "but the ledger outside the tables refuses it");
  assert.equal((await g2.getEntity(s.laptop.id)).label, "Synthetic shared laptop");
  await assert.rejects(vaultFor().dataKey(s.ana.id), /erased/, "no path hands the key out");
  const r = await g2.replayErasure((await erasures.entries()).entries);
  assert.ok(r.removed > 0);
  assert.deepEqual((await g2.verify()).problems, []);
  assert.equal(await g2.resolve("email", "ana@example.invalid"), null);
});

test("the ledger can't be rolled back by a restore, and shows tampering", async () => {
  fresh();
  const g = store();
  const s = await seed(g);
  await g.erase({ entityId: s.router.id }, system);
  table = new Map();                                    // a table restored from anywhere
  assert.equal((await erasures.refused()).has(s.router.id), true, "the ledger isn't in any table");
  const [name] = [...ledgerStore.keys()];
  ledgerStore.get(name).units = [];
  assert.match((await erasures.entries()).problems.join(), /hash mismatch/);
  await assert.rejects(erasures.append({ kind: "denial", erasureId: "era_x", units: [] }), /doesn't verify/, "nothing is appended to a broken ledger");
});

test("permanent erasure only after the window, and only when no earlier key escrow remains", async () => {
  fresh();
  const g = store();
  const s = await seed(g);
  const before = new Date(clock).toISOString();
  await g.erase({ entityId: s.router.id }, system);
  const escrow = [{ key: "escrow/day1", lastModified: before }];
  assert.deepEqual(await erasures.completeDue({ escrow }), [], "inside the window");
  clock += 40 * 864e5;
  assert.deepEqual(await erasures.completeDue({ escrow }), [], "an escrow export from before the denial still exists");
  const done = await erasures.completeDue({ escrow: [{ key: "escrow/day38", lastModified: new Date(clock).toISOString() }] });
  assert.equal(done.length, 1);
  const st = (await erasures.status()).erasures[0];
  assert.equal(st.state, "permanently erased");
  assert.equal((await erasures.completeDue({ escrow: [] })).length, 0, "once");
});

test("lookup-key rotation: same identities, history kept, old version refused even if restored", async () => {
  fresh();
  const v = vaultFor();
  const g = store(v);
  const s = await seed(g);
  const later = d => new Date(clock + d * 864e5).toISOString();
  await g.putAlias("email", "ana@example.invalid", s.ana.id, system, { validTo: later(10) });   // a second version of the alias
  const oldItem = structuredClone(keys.get("LOOKUP#synthetic-erasure#1"));
  const out = await g.rotateLookup(system);
  assert.deepEqual([out.version, out.moved, out.retired], [2, 2, [1]]);
  assert.equal(await g.resolve("email", "ana@example.invalid", { validAt: later(5) }), s.ana.id, "history moved with it");
  assert.equal(await g.resolve("email", "ana@example.invalid", { validAt: later(20) }), null, "including its end");
  assert.equal(await g.resolve("serial", "SN-ROUTER-0001"), s.router.id);
  const curs = [...table.keys()].filter(k => k.includes("ALIAS#email#") && k.endsWith("#CUR"));
  assert.equal(curs.length, 1, "one identity, not two");
  await assert.rejects(g.putAlias("serial", "SN-ROUTER-0001", s.ben.id, system), /already names/, "uniqueness holds across the rotation");
  keys.set("LOOKUP#synthetic-erasure#1", oldItem);                                  // a restored key table
  await assert.rejects(vaultFor().lookupKey(1), /destroyed/);
  assert.deepEqual((await g.verify()).problems, []);
});

test("recovery into a replacement environment: the offline key restores every live key, never an erased one", async () => {
  fresh();
  const g = store();
  const s = await seed(g);
  const escrow = [...keys.values()].map(x => structuredClone(x));                  // yesterday's escrow export
  const graphExport = structuredClone(table);                                       // the checkpoint export
  await g.erase({ entityId: s.router.id }, system);
  // The new account: its own KEK; the old account's KMS is gone.
  const newKek = keyring.localKek(crypto.randomBytes(32), "kek-b");
  const r = await keyring.recoverFromEscrow({ items: escrow, privateKey: recovery.privateKey, refused: await erasures.refused(), newKek });
  assert.ok(r.refused.includes(s.router.id), "the erased key isn't recovered, though the escrow had it");
  assert.equal(r.failed.length, 0);
  table = graphExport; keys = new Map(r.recovered.map(it => [it.K.S, it]));
  const g2 = store(vaultFor(newKek));
  await g2.replayErasure((await erasures.entries()).entries);
  assert.equal((await g2.getEntity(s.diary.id)).attributes.text, "very private", "everything else reads under the new KEK");
  assert.equal(await g2.resolve("email", "ana@example.invalid"), s.ana.id);
  assert.equal((await g2.getEntity(s.router.id)).status, "erased");
  assert.deepEqual((await g2.verify()).problems, []);
  const stranger = await keyring.recoverFromEscrow({ items: escrow, privateKey: crypto.generateKeyPairSync("x25519").privateKey, refused: new Set(), newKek });
  assert.equal(stranger.recovered.length, 0, "a key that isn't registered recovers nothing");
  assert.equal(stranger.missing.length, escrow.length);
});

test("authority: only your explicit decision erases a real household; agents never", async () => {
  fresh();
  const g = graph.graphstore({ dynamo, table: "graph", household: "home", now: step, vault: vaultFor(kek, "home"), erasures });
  const e = await g.putEntity({ type: "item", label: "Synthetic thing" }, system);
  await assert.rejects(g.erase({ entityId: e.id }, system), /explicit decision/);
  await assert.rejects(g.erase({ entityId: e.id }, { principal: { kind: "agent", id: "a1" }, source: "agent" }), /explicit decision/);
  const noRecovery = keyring.keyring({ dynamo: keyDynamo, table: "keys", kek, recoveryPublicKey: null, cmds: keyCmds, erased: () => erasures.refused() });
  await assert.rejects(noRecovery.sealFor("ent_X", {}), /no recovery key/, "no key is made without its offline escrow");
});

// ── Two independent recovery keys (one per device) ─────────────────────────
const pubOf = kp => kp.publicKey.export({ format: "der", type: "spki" }).toString("base64");
const mac = recovery, phone = crypto.generateKeyPairSync("x25519");
const MAC = RECOVERY_PUB, PHONE = pubOf(phone);
const drill = crypto.generateKeyPairSync("x25519");
const recoverykeys = require("./recoverykeys");

test("two recovery keys: each recovers every live key on its own; neither brings back an erased one", async () => {
  fresh();
  const vault = keyring.keyring({ dynamo: keyDynamo, table: "keys", kek, recoveryPublicKey: async () => [MAC, PHONE], cmds: keyCmds,
    erased: () => erasures.refused(), scope: "synthetic-erasure", now: () => new Date(clock).toISOString() });
  const g = store(vault);
  const s = await seed(g);
  const escrow = [...keys.values()].map(x => structuredClone(x));
  for (const it of escrow) assert.deepEqual(keyring.wrapsOf(it).map(w => w.rkid).sort(), [keyring.recoveryKeyId(MAC), keyring.recoveryKeyId(PHONE)].sort(), "wrapped separately to each key");
  await g.erase({ entityId: s.diary.id }, system);
  const refused = await erasures.refused();
  for (const kp of [mac, phone]) {
    const r = await keyring.recoverFromEscrow({ items: escrow, privateKey: kp.privateKey, refused, newKek: keyring.localKek() });
    assert.equal(r.failed.length + r.missing.length, 0);
    assert.ok(r.refused.includes(s.diary.id), "the erased key isn't recovered by either path, though the escrow had it");
    assert.ok(r.refused.every(id => refused.has(id)));
    assert.equal(r.recovered.length, escrow.length - r.refused.length, "every live key, by this key alone");
  }
  // Each key opens only its own wrap: one wrap removed, the other key still recovers.
  const phoneOnly = escrow.map(it => ({ ...it, recovery: { S: JSON.stringify(keyring.wrapsOf(it).filter(w => w.rkid === keyring.recoveryKeyId(PHONE))) } }));
  const live = escrow.filter(it => !refused.has(it.id.S)).length;
  assert.equal((await keyring.recoverFromEscrow({ items: phoneOnly, privateKey: phone.privateKey, refused, newKek: keyring.localKek() })).recovered.length, live);
  assert.equal((await keyring.recoverFromEscrow({ items: phoneOnly, privateKey: mac.privateKey, refused, newKek: keyring.localKek() })).recovered.length, 0);
});

test("re-wrap: adds the new key's wrap to live keys, never to an erased or deleted one; strips revoked keys; leaves other domains alone", async () => {
  fresh();
  const g = store();                                      // keys wrapped to the Mac key only
  const s = await seed(g);
  const restoredItem = structuredClone(keys.get(`DEK#${s.router.id}`));
  await g.erase({ entityId: s.router.id }, system);
  keys.set(`DEK#${s.router.id}`, restoredItem);           // a restore brings the erased key's item back
  const drillVault = keyring.keyring({ dynamo: keyDynamo, table: "keys", kek, recoveryPublicKey: pubOf(drill), cmds: keyCmds, erased: () => erasures.refused(), scope: "synthetic-other" });
  await drillVault.dataKey("ent_DRILLONLY", { create: true });
  const base = { dynamo: keyDynamo, table: "keys", kek, cmds: keyCmds, domain: [keyring.recoveryKeyId(MAC)], refused: await erasures.refused() };
  const dry = await keyring.rewrapRecovery({ ...base, active: [MAC, PHONE], dryRun: true });
  assert.equal(dry.coverage[keyring.recoveryKeyId(PHONE)], 0);
  const r = await keyring.rewrapRecovery({ ...base, active: [MAC, PHONE] });
  assert.equal(r.erasedSkipped, 1, "the erased unit's restored item isn't re-wrapped");
  assert.equal(r.otherDomain, 1, "the drill domain's key is left alone");
  assert.equal(r.coverage[keyring.recoveryKeyId(PHONE)], r.inDomain);
  assert.ok(!keyring.wrapsOf(keys.get(`DEK#${s.router.id}`)).some(w => w.rkid === keyring.recoveryKeyId(PHONE)));
  assert.equal(keyring.wrapsOf(keys.get("DEK#ent_DRILLONLY")).length, 1);
  const live = [...keys.values()].filter(it => !it.id.S.includes("DRILLONLY") && it.id.S !== s.router.id);
  const pr = await keyring.recoverFromEscrow({ items: live, privateKey: phone.privateKey, refused: await erasures.refused(), newKek: keyring.localKek() });
  assert.equal(pr.recovered.length, live.length, "the new key now recovers every live key by itself");
  assert.ok(!JSON.stringify(r).match(/"ct"|secret/), "counts only, no key material");
  // A key deleted between the scan and the write is never written back.
  const racing = { ...keyDynamo, async send(c) { if (c.name === "UpdateItem") keys.delete(c.input.Key.K.S); return keyDynamo.send(c); } };
  const k2 = crypto.generateKeyPairSync("x25519");
  const before = keys.size;
  const rr = await keyring.rewrapRecovery({ ...base, dynamo: racing, active: [MAC, PHONE, pubOf(k2)] });
  assert.equal(rr.rewrapped, 0);
  assert.ok(rr.failed.every(f => /deleted meanwhile/.test(f.why)));
  assert.ok(keys.size < before, "deleted items stay deleted");
  // Revocation: the Mac key's wraps go; every item keeps the phone's.
  fresh();
  const g2 = store(keyring.keyring({ dynamo: keyDynamo, table: "keys", kek, recoveryPublicKey: [MAC, PHONE], cmds: keyCmds, erased: () => erasures.refused(), scope: "synthetic-erasure" }));
  await seed(g2);
  const rv = await keyring.rewrapRecovery({ ...base, refused: new Set(), active: [PHONE], revoked: [keyring.recoveryKeyId(MAC)] });
  assert.equal(rv.stripped, rv.inDomain);
  for (const it of keys.values()) assert.deepEqual(keyring.wrapsOf(it).map(w => w.rkid), [keyring.recoveryKeyId(PHONE)]);
  assert.equal((await keyring.recoverFromEscrow({ items: [...keys.values()], privateKey: mac.privateKey, refused: new Set(), newKek: keyring.localKek() })).recovered.length, 0,
    "a revoked key opens nothing in the live table afterwards");
});

test("recovery-key registry: register, prove possession, recovery check, revoke, replace; never none left", async () => {
  const at = "2026-12-12T00:00:00.000Z";
  const device = (kp, c) => keyring.checkFingerprint(keyring.recoveryUnwrap(kp.privateKey, { ...c.wrap, rkid: c.rkid }, c.unit));
  let st = recoverykeys.effective(null, MAC);
  const macId = keyring.recoveryKeyId(MAC), phoneId = keyring.recoveryKeyId(PHONE);
  assert.deepEqual(recoverykeys.active(st).map(k => k.rkid), [macId], "the configured key counts until the registry records it");
  assert.throws(() => recoverykeys.register(st, { publicKey: pubOf(drill), label: "x" }, at, [keyring.recoveryKeyId(pubOf(drill))]), /reserved/);
  st = recoverykeys.register(st, { publicKey: PHONE, label: "iPhone" }, at);
  assert.equal(st.keys[phoneId].status, "pending");
  assert.equal(recoverykeys.active(st).length, 1, "a pending key gets nothing wrapped to it");
  // Possession: only the device's key answers.
  let c = keyring.challengeFor(PHONE, "check:possession:t");
  st = recoverykeys.issue(st, phoneId, { kind: "possession", answerHash: c.answerHash, unit: c.challenge.unit }, at);
  const wrong = keyring.fingerprintHash(keyring.checkFingerprint(crypto.randomBytes(32)));
  assert.throws(() => recoverykeys.answer(st, phoneId, wrong === c.answerHash, at), /doesn't match/);
  assert.throws(() => device(mac, c.challenge), /unable|auth|Unsupported/i, "another device's key can't open it");
  st = recoverykeys.answer(st, phoneId, keyring.fingerprintHash(device(phone, c.challenge)) === c.answerHash, at);
  assert.equal(st.keys[phoneId].status, "active");
  assert.equal(recoverykeys.readiness(st, { [macId]: 5, [phoneId]: 5 }, 5).ok, false, "possession isn't recovery");
  // Recovery checks, each key on its own; then the gate's readiness.
  for (const [id, kp] of [[macId, mac], [phoneId, phone]]) {
    const secret = crypto.randomBytes(32);
    const w = keyring.recoveryWrap(id === macId ? MAC : PHONE, secret, "canary:x");
    c = keyring.challengeOf(w, "canary:x", secret);
    st = recoverykeys.issue(st, id, { kind: "recovery", answerHash: c.answerHash, unit: "canary:x" }, at);
    st = recoverykeys.answer(st, id, keyring.fingerprintHash(device(kp, c.challenge)) === c.answerHash, at);
  }
  assert.equal(recoverykeys.readiness(st, { [macId]: 5, [phoneId]: 4 }, 5).ok, false, "a key that doesn't cover every live key isn't ready");
  assert.equal(recoverykeys.readiness(st, { [macId]: 5, [phoneId]: 5 }, 5).ok, true);
  // Revocation keeps one verified key; a revoked key is never reused.
  st = recoverykeys.revoke(st, macId, "lost", at);
  assert.throws(() => recoverykeys.revoke(st, phoneId, "x", at), /last active/);
  assert.throws(() => recoverykeys.register(st, { publicKey: MAC, label: "Mac" }, at), /never reused/);
  // Replacement: the old key is retired once the new one covers everything.
  const k3 = pubOf(crypto.generateKeyPairSync("x25519"));
  st = recoverykeys.register(st, { publicKey: k3, label: "New Mac", replaces: phoneId }, at);
  const k3id = keyring.recoveryKeyId(k3);
  st = { ...st, keys: { ...st.keys, [k3id]: { ...st.keys[k3id], status: "active" } } };
  assert.deepEqual(recoverykeys.replacementsDue(st, { [k3id]: 3 }, 5), []);
  assert.deepEqual(recoverykeys.replacementsDue(st, { [k3id]: 5 }, 5), [{ revoke: phoneId, by: k3id }]);
});

test("temporary gate exception: backup copies checked within a day, at most 14 days, closed at expiry, never counted as offline copies", () => {
  const T0 = Date.parse("2026-12-12T12:00:00.000Z"), iso = ms => new Date(ms).toISOString();
  const macId = keyring.recoveryKeyId(MAC), phoneId = keyring.recoveryKeyId(PHONE);
  const key = (rkid, extra) => ({ rkid, label: rkid, status: "active", verifiedAt: iso(T0), recoveryVerifiedAt: iso(T0), ...extra });
  let st = { version: 3, keys: { [macId]: key(macId), [phoneId]: key(phoneId) } };
  const ready = recoverykeys.readiness(st, { [macId]: 3, [phoneId]: 3 }, 3);
  assert.equal(ready.ok, true);
  assert.deepEqual(recoverykeys.exceptionReady(st, ready, T0).missing.sort(), [macId, phoneId].sort(), "no backup checked yet");
  // A backup check is the recovery check, flagged: it records backupVerifiedAt and leaves the key's own check alone.
  const secret = crypto.randomBytes(32), c = keyring.challengeOf(keyring.recoveryWrap(PHONE, secret, "canary:b"), "canary:b", secret);
  assert.throws(() => recoverykeys.issue({ ...st, keys: { ...st.keys, [phoneId]: { ...st.keys[phoneId], status: "pending" } } }, phoneId, { kind: "possession", answerHash: "x", unit: "u", copy: "backup" }, iso(T0)), /recovery check/);
  st = recoverykeys.issue(st, phoneId, { kind: "recovery", answerHash: c.answerHash, unit: "canary:b", copy: "backup" }, iso(T0));
  st = recoverykeys.answer(st, phoneId, true, iso(T0 + 60e3));
  assert.equal(st.keys[phoneId].backupVerifiedAt, iso(T0 + 60e3));
  assert.equal(st.keys[phoneId].recoveryVerifiedAt, iso(T0));
  const one = recoverykeys.exceptionReady(st, ready, T0 + 120e3);
  assert.deepEqual(one.missing, [macId], "the key without a checked backup is named");
  assert.equal(one.ok, true, "one checked backup is enough (owner's choice)");
  st = { ...st, keys: { ...st.keys, [macId]: { ...st.keys[macId], backupVerifiedAt: iso(T0) } } };
  assert.equal(recoverykeys.exceptionReady(st, ready, T0 + 120e3).ok, true);
  assert.equal(recoverykeys.exceptionReady(st, ready, T0 + 25 * 3600e3).ok, false, "a backup check older than a day doesn't count");
  assert.equal(recoverykeys.exceptionReady({ ...st, keys: { ...st.keys, [macId]: { ...st.keys[macId], backupVerifiedAt: null }, [phoneId]: { ...st.keys[phoneId], backupVerifiedAt: null } } }, ready, T0).ok, false, "never with no checked backup");
  assert.equal(recoverykeys.exceptionReady(st, { ...ready, ok: false }, T0).ok, false, "never without two ready keys");
  // The gate: open until expiry, reminders 3 days and 1 day before and at expiry, once each.
  const g = { open: true, mode: "temporary-exception", expiresAt: iso(T0 + 10 * 86400e3), offlineCopies: 0, offlineCopiesOutstanding: true, reminders: [] };
  assert.equal(recoverykeys.gateOpen(g, T0), true);
  assert.equal(recoverykeys.gateOpen(g, T0 + 10 * 86400e3), false, "closed at expiry even before the daily job records it");
  assert.equal(recoverykeys.gateOpen({ open: true, offlineCopies: 2 }, T0 + 400 * 86400e3), true, "the permanent gate doesn't expire");
  assert.deepEqual(recoverykeys.remindersDue(g, T0 + 6 * 86400e3), []);
  assert.deepEqual(recoverykeys.remindersDue(g, T0 + 7 * 86400e3), ["3-days"]);
  assert.deepEqual(recoverykeys.remindersDue({ ...g, reminders: ["3-days"] }, T0 + 9.5 * 86400e3), ["1-day"]);
  assert.deepEqual(recoverykeys.remindersDue({ ...g, reminders: ["3-days", "1-day"] }, T0 + 10 * 86400e3), ["expired"]);
  assert.deepEqual(recoverykeys.remindersDue({ ...g, reminders: ["3-days", "1-day", "expired"], open: false }, T0 + 11 * 86400e3), []);
  assert.deepEqual(recoverykeys.remindersDue({ open: true, offlineCopies: 2 }, T0), [], "no reminders for the permanent gate");
  assert.equal(recoverykeys.EXCEPTION_MAX_DAYS, 14);
  assert.equal(recoverykeys.gateOpen({ open: false, mode: "withdrawn", withdraws: "d_x" }, T0), false, "a withdrawn gate is closed");
  assert.deepEqual(recoverykeys.remindersDue({ open: false, mode: "withdrawn" }, T0), []);
});
