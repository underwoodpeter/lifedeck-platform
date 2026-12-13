// node --test cdk/lambda/test_item_links.js -- your connections between
// Personal Items (itemlinks.js, pending.js): directed network and power
// edges between permanent item references, PoE as both, several at once,
// stored once and shown from both ends, no link back the other way and no
// loops, merged ids resolved, journaled with your decision, removable with
// history; and the shape Stage 3.4 walks (what loses network or power when
// something fails). Synthetic Inventory only.
const test = require("node:test");
const assert = require("node:assert/strict");
const il = require("./itemlinks");

const ITEMS = new Set(["thing:modem", "thing:router", "thing:sw1", "thing:sw2", "thing:ap1", "thing:cam", "thing:mini", "thing:ups"]);
const req = (type, from, to, via) => ({ type, from: `thing:${from}`, to: `thing:${to}`, ...(via ? { via } : {}) });

test("a topology: one edge per connection, PoE as network and power, the reciprocal derived, Stage 3.4's walk", () => {
  const p = il.plan([], [req("network", "modem", "router"), req("network", "router", "sw1"), req("network", "sw1", "sw2"), req("network", "sw1", "ap1", "ethernet"),
    req("poe", "sw2", "cam"), req("network", "sw2", "mini"), req("power", "ups", "modem", "ups"), req("power", "ups", "router", "ups"), req("power", "ups", "sw1", "ups")], ITEMS);
  assert.deepEqual([p.add.length, p.already.length, p.refused.length], [10, 0, 0]);
  assert.deepEqual(p.add.filter(l => l.to === "thing:cam").map(l => [l.type, l.via]), [["network", "poe"], ["power", "poe"]]);
  const sw2 = il.around(p.add, "thing:sw2");
  assert.deepEqual(sw2.network.from.map(l => l.from), ["thing:sw1"], "gets network from sw1 (the same edge sw1 shows as 'provides to')");
  assert.deepEqual(sw2.network.to.map(l => l.to).sort(), ["thing:cam", "thing:mini"]);
  assert.deepEqual(sw2.power.to.map(l => l.to), ["thing:cam"]);
  // What loses network if the router fails; what loses power if the UPS does (directly; the camera's PoE comes from sw2, which isn't on the UPS).
  assert.deepEqual([...il.reach(p.add, "thing:router", "network")].sort(), ["thing:ap1", "thing:cam", "thing:mini", "thing:sw1", "thing:sw2"]);
  assert.deepEqual([...il.reach(p.add, "thing:ups", "power")].sort(), ["thing:modem", "thing:router", "thing:sw1"]);
});

test("no duplicates, no link back the other way, no loops, no self-links, only Personal Items; ids are stable", () => {
  const base = il.plan([], [req("network", "router", "sw1"), req("network", "sw1", "sw2")], ITEMS).add;
  const again = il.plan(base, [req("network", "router", "sw1")], ITEMS);
  assert.deepEqual([again.add.length, again.already.length], [0, 1], "the same connection again is reported, not added");
  assert.match(il.plan(base, [req("network", "sw1", "router")], ITEMS).refused[0].why, /other way/);
  assert.match(il.plan(base, [req("network", "sw2", "router")], ITEMS).refused[0].why, /loop/);
  assert.equal(il.plan(base, [req("network", "sw2", "router")], ITEMS).refused[0].confirmable, true, "a network loop can be confirmed as redundant");
  assert.match(il.plan(base, [req("network", "sw1", "sw1")], ITEMS).refused[0].why, /itself/);
  assert.match(il.plan(base, [req("network", "sw1", "toaster")], ITEMS).refused[0].why, /Personal Items/);
  assert.match(il.plan(base, [req("network", "sw1", "ap1", "carrier-pigeon")], ITEMS).refused[0].why, /goes via/);
  assert.equal(il.plan(base, [req("power", "sw1", "router")], ITEMS).add.length, 1, "power the other way is its own type: allowed");
  assert.equal(il.idOf("network", "thing:a", "thing:b"), il.idOf("network", "thing:a", "thing:b"));
  // A batch can't loop through itself either.
  assert.equal(il.plan([], [req("network", "ap1", "cam"), req("network", "cam", "ap1")], ITEMS).refused.length, 1);
  // A merged record's old id is the one kept.
  const merged = new Map([["thing:old-mini", "thing:mini"]]);
  assert.equal(il.plan([], [{ type: "network", from: "thing:sw2", to: "thing:old-mini" }], ITEMS, merged).add[0].to, "thing:mini");
});

