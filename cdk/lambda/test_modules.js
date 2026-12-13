// node --test cdk/lambda/test_modules.js -- the internal Module API
// (lifedeck.module/1.1, FUTURE_ARCHITECTURE.md §19a, §18.20) and its pilot,
// Personal Items: one contract suite for every implementation, contract and
// implementation versions apart, exactly one authoritative writer, semantic
// equivalence between V1 (Inventory) and V2 (graph), shadow commands that
// can't write, versions on every answer and live writes only through Core's
// versioned writer (1.0 modules read-only), the cut-over gate, and
// rollback. Synthetic data only.
const test = require("node:test");
const assert = require("node:assert/strict");
const c = require("./modules/contract");
const { inventoryNative } = require("./modules/inventory-native");
const { itemsGraph } = require("./modules/items-graph");
const ip = require("./itemplan");

const note = (id, kind, title, fields = {}) => ({ id, type: "note", kind, title, fields, images: [], _v: `r.test.${id.padEnd(16, "0").slice(0, 16).replace(/[^0-9a-f]/g, "0")}` });
const NOTES = [
  note("n_office", "room", "Office"), note("n_util", "room", "Utility room"),
  note("n_mini", "thing", "Synthetic Mac mini", { system: "Network & smart home", where: "Main · Office", serial: "C02SYNTH0001" }),
  note("n_boiler", "thing", "Synthetic boiler", { system: "Heating & cooling", where: "Main · Utility room", is: "Part of the building" }),
  note("n_mower", "thing", "Synthetic mower", { system: "Garage & yard" }),
  note("n_code", "access", "Synthetic gate code", { specs: "1234" }),
];
const v1 = (notes = NOTES) => inventoryNative({ loadNotes: async () => structuredClone(notes), now: () => "2026-12-12T00:00:00.000Z" });

// A graph as V2 reads it, filled the way an import of V1's plan would.
function graphFrom(notes) {
  const p = ip.plan({ notes }), ents = new Map(), edges = [];
  let n = 0;
  const id = new Map(p.entities.map(e => [e.key, `ent_${++n}`]));
  for (const e of p.entities.filter(x => ["item", "room", "property"].includes(x.type)))
    ents.set(id.get(e.key), { id: id.get(e.key), type: e.type, label: e.label, attributes: { ref: e.key, category: e.category, status: e.status, kind: e.attributes?.kind,
      partOfBuilding: !!e.attributes?.partOfBuilding, serialOnFile: !!e.protected?.serial } });
  for (const r of p.relationships.filter(x => x.type === "locatedAt")) edges.push({ from: id.get(r.from), to: id.get(r.to), type: r.type });
  const writes = [];
  return { writes, ents, graph: { byType: async t => [...ents.values()].filter(e => e.type === t).map(e => structuredClone(e)), edges: async (eid, dir, { types } = {}) => edges.filter(x => x.from === eid && (!types || types.includes(x.type))) } };
}
const v2 = notes => { const g = graphFrom(notes); return { g, mod: itemsGraph({ graph: g.graph, now: () => "2026-12-12T00:00:00.000Z" }) }; };

// ── One contract suite, every implementation ───────────────────────────────
for (const [name, make] of [["V1 inventory-native", () => v1()], ["V2 items-graph", () => v2(NOTES).mod]]) {
  test(`contract lifedeck.module/1.1: ${name}`, async () => {
    const mod = make(), m = mod.manifest();
    assert.deepEqual(c.check(mod), []);
    assert.equal(m.contract, c.CONTRACT);
    assert.equal(m.domain, "personal-items");
    for (const q of ["things", "places"]) assert.ok(m.capabilities.includes(`query:${q}`));
    const h = await mod.health();
    assert.equal(h.status, "ok"); assert.equal(h.records.things, 3);
    const ctx = c.context({ purpose: "contract test" });
    const things = await c.query(mod, ctx, "things");
    assert.equal(things.length, 3, "access records are never items");
    for (const t of things) { assert.match(t.ref, /^thing:n_/); assert.ok(t.label && t.category && t.status); assert.equal(typeof t.version, "string"); assert.ok(t.version); }
    assert.deepEqual((await c.query(mod, ctx, "things", { category: "computer" })).map(t => t.ref), ["thing:n_mini"]);
    await assert.rejects(c.query(mod, ctx, "secrets"), /no query secrets/);
    assert.equal(mod.refs("n_mini"), "thing:n_mini", "the same permanent reference");
    const ex = JSON.stringify(await mod.export(ctx));
    for (const secret of ["C02SYNTH0001", "1234", "gate code"]) assert.ok(!ex.includes(secret), `${name} exports ${secret}`);
  });
}

