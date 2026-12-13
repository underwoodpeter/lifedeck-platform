import { useState, useRef } from "react";
import { T } from "../lib/theme";
import { NODE_TYPES, hueOf, dkey, fmtDate, fmtMonth, spanText, tense, searchGraph, neighborsOf, changePoints } from "../lib/graph";

// ─── CONNECTIONS GRAPH ────────────────────────────────────────────────────────
// Nothing is drawn until you pick something (search, or a starting point).
// The pick sits in the middle; what it belongs to is the row above; the rest
// rings it -- several of a type become a group you tap to open. Histories
// string along the bottom newest-left (a place's visits, a meter's bills, an
// open Tenants group); a trip's bookings run clockwise from the top. "As of"
// steps back through the days something about the pick changed. Tap an item
// to see how it's connected and fix that; tap it again to move to it.
// nav {center, trail, asOf (null = today), open (group key)} lives in the
// tab so it's still there after opening a note.

const mono = "'DM Mono',monospace";
const lbl = { fontSize: 10, color: T.textLight, fontFamily: mono, textTransform: "uppercase", letterSpacing: ".08em" };
const inp = { background: "#fff", border: `1px solid ${T.border}`, borderRadius: 8, padding: "8px 10px", color: T.text, fontFamily: mono, fontSize: 12, outline: "none", width: "100%", boxSizing: "border-box" };
const btn = (on = false) => ({ background: on ? T.accent : T.accentBg, color: on ? "#fff" : T.accent, border: `1px solid ${T.borderMid}`, borderRadius: 8, padding: "6px 11px", fontSize: 11, fontFamily: mono, cursor: "pointer", whiteSpace: "nowrap" });
const chip = { background: T.bgCard, border: `1px solid ${T.border}`, borderRadius: 20, padding: "4px 10px", fontSize: 11, fontFamily: mono, color: T.text, cursor: "pointer", whiteSpace: "nowrap" };
const card = { background: T.bgCard, border: `1px solid ${T.border}`, borderRadius: 12, padding: "10px 12px" };
const cut = (s, n) => String(s || "").length > n ? String(s).slice(0, n - 1) + "…" : String(s || "");
// A duplex's rooms group by side ("room:Renter") as well as all together;
// a Shared room (hallway, basement) shows on both sides.
const SIDE_ICON = { Landlord: "🔑", Renter: "🧑", Shared: "🚪" };
const typeLabel = t => t.startsWith("room:") ? (t === "room:Shared" ? "Shared rooms" : `${t.slice(5)} side`) : t === "room" ? "All rooms" : (NODE_TYPES[t] || NODE_TYPES.note)[0];
const typeIcon = t => t.startsWith("room:") ? SIDE_ICON[t.slice(5)] || "🚪" : (NODE_TYPES[t] || NODE_TYPES.note)[1];
const KIND = { field: "from a field", link: "a link", dates: "same dates", name: "a guess", list: "a list", auto: "worked out", manual: "added by you" };
// Ring radius per shape; a history (bottom) pushes the middle up to make room.
const RAD = { full: 280, clock: 280, top: 200, bottom: 330 }, CAP = { full: 12, top: 6, bottom: 7, clock: 12 };
const pairOf = id => id.slice(id.indexOf(":") + 1).split("|");
// Bills (newest first) -> one per month: its total, the bills in it, and the
// last day billed (where tapping it moves "As of").
const byMonth = bills => {
  const out = [];
  for (const b of bills) {
    const m = out[out.length - 1];
    if (m && m.m === b.d.slice(0, 7)) { m.amt += b.amt; m.parts.push(b); }
    else out.push({ m: b.d.slice(0, 7), d: b.d, amt: b.amt, parts: [b] });
  }
  return out;
};

function groupUp(list, cap) {
  const key = x => x.edge.visit ? "visit" : x.node.type === "room" && x.node.side ? `room:${x.node.side}` : x.node.type;
  if (list.length <= cap) return list.map(x => ({ item: x }));
  const by = new Map();
  list.forEach(x => { const k = key(x); if (!by.has(k)) by.set(k, []); by.get(k).push(x); });
  // All one kind (Visited's places, a wishlist): no group to open -- the
  // items themselves, the overflow as "+N".
  if (by.size === 1 && cap) return list.map(x => ({ item: x }));
  const shared = by.get("room:Shared"), sides = ["room:Landlord", "room:Renter"].filter(k => by.has(k));
  if (shared && sides.length) { by.delete("room:Shared"); sides.forEach(k => by.get(k).push(...shared)); }
  const out = [...by].map(([k, items]) => items.length === 1 ? { item: items[0] } : { group: k, items });
  const rooms = list.filter(x => x.node.type === "room");
  if ([...by.keys()].some(k => k.startsWith("room:")) && rooms.length > 1) out.push({ group: "room", items: rooms });
  return out;
}
const order = Object.keys(NODE_TYPES);
const byTypeThenNew = (x, y) => order.indexOf(x.node.type) - order.indexOf(y.node.type) || String(y.edge.from || y.node.from || "").localeCompare(String(x.edge.from || x.node.from || "")) || x.node.name.localeCompare(y.node.name);
const newest = (x, y) => String(y.edge.from || y.node.from || "").localeCompare(String(x.edge.from || x.node.from || ""));

