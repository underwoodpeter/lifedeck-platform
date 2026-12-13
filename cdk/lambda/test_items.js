// node --test cdk/lambda/test_items.js -- Personal Items (Phase 3 Stage 3.3):
// the read-only plan from Inventory and LifeDeck's monitoring configuration
// (itemplan.js) and the protected identifier keys (identifiers.js).
// Synthetic notes and keys only.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const ip = require("./itemplan");
const ids = require("./identifiers");
const kr = require("./keyring");

const note = (id, kind, title, fields = {}, extra = {}) => ({ id, type: "note", kind, title, fields, images: [], ...extra });
const NOTES = [
  note("n_room1", "room", "Utility room", { where: "Main house" }), note("n_room2", "room", "Office", { where: "Main house" }), note("n_bldg", "building", "Garage"),
  note("n_bath1", "room", "Bathroom", { where: "Synthetic Farm · Main house" }), note("n_bath2", "room", "Bathroom", { where: "Synthetic Farm · Cottage" }),
  note("n_mini", "thing", "Synthetic Mac mini", { system: "Network & smart home", where: "Office", brand: "Apple", model: "Mac mini", serial: "C02SYNTH0001", specs: "aa:bb:cc:dd:ee:ff 16 GB" }),
  note("n_router", "thing", "Synthetic router", { system: "Network & smart home", where: "office", feeds: "Synthetic Mac mini", serial: "RTR-0001" }),
  note("n_ups", "thing", "Synthetic UPS", { system: "Electrical", where: "Utility room", feeds: "Synthetic router, Nothing by that name" }),
  note("n_boiler", "thing", "Synthetic boiler", { system: "Heating & cooling", where: "Utility room", is: "Part of the building", warrantyEnd: "2030-01-01" }),
  note("n_phone", "thing", "Synthetic iPhone", { system: "Other", where: "Kitchen" }),
  note("n_dup", "thing", "Synthetic router", { system: "Network & smart home", serial: "rtr 0001" }),
  note("n_old", "thing", "Synthetic old fridge", { system: "Appliances", is: "Removed" }),
  note("n_named", "thing", "Fridge S/N: SYNTH12345", { system: "Appliances", brand: "Example", model: "FR-1" }),
  note("n_roof", "thing", "Synthetic roof", { system: "Structure & outside", is: "Part of the building" }),
  note("n_gate", "access", "Synthetic gate code", { system: "Structure & outside", where: "Garage", specs: "code 4321" }),
  note("n_fan", "thing", "Synthetic fan", { system: "Electrical", where: "Synthetic Farm · Cottage · Bathroom", feeds: "the upstairs, the hall" }),
  note("n_heater", "thing", "Synthetic heater", { system: "Water", where: "Synthetic Farm · Bathroom" }),
];
const SOURCES = { home: { router: "Synthetic router", ups: "Synthetic UPS", computers: ["Synthetic Mac mini"], alwaysOn: "Synthetic Mac mini", aps: "Missing AP" },
  zones: [{ id: "z1", label: "Downstairs", boiler: "Synthetic boiler" }], yolink: [{ id: "y1", label: "Synthetic sensor", kind: "temp", zone: "z1" }],
  doors: [{ id: "d1", label: "Garage door", existingThing: "n_roof", hasMac: true }], services: ["Backup workstation"] };

test("the plan: physical things are items, monitored systems keep their own types, locations and feeds only on exact names", () => {
  const p = ip.plan({ notes: NOTES, sources: SOURCES, merged: [{ from: "n_gone", to: "n_mini" }] });
  assert.equal(p.writes, 0); assert.equal(p.inventoryAuthoritative, true);
  assert.ok(!p.entities.some(x => x.key === "thing:n_gate"), "an access record is never an item");
  assert.equal(p.counts.excluded.accessRecords, 1);
  assert.ok(!JSON.stringify(p).includes("gate code") && !JSON.stringify(p).includes("4321"), "nothing of an access record is carried");
  const e = k => p.entities.find(x => x.key === k);
  assert.deepEqual([e("thing:n_mini").category, e("thing:n_phone").category, e("thing:n_boiler").category, e("thing:n_roof").category], ["computer", "mobile", "home_equipment", "other"]);
  assert.equal(e("thing:n_old").status, "retired");
  assert.ok(e("thing:n_boiler").attributes.partOfBuilding);
  assert.ok(p.entities.every(x => x.provenance.class === "proposed"), "everything is a proposal");
  for (const k of ["system:zone:z1", "system:home-power", "network:home", "agent:homenet", "service_endpoint:yolink", "service_endpoint:backup-workstation"])
    assert.notEqual(e(k)?.type, "item", `${k} is not forced into item`);
  assert.deepEqual(e("thing:n_mini").aliases.map(a => a.value), ["n_mini", "n_gone"], "a merged record is an alias, not a replacement");
  assert.ok(!p.relationships.some(r => r.type === "supersedes"), "no replacement is ever inferred");
  const has = (type, from, to) => p.relationships.some(r => r.type === type && r.from === from && r.to === to);
  assert.ok(has("locatedAt", "thing:n_mini", "place:n_room2") && has("locatedAt", "thing:n_ups", "place:n_room1"));
  assert.ok(has("locatedAt", "thing:n_fan", "place:n_bath2"), "a shared room name is told apart by its building in the path");
  assert.ok(p.conflicts.some(c => c.key === "thing:n_heater" && c.kind === "location ambiguous"), "two Bathrooms and no building: yours");
  assert.equal(p.conflicts.filter(c => c.key === "thing:n_fan" && c.kind === "feeds something not in Inventory").length, 1, "one report per thing");
  assert.ok(p.conflicts.some(c => c.key === "thing:n_phone" && /not a recorded place/.test(c.kind)), "Kitchen isn't a recorded room");
  assert.ok(has("serves", "thing:n_boiler", "system:zone:z1") && has("serves", "thing:n_ups", "system:home-power"));
  assert.ok(has("coveredBy", "thing:n_boiler", "coverage:n_boiler"));
  assert.ok(p.conflicts.some(c => c.kind === "feeds something not in Inventory"));
  assert.ok(p.conflicts.some(c => /monitored device not in Inventory/.test(c.kind) && /add it to Inventory first/.test(c.why)), "a monitored device outside Inventory is a proposal to add it there");
  assert.ok(has("monitoredBy", "thing:n_roof", "agent:homenet"), "a door configured with its Inventory thing links to that thing");
});

