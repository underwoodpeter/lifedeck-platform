// Personal Items, planned (Phase 3 Stage 3.3, FUTURE_ARCHITECTURE.md §18.16).
// Pure and read-only: what the existing Inventory (Notes of kind thing and
// access, with rooms, buildings and properties) and LifeDeck's monitoring
// configuration (HomeNet, heat, Systems) would become in the graph, every
// fact a proposal with its source. Inventory stays authoritative: the graph
// would hold items imported from it under their Inventory ids, never a
// second inventory; a device LifeDeck monitors that isn't in Inventory is a
// proposal to add it to Inventory first.
//
// Physical things only are `item`s. Heating zones, the home network, power,
// LifeDeck's collectors and cloud services keep their own types (system,
// network, agent, service_endpoint) and are linked by typed relationships.
//
// Identity: one item per Inventory thing. Records are never merged on a
// matching name; a shared serial is a strong merge proposal, a shared name
// a weak one, both the owner's. A merge, a rename, a replacement and an
// ownership transfer are different things (§18.16).
//
// Protected identifiers never leave this module: serials, specs text and
// anything that reads like a serial, IMEI, VIN, MAC or ICCID are reduced to
// flags. A serial is compared only to find duplicates, in memory.
const crypto = require("crypto");

const CATEGORIES = ["computer", "mobile", "wearable", "vehicle", "home_equipment", "network", "tool", "machinery", "travel_equipment", "security_key", "other"];
const STATUSES = ["active", "retired"];
const flat = s => String(s || "").trim().toLowerCase().replace(/\s+/g, " ");

// What a thing is, from its name, make and model, then its Inventory system.
const KEYWORDS = [
  [/\b(iphone|ipad|phone|tablet|pixel|galaxy)\b/, "mobile"],
  [/\b(apple watch|watch|airpods|earbuds|hearing aid|oura|ring)\b/, "wearable"],
  [/\b(macbook|mac mini|mac studio|imac|laptop|desktop|computer|nas|server)\b/, "computer"],
  [/\b(router|mesh|access point|switch|modem|ont|bridge|hub|ups|nvr|camera|doorbell|printer|repeater|extender|eero|unifi|ubiquiti)\b/, "network"],
  [/\b(car|truck|suv|tesla|vehicle|motorcycle|bicycle|bike|boat|trailer|kayak)\b/, "vehicle"],
  [/\b(mower|snow ?blower|tractor|chainsaw|trimmer|blower|pressure washer)\b/, "machinery"],
  [/\b(drill|saw|sander|tool|ladder|compressor)\b/, "tool"],
  [/\b(luggage|suitcase|tracker|airtag|adapter)\b/, "travel_equipment"],
  [/\b(yubikey|security key)\b/, "security_key"],
];
const BY_SYSTEM = { "network & smart home": "network", water: "home_equipment", appliances: "home_equipment", electrical: "home_equipment",
  "heating & cooling": "home_equipment", vehicles: "vehicle", "garage & yard": "machinery" };
function categoryOf(n) {
  const f = n.fields || {}, text = flat(`${n.title} ${f.brand || ""} ${f.model || ""} ${f.device || ""}`);
  for (const [re, c] of KEYWORDS) if (re.test(text)) return { category: c, why: "its name, make or model" };
  const sys = flat(f.system);
  if (BY_SYSTEM[sys]) return { category: BY_SYSTEM[sys], why: `Inventory system "${f.system}"` };
  return { category: "other", why: f.system ? `Inventory system "${f.system}"` : "nothing says what it is" };
}

// ── Protected identifiers: recognized, never carried ───────────────────────
// The one detector (masking.js), shared with masking and the exposure assessment.
const { identifiersIn } = require("./masking");
const serialHash = v => v ? crypto.createHash("sha256").update(`lifedeck-dup|${flat(v).replace(/[^a-z0-9]/g, "")}`).digest("hex") : null;