// Angles: 0 is right, PI/2 down. top/bottom run left to right.
const ang = {
  full: (i, n) => -Math.PI / 2 + i * 2 * Math.PI / n,
  clock: (i, n) => -Math.PI / 2 + i * 2 * Math.PI / n,
  top: (i, n) => n === 1 ? -Math.PI / 2 : Math.PI + 0.45 + i * (Math.PI - 0.9) / (n - 1),
  bottom: (i, n) => n === 1 ? Math.PI / 2 : (Math.PI - 0.25) - i * (Math.PI - 0.5) / (n - 1),
};

export function NotesGraph({ graph, query, nav, onNav, today, onPicked, onOpenNote, onOpenRecord, onStartPage, onNewPlaceNote, onAddWish, onChangeField, overrides, onSaveConnections }) {
  const [sel, setSel] = useState(null);
  const [mode, setMode] = useState(null);     // {change: edgeId} | {connect: true}
  const [pickQ, setPickQ] = useState("");
  const [flash, setFlash] = useState("");
  const memoRef = useRef(null);
  const [recent, setRecent] = useState(() => { try { return JSON.parse(localStorage.getItem("notes_graph_recent") || "[]"); } catch { return []; } });

  const c = nav.center && graph.nodes.get(nav.center);
  const reset = () => { setSel(null); setMode(null); setFlash(""); setPickQ(""); };
  const go = id => {
    const i = nav.trail.indexOf(id);
    onNav({ ...nav, center: id, trail: i >= 0 ? nav.trail.slice(0, i + 1) : [...nav.trail, id], open: null });
    reset();
    const next = [id, ...recent.filter(r => r !== id)].slice(0, 6);
    setRecent(next);
    try { localStorage.setItem("notes_graph_recent", JSON.stringify(next)); } catch { /* private mode */ }
  };
  const saveEdits = next => onSaveConnections({ hidden: [], confirmed: [], notes: {}, manual: [], ...overrides, ...next });

  // ── Search results
  if (query.trim()) {
    const hits = searchGraph(graph, query);
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        {!hits.length && <div style={{ fontSize: 11, color: T.textLight, fontFamily: mono }}>Nothing matches.</div>}
        {hits.map(n => (
          <button key={n.id} onClick={() => { onPicked(); go(n.id); }} style={{ ...card, display: "flex", gap: 10, alignItems: "center", width: "100%", textAlign: "left", cursor: "pointer", padding: "8px 12px" }}>
            <span style={{ fontSize: 17, width: 24, textAlign: "center" }}>{n.icon}</span>
            <span style={{ minWidth: 0, flex: 1 }}>
              <span style={{ display: "block", fontFamily: "'Syne',sans-serif", fontWeight: 700, fontSize: 13, color: T.text, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{n.name}</span>
              <span style={{ display: "block", fontSize: 10, fontFamily: mono, color: T.textLight }}>{typeLabel(n.type)}{n.sub ? ` · ${n.sub}` : ""}{(graph.byNode.get(n.id) || []).length ? ` · ${(graph.byNode.get(n.id) || []).length} connections` : ""}</span>
            </span>
          </button>
        ))}
      </div>
    );
  }

  // ── Start (nothing picked)
  if (!c) {
    const startChip = (id, warn) => { const n = graph.nodes.get(id); return n ? <button key={id} onClick={() => go(id)} style={{ ...chip, borderColor: warn ? T.orange : T.border }}>{n.icon} {cut(n.name, 26)}{warn ? ` · ${n.flag}` : ""}</button> : null; };
    const homes = [...graph.nodes.values()].filter(n => n.type === "home");
    const yr = graph.nodes.has(`hub:trips:${today.slice(0, 4)}`) ? `hub:trips:${today.slice(0, 4)}` : "hub:trips";
    const flags = [...graph.nodes.values()].filter(n => n.flag);
    const row = (title, ids, warn) => ids.length > 0 && <div style={{ display: "flex", flexDirection: "column", gap: 6 }}><div style={lbl}>{title}</div>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>{ids.map(id => startChip(id, warn))}</div></div>;
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <div style={{ fontSize: 11, color: T.textMid, fontFamily: mono, lineHeight: 1.5 }}>Search for anything — a place, a thing, a person, a trip — or start from one of these. What you pick goes in the middle with everything it's connected to around it.</div>
        {row("Start from", [...homes.map(h => h.id), "hub:visited", "hub:want", yr].filter(id => graph.byNode.get(id)?.length))}
        {row("People", [...graph.nodes.values()].filter(n => n.type === "person" && graph.byNode.get(n.id)?.length > 2).map(n => n.id))}
        {row("Needs attention", flags.map(n => n.id), true)}
        {row("Recent", recent.filter(id => graph.nodes.has(id)))}
        <button onClick={onAddWish} style={{ ...btn(), alignSelf: "flex-start" }}>🧗 + Want to go</button>
      </div>
    );
  }

  // ── As of: the slider stops only where something about the pick changed.
  const points = changePoints(graph, c.id, today);
  const want = nav.asOf || today;
  let pi = 0; points.forEach(([d], j) => { if (d <= want) pi = j; });
  const [asOf, asLbl, what] = points[pi];
  const stepTo = j => {
    const k = Math.max(0, Math.min(points.length - 1, j)), d = points[k][0];
    onNav({ ...nav, asOf: k === points.length - 1 ? null : d });
    if (sel && !neighborsOf(graph, c.id, d).some(x => x.node.id === sel)) setSel(null);
    setFlash("");
  };

  const nb = neighborsOf(graph, c.id, asOf);
  const parents = nb.filter(x => x.edge.parent === x.node.id);
  const rest = nb.filter(x => x.edge.parent !== x.node.id).sort(byTypeThenNew);
  const isTrip = c.type === "trip";
  const members = isTrip ? rest.filter(x => x.edge.parent === c.id).sort((x, y) => String(x.node.from || "").localeCompare(String(y.node.from || ""))) : [];
  const also = isTrip ? rest.filter(x => x.edge.parent !== c.id) : [];
  const visits = c.type === "place" ? rest.filter(x => x.edge.visit).sort(newest) : [];
  const bills = byMonth((c.series || []).filter(b => b.d <= asOf));
  const others = rest.filter(x => !visits.includes(x) && !members.includes(x) && !also.includes(x));
  const openGroup = nav.open && groupUp(others, 0).find(g => g.group === nav.open);

  // ── Layout -> lines + dots in a -400..400 box.
  const lines = [], dots = [];
  const seriesOpen = openGroup && NODE_TYPES[openGroup.group]?.[3] === "series";
  const cy = seriesOpen || (!openGroup && !isTrip && (bills.length || visits.length)) ? -110 : 0;
  const lineTo = (x1, y1, x2, y2, x) => lines.push({ x1, y1, x2, y2, x });
  const place = (shape, entries, chain) => {
    const cap = CAP[shape], shown = entries.length > cap ? entries.slice(0, cap - 1) : entries, more = entries.length - shown.length;
    const n = shown.length + (more ? 1 : 0);
    let prev = null;
    shown.forEach((en, i) => {
      const a = ang[shape](i, n), x = Math.cos(a) * RAD[shape], y = cy + Math.sin(a) * RAD[shape];
      if (chain) { lineTo(prev ? prev.x : 0, prev ? prev.y : cy, x, y, en.item || null); prev = { x, y }; }
      else lineTo(0, cy, x, y, en.item || null);
      dots.push({ ...en, x, y, shape: chain && shape !== "clock" ? "series" : shape });
    });
    if (more) { const a = ang[shape](n - 1, n); dots.push({ more, x: Math.cos(a) * RAD[shape], y: cy + Math.sin(a) * RAD[shape] }); }
  };
  if (openGroup) place(seriesOpen ? "bottom" : "full", openGroup.items.map(item => ({ item })), seriesOpen);
  else if (isTrip) place("clock", members.map(item => ({ item: { ...item, st: "now" } })), true);   // time is the axis: nothing fades
  else if (bills.length || visits.length) {
    if (bills.length) {
      const b12 = bills.slice(0, 9), max = Math.max(...b12.map(b => b.amt), 1);
      let prev = null;
      b12.forEach((b, i) => { const a = ang.bottom(i, b12.length), x = Math.cos(a) * RAD.bottom, y = cy + Math.sin(a) * RAD.bottom; lineTo(prev ? prev.x : 0, prev ? prev.y : cy, x, y, null); prev = { x, y }; dots.push({ bill: b, first: i === 0, r: 12 + 18 * Math.sqrt(Math.max(0, b.amt) / max), x, y }); });
    } else place("bottom", visits.map(item => ({ item })), true);
    place("top", groupUp(others, CAP.top), false);
  } else place("full", groupUp(others, CAP.full), false);

  const selX = sel && nb.find(x => x.node.id === sel);
  const lineStyle = x => {
    if (!x) return { stroke: T.textLight, strokeWidth: 2, opacity: 0.5 };
    const e = x.edge, s = { stroke: T.textLight, strokeWidth: 2, opacity: 0.6 };
    if (e.kind === "manual") Object.assign(s, { stroke: T.accent, strokeWidth: 3.5, opacity: 0.9 });
    if (e.kind === "name" && !graph.confirmed.has(e.id)) Object.assign(s, { stroke: T.orange, strokeDasharray: "9 7", opacity: 0.95 });
    if (e.kind === "dates") Object.assign(s, { strokeDasharray: "2 6", strokeLinecap: "round", opacity: 0.85 });
    if (x.st === "past") s.opacity = 0.25;
    if (sel === x.node.id) Object.assign(s, { stroke: T.text, strokeWidth: 4, opacity: 1 });
    return s;
  };
  const tapItem = id => {
    if (sel === id) return go(id);
    setSel(id); setMode(null); setFlash("");
  };
  // Under each dot: a visit says when and how; a trip's bookings their day;
  // anything with a span its years.
  // Around a building called "Barn", "Barn roof" is just "Roof" (and
  // "Mesh node — Barn" just "Mesh node"); the full name stays in
  // the panel and the tooltip.
  const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const local = name => {
    const s = String(name).replace(new RegExp(`^${esc(c.name)}\\s*[:—–-]?\\s+|\\s*[—–-]\\s*${esc(c.name)}$`, "i"), "").trim();
    return s && s !== name ? s[0].toUpperCase() + s.slice(1) : name;
  };
  const itemLines = (x, shape) => {
    const n = { ...x.node, name: local(x.node.name) };
    if (x.edge.visit && shape === "series") return [fmtMonth(x.edge.from), cut(tense(x.edge, x.st, asOf), 12)];
    if (shape === "clock") return [n.from ? fmtDate(n.from).replace(/, \d{4}$/, "") : "", cut(n.name, 10)];
    if (n.from && (shape === "series" || n.to || x.st === "past")) return [cut(n.name, 10), `${n.from.slice(0, 4)}–${n.to ? n.to.slice(2, 4) : "now"}`];
    return [cut(n.name, 11)];
  };

  // ── Panel pieces
  const sparkline = n => {
    const all = (n.series || []).filter(b => b.d <= asOf);
    if (!all.length) return null;
    const b = byMonth(all).slice(0, 12), max = Math.max(...b.map(x => x.amt), 1), w = 300 / 12, yr = asOf.slice(0, 4);
    const ytd = all.filter(x => x.d.startsWith(yr)).reduce((s, x) => s + x.amt, 0);
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        <div style={{ display: "flex", gap: 16, fontSize: 10, fontFamily: mono, color: T.textLight }}>
          <span>{fmtMonth(b[0].m)} <b style={{ color: T.text, fontSize: 13, display: "block" }}>${b[0].amt.toFixed(2)}</b></span>
          <span>{yr} so far <b style={{ color: T.text, fontSize: 13, display: "block" }}>${Math.round(ytd).toLocaleString()}</b></span>
          <span>Bills <b style={{ color: T.text, fontSize: 13, display: "block" }}>{all.length}</b></span>
        </div>
        <svg viewBox="0 0 300 56" preserveAspectRatio="none" style={{ width: "100%", height: 56, display: "block" }} role="img" aria-label={`Last ${b.length} bills, newest on the left`}>
          {b.map((x, i) => <rect key={x.d + i} x={i * w + 2} y={56 - 52 * x.amt / max} width={w - 4} height={52 * x.amt / max} fill={hueOf("utility")} opacity={i ? 0.65 : 1}><title>{fmtMonth(x.m)} ${x.amt.toFixed(2)}{x.parts.length > 1 ? ` (${x.parts.length} bills)` : ""}</title></rect>)}
        </svg>
        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 10, fontFamily: mono, color: T.textLight }}><span>{fmtMonth(b[0].m)}</span><span>{fmtMonth(b[b.length - 1].m)}</span></div>
      </div>
    );
  };
  const openBtn = n => n.noteId ? <button onClick={() => onOpenNote(n.noteId)} style={btn(true)}>Open note</button>
    : n.recordId ? <button onClick={() => onOpenRecord(n.recordId)} style={btn(true)}>Open</button>
    : n.virtual === "home" ? <button onClick={() => onStartPage(n.name)} style={btn(true)}>Start its page</button>
    : n.virtual === "place" ? <button onClick={() => onNewPlaceNote(n.name, (graph.byNode.get(n.id) || []).some(e => e.visit) ? "Visited" : "Want to go")} style={btn(true)}>Add a note</button>
    : null;
  const details = n => <>
    {n.fields?.length > 0 && <div style={{ display: "grid", gridTemplateColumns: "auto 1fr", gap: "4px 12px", fontSize: 12, fontFamily: mono }}>
      {n.fields.map(([k, v]) => [<span key={k + "l"} style={lbl}>{k}</span>, <span key={k} style={{ color: T.text, wordBreak: "break-word" }}>{v}</span>])}</div>}
    {n.body && <div style={{ fontSize: 12, color: T.textMid, whiteSpace: "pre-wrap", lineHeight: 1.45 }}>{cut(n.body, 400)}</div>}
  </>;

  const act = async (a, x) => {
    const e = x?.edge, o = overrides || {};
    if (a === "memo") { const v = (memoRef.current?.value || "").trim(); const notes = { ...(o.notes || {}) }; if (v) notes[e.id] = v; else delete notes[e.id]; await saveEdits({ notes }); setFlash(v ? "Note saved on this connection." : "Note removed."); }
    if (a === "confirm") { await saveEdits({ confirmed: [...(o.confirmed || []), e.id] }); setFlash("Confirmed — it won't show as a guess again."); }
    if (a === "hide") {
      if (e.kind === "manual") await saveEdits({ manual: (o.manual || []).filter(m => m.id !== e.id) });
      else await saveEdits({ hidden: [...(o.hidden || []), e.id] });
      setSel(null); setFlash(e.kind === "manual" ? `Removed the link to ${x.node.name}.` : `Hidden — ${x.node.name} won't show here. Restore it under Hidden connections.`);
    }
  };
  const changeTo = (x, targetId) => {
    const e = x.edge, t = graph.nodes.get(targetId);
    if (!t) return;
    if (e.change.key === "where") {
      const old = x.node.fields?.find(f => f[0] === "Where")?.[1] || "";
      // To another building: same home, the room goes (it was the old
      // building's). To another home: the rest of the Where comes along.
      const spot = old.includes("·") ? " · " + old.split("·").slice(1).join("·").trim() : "";
      onChangeField(e.change.noteId, "where", t.type === "room" ? `${t.home} · ${t.building} · ${t.name}` : t.type === "building" ? `${t.home} · ${t.name}` : t.name + spot);
    } else onChangeField(e.change.noteId, "status", t.id === "hub:visited" ? "Visited" : "Want to go");
    setMode(null); setFlash(`Moved to ${t.name}.`);
  };
  const connBox = x => {
    const e = x.edge, guess = e.kind === "name" && !graph.confirmed.has(e.id);
    const alts = e.change ? [...graph.nodes.values()].filter(n => (e.change.to === "home" ? n.type === "home" : e.change.to === "building" ? n.type === "building" && String(n.home).toLowerCase() === String(e.change.home).toLowerCase() : e.change.to === "room" ? n.type === "room" && String(n.home).toLowerCase() === String(e.change.home).toLowerCase() && String(n.building).toLowerCase() === String(e.change.building).toLowerCase() : n.id === "hub:visited" || n.id === "hub:want") && n.id !== c.id && n.id !== x.node.id && n.id !== (e.a === x.node.id ? e.b : e.a)) : [];
    const subj = graph.nodes.get(e.subj), obj = graph.nodes.get(e.obj);
    return (
      <div style={{ ...card, display: "flex", flexDirection: "column", gap: 8, borderColor: guess ? T.orange : T.border, background: T.bgCardAlt }}>
        <div style={lbl}>Connection to {cut(c.name, 30)}</div>
        <div style={{ fontSize: 13, color: T.text, fontWeight: 500 }}>{subj?.name} {tense(e, x.st, asOf)} {obj?.name}</div>
        {(e.from || e.to) && <div style={{ fontSize: 11, fontFamily: mono, color: T.textLight }}>{spanText(e.from, e.to)}{x.st === "past" ? " · ended" : ""}</div>}
        <div style={{ fontSize: 11, fontFamily: mono, color: T.textMid }}>{e.why} · <span style={{ background: guess ? T.orangeBg : T.accentBg, borderRadius: 10, padding: "1px 7px" }}>{graph.confirmed.has(e.id) ? "you confirmed it" : KIND[e.kind]}</span></div>
        {guess && <div style={{ fontSize: 11, color: T.textMid, fontFamily: mono }}>LifeDeck guessed this from the names. Is it right?</div>}
        <textarea key={e.id} ref={memoRef} defaultValue={graph.notes[e.id] || ""} rows={2} placeholder="A note about this connection…" style={{ ...inp, resize: "vertical" }} />
        {mode?.change === e.id && <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <select defaultValue="" onChange={ev => changeTo(x, ev.target.value)} style={inp}><option value="" disabled>Move to…</option>{alts.map(a => <option key={a.id} value={a.id}>{a.icon} {a.name}</option>)}</select>
          <div style={{ fontSize: 10, color: T.textLight, fontFamily: mono }}>This changes the note's {e.change.key === "where" ? "Where" : "status"}, so it sticks everywhere.</div>
        </div>}
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          <button onClick={() => act("memo", x)} style={btn(true)}>Save note</button>
          {guess && <button onClick={() => act("confirm", x)} style={btn()}>✓ Right</button>}
          {alts.length > 0 && mode?.change !== e.id && <button onClick={() => setMode({ change: e.id })} style={btn()}>↪ Change…</button>}
          <button onClick={() => act("hide", x)} style={{ ...btn(), color: T.red }}>{e.kind === "manual" ? "Remove" : "✕ Not connected"}</button>
        </div>
      </div>
    );
  };
  const row = x => (
    <button key={x.edge.id} onClick={() => { setSel(x.node.id); setMode(null); setFlash(""); }} style={{ display: "flex", gap: 10, alignItems: "center", width: "100%", textAlign: "left", background: "none", border: "none", borderBottom: `1px solid ${T.border}`, padding: "7px 2px", cursor: "pointer", opacity: x.st === "past" ? 0.55 : 1 }}>
      <span style={{ fontSize: 16, width: 22, textAlign: "center" }}>{x.node.icon}</span>
      <span style={{ minWidth: 0, flex: 1 }}>
        <span style={{ display: "block", fontSize: 12, color: T.text, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{x.node.name}</span>
        <span style={{ display: "block", fontSize: 10, fontFamily: mono, color: T.textLight }}>{graph.notes[x.edge.id] ? "📝 " : ""}{x.edge.kind === "name" && !graph.confirmed.has(x.edge.id) ? "⚠ " : ""}{tense(x.edge, x.st, asOf)}{x.edge.from || x.edge.to ? ` · ${spanText(x.edge.from, x.edge.to)}` : ""}</span>
      </span>
    </button>
  );
  const listGroups = (() => {
    const by = new Map();
    for (const x of rest) { const k = x.edge.visit ? "visit" : x.node.type; if (!by.has(k)) by.set(k, []); by.get(k).push(x); }
    return [...by].filter(([k]) => !nav.open || k === nav.open);
  })();
  const hiddenHere = (overrides?.hidden || []).filter(id => pairOf(id).includes(c.id) && graph.nodes.has(pairOf(id).find(p => p !== c.id)));
  const picks = mode?.connect && pickQ.trim() ? searchGraph(graph, pickQ, new Set([c.id, ...nb.map(x => x.node.id)]), 8) : [];
  const chipFor = (x, up) => <button key={x.edge.id} onClick={() => tapItem(x.node.id)} style={{ ...chip, borderColor: sel === x.node.id ? T.text : T.border, opacity: x.st === "past" ? 0.55 : 1 }}>{x.node.icon} {cut(x.node.name, 22)}{up ? " ↑" : ""}</button>;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      {/* Trail */}
      <div style={{ display: "flex", gap: 4, flexWrap: "wrap", alignItems: "center", fontSize: 11, fontFamily: mono }}>
        <button onClick={() => { onNav({ center: null, trail: [], asOf: nav.asOf, open: null }); reset(); }} style={{ background: "none", border: "none", color: T.accent, cursor: "pointer", fontFamily: mono, fontSize: 11, padding: 0 }}>Start</button>
        {nav.trail.map(id => graph.nodes.get(id) && <span key={id} style={{ display: "contents" }}><span style={{ color: T.textLight }}>›</span>
          <button onClick={() => go(id)} style={{ background: "none", border: "none", color: id === c.id ? T.text : T.accent, fontWeight: id === c.id ? 600 : 400, cursor: "pointer", fontFamily: mono, fontSize: 11, padding: 0 }}>{cut(graph.nodes.get(id).name, 22)}</button></span>)}
        {openGroup && <><span style={{ color: T.textLight }}>›</span><span style={{ color: T.text }}>{typeLabel(openGroup.group)}</span>
          <button onClick={() => { onNav({ ...nav, open: null }); setSel(null); }} style={{ ...chip, padding: "1px 8px", fontSize: 10, marginLeft: 4 }}>‹ all</button></>}
      </div>

      {/* Belongs to */}
      {parents.length > 0 && <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}><span style={lbl}>Belongs to</span>{parents.map(x => chipFor(x, true))}</div>}

      {/* As of */}
      {points.length > 1
        ? <div style={{ ...card, padding: "8px 10px", display: "flex", flexDirection: "column", gap: 4, borderColor: pi < points.length - 1 ? T.accent : T.border }}>
            <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
              <span style={{ fontSize: 11, fontFamily: mono, color: T.textMid, minWidth: 92 }}>As of <b style={{ color: T.text }}>{asLbl}</b></span>
              <button onClick={() => stepTo(pi - 1)} disabled={pi === 0} aria-label="Previous change" style={{ ...btn(), padding: "3px 7px", opacity: pi === 0 ? 0.4 : 1 }}>◀</button>
              <input type="range" min={0} max={points.length - 1} value={pi} onChange={ev => stepTo(+ev.target.value)} aria-label="Step through the days something changed" aria-valuetext={asLbl} style={{ flex: 1, minWidth: 0, accentColor: T.accent }} />
              <button onClick={() => stepTo(pi + 1)} disabled={pi === points.length - 1} aria-label="Next change" style={{ ...btn(), padding: "3px 7px", opacity: pi === points.length - 1 ? 0.4 : 1 }}>▶</button>
              {pi < points.length - 1 && <button onClick={() => stepTo(points.length - 1)} style={{ ...btn(), padding: "3px 7px" }}>Now</button>}
            </div>
            <div style={{ fontSize: 10, fontFamily: mono, color: T.textLight, minHeight: 14 }}>
              {what.length ? what.slice(0, 3).map((w, i) => <span key={i} style={{ color: w.add ? T.green : T.red, marginRight: 8 }}>{w.add ? "+" : "−"} {cut(w.text, 30)}</span>) : `${points.length - 1} change${points.length === 2 ? "" : "s"} over time`}{what.length > 3 ? ` +${what.length - 3} more` : ""}
            </div>
          </div>
        : null}

      {/* Graph */}
      <div style={{ ...card, padding: 0, overflow: "hidden" }}>
        <svg viewBox="-400 -400 800 800" style={{ display: "block", width: "100%", height: "auto", touchAction: "manipulation", fontFamily: mono }} role="img" aria-label={`${c.name} and what it's connected to`}>
          {pi < points.length - 1 && <text x={-385} y={-370} fontSize={24} fill={T.accent} fontWeight={600}>As of {asLbl}</text>}
          {lines.map((l, i) => <line key={i} x1={l.x1} y1={l.y1} x2={l.x2} y2={l.y2} {...lineStyle(l.x)} />)}
          {lines.filter(l => l.x && graph.notes[l.x.edge.id]).map((l, i) => <text key={"m" + i} x={(l.x1 + l.x2) / 2} y={(l.y1 + l.y2) / 2} fontSize={26} textAnchor="middle" dominantBaseline="central" style={{ pointerEvents: "none" }}>📝</text>)}
          {dots.map((d, i) => {
            if (d.more) return <g key={"more" + i}><circle cx={d.x} cy={d.y} r={30} fill={T.bgCardAlt} stroke={T.border} strokeWidth={2} /><text x={d.x} y={d.y} fontSize={22} textAnchor="middle" dominantBaseline="central" fill={T.textMid}>+{d.more}</text></g>;
            if (d.bill) return (
              <g key={d.bill.d + i} onClick={() => onNav({ ...nav, asOf: dkey(d.bill.d) })} style={{ cursor: "pointer" }}>
                <circle cx={d.x} cy={d.y} r={d.r} fill={d.first ? hueOf("utility") : `${hueOf("utility")}33`} stroke={hueOf("utility")} strokeWidth={2}><title>{d.bill.parts.map(p => `${fmtDate(p.d)} $${p.amt.toFixed(2)}`).join("\n")}</title></circle>
                {d.bill.parts.length > 1 && <text x={d.x} y={d.y} fontSize={18} fontWeight={600} textAnchor="middle" dominantBaseline="central" fill={d.first ? "#fff" : hueOf("utility")}>×{d.bill.parts.length}</text>}
                <text x={d.x} y={d.y + d.r + 22} fontSize={20} textAnchor="middle" fill={T.text}>{fmtMonth(d.bill.m).slice(0, 3)}{d.first || d.bill.m.slice(5, 7) === "01" ? ` ’${d.bill.m.slice(2, 4)}` : ""}</text>
                <text x={d.x} y={d.y + d.r + 44} fontSize={19} textAnchor="middle" fill={T.textLight}>${Math.round(d.bill.amt).toLocaleString()}</text>
              </g>);
            if (d.group) {
              const h = hueOf(d.items[0].node.type), now = d.items.filter(x => x.st !== "past").length;
              return (
                <g key={d.group} onClick={() => { onNav({ ...nav, open: d.group }); setSel(null); setMode(null); }} style={{ cursor: "pointer" }} role="button" aria-label={`${typeLabel(d.group)}, ${d.items.length}`}>
                  <circle cx={d.x} cy={d.y} r={42} fill={`${h}22`} stroke={h} strokeWidth={2} />
                  <text x={d.x} y={d.y} fontSize={34} textAnchor="middle" dominantBaseline="central">{typeIcon(d.group)}</text>
                  <circle cx={d.x + 32} cy={d.y - 32} r={17} fill={h} stroke="#fff" strokeWidth={3} />
                  <text x={d.x + 32} y={d.y - 32} fontSize={17} fontWeight={600} textAnchor="middle" dominantBaseline="central" fill="#fff">{now}</text>
                  <text x={d.x} y={d.y + 68} fontSize={22} fontWeight={600} textAnchor="middle" fill={T.text} stroke="#fff" strokeWidth={5} paintOrder="stroke">{cut(typeLabel(d.group), 13)}</text>
                </g>);
            }
            const x = d.item, n = x.node, h = hueOf(n.type), on = sel === n.id;
            const ls = itemLines(x, d.shape);
            return (
              <g key={x.edge.id} onClick={() => tapItem(n.id)} style={{ cursor: "pointer", opacity: x.st === "past" ? 0.45 : 1 }} role="button" aria-label={`${n.name}${x.st === "past" ? ", ended" : ""}`}>
                <circle cx={d.x} cy={d.y} r={36} fill="#fff" stroke={on ? T.text : n.flag && x.st !== "past" ? T.orange : h} strokeWidth={on ? 5 : n.flag ? 4 : 2.5} strokeDasharray={x.st === "past" ? "6 5" : undefined} />
                <text x={d.x} y={d.y} fontSize={30} textAnchor="middle" dominantBaseline="central">{n.icon}</text>
                {ls.map((t, j) => t && <text key={j} x={d.x} y={d.y + 60 + j * 23} fontSize={j ? 18 : 21} textAnchor="middle" fill={j ? T.textLight : T.text} stroke="#fff" strokeWidth={5} paintOrder="stroke">{t}</text>)}
              </g>);
          })}
          {/* What it belongs to, faded in the top corner: tap to go up. */}
          {parents.slice(0, 2).map((x, i) => {
            const px = i ? -330 : 330, py = -320;
            return (
              <g key={"up" + x.node.id} onClick={() => go(x.node.id)} style={{ cursor: "pointer" }} role="button" aria-label={`Up to ${x.node.name}`}>
                <line x1={0} y1={cy} x2={px} y2={py} stroke={T.textLight} strokeWidth={2} strokeDasharray="6 6" opacity={0.4} />
                <circle cx={px} cy={py} r={30} fill={`${hueOf(x.node.type)}18`} stroke={hueOf(x.node.type)} strokeWidth={2} opacity={0.8} />
                <text x={px} y={py} fontSize={26} textAnchor="middle" dominantBaseline="central" opacity={0.8}>{x.node.icon}</text>
                <circle cx={px + 24} cy={py - 24} r={13} fill={hueOf(x.node.type)} stroke="#fff" strokeWidth={3} />
                <text x={px + 24} y={py - 24} fontSize={15} fontWeight={700} textAnchor="middle" dominantBaseline="central" fill="#fff">↑</text>
                <text x={px} y={py + 52} fontSize={19} textAnchor="middle" fill={T.textMid} stroke="#fff" strokeWidth={5} paintOrder="stroke">{cut(x.node.name, 12)}</text>
              </g>);
          })}
          <g onClick={() => { onNav({ ...nav, open: null }); reset(); }} style={{ cursor: "pointer" }}>
            <circle cx={0} cy={cy} r={56} fill={`${hueOf(c.type)}2a`} stroke={hueOf(c.type)} strokeWidth={4} />
            <text x={0} y={cy} fontSize={44} textAnchor="middle" dominantBaseline="central">{c.icon}</text>
          </g>
          <text x={0} y={cy + 84} fontSize={26} fontWeight={700} textAnchor="middle" fill={T.text} stroke="#fff" strokeWidth={6} paintOrder="stroke" style={{ fontFamily: "'Syne',sans-serif" }}>{cut(c.name, 26)}</text>
          {!nb.length && !bills.length && <text x={0} y={cy + 150} fontSize={20} textAnchor="middle" fill={T.textLight}>Nothing connected{pi < points.length - 1 ? ` as of ${asLbl}` : " yet"}</text>}
        </svg>
      </div>
      {also.length > 0 && <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}><span style={lbl}>Also</span>{also.map(x => chipFor(x))}</div>}

      {/* Panel */}
      {flash && <div style={{ fontSize: 11, fontFamily: mono, color: T.accent, background: T.accentBg, borderRadius: 8, padding: "6px 10px" }}>{flash}</div>}
      {selX ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div>
            <div style={lbl}>{typeLabel(selX.node.type)}{selX.node.from ? ` · ${spanText(selX.node.from, selX.node.to)}` : ""}</div>
            <div style={{ fontFamily: "'Syne',sans-serif", fontWeight: 800, fontSize: 16, color: T.text }}>{selX.node.icon} {selX.node.name}</div>
            {selX.node.flag && <div style={{ fontSize: 11, fontFamily: mono, color: T.orange }}>⚠ {selX.node.flag}</div>}
          </div>
          {connBox(selX)}
          {selX.node.series && sparkline(selX.node)}
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            {openBtn(selX.node)}
            <button onClick={() => go(selX.node.id)} style={btn()}>{selX.node.series ? "Show its bills" : selX.node.type === "trip" ? "Show the trip" : "◎ Put it in the middle"}</button>
            <button onClick={() => { setSel(null); setMode(null); }} style={btn()}>Back to {cut(c.name, 16)}</button>
          </div>
          {details(selX.node)}
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div>
            <div style={lbl}>{typeLabel(c.type)}{c.sub ? ` · ${c.sub}` : ""}{c.from ? ` · ${spanText(c.from, c.to)}` : ""} · {nb.length} connection{nb.length === 1 ? "" : "s"}{pi < points.length - 1 ? ` as of ${asLbl}` : ""}</div>
            {c.flag && <div style={{ fontSize: 11, fontFamily: mono, color: T.orange }}>⚠ {c.flag}</div>}
          </div>
          {c.series && sparkline(c)}
          {c.series && <div style={{ fontSize: 10, color: T.textLight, fontFamily: mono }}>Tap a bill to see everything as of that month.</div>}
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>{openBtn(c)}</div>
          {details(c)}
          {listGroups.map(([k, xs]) => <div key={k}>
            <div style={{ ...lbl, margin: "4px 0 2px" }}>{typeLabel(k)} · {xs.length}</div>
            {xs.map(row)}
          </div>)}
          {mode?.connect
            ? <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <input autoFocus value={pickQ} onChange={e => setPickQ(e.target.value)} placeholder={`Connect ${cut(c.name, 20)} to…`} style={inp} />
                {picks.map(n => <button key={n.id} onClick={async () => {
                  const id = "m_" + Date.now().toString(36);
                  await saveEdits({ manual: [...(overrides?.manual || []), { id, a: c.id, b: n.id }] });
                  setMode(null); setPickQ(""); setSel(n.id); setFlash("Connected. Add a note to say why, if it helps.");
                }} style={{ ...chip, textAlign: "left", borderRadius: 8 }}>{n.icon} {n.name} <span style={{ color: T.textLight }}>· {typeLabel(n.type)}</span></button>)}
                <button onClick={() => { setMode(null); setPickQ(""); }} style={{ ...btn(), alignSelf: "flex-start" }}>Cancel</button>
              </div>
            : <button onClick={() => setMode({ connect: true })} style={{ ...btn(), alignSelf: "flex-start" }}>＋ Connect to…</button>}
          {hiddenHere.length > 0 && <details>
            <summary style={{ fontSize: 11, fontFamily: mono, color: T.textLight, cursor: "pointer" }}>Hidden connections ({hiddenHere.length})</summary>
            {hiddenHere.map(id => { const o = graph.nodes.get(pairOf(id).find(p => p !== c.id)); return (
              <button key={id} onClick={async () => { await saveEdits({ hidden: (overrides?.hidden || []).filter(h => h !== id) }); setFlash("Restored."); }} style={{ ...chip, margin: "6px 6px 0 0" }}>{o.icon} {cut(o.name, 24)} · Restore</button>); })}
          </details>}
        </div>
      )}
    </div>
  );
}
