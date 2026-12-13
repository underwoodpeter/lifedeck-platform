// Graph checks over a graphstore (graph.js), read-only and counts only:
// pending.js runs them on the live graph and on restore-drill-* tables.
const crypto = require("crypto");

// The latest version of each entity or relationship among allItems() rows.
function latest(rows, prefix) {
  const m = new Map();
  for (const r of rows) if (r._sk.startsWith(prefix) && /#V#\d+$/.test(r._sk) && (!m.has(r.id) || m.get(r.id).version < r.version)) m.set(r.id, r);
  return [...m.values()];
}

// An import against its plan: every planned entity resolves by its import
// alias to one active entity of the planned type, every planned link is in
// force, nothing active is outside the plan, each group's confirmation is
// for the current plan, and a re-run would write nothing.
// confirmationOf(groupId) -> the IMPORTREVIEW record (or null).
async function verifyImport({ plan, g, confirmationOf }) {
  const gi = require("./graphimport");
  const gs = gi.groups(plan);
  const ids = new Map(), problems = [];
  for (const e of plan.entities) {
    const id = await g.resolve("import", e.key);
    if (!id) { problems.push(`no alias for a ${e.type}`); continue; }
    const v = await g.getEntity(id);
    if (!v || v.status !== "active") problems.push(`${id} isn't active`); else if (v.type !== e.type) problems.push(`${id} is a ${v.type}, planned ${e.type}`);
    ids.set(e.key, id);
  }
  if (new Set(ids.values()).size !== ids.size) problems.push("two planned entities resolve to one");
  let linked = 0;
  for (const r of plan.relationships) if (ids.get(r.from) && ids.get(r.to) && await g.hasEdge(ids.get(r.from), r.type, ids.get(r.to))) linked++; else problems.push(`a planned ${r.type} link isn't in force`);
  const rows = await g.allItems();
  const ents = latest(rows, "ENT#"), rels = latest(rows, "REL#");
  const activeEnts = ents.filter(v => v.status === "active"), activeRels = rels.filter(v => v.status === "active" && !v.validTo);
  const planned = new Set(ids.values());
  for (const v of activeEnts) if (!planned.has(v.id)) problems.push(`active entity ${v.id} isn't in the plan`);
  if (activeRels.length !== plan.relationships.length) problems.push(`${activeRels.length} active links, ${plan.relationships.length} planned`);
  const confirmations = new Map(await Promise.all(gs.map(async grp => [grp.id, await confirmationOf(grp.id)])));
  const stale = gs.filter(grp => confirmations.get(grp.id)?.status !== "confirmed" || confirmations.get(grp.id)?.hash !== grp.hash).map(grp => grp.id);
  const rerun = await gi.importGroups({ groups: gs, confirmations, g, dryRun: true });
  if (rerun.some(r => r.wouldWrite || r.wouldLink)) problems.push("a re-run would write something");
  const dup = gi.duplicates(rows);
  if (dup.relationships.length || dup.entities.length) problems.push(`${dup.relationships.length} duplicate links, ${dup.entities.length} orphaned entities`);
  return { planned: { entities: plan.entities.length, relationships: plan.relationships.length }, active: { entities: activeEnts.length, relationships: activeRels.length },
    aliasesResolved: ids.size, linksInForce: linked, closed: { entities: ents.length - activeEnts.length, relationships: rels.length - activeRels.length },
    confirmationsCurrent: gs.length - stale.length, stale, rerun: rerun.map(r => ({ group: r.group, wouldWrite: r.wouldWrite ?? 0, wouldLink: r.wouldLink ?? 0 })),
    leftovers: { relationships: dup.relationships.length, entities: dup.entities.length }, problems };
}

// A restored household against live: graph verify on the restored copy
// (sealed content opened, hash chains, pointers, aliases, journal
// references, erasures) with the restored journal's decision ids, then item
// by item against live.
async function restoreCompare({ restored, live, decisionIds }) {
  const digest = r => crypto.createHash("sha256").update(JSON.stringify(Object.keys(r).sort().map(k => [k, r[k]]))).digest("hex");
  const v = await restored.verify({ decisionIds });
  const [a, b] = [await restored.allItems(), await live.allItems()];
  const la = new Map(a.map(r => [r._sk, digest(r)])), lb = new Map(b.map(r => [r._sk, digest(r)]));
  const differ = [...la].filter(([k, h]) => lb.get(k) !== h).length, onlyLive = [...lb.keys()].filter(k => !la.has(k)).length;
  const { problems, ...counts } = v;
  return { items: a.length, live: b.length, sameAsLive: a.length - differ, differ, onlyLive, ...counts, problems: problems.length, problemSample: problems.slice(0, 3) };
}

module.exports = { latest, verifyImport, restoreCompare };