test("versions: the contract and each implementation version apart; unsupported contracts refused; one authoritative writer", () => {
  const a = v1().manifest(), b = v2(NOTES).mod.manifest();
  assert.equal(a.contract, b.contract); assert.notEqual(a.implementation, b.implementation);
  assert.match(a.implementation, /^inventory-native@1\./); assert.match(b.implementation, /^items-graph@0\./);
  const future = { ...v1(), manifest: () => ({ ...a, contract: "lifedeck.module/2.0" }) };
  assert.ok(c.check(future).some(p => /isn't supported/.test(p)));
  assert.throws(() => c.registry([v1(), future]), /isn't supported/);
  const r = c.registry([v1(), v2(NOTES).mod]);
  assert.equal(r.authoritative("personal-items").manifest().implementation, a.implementation);
  assert.equal(r.shadow("personal-items").length, 1);
  const twoWriters = { ...v2(NOTES).mod, manifest: () => ({ ...b, authoritative: true }) };
  assert.throws(() => c.registry([v1(), twoWriters]), /exactly one authoritative/);
  assert.throws(() => c.registry([v2(NOTES).mod]), /exactly one authoritative/, "no writer is as wrong as two");
});

test("shadow comparison: V2 over an import of V1's plan is equivalent; any difference is named", async () => {
  const ctx = c.context({ mode: "shadow", purpose: "shadow comparison" });
  const fields = ["label", "category", "status", "place", "partOfBuilding", "serialOnFile"];
  const [a, b] = [await c.query(v1(), ctx, "things"), await c.query(v2(NOTES).mod, ctx, "things")];
  const same = c.compare(a, b, { fields });
  assert.deepEqual([same.equivalent, same.compared], [true, 3]);
  // V2 behind (one item not there) and one category differing: both reported, nothing accepted silently.
  const { g, mod } = v2(NOTES);
  const mower = [...g.ents.values()].find(e => e.attributes.ref === "thing:n_mower"); g.ents.delete(mower.id);
  const mini = [...g.ents.values()].find(e => e.attributes.ref === "thing:n_mini"); mini.attributes.category = "network";
  const d = c.compare(a, await c.query(mod, ctx, "things"), { fields });
  assert.equal(d.equivalent, false); assert.deepEqual(d.onlyIn, { a: 1, b: 0 }); assert.deepEqual(d.differ, [{ ref: "thing:n_mini", fields: ["category"] }]);
  // Nothing imported yet: V2 is empty, so the comparison says so.
  const empty = itemsGraph({ graph: { byType: async () => [], edges: async () => [] } });
  assert.deepEqual(c.compare(a, await c.query(empty, ctx, "things"), { fields }).onlyIn, { a: 3, b: 0 });
});

test("shadow commands can't write: V2 says what it would do; a module that tries to write in shadow is refused", async () => {
  const { g, mod } = v2(NOTES);
  const before = structuredClone([...g.ents.values()]);
  const shadow = c.context({ mode: "shadow" });
  const r = await c.command(mod, shadow, "setStatus", { ref: "thing:n_mower", status: "retired" });
  assert.deepEqual([r.wouldWrite.ref, r.wouldWrite.from, r.wouldWrite.to], ["thing:n_mower", "active", "retired"]);
  assert.deepEqual([...g.ents.values()], before, "nothing changed");
  const rogue = { ...mod, command: async ctx => { ctx.writer.put({ anything: true }); } };
  await assert.rejects(c.command(rogue, shadow, "setStatus", {}), /shadow: a module can't write/);
  await assert.rejects(c.command(mod, c.context({ mode: "live", writer: c.writer({ update: async () => { throw new Error("must not be reached"); } }) }), "setStatus", { ref: "thing:n_mower", status: "retired" }),
    /isn't the authoritative writer/, "a non-authoritative implementation never writes live");
  await assert.rejects(c.command(v1(), shadow, "setStatus", {}), /has no command/);
  assert.throws(() => c.context({ mode: "dry" }), /live or shadow/);
});

test("cut-over gate and rollback: authority moves only with tests, equivalence, a proven rollback and your decision; rolling back leaves V1 as it was", async () => {
  const one = v1(), { mod: two } = v2(NOTES);
  const ctx = c.context({ mode: "shadow" });
  const cmp = c.compare(await c.query(one, ctx, "things"), await c.query(two, ctx, "things"), { fields: ["label", "category", "status", "place"] });
  assert.equal(c.cutoverGate({ from: one, to: two, contractTests: true, comparisons: [] }).ready, false);
  assert.match(c.cutoverGate({ from: one, to: two, contractTests: true, comparisons: [cmp] }).reasons.join(), /rollback not proven/);
  assert.equal(c.cutoverGate({ from: one, to: two, contractTests: false, comparisons: [cmp], rollbackProven: true }).ready, false);
  const ready = c.cutoverGate({ from: one, to: two, contractTests: true, comparisons: [cmp], rollbackProven: true });
  assert.deepEqual([ready.ready, ready.needs], [true, "your separate decision"]);
  // Rollback: authority back to V1; V1's records and answers are exactly as before.
  const notes = structuredClone(NOTES), mine = v1(notes);
  const answer = async () => c.query(mine, ctx, "things");
  const before = await answer();
  const asCutOver = { ...two, manifest: () => ({ ...two.manifest(), authoritative: true }) }, asV1Reader = { ...mine, manifest: () => ({ ...mine.manifest(), authoritative: false }) };
  assert.equal(c.registry([asV1Reader, asCutOver]).authoritative("personal-items").manifest().implementation, two.manifest().implementation);
  const back = c.registry([mine, two]);
  assert.equal(back.authoritative("personal-items"), mine);
  assert.deepEqual(await answer(), before); assert.deepEqual(notes, NOTES, "V1's records untouched");
});

// ── 1.1: versions and the versioned writer ────────────────────────────────
test("1.1: every answer carries its record's version; V1 answers with Inventory's, V2 with the graph's", async () => {
  const ctx = c.context({ mode: "shadow" });
  const a = await c.query(v1(), ctx, "things"), b = await c.query(v2(NOTES).mod, ctx, "things");
  assert.equal(a.find(t => t.ref === "thing:n_mini").version, NOTES.find(n => n.id === "n_mini")._v);
  assert.ok(b.every(t => /^g\d+$/.test(t.version)));
  assert.equal(c.compare(a, b, { fields: ["label", "category"] }).equivalent, true, "versions differ between implementations and aren't compared");
  // A 1.1 module that leaves a version out is caught by Core.
  const forgetful = { ...v1(), query: async () => [{ ref: "thing:x", label: "x" }] };
  await assert.rejects(c.query(forgetful, ctx, "things"), /without its version/);
});

test("1.1: live writes only through Core's versioned writer, with the version read or a create key; 1.0 modules stay read-only", async () => {
  const seen = [];
  const target = { update: async (ref, data, { expect }) => { seen.push([ref, expect]); if (expect !== "g1") throw Object.assign(new Error("changed"), { status: 409 }); return { v: "g2" }; },
    create: async (ref, data, { idem }) => ({ v: "g1", idem }), remove: async () => ({}) };
  const w = c.writer(target);
  assert.throws(() => c.context({ mode: "live", writer: { update: async () => {} } }), /versioned writer/, "a plain writer is refused");
  assert.throws(() => w.update("thing:x", {}, {}), e => e.status === 428);
  assert.throws(() => w.remove("thing:x", {}), e => e.status === 428);
  assert.throws(() => w.create("thing:x", {}, {}), e => e.status === 428);
  assert.throws(() => w.put({}), e => e.status === 428);
  // V2 as if cut over (a test only: authority doesn't move here): a stale version is refused by the store.
  const { mod } = v2(NOTES);
  const asAuthority = { ...mod, manifest: () => ({ ...mod.manifest(), authoritative: true }) };
  const live = c.context({ mode: "live", writer: w });
  await assert.rejects(c.command(asAuthority, live, "setStatus", { ref: "thing:n_mower", status: "retired" }), e => e.status === 428, "no version named: nothing written");
  await assert.rejects(c.command(asAuthority, live, "setStatus", { ref: "thing:n_mower", status: "retired", expect: "g0" }), e => e.status === 409);
  assert.deepEqual((await c.command(asAuthority, live, "setStatus", { ref: "thing:n_mower", status: "retired", expect: "g1" })).wrote.to, "retired");
  // A 1.0 implementation: its reads work, its writes never do, and it can't be a cut-over candidate.
  const old = { ...asAuthority, manifest: () => ({ ...asAuthority.manifest(), contract: "lifedeck.module/1.0", implementation: "items-graph@0.1.0" }) };
  assert.deepEqual(c.check(old), []);
  assert.ok((await c.query(old, c.context({ mode: "shadow" }), "things")).length);
  await assert.rejects(c.command(old, live, "setStatus", { ref: "thing:n_mower", status: "retired", expect: "g1" }), /read-only/);
  const gate = c.cutoverGate({ from: v1(), to: old, contractTests: true, comparisons: [{ equivalent: true }], rollbackProven: true });
  assert.equal(gate.ready, false); assert.match(gate.reasons.join(), /version-checked writes/);
  // Inventory V1 stays the authority, V2 in shadow.
  const r = c.registry([v1(), v2(NOTES).mod]);
  assert.match(r.authoritative("personal-items").manifest().implementation, /^inventory-native@1\.1\./);
  assert.equal(r.shadow("personal-items")[0].manifest().authoritative, false);
});
