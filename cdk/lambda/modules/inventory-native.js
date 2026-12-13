// Personal Items V1 (lifedeck.module/1.1): today's Inventory (Notes of kind
// thing, with rooms, buildings and properties), wrapped as it is. Read-only
// here: Inventory keeps its own app paths and stays the authoritative record
// until a separate cut-over. Answers carry no protected identifier (serials,
// specs and access records stay in Inventory; itemplan.js reduces them to flags).
// Each answer carries the version of the Inventory record it comes from
// (records.js), so a writer can be held to it.
const ip = require("../itemplan");
const { CONTRACT } = require("./contract");

const IMPLEMENTATION = "inventory-native@1.1.0";
// loadNotes: async () => Notes, each with its version (_v); sources and
// merged as itemplan.plan takes them.
function inventoryNative({ loadNotes, sources = {}, merged = [], now = () => new Date().toISOString() }) {
  const planNow = async () => { const notes = await loadNotes(); const p = ip.plan({ notes, sources, merged }); p.versions = new Map(notes.map(n => [n.id, n._v || null])); return p; };
  const versionOf = (p, key) => p.versions.get(String(key).replace(/^[a-z]+:/, "")) || "none";
  const thingsOf = p => {
    const place = new Map(p.relationships.filter(r => r.type === "locatedAt").map(r => [r.from, r.to]));
    return p.entities.filter(e => e.type === "item").map(e => ({ ref: e.key, version: versionOf(p, e.key), label: e.label, category: e.category, status: e.status,
      place: place.get(e.key) || null, partOfBuilding: !!e.attributes.partOfBuilding, serialOnFile: !!e.protected?.serial }));
  };
  const placesOf = p => p.entities.filter(e => ["room", "property"].includes(e.type)).map(e => ({ ref: e.key, version: versionOf(p, e.key), label: e.label, kind: e.attributes.kind }));
  return {
    manifest: () => ({ id: "personal-items", domain: "personal-items", implementation: IMPLEMENTATION, contract: CONTRACT, authoritative: true,
      capabilities: ["query:things", "query:places", "export", "health"], owns: ["note:thing", "note:room", "note:building", "note:property", "note:place"] }),
    async health() {
      try { const p = await planNow(); return { status: "ok", checks: { plan: "ok" }, records: { things: p.counts.items, places: placesOf(p).length } }; }
      catch (e) { return { status: "down", checks: { plan: e.message }, records: null }; }
    },
    async query(ctx, name, params = {}) {
      const p = await planNow();
      if (name === "things") return thingsOf(p).filter(t => !params.category || t.category === params.category);
      if (name === "places") return placesOf(p);
      throw Object.assign(new Error(`no query ${name}`), { status: 404 });
    },
    refs: localId => `thing:${localId}`,
    async export() { const p = await planNow(); return { contract: CONTRACT, implementation: IMPLEMENTATION, exportedAt: now(), things: thingsOf(p), places: placesOf(p) }; },
  };
}
module.exports = { inventoryNative, IMPLEMENTATION };
