// Personal Items V2 (lifedeck.module/1.1), prepared: graph-backed items
// (FUTURE_ARCHITECTURE.md §18). Never authoritative until you decide a
// cut-over; until then it answers in shadow beside V1, and nothing is
// imported for it. Each item entity carries its Inventory reference
// (attributes.ref, e.g. thing:n_…), so answers compare with V1's by the one
// identity. It writes only through ctx.writer, which Core refuses in shadow.
const { CONTRACT } = require("./contract");

const IMPLEMENTATION = "items-graph@0.2.0";
// A graph entity's version as the contract's opaque version.
const versionOf = e => `g${e.version ?? 0}`;
// graph: { byType(type), edges(id, dir, { types }) } (a graphstore).
function itemsGraph({ graph, now = () => new Date().toISOString() }) {
  async function things() {
    const items = await graph.byType("item"), places = new Map();
    for (const t of ["room", "property"]) for (const e of await graph.byType(t)) places.set(e.id, e.attributes?.ref || null);
    const out = [];
    for (const e of items) {
      const at = (await graph.edges(e.id, "out", { types: ["locatedAt"] }))[0];
      const a = e.attributes || {};
      out.push({ ref: a.ref || null, version: versionOf(e), label: e.label, category: a.category || null, status: a.status || "active",
        place: at ? places.get(at.to) || null : null, partOfBuilding: !!a.partOfBuilding, serialOnFile: !!a.serialOnFile, entityId: e.id });
    }
    return out;
  }
  async function places() {
    const out = [];
    for (const t of ["room", "property"]) for (const e of await graph.byType(t)) out.push({ ref: e.attributes?.ref || null, version: versionOf(e), label: e.label, kind: e.attributes?.kind || t, entityId: e.id });
    return out;
  }
  return {
    manifest: () => ({ id: "personal-items", domain: "personal-items", implementation: IMPLEMENTATION, contract: CONTRACT, authoritative: false,
      capabilities: ["query:things", "query:places", "command:setStatus", "export", "health"], owns: ["graph:item", "graph:room", "graph:property"] }),
    async health() {
      try { return { status: "ok", checks: { graph: "ok" }, records: { things: (await graph.byType("item")).length } }; }
      catch (e) { return { status: "down", checks: { graph: e.message }, records: null }; }
    },
    async query(ctx, name, params = {}) {
      if (name === "things") return (await things()).filter(t => !params.category || t.category === params.category);
      if (name === "places") return places();
      throw Object.assign(new Error(`no query ${name}`), { status: 404 });
    },
    refs: localId => `thing:${localId}`,
    async export() { return { contract: CONTRACT, implementation: IMPLEMENTATION, exportedAt: now(), things: (await things()).map(({ entityId: _e, ...t }) => t), places: (await places()).map(({ entityId: _e, ...p }) => p) }; },
    // A status change (§18.3), from the version the caller read (expect):
    // in shadow it only says what it would write; live, only through Core's
    // versioned writer, which refuses it if the item changed since.
    async command(ctx, name, { ref, status, expect } = {}) {
      if (name !== "setStatus") throw Object.assign(new Error(`no command ${name}`), { status: 404 });
      const t = (await things()).find(x => x.ref === ref);
      if (!t) throw Object.assign(new Error(`no item ${ref}`), { status: 404 });
      const change = { entityId: t.entityId, ref, from: t.status, to: status, expect: expect || t.version };
      if (ctx.mode === "shadow") return { wouldWrite: change };
      await ctx.writer.update(ref, { entityId: t.entityId, status }, { expect });
      return { wrote: change };
    },
  };
}
module.exports = { itemsGraph, IMPLEMENTATION };