test("duplicates: a shared serial and a shared name are proposals for you, never merges", () => {
  const p = ip.plan({ notes: NOTES, sources: SOURCES });
  const serial = p.conflicts.find(c => c.kind === "same serial"), name = p.conflicts.find(c => c.kind === "same name");
  assert.deepEqual(serial.keys.sort(), ["thing:n_dup", "thing:n_router"]);
  assert.match(serial.why, /a merge, not a replacement/);
  assert.deepEqual(name.keys.sort(), ["thing:n_dup", "thing:n_router"]);
  assert.equal(p.entities.filter(x => x.key.startsWith("thing:n_router") || x.key === "thing:n_dup").length, 2, "both records stay");
  // a name shared by two things makes HomeNet's match ambiguous, so nothing is linked by name alone
  assert.ok(p.conflicts.some(c => c.kind === "monitored device ambiguous"));
});

test("protected identifiers never leave the plan: serials, specs and identifiers in names reduce to flags", () => {
  const p = ip.plan({ notes: NOTES, sources: SOURCES });
  const text = JSON.stringify([p, ip.groups(p)]);
  for (const secret of ["C02SYNTH0001", "RTR-0001", "rtr 0001", "aa:bb:cc:dd:ee:ff", "SYNTH12345", "16 GB"]) assert.ok(!text.includes(secret), `the plan carries ${secret}`);
  const mini = p.entities.find(x => x.key === "thing:n_mini");
  assert.deepEqual([mini.protected.serial, mini.protected.identifiersInText], [true, ["mac"]]);
  assert.match(p.entities.find(x => x.key === "thing:n_named").label, /^Example FR-1 \(its name holds an identifier\)$/);
  assert.ok(p.conflicts.some(c => c.kind === "hardware address in configuration"));
  assert.deepEqual(p.counts.protected, { withSerial: 3, identifiersInText: 2 });
  assert.deepEqual(ip.identifiersIn("imei 490154203237518, not 490154203237519; VIN 1HGCM82633A004352; 89014103211118510720"), { imei: 1, iccid: 1, vin: 1 });
});

test("review groups: each with its exact plan hash; the hash changes when the plan does", () => {
  const p = ip.plan({ notes: NOTES, sources: SOURCES });
  const gs = ip.groups(p);
  const ids = gs.map(g => g.id);
  for (const g of ["computers-mobile", "network-power", "home-equipment", "building", "places", "systems", "coverage"]) assert.ok(ids.includes(g), g);
  assert.ok(gs.find(g => g.id === "systems").body.entities.every(e => e.type !== "item"));
  assert.ok(gs.find(g => g.id === "building").body.entities.some(e => e.key === "thing:n_roof"));
  const again = ip.groups(ip.plan({ notes: NOTES, sources: SOURCES }));
  assert.deepEqual(again.map(g => g.hash), gs.map(g => g.hash), "deterministic");
  const changed = ip.groups(ip.plan({ notes: NOTES.map(n => n.id === "n_phone" ? { ...n, title: "Synthetic iPhone 2" } : n), sources: SOURCES }));
  assert.notEqual(changed.find(g => g.id === "computers-mobile").hash, gs.find(g => g.id === "computers-mobile").hash);
  assert.equal(changed.find(g => g.id === "places").hash, gs.find(g => g.id === "places").hash, "other groups keep theirs");
  // every question is in exactly one group (configuration questions in their own)
  const asked = gs.flatMap(g => g.conflicts);
  assert.equal(asked.length, p.conflicts.length); assert.equal(new Set(asked).size, asked.length);
  assert.ok(gs.find(g => g.id === "monitoring").conflicts.some(c => c.kind === "hardware address in configuration"));
});