test("redundant physical network links are yours to confirm (a ring, a second uplink); never inferred; power loops always refused", () => {
  const base = il.plan([], [req("network", "router", "sw1"), req("network", "sw1", "sw2")], ITEMS).add;
  const ring = il.plan(base, [{ ...req("network", "sw2", "router"), redundant: true }], ITEMS);
  assert.deepEqual([ring.add.length, ring.add[0].redundant], [1, true], "confirmed: stored, marked redundant");
  const after = [...base, ...ring.add];
  assert.deepEqual([...il.reach(after, "thing:router", "network")].sort(), ["thing:sw1", "thing:sw2"], "the walk follows the stated orientation, not the redundant link");
  // A second uplink to sw2 from the router: two providers is just two connections; nothing says "redundant".
  const two = il.plan(after, [req("network", "router", "sw2")], ITEMS).add;
  assert.equal(two.length, 1); assert.equal(two[0].redundant, undefined);
  const pw = il.plan(il.plan([], [req("power", "ups", "sw1", "ups")], ITEMS).add, [{ ...req("power", "sw1", "ups"), redundant: true }], ITEMS);
  assert.deepEqual([pw.add.length, pw.refused[0].confirmable], [0, false], "a power loop is never accepted");
});

test("connections keep their identities through Inventory V1 → Personal Items V2: each end found by its permanent reference", () => {
  const links = il.plan([], [req("network", "router", "sw1"), req("poe", "sw1", "cam"), req("power", "ups", "router", "ups")], ITEMS).add;
  // V2 graph entities carry the Inventory reference (attributes.ref); ids are the graph's own.
  const entities = ["router", "sw1", "cam", "ups"].map((k, i) => ({ id: `ent_${i + 1}`, attributes: { ref: `thing:${k}` } }));
  const byRef = new Map(entities.map(e => [e.attributes.ref, e.id]));
  const g = il.onEntities(links, byRef);
  assert.equal(g.resolved.length, links.length); assert.equal(g.unresolved.length, 0);
  assert.deepEqual(g.resolved.map(l => [l.id, l.fromEntity, l.toEntity]), links.map(l => [l.id, byRef.get(l.from), byRef.get(l.to)]), "same edge ids, ends on the graph's entities");
  // An end not yet in V2 is listed, never guessed.
  assert.equal(il.onEntities(links, new Map([...byRef].filter(([r]) => r !== "thing:cam"))).unresolved.length, 2);
});

// ── Through the handler ────────────────────────────────────────────────────
const { loadHandlers } = require("./fakedynamo");
const H = loadHandlers();
const call = (method, path, body, sub = "owner") => H.pending.handler({ httpMethod: method, path, body: body ? JSON.stringify(body) : null,
  requestContext: { authorizer: { claims: { sub } } } }).then(r => ({ status: r.statusCode, body: JSON.parse(r.body || "null") }));
const note = (id, title, system = "Network & smart home") => H.db.t("main").set(`USER#owner|EVENT#${id}`, { PK: { S: "USER#owner" }, SK: { S: `EVENT#${id}` },
  data: H.toAttr({ id, type: "note", kind: "thing", title, fields: { system }, images: [] }), updatedAt: { S: "2026-12-01T00:00:00.000Z" } });

