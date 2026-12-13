// node --test cdk/lambda/test_subjects.js -- rule subjects by permanent graph
// identity (Phase 3 Stage 3.2, subjects.js): the same results as the
// registry for every ordinary subject; a renamed account keeps its identity
// but is covered only under a name you confirmed; a replacement card never
// inherits a card's authorization; missing, conflicting and closed
// identities cover nothing; the dual read flags every difference and the gate
// refuses any widening; rollback to the registry is exactly today's
// behaviour; nothing is written and executes stays false. Synthetic fixtures.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const subjects = require("./subjects");
const families = require("./families");

// A graph as subjects.js sees it: aliases (key -> entity, confirmed?) and entities.
function graph({ aliases = {}, entities = {} } = {}) {
  let reads = 0;
  return { lookup: { alias: async k => { reads++; return aliases[k] || null; }, entity: async id => { reads++; return entities[id] || null; } }, reads: () => reads };
}
const rule = (ruleId, family, subject, extra = {}) => ({ ruleId, version: 1, status: "suggested", executes: false, scope: { family, subject }, action: { kind: "ledger" }, limits: { amountMax: 200 }, ...extra });
const ACTIVE = type => ({ type, status: "active" });
const base = () => graph({
  aliases: { "ins:ins_A": { entityId: "ent_A", confirmed: true }, "ins:ins_B": { entityId: "ent_B", confirmed: true },
    "credit:e_card|Gold ··1111": { entityId: "ent_C", confirmed: true }, "subscription:e_sub|Plan": { entityId: "ent_S", confirmed: true }, "member:e_m": { entityId: "ent_M", confirmed: true } },
  entities: { ent_A: ACTIVE("payment_instrument"), ent_B: ACTIVE("payment_instrument"), ent_C: ACTIVE("credit_account"), ent_S: ACTIVE("subscription"), ent_M: ACTIVE("loyalty_membership") } });

test("the graph agrees with the registry on every ordinary subject (semantic equivalence)", async () => {
  const g = base(), r = subjects.resolver(g.lookup);
  const cases = [["P1", "ins_A", "ins_A"], ["P1", "ins_A", "ins_B"], ["R1", "e_card|Gold ··1111", "e_card|Gold ··1111"], ["P3", "e_sub|Plan", "e_sub|Plan"], ["R4", "e_m", "e_m"], ["P1", "ins_A", null]];
  for (const [f, a, b] of cases) {
    const [reg, gr] = [await subjects.covers(f, a, b, r, "registry"), await subjects.covers(f, a, b, r, "graph")];
    assert.equal(gr.covered, reg.covered, `${f} ${a} / ${b}`);
  }
  // resolution is cached: the same subject is read once
  const before = g.reads(); await r.resolve("P1", "ins_A"); assert.equal(g.reads(), before);
  await assert.rejects(subjects.covers("P1", "a", "a", r, "live"), /subject mode/);
});

test("a renamed account keeps its permanent identity, but carries authorization only under a name you confirmed", async () => {
  const renamed = graph({ aliases: { "credit:e_card|Gold ··1111": { entityId: "ent_C", confirmed: true }, "credit:e_card|Gold Card ··1111": { entityId: "ent_C", confirmed: true },
    "credit:e_card|Gold (unreviewed)": { entityId: "ent_C", confirmed: false } }, entities: { ent_C: ACTIVE("credit_account") } });
  const r = subjects.resolver(renamed.lookup);
  assert.equal((await subjects.covers("R1", "e_card|Gold ··1111", "e_card|Gold Card ··1111", r, "registry")).covered, false, "the registry loses a renamed line");
  const ok = await subjects.covers("R1", "e_card|Gold ··1111", "e_card|Gold Card ··1111", r, "graph");
  assert.deepEqual([ok.covered, ok.outcome], [true, "same entity, confirmed name"]);
  const no = await subjects.covers("R1", "e_card|Gold ··1111", "e_card|Gold (unreviewed)", r, "graph");
  assert.deepEqual([no.covered, no.outcome], [false, "same entity, unconfirmed name"], "never wider by itself");
});

