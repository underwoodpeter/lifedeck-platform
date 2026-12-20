// Checks the shipped competition dataset against the sanitised export it came from.
//   node tools/competition-demo/verify-dataset.mjs <export-dir>
// Every shipped record must be traceable to the export, unchanged; the owner and guest
// datasets must stay distinct; nothing operational or identifying may be shipped; and the
// three recorded findings must follow from the shipped data. Prints one JSON result.
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { DATASET_VERSION, PROVENANCE, OWNER, GUEST } from "../../app/src/demo/competition/dataset.js";

const dir = process.argv[2];
const items = JSON.parse(fs.readFileSync(path.join(dir, "sanitized/owner-records.json")));
const guestExport = JSON.parse(fs.readFileSync(path.join(dir, "sanitized/guest-response.json")));
const results = [];
const check = (name, fn) => { try { fn(); results.push({ name, ok: true }); } catch (e) { results.push({ name, ok: false, error: e.message.split("\n")[0] }); } };
const kind = i => i.SK.split("#")[0];
const byId = list => Object.fromEntries(list.map(x => [x.id, x]));
const ev = byId(OWNER.data.events), tr = byId(OWNER.data.travelers);

check("every shipped owner event is an exported EVENT record, unchanged", () => {
  const src = items.filter(i => kind(i) === "EVENT");
  assert.equal(OWNER.data.events.length, src.length);
  for (const i of src) { assert.ok(ev[i.data.id], `missing ${i.data.id}`); assert.equal(i.SK, `EVENT#${i.data.id}`); assert.deepEqual(ev[i.data.id], i.data); }
});
check("every shipped traveler is an exported TRAVELER record, unchanged apart from server-computed passports", () => {
  const src = items.filter(i => kind(i) === "TRAVELER");
  assert.equal(OWNER.data.travelers.length, src.length);
  for (const i of src) { const { passports, ...rest } = tr[i.data.id]; assert.deepEqual(rest, i.data);
    const docs = OWNER.data.events.filter(e => e.type === "document" && e.docType === "Passport" && e.travelerId === i.data.id);
    assert.deepEqual(passports.map(p => p.id), docs.map(d => d.id));
    for (const p of passports) { const d = ev[p.id]; assert.equal(p.expiry, d.checkOutDate || ""); assert.equal(p.number, d.confirmation || ""); assert.equal(p.country, d.visaCountry || ""); } }
});
check("the guest dataset is the sanitised recovered guest response, as it is", () => assert.deepEqual(GUEST, guestExport));
check("demo metadata: no records invented (pending, Inbox log, watches empty; no settings or currencies)", () => {
  assert.deepEqual(OWNER.pending, []); assert.deepEqual(OWNER.log, []); assert.deepEqual(OWNER.watches, []);
  assert.deepEqual(OWNER.settings, {}); assert.deepEqual(OWNER.autoKinds, {}); assert.deepEqual(OWNER.data.currencies, []);
  assert.deepEqual(Object.keys(OWNER).sort(), ["autoKinds", "data", "log", "pending", "settings", "watches"]);
});
check("identifiers and relationships preserved (every reference resolves)", () => {
  for (const e of OWNER.data.events) {
    if (e.travelerId) assert.ok(tr[e.travelerId], `${e.id} -> ${e.travelerId}`);
    for (const t of e.travelerIds || []) assert.ok(tr[t], `${e.id} -> ${t}`);
    for (const tp of e.travelerPassports || []) { assert.ok(tr[tp.travelerId], `${e.id} -> ${tp.travelerId}`); assert.ok(!tp.passportId || ev[tp.passportId], `${e.id} -> ${tp.passportId}`); }
  }
  for (const e of GUEST.events) assert.ok(ev[e.id], `guest ${e.id} not an owner record`);
  for (const t of GUEST.travelers) { assert.ok(tr[t.id]); for (const p of t.passports) assert.ok(ev[p.id], `guest passport ${p.id}`); }
});
check("both of Casey's passport records kept, as recovered (owner and guest)", () => {
  const casey = OWNER.data.travelers.find(t => t.name === "Casey Moreno");
  assert.deepEqual(casey.passports.map(p => [p.id, p.country, p.expiry]), [["e_doc4", "", "2027-01-12"], ["pp_alex", "USA", "2027-01-12"]]);
  assert.deepEqual(GUEST.travelers.find(t => t.name === "Casey Moreno").passports.map(p => [p.id, p.expiry]), [["e_doc4", "2027-01-12"], ["pp_alex", "2027-01-12"]]);
});
check("the allergy and allergist records are in the owner dataset, not the guest's", () => {
  assert.equal(ev.al_casey_treenut?.docType, "Allergy"); assert.equal(ev.e_allergist?.category, "Health");
  assert.ok(!GUEST.events.some(e => e.id === "al_casey_treenut" || e.id === "e_allergist"));
});
check("owner and guest datasets are distinct (guest: fewer records, no documents, health only as the one dietary line)", () => {
  assert.ok(GUEST.isGuest === true && !("isGuest" in OWNER.data));
  assert.ok(GUEST.events.length < OWNER.data.events.length);
  assert.ok(!GUEST.events.some(e => e.type === "document"));
  const g = JSON.stringify(GUEST).toLowerCase();
  for (const w of ["severity", "reaction", "epinephrine", "allergist", "emergencymedication", "auto-injector"]) assert.ok(!g.includes(w), w);
  assert.deepEqual(GUEST.travelers.flatMap(t => t.dietary || []).map(d => d.text), ["Casey Moreno: tree-nut allergy -- no tree nuts, including traces"]);
});
check("fixed dates as recovered (no relative dates)", () => {
  assert.equal(ev.e_fl1.date, "2027-01-07"); assert.equal(ev.e_fl2.date, "2027-01-16");
  const src = fs.readFileSync(new URL("../../app/src/demo/competition/dataset.js", import.meta.url), "utf8");
  assert.ok(!/day\(|Date\.now|new Date/.test(src));
});
check("nothing operational, authorization-related or identifying shipped", () => {
  const s = fs.readFileSync(new URL("../../app/src/demo/competition/dataset.js", import.meta.url), "utf8");
  for (const k of ['"PK"', '"SK"', '"rev"', '"createRev"', '"createKey"', '"createdBy"', '"updatedBy"', '"createdVia"', '"updatedVia"', "SHARE#", "guestUserId", "ownerUserId", "guestEmail", "grants", "BEDROCKUSAGE", "YEARCOLORS"])
    assert.ok(!s.includes(k), k);
  assert.ok(!/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/.test(s), "a UUID");
  assert.ok(!/\b\d{12}\b/.test(s), "a 12-digit number");
  assert.ok(!/execute-api|amazonaws|cognito|eyJ[A-Za-z0-9_-]{10}|AKIA|ASIA[A-Z0-9]{8}|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[a-z]{2,}/i.test(s), "an endpoint, token or email");
});
check("finding 1: Casey's passport expires during the trip", () => {
  const exp = "2027-01-12"; assert.ok(ev.e_fl1.date < exp && exp < ev.e_fl2.date);
  assert.ok(OWNER.data.travelers.find(t => t.name === "Casey Moreno").passports.every(p => p.expiry === exp));
});
check("finding 2: no recorded way from home to PDX for the outbound flight", () => {
  assert.equal(ev.e_fl1.fromCity, "Portland (PDX)");
  assert.ok(!ev.e_fl1.connections || Object.keys(ev.e_fl1.connections).length === 0);
  assert.ok(!OWNER.data.events.some(e => e.type === "car_rental" && e.date === "2027-01-07"));
});
check("finding 3: tree-nut allergy on file, outbound flight booked with standard meals", () => {
  assert.equal(ev.al_casey_treenut.allergen, "Tree nuts"); assert.equal(ev.al_casey_treenut.travelerId, "t_alex");
  assert.match(ev.e_fl1.notes, /Meals: standard/);
});
check("provenance names the export's checksums and labels the guest response as recovered", () => {
  const sums = Object.fromEntries(fs.readFileSync(path.join(dir, "sanitized/SHA256SUMS"), "utf8").trim().split("\n").map(l => l.split(/\s+/).reverse()));
  assert.equal(PROVENANCE.sanitizedSha256["owner-records.json"], sums["owner-records.json"]);
  assert.equal(PROVENANCE.sanitizedSha256["guest-response.json"], sums["guest-response.json"]);
  assert.match(PROVENANCE.guest, /Recovered .* independently reconstructed .* Not an original capture/);
  assert.match(DATASET_VERSION, /^openclaw-challenge-2026-12-18-[0-9a-f]{12}$/);
});

const failed = results.filter(r => !r.ok);
console.log(JSON.stringify({ datasetVersion: DATASET_VERSION, passed: results.length - failed.length, of: results.length, failed }, null, 1));
process.exit(failed.length ? 1 : 0);