test("handler: several devices to a switch in one decision, journaled; shown from both ends; removed with history; Inventory untouched", async () => {
  for (const [id, t] of [["modem", "Synthetic modem"], ["router", "Synthetic router"], ["sw", "Synthetic PoE switch"], ["cam", "Synthetic camera"], ["ap", "Synthetic access point"], ["ups", "Synthetic UPS"]]) note(id, t);
  const before = JSON.stringify([...H.db.t("main").values()]);
  const r = await call("POST", "/pending/graph/items/links", { add: [req("network", "modem", "router"), req("network", "router", "sw"), req("poe", "sw", "cam"), req("poe", "sw", "ap"),
    req("power", "ups", "modem", "ups"), req("power", "ups", "router", "ups"), req("power", "ups", "sw", "ups")] });
  assert.equal(r.status, 200); assert.equal(r.body.added.length, 9);
  const decs = H.db.items("intel").filter(x => x.action?.S === "item-links");
  assert.equal(decs.length, 1, "one decision for the batch"); assert.equal(decs[0].actor.S, "owner");
  const plan = (await call("GET", "/pending/graph/items/plan")).body;
  assert.equal(plan.links.length, 9); assert.equal(plan.imported, false);
  const sw = il.around(plan.links, "thing:sw");
  assert.deepEqual([sw.network.from.map(l => l.fromLabel), sw.power.from.map(l => l.fromLabel), sw.network.to.length, sw.power.to.length], [["Synthetic router"], ["Synthetic UPS"], 2, 2]);
  // The same again: nothing new, nothing journaled; the reverse: refused.
  const again = await call("POST", "/pending/graph/items/links", { add: [req("network", "router", "sw"), req("network", "sw", "router")] });
  assert.deepEqual([again.body.added.length, again.body.already.length, again.body.refused.length], [0, 1, 1]);
  assert.equal(H.db.items("intel").filter(x => x.action?.S === "item-links").length, 1);
  // Remove the camera's PoE: kept with its history, gone from the view; adding it back works.
  const cam = plan.links.filter(l => l.to === "thing:cam").map(l => l.id);
  assert.equal((await call("POST", "/pending/graph/items/links", { remove: cam })).status, 200);
  assert.equal((await call("GET", "/pending/graph/items/plan")).body.links.length, 7);
  const kept = H.db.items("intel").filter(x => x.SK.S.startsWith("ITEMLINK#") && x.status.S === "removed");
  assert.equal(kept.length, 2); assert.equal(H.fromAttr(kept[0].history).length, 1);
  assert.equal((await call("POST", "/pending/graph/items/links", { add: [req("poe", "sw", "cam")] })).body.added.length, 2);
  assert.equal(JSON.stringify([...H.db.t("main").values()]), before, "Inventory isn't touched");
  assert.equal((await call("POST", "/pending/graph/items/links", { add: [req("network", "sw", "ap")] }, "someone-else")).status, 403);
  // A ring back to the router: refused as probably accidental, then added when you confirm it's a redundant physical link.
  const ring = await call("POST", "/pending/graph/items/links", { add: [req("network", "ap", "router")] });
  assert.deepEqual([ring.body.added.length, ring.body.refused[0].confirmable], [0, true]);
  const ok = await call("POST", "/pending/graph/items/links", { add: [{ ...req("network", "ap", "router"), redundant: true }] });
  assert.equal(ok.body.added[0].redundant, true);
  assert.equal((await call("GET", "/pending/graph/items/plan")).body.links.find(l => l.id === ok.body.added[0].id).redundant, true);
});

test("connections are separate from Personal Items imports: nothing on the import path reads them", () => {
  const fs = require("node:fs"), path = require("node:path");
  for (const f of ["graphimport.js", "graph.js", "itemplan.js"]) assert.doesNotMatch(fs.readFileSync(path.join(__dirname, f), "utf8"), /ITEMLINK|itemLinks|itemlinks/, f);
});