// ── Identifier keys ────────────────────────────────────────────────────────
function harness(recoveryPubs) {
  const records = new Map();
  const store = { list: async () => [...records.values()].map(r => structuredClone(r)), get: async v => structuredClone(records.get(v)),
    put: async (r, { isNew }) => { if (isNew && records.has(r.version)) throw new Error("exists"); records.set(r.version, structuredClone(r)); } };
  let pubs = recoveryPubs;
  const k = ids.identifierKeys({ store, kek: kr.localKek(), recoveryKeys: async () => pubs, now: () => "2026-12-12T00:00:00.000Z" });
  return { k, records, setPubs: p => { pubs = p; } };
}
const pair = () => { const p = crypto.generateKeyPairSync("x25519"); return { priv: p.privateKey, pub: p.publicKey.export({ format: "der", type: "spki" }).toString("base64") }; };

test("identifier keys: hashes match across forms and rotations; the key is never stored or returned in the clear", async () => {
  const mac = pair(), phone = pair();
  const { k, records } = harness([mac.pub, phone.pub]);
  await assert.rejects(k.hash("serial", "ABC123"), /no identifier key/);
  assert.deepEqual((await k.init()).created, true);
  assert.equal((await k.init()).created, false, "init only once");
  const a = await k.hash("mac", "AA:BB:CC:DD:EE:FF"), b = await k.hash("mac", "aabb.ccdd.eeff");
  assert.equal(a.hash, b.hash); assert.equal(a.last4, "eeff"); assert.equal(a.keyVersion, 1);
  assert.notEqual((await k.hash("serial", "AABBCCDDEEFF")).hash, a.hash, "kinds are kept apart");
  await k.rotate();
  const c = await k.hash("mac", "aa-bb-cc-dd-ee-ff");
  assert.equal(c.keyVersion, 2); assert.notEqual(c.hash, a.hash);
  assert.ok((await k.candidates("mac", "AA:BB:CC:DD:EE:FF")).some(x => x.keyVersion === 1 && x.hash === a.hash), "an old hash still matches after rotation");
  await assert.rejects(k.retire(2), /newest active/);
  assert.equal((await k.retire(1)).status, "retired");
  assert.ok((await k.candidates("mac", "aa:bb:cc:dd:ee:ff")).some(x => x.hash === a.hash), "retired keys still match");
  assert.equal((await k.hash("mac", "aa:bb:cc:dd:ee:ff")).keyVersion, 2);
  for (const r of records.values()) {
    assert.ok(!JSON.stringify(r).match(/"key"/), "no clear key field");
    assert.equal(r.wraps.length, 2);
    assert.ok(!r.canary.value.match(/^[0-9a-f:]{17}$/), "the canary is synthetic");
  }
  const surface = JSON.stringify([await k.verify(), await k.hash("serial", "ZZZ999"), await k.candidates("imei", "490154203237518")]);
  assert.ok(!surface.includes("kekWrapped") && !/"wraps"/.test(surface));
  assert.throws(() => ids.normalize("pin", "1234"), /no identifier kind/);
  assert.throws(() => ids.normalize("serial", "a-1"), /too short/);
});

test("identifier keys: canaries verify through KMS and offline with either recovery key; re-wrap follows the recovery keys", async () => {
  const mac = pair(), phone = pair(), next = pair();
  const h = harness([mac.pub, phone.pub]);
  await h.k.init(); await h.k.rotate();
  const v = await h.k.verify();
  assert.equal(v.ok, true); assert.ok(v.versions.every(x => x.canary === "ok"));
  for (const rec of h.records.values()) for (const key of [mac, phone]) assert.equal(ids.verifyOffline(rec, key.priv).ok, true, "each recovery key alone opens it, outside AWS");
  assert.equal(ids.verifyOffline([...h.records.values()][0], next.priv).ok, false);
  // a third key registered, the iPhone's revoked: verify flags the gap, re-wrap closes it
  h.setPubs([mac.pub, next.pub]);
  assert.equal((await h.k.verify()).ok, false);
  assert.equal((await h.k.rewrap()).changed, 2);
  assert.equal((await h.k.verify()).ok, true);
  for (const rec of h.records.values()) { assert.equal(ids.verifyOffline(rec, next.priv).ok, true); assert.equal(ids.verifyOffline(rec, phone.priv).ok, false, "a revoked key's wraps are removed"); }
  // tampering with a canary is caught
  const r1 = h.records.get(1); h.records.set(1, { ...r1, canary: { ...r1.canary, hash: "x".repeat(32) } });
  assert.equal((await h.k.verify()).ok, false);
});