test("a replacement card never inherits its card's authorization; a closed card covers nothing", async () => {
  // ins_N replaces ins_A: a different entity (the registry's `replaces` is not an identity)
  const g = graph({ aliases: { "ins:ins_A": { entityId: "ent_A", confirmed: true }, "ins:ins_N": { entityId: "ent_N", confirmed: true } },
    entities: { ent_A: ACTIVE("payment_instrument"), ent_N: ACTIVE("payment_instrument") } });
  const r = subjects.resolver(g.lookup);
  assert.equal((await subjects.covers("P1", "ins_A", "ins_N", r, "graph")).covered, false);
  const closed = graph({ aliases: { "ins:ins_A": { entityId: "ent_A", confirmed: true } }, entities: { ent_A: { type: "payment_instrument", status: "closed" } } });
  const c = await subjects.covers("P1", "ins_A", "ins_A", subjects.resolver(closed.lookup), "graph");
  assert.deepEqual([c.covered, c.outcome], [false, "unresolved"]);
  assert.match(c.why, /closed: its authorization isn't carried over/);
});

test("missing, conflicting, erased and ambiguous identities fail safe: nothing is covered", async () => {
  const g = graph({ aliases: { "ins:ins_X": { entityId: "ent_X", confirmed: true }, "ins:ins_E": { entityId: "ent_E", confirmed: true },
    "ins:ins_D1": { entityId: "ent_D1", confirmed: true } },
    entities: { ent_X: ACTIVE("credit_account"), ent_E: { type: "payment_instrument", status: "erased" }, ent_D1: ACTIVE("payment_instrument") } });
  const r = subjects.resolver(g.lookup);
  const why = async (a, b = a) => (await subjects.covers("P1", a, b, r, "graph"));
  assert.match((await why("ins_none")).why, /no permanent identity/);
  assert.match((await why("ins_X")).why, /conflicting identity/);
  assert.match((await why("ins_E")).why, /erased/);
  assert.match((await subjects.covers("P1", "ins_D1", null, r, "graph")).why, /no subject/);
  assert.match((await subjects.covers("A4", "x", "x", r, "graph")).why, /isn't a per-subject family/);
  for (const x of [await why("ins_none"), await why("ins_X"), await why("ins_E")]) assert.equal(x.covered, false);
});

test("the dual read: the same as the registry today, every difference named, and the gate refuses widening", async () => {
  const g = base(), r = subjects.resolver(g.lookup);
  const rules = [rule("r_A", "P1", "ins_A"), rule("r_C", "R1", "e_card|Gold ··1111", { action: { kind: "file" } })];
  const fams = [{ family: "P1", subject: "ins_A", amount: 50, attribution: "certain" }, { family: "R1", subject: "e_card|Gold ··1111", amount: 300 }, { family: "A4" }];
  const d = await subjects.dualRead(fams, rules, r);
  assert.deepEqual(d.map(x => [x.family, x.registry.result, x.graph.result, x.outcome]), [["P1", "suggest", "suggest", "same"], ["R1", "manual", "manual", "same"]], "ceilings hold either way");
  // A renamed line under an unconfirmed name: the graph would be narrower (yours), never wider.
  const g2 = graph({ aliases: { "ins:ins_A": { entityId: "ent_A", confirmed: true }, "ins:ins_A2": { entityId: "ent_A", confirmed: false } }, entities: { ent_A: ACTIVE("payment_instrument") } });
  const d2 = await subjects.dualRead([{ family: "P1", subject: "ins_A2", amount: 10, attribution: "certain" }], [rule("r_A", "P1", "ins_A")], subjects.resolver(g2.lookup));
  assert.equal(d2[0].outcome, "same", "neither covers it: the registry by name, the graph by an unconfirmed name");
  // A confirmed new name: the graph covers what the registry doesn't -- flagged as wider, so the gate isn't ready.
  const g3 = graph({ aliases: { "ins:ins_A": { entityId: "ent_A", confirmed: true }, "ins:ins_A2": { entityId: "ent_A", confirmed: true } }, entities: { ent_A: ACTIVE("payment_instrument") } });
  const d3 = await subjects.dualRead([{ family: "P1", subject: "ins_A2", amount: 10, attribution: "certain" }], [rule("r_A", "P1", "ins_A")], subjects.resolver(g3.lookup));
  assert.deepEqual([d3[0].registry.result, d3[0].graph.result, d3[0].outcome], ["manual", "suggest", "graph-wider"]);
  const resolutions = new Map([["r_A", { entityId: "ent_A" }], ["r_C", { entityId: "ent_C" }]]);
  assert.equal(subjects.gate({ rules, resolutions, replay: d }).ready, true);
  assert.equal(subjects.gate({ rules, resolutions, replay: [...d, ...d3] }).ready, false, "any widening blocks the cut-over");
  assert.equal(subjects.gate({ rules, resolutions: new Map([["r_A", { unresolved: "x" }]]), replay: d }).ready, false, "every rule subject must resolve");
  assert.equal(subjects.gate({ rules: [...rules, rule("r_X", "P1", "ins_B", { executes: true })], resolutions: new Map([...resolutions, ["r_X", { entityId: "ent_B" }]]), replay: d }).ready, false, "nothing may execute");
  assert.equal(subjects.gate({ rules, resolutions, replay: [] }).ready, false, "no replay, no cut-over");
});

test("rollback: the registry mode is exactly today's matching, and nothing is written or changed", async () => {
  const g = base(), r = subjects.resolver(g.lookup);
  const rules = [rule("r_A", "P1", "ins_A"), rule("r_B", "P1", "ins_B", { limits: { amountMax: 20 } }), rule("r_M", "R4", "e_m", { action: { kind: "loyalty" } })];
  const before = structuredClone(rules);
  const items = [{ family: "P1", subject: "ins_A", amount: 5, attribution: "certain" }, { family: "P1", subject: "ins_B", amount: 50, attribution: "certain" },
    { family: "P1", subject: "ins_Z", amount: 5, attribution: "certain" }, { family: "R4", subject: "e_m" }, { family: "P1", subject: null, attribution: "uncertain" }];
  const reg = await subjects.predicate(items, rules, r, "registry");
  for (const f of items) assert.deepEqual(families.matchRules(f, rules, { sameSubject: reg }), families.matchRules(f, rules), `${f.family} ${f.subject}`);
  for (const f of items) assert.deepEqual(families.matchRules(f, rules, {}), families.matchRules(f, rules));
  await subjects.dualRead(items, rules, r);
  assert.deepEqual(rules, before, "the dual read changes no rule");
  assert.ok(rules.every(x => x.executes === false));
  // One authoritative writer per record: subjects.js only reads.
  const src = fs.readFileSync(path.join(__dirname, "subjects.js"), "utf8");
  for (const w of ["PutItem", "UpdateItem", "DeleteItem", "TransactWrite", "putEntity", "putAlias", "putRelationship", "change(", ".close("]) assert.ok(!src.includes(w), `subjects.js mentions ${w}`);
});