// ── The plan ───────────────────────────────────────────────────────────────
// notes: Inventory and location notes; sources: { home: { router, ups,
// computers, alwaysOn, aps }, zones: [{ id, label, boiler }], yolink: [{ id,
// label, kind, zone }], doors: [{ id, label, existingThing, hasMac }],
// services: [name] }; merged: [{ from, to }] (records already merged by you).
function plan({ notes = [], sources = {}, merged = [] }) {
  const entities = [], rels = [], conflicts = [];
  const add = (key, e) => entities.push({ key, ...e, provenance: { class: "proposed", ...(e.provenance || {}) } });
  const rel = (type, from, to, why) => rels.push({ type, from, to, why, provenance: "proposed" });

  // Places: rooms, buildings, properties.
  const places = notes.filter(n => ["room", "building", "property", "place"].includes(n.kind));
  for (const p of places) add(`place:${p.id}`, { type: p.kind === "room" ? "room" : "property", label: p.title || p.kind, attributes: { kind: p.kind },
    source: { table: "main", ref: `EVENT#${p.id}` }, aliases: [{ ns: "legacy", value: p.id }] });
  const placeByTitle = new Map();
  for (const p of places) placeByTitle.set(flat(p.title), [...(placeByTitle.get(flat(p.title)) || []), p]);
  // A place with a shared name is told apart by its own recorded location.
  const hit1 = (p, parent) => (placeByTitle.get(flat(p.title)) || []).length < 2 || String((p.fields || {}).where || "").split(/\s+·\s+/).map(flat).includes(parent);

  // Things: one item each. Access records (how to get in: codes, Wi-Fi,
  // instructions) describe access, not physical things, and can hold
  // authentication secrets: never items, never read here beyond a count.
  const things = notes.filter(n => n.kind === "thing");
  const accessRecords = notes.filter(n => n.kind === "access").length;
  const thingByTitle = new Map();
  for (const t of things) thingByTitle.set(flat(t.title), [...(thingByTitle.get(flat(t.title)) || []), t]);
  const flags = new Map();
  for (const t of things) {
    const f = t.fields || {}, c = categoryOf(t);
    const found = identifiersIn([t.title, f.specs, f.model, f.device, t.body].filter(Boolean).join(" "));
    flags.set(t.id, { serial: !!String(f.serial || "").trim(), identifiersInText: Object.keys(found), photos: (t.images || []).length });
    // A name that itself holds an identifier is replaced by make and model.
    const label = Object.keys(identifiersIn(t.title)).length ? `${[f.brand, f.model].filter(Boolean).join(" ") || "thing"} (its name holds an identifier)` : t.title || "thing";
    add(`thing:${t.id}`, { type: "item", category: c.category, categoryWhy: c.why, label,
      status: /removed/i.test(f.is || "") ? "retired" : "active", attributes: { brand: f.brand || null, model: f.model || null, system: f.system || null,
        partOfBuilding: /part of the building/i.test(f.is || ""), purchased: f.purchased || null, warrantyEnd: f.warrantyEnd || null },
      source: { table: "main", ref: `EVENT#${t.id}` }, aliases: [{ ns: "legacy", value: t.id }, ...merged.filter(m => m.to === t.id).map(m => ({ ns: "legacy", value: m.from, merged: true }))],
      protected: flags.get(t.id) });
    // A warranty end date is a coverage proposal (provider unknown: yours).
    if (f.warrantyEnd) { add(`coverage:${t.id}`, { type: "coverage", label: `Warranty · ${t.title}`, attributes: { kind: "warranty", validTo: f.warrantyEnd }, source: { table: "main", ref: `EVENT#${t.id}`, field: "warrantyEnd" } }); rel("coveredBy", `thing:${t.id}`, `coverage:${t.id}`, "a warranty end date on the thing"); }
    // Where it is: Inventory writes a path ("property · building · room");
    // the most specific segment that is exactly one place's name.
    if (flat(f.where)) {
      const segs = String(f.where).split(/\s+·\s+/).map(flat).filter(Boolean);
      let placed = null, ambiguous = false;
      for (let i = segs.length - 1; i >= 0 && !placed; i--) {
        const hit = (placeByTitle.get(segs[i]) || []).filter(p => !i || hit1(p, segs[i - 1]));
        if (hit.length === 1) placed = hit[0]; else if (hit.length > 1) ambiguous = true;
      }
      if (placed) rel("locatedAt", `thing:${t.id}`, `place:${placed.id}`, "its Inventory location names this place");
      else conflicts.push({ kind: ambiguous ? "location ambiguous" : "location not a recorded place", key: `thing:${t.id}`, why: ambiguous ? "more than one place has that name: yours to say" : "where it is doesn't name a room or building: yours to add" });
    }
    // What it feeds: another thing only on an exact, unique name; anything
    // else (a description) is yours to link, reported once per thing.
    const fed = String(f.feeds || "").split(/[,;\n·]+/).map(flat).filter(Boolean);
    let unlinked = 0;
    for (const target of fed) {
      const hit = thingByTitle.get(target) || [];
      if (hit.length === 1 && hit[0].id !== t.id) rel("dependsOn", `thing:${hit[0].id}`, `thing:${t.id}`, "Inventory says this thing feeds it");
      else unlinked++;
    }
    if (unlinked) conflicts.push({ kind: "feeds something not in Inventory", key: `thing:${t.id}`, why: `what it feeds (${unlinked}) isn't an Inventory thing by that exact name: yours to link` });
  }

  // Duplicates: the same serial is a strong proposal, the same name a weak one; never merged here.
  const bySerial = new Map();
  for (const t of things) { const h = serialHash((t.fields || {}).serial); if (h) bySerial.set(h, [...(bySerial.get(h) || []), t.id]); }
  for (const ids of bySerial.values()) if (ids.length > 1) conflicts.push({ kind: "same serial", keys: ids.map(i => `thing:${i}`), why: "one serial on two records: likely one item recorded twice (a merge, not a replacement): yours to decide" });
  for (const [, ts] of thingByTitle) if (ts.length > 1) conflicts.push({ kind: "same name", keys: ts.map(t => `thing:${t.id}`), why: "two records with one name: never merged on a name; yours to say whether they are one item" });

  // Logical things and monitoring: their own types, linked to items.
  const matchThing = (name, what) => {
    const hit = thingByTitle.get(flat(name)) || [];
    if (hit.length === 1) return `thing:${hit[0].id}`;
    conflicts.push({ kind: hit.length ? "monitored device ambiguous" : "monitored device not in Inventory", key: `${what}:${flat(name)}`,
      why: hit.length ? `${what} names ${hit.length} Inventory things: yours to say` : `${what} watches a device Inventory doesn't have: add it to Inventory first` });
    return null;
  };
  const home = sources.home || null;
  if (home) {
    add("agent:homenet", { type: "agent", label: "HomeNet collectors", attributes: { role: "router, UPS and computer heartbeats" }, source: { config: "heat.home" } });
    add("network:home", { type: "network", label: "Home network", attributes: { role: "home" }, source: { config: "heat.home" } });
    add("system:home-power", { type: "system", label: "Home power backup", attributes: { kind: "power" }, source: { config: "heat.home.ups" } });
    const router = home.router && matchThing(home.router, "HomeNet router");
    if (router) { rel("routedBy", "network:home", router, "HomeNet's router"); rel("monitoredBy", router, "agent:homenet", "HomeNet watches it"); }
    const ups = home.ups && matchThing(home.ups, "HomeNet UPS");
    if (ups) { rel("serves", ups, "system:home-power", "HomeNet's UPS"); rel("monitoredBy", ups, "agent:homenet", "HomeNet watches it"); }
    for (const c of [...(home.computers || []), home.alwaysOn].filter(Boolean)) { const k = matchThing(c, "HomeNet computer"); if (k) rel("monitoredBy", k, "agent:homenet", "HomeNet watches it"); }
    for (const a of [].concat(home.aps || []).filter(Boolean)) { const k = matchThing(a, "HomeNet access point"); if (k) rel("connectsTo", k, "network:home", "a HomeNet access point"); }
  }
  for (const z of sources.zones || []) {
    add(`system:zone:${z.id}`, { type: "system", label: z.label || `Zone ${z.id}`, attributes: { kind: "heating zone" }, source: { config: `heat.zones.${z.id}` } });
    // A zone's boiler is linked only by its exact Inventory name; a number or nothing is yours to link.
    if (typeof z.boiler === "string" && z.boiler.trim()) { const k = matchThing(z.boiler, "heating zone boiler"); if (k) rel("serves", k, `system:zone:${z.id}`, "the zone's boiler"); }
    else conflicts.push({ kind: "zone without a named boiler", key: `system:zone:${z.id}`, why: "which Inventory thing heats this zone isn't recorded by name: yours to link" });
  }
  if ((sources.yolink || []).length) add("service_endpoint:yolink", { type: "service_endpoint", label: "Sensor cloud", attributes: { role: "sensor hub cloud" }, source: { config: "heat.yolink" } });
  for (const y of sources.yolink || []) {
    const k = matchThing(y.label || y.id, "sensor");
    if (!k) continue;
    rel("controlledBy", k, "service_endpoint:yolink", "a sensor reporting through its cloud");
    if (y.zone) rel("serves", k, `system:zone:${y.zone}`, "it measures this zone");
  }
  for (const d of sources.doors || []) {
    // A door configured with its Inventory thing: the same item, by your configuration.
    const k = d.existingThing && things.some(t => t.id === d.existingThing) ? `thing:${d.existingThing}` : matchThing(d.label || d.id, "door monitor");
    if (k) rel("monitoredBy", k, "agent:homenet", "the door monitor watches it");
    if (d.hasMac) conflicts.push({ kind: "hardware address in configuration", key: `door:${d.id}`, why: "the door's hardware address is in LifeDeck's configuration: a protected identifier, kept out of the graph until identifier keys are verified" });
  }
  for (const s of sources.services || []) add(`service_endpoint:${flat(s).replace(/[^a-z0-9]+/g, "-")}`, { type: "service_endpoint", label: s, attributes: { role: "a service LifeDeck watches" }, source: { config: `systems.${s}` } });

  const by = xs => xs.reduce((m, x) => (m[x] = (m[x] || 0) + 1, m), {});
  const items = entities.filter(e => e.type === "item");
  // One question once: the same device named twice in the configuration (a
  // computer that is also the always-on one) is one question, not two.
  const asked = new Set();
  conflicts.splice(0, conflicts.length, ...conflicts.filter(c => { const k = `${c.kind}|${[c.key, ...(c.keys || [])].filter(Boolean).sort().join(",")}`; return !asked.has(k) && asked.add(k); }));
  return { writes: 0, inventoryAuthoritative: true,
    counts: { entities: entities.length, items: items.length, relationships: rels.length, conflicts: conflicts.length, byType: by(entities.map(e => e.type)), byCategory: by(items.map(e => e.category)),
      excluded: { accessRecords }, byRelationship: by(rels.map(r => r.type)),
      protected: { withSerial: [...flags.values()].filter(f => f.serial).length, identifiersInText: [...flags.values()].filter(f => f.identifiersInText.length).length } },
    entities, relationships: rels, conflicts };
}

