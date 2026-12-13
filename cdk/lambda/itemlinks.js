// Your connections between Personal Items (FUTURE_ARCHITECTURE.md §18.12,
// §18.21): the network and power topology as you state it -- modem to
// router, router to switches and access points, switch to devices, a UPS to
// everything it powers, a PoE switch to what it feeds with both.
//
// One connection is one physical link, oriented by the side you describe as
// upstream (the provider):
//   { id, type: "network" | "power", via, from, to, redundant? }
// from/to are permanent item references (thing:<Inventory id>; a merged
// record's old id resolves to the one kept). What is recorded is physical
// connectivity; operational dependency (what actually stops when something
// fails) is derived from it in Stage 3.4, which also owns failure
// propagation, UPS runtime, alternative power and redundancy validation.
// Nothing here infers that two providers make anything redundant.
// Each edge is stored once (its id is a hash of type, from and to); the
// reciprocal ("gets network from …") is derived, never a second edge. PoE is
// two edges, network and power, both via "poe". A duplicate is reported; a
// link back the other way or one that closes a loop is refused as probably
// accidental -- for network, you can confirm it as a redundant physical link
// (a ring, a second uplink), stored with redundant: true and left out of the
// upstream orientation; a power loop is always refused. Pure: storage and the
// journal are pending.js's.
const crypto = require("crypto");

const VIA = {
  network: ["ethernet", "wifi", "poe", "fiber", "coax", "usb", "other"],
  power: ["outlet", "ups", "poe", "usb", "other"],
};
const idOf = (type, from, to) => "l_" + crypto.createHash("sha256").update(`${type}|${from}|${to}`).digest("hex").slice(0, 16);
const fail = msg => Object.assign(new Error(msg), { status: 400 });

// A request ({ type: network|power|poe, via, from, to }) as stored edges,
// after resolving merged ids. items: Set of the plan's item references.
function expand(req, items, merged = new Map()) {
  const from = merged.get(req.from) || req.from, to = merged.get(req.to) || req.to;
  if (!items.has(from) || !items.has(to)) throw fail("both ends must be Personal Items");
  if (from === to) throw fail("an item can't connect to itself");
  const red = req.redundant === true ? { redundant: true } : {};
  if (req.type === "poe") return [{ type: "network", via: "poe", from, to, ...red }, { type: "power", via: "poe", from, to }];
  if (!VIA[req.type]) throw fail("a connection is network, power or poe");
  const via = req.via || (req.type === "network" ? "ethernet" : "outlet");
  if (!VIA[req.type].includes(via)) throw fail(`${req.type} goes via ${VIA[req.type].join(", ")}`);
  return [{ type: req.type, via, from, to, ...(req.type === "network" ? red : {}) }];
}

// Everything physically connected below ref over one type, following the
// upstream orientation (redundant links aren't an orientation, so they're
// not followed). A walk, not an outage verdict: Stage 3.4 decides what fails.
function reach(links, ref, type) {
  const next = new Map();
  for (const l of links) if (l.type === type && !l.redundant) next.set(l.from, [...(next.get(l.from) || []), l.to]);
  const seen = new Set(), todo = [ref];
  while (todo.length) for (const n of next.get(todo.pop()) || []) if (!seen.has(n)) { seen.add(n); todo.push(n); }
  return seen;
}

// What a set of requests would do to the current (active) links:
// { add, already, refused: [{ edge, why }] }. Checked in order, so a batch
// can't loop through itself either.
function plan(current, requests, items, merged) {
  const links = [...current], add = [], already = [], refused = [];
  for (const req of requests) {
    let edges;
    try { edges = expand(req, items, merged); } catch (e) { refused.push({ edge: req, why: e.message }); continue; }
    for (const e of edges) {
      const id = idOf(e.type, e.from, e.to);
      const same = links.find(l => l.id === id);
      if (same) { already.push(same); continue; }
      const back = links.some(l => l.type === e.type && !l.redundant && l.from === e.to && l.to === e.from), loop = !back && reach(links, e.to, e.type).has(e.from);
      if ((back || loop) && !(e.type === "network" && e.redundant)) {
        refused.push({ edge: e, why: back ? `already connected the other way (${e.type})` : `would make a ${e.type} loop`, confirmable: e.type === "network" });
        continue;
      }
      const link = { id, ...e };
      links.push(link); add.push(link);
    }
  }
  return { add, already, refused };
}

// One item's connections, both directions, from the single stored edges.
function around(links, ref) {
  const pick = (type, side) => links.filter(l => l.type === type && l[side] === ref);
  return { network: { from: pick("network", "to"), to: pick("network", "from") }, power: { from: pick("power", "to"), to: pick("power", "from") } };
}

// The connections on another implementation's entities (Personal Items V2,
// the graph): each end by its permanent reference (an entity's
// attributes.ref, or a legacy alias). Unresolved ends are listed, never
// guessed. refToEntity: Map(ref -> entity id).
function onEntities(links, refToEntity) {
  const resolved = [], unresolved = [];
  for (const l of links) {
    const from = refToEntity.get(l.from), to = refToEntity.get(l.to);
    (from && to ? resolved : unresolved).push(from && to ? { ...l, fromEntity: from, toEntity: to } : l);
  }
  return { resolved, unresolved };
}

module.exports = { VIA, idOf, expand, reach, plan, around, onEntities };