// ── Review groups ──────────────────────────────────────────────────────────
const GROUPS = [
  { id: "computers-mobile", title: "Computers and mobile devices", match: e => e.type === "item" && ["computer", "mobile"].includes(e.category) },
  { id: "wearables", title: "Wearables", match: e => e.type === "item" && e.category === "wearable" },
  { id: "network-power", title: "Network, smart home and power", match: e => e.type === "item" && e.category === "network" },
  { id: "home-equipment", title: "Home equipment", match: e => e.type === "item" && e.category === "home_equipment" && !e.attributes?.partOfBuilding },
  { id: "building", title: "Part of the building", match: e => e.type === "item" && e.attributes?.partOfBuilding && e.category !== "network" },
  { id: "vehicles-machinery", title: "Vehicles, machinery and tools", match: e => e.type === "item" && ["vehicle", "machinery", "tool"].includes(e.category) },
  { id: "other-items", title: "Other things", match: e => e.type === "item" && ["other", "travel_equipment", "security_key"].includes(e.category) && !e.attributes?.partOfBuilding },
  { id: "places", title: "Rooms, buildings and properties", match: e => ["room", "property"].includes(e.type) },
  { id: "systems", title: "Systems, networks, collectors and services (not items)", match: e => ["system", "network", "agent", "service_endpoint"].includes(e.type) },
  { id: "coverage", title: "Warranties", match: e => e.type === "coverage" },
];
const hashOf = body => crypto.createHash("sha256").update(JSON.stringify(body)).digest("hex").slice(0, 32);
// Each group with what it would establish and its own hash (your review is
// for that exact plan); a relationship belongs to its source entity's group.
function groups(p) {
  const owner = new Map();
  for (const e of p.entities) { const g = GROUPS.find(x => x.match(e)); if (g) owner.set(e.key, g.id); }
  const out = GROUPS.map(g => {
    const entities = p.entities.filter(e => owner.get(e.key) === g.id);
    const keys = new Set(entities.map(e => e.key));
    const relationships = p.relationships.filter(r => keys.has(r.from));
    const conflicts = p.conflicts.filter(c => keys.has(c.key) || (c.keys || []).some(k => keys.has(k)));
    const body = { entities: entities.map(({ provenance, ...e }) => ({ ...e, provenance: provenance.class })), relationships };
    return { id: g.id, title: g.title, entities: entities.length, relationships: relationships.length, conflicts, hash: hashOf(body), body };
  }).filter(g => g.entities || g.relationships);
  // Questions about LifeDeck's monitoring configuration (a device it watches
  // that Inventory doesn't name, a hardware address in its configuration)
  // belong to no item yet: their own group, so every question is reviewed.
  const placed = new Set(out.flatMap(g => g.conflicts));
  const rest = p.conflicts.filter(c => !placed.has(c));
  if (rest.length) out.push({ id: "monitoring", title: "Monitored devices and configuration to link", entities: 0, relationships: 0, conflicts: rest,
    hash: hashOf({ conflicts: rest.map(c => [c.kind, c.key]) }), body: { entities: [], relationships: [] } });
  return out;
}

module.exports = { CATEGORIES, STATUSES, categoryOf, identifiersIn, plan, groups, GROUPS };
