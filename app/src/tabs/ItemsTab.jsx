import { useEffect, useMemo, useState } from "react";
import { T } from "../lib/theme";
import { getItems, reviewItemGroup, setItemCriticality, answerItemQuestion, changeItemLinks } from "../api";
import { ITEM_VIEWS, itemsOf } from "../lib/items";

// ─── PERSONAL ITEMS (Stage 3.3, read-only) ──────────────────────────────────
// The physical things the household has, proposed from Inventory (which stays
// the authoritative record and keeps every function: photos, notes,
// documents). This is the plan, not an import: nothing here writes Inventory
// or the graph. What you can record is your review of each group (against
// its exact plan) and how critical an item is to you; both are journaled.
const CATEGORY = { computer: "💻 Computers", mobile: "📱 Mobile", wearable: "⌚ Wearables", network: "📶 Network & power", home_equipment: "🔥 Home equipment",
  vehicle: "🚗 Vehicles", machinery: "🚜 Machinery", tool: "🔧 Tools", travel_equipment: "🧳 Travel", security_key: "🔑 Security keys", other: "📦 Other" };
const LEVELS = ["", "critical", "important", "routine", "none"];

const mono = { fontSize: 11, fontFamily: "'DM Mono',monospace" };
const btn = { fontSize: 10, fontFamily: "'DM Mono',monospace", border: `1px solid ${T.border}`, borderRadius: 6, padding: "3px 8px", cursor: "pointer", background: T.bgCard, color: T.textMid };

// A shared view for another dashboard: the same entities, read-only.
// One fetch of the plan for every view open at once (a minute), so the same
// identity is shown everywhere from the same answer.
let shared = null;
const sharedItems = () => { if (!shared || shared.at < Date.now() - 60000) shared = { at: Date.now(), p: getItems() }; return shared.p; };
export function ItemsView({ view = "systems" }) {
  const [data, setData] = useState(null);
  useEffect(() => { sharedItems().then(setData).catch(() => setData(false)); }, []);
  const v = ITEM_VIEWS[view];
  const list = itemsOf(data || {}).filter(v.match);
  if (!data || !list.length) return null;
  return (
    <div style={{ background: T.bgCardAlt, border: `1px solid ${T.border}`, borderRadius: 12, padding: 14, marginBottom: 16 }}>
      <div style={{ fontFamily: "'Syne',sans-serif", fontWeight: 700, fontSize: 13, color: T.text, marginBottom: 6 }}>🧰 {v.title} <span style={{ ...mono, fontSize: 10, color: T.textLight, fontWeight: 400 }}>· proposed from Inventory</span></div>
      {list.map(e => <div key={e.key} style={{ ...mono, color: T.textMid, padding: "2px 0" }}>{e.label} <span style={{ color: T.textLight }}>· {(CATEGORY[e.category] || e.category).replace(/^\S+\s/, "")}{data.criticality?.[e.key] ? ` · ${data.criticality[e.key].level}` : ""}</span></div>)}
    </div>
  );
}

// What's confirmed so far: groups, and the items and links in groups you
// confirmed against their current plan.
function progressOf(data) {
  const done = (data?.groups || []).filter(g => g.review?.status === "confirmed" && g.review.current);
  const items = done.reduce((n, g) => n + g.body.entities.filter(e => e.type === "item").length, 0);
  const links = done.reduce((n, g) => n + g.body.relationships.length, 0);
  return { groups: done.length, items, links };
}
const Bar = ({ label, done, total, color }) => (
  <div style={{ marginBottom: 8 }}>
    <div style={{ display: "flex", justifyContent: "space-between", ...mono, color: T.textMid }}><span>{label}</span><span>{done} of {total}</span></div>
    <div style={{ height: 6, background: T.border, borderRadius: 4, overflow: "hidden", marginTop: 3 }}><div style={{ width: `${total ? Math.round(100 * done / total) : 0}%`, height: "100%", background: color }} /></div>
  </div>
);

// One open question, reviewable on its own: what it's about, why it's asked,
// your answer (journaled; nothing imported, Inventory stays the record). A
// question about an item can also be settled by connecting it: the item's
// connections open right here (several at once), the same as its 🔌 button.
function Question({ q, busy, demo, onAnswer, onGroup, linkCount, renderLinks }) {
  const [draft, setDraft] = useState(null);
  const [linking, setLinking] = useState(false);
  const a = q.answer;
  const item = q.about.find(x => linkCount(x.key) !== null);
  return (
    <div style={{ background: T.bgCard, border: `1px solid ${a?.status === "answered" ? T.green + "55" : T.border}`, borderRadius: 10, padding: "9px 11px", marginBottom: 8 }}>
      <div style={{ ...mono, color: T.text, fontWeight: 500 }}>{q.about.map(x => x.label).join(" · ") || q.kind}</div>
      <div style={{ ...mono, fontSize: 10, color: T.textMid, marginTop: 2 }}>{q.kind}: {q.why}</div>
      <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap", marginTop: 6 }}>
        <button style={{ ...btn, color: T.accent }} onClick={() => onGroup(q.group)}>{q.groupTitle} ›</button>
        {a && <span style={{ ...mono, fontSize: 10, color: a.status === "answered" ? T.green : T.textLight }}>{a.status === "answered" ? `✓ ${a.note}` : "later"}</span>}
        <span style={{ flex: 1 }} />
        {item && <button style={{ ...btn, background: linking ? T.accent : T.bgCard, color: linking ? "#fff" : T.text }} onClick={() => setLinking(v => !v)}
          aria-label={`Connections of ${item.label}`}>🔌 Connect…{linkCount(item.key) ? ` ${linkCount(item.key)}` : ""}</button>}
        {(!a || a.status !== "answered") && draft === null && <button style={btn} disabled={busy || demo} onClick={() => setDraft("")}>Answer</button>}
        {!a && <button style={btn} disabled={busy || demo} onClick={() => onAnswer(q, "later")}>Later</button>}
        {a && <button style={btn} disabled={busy || demo} onClick={() => onAnswer(q, "open")}>Reopen</button>}
      </div>
      {linking && item && renderLinks(item.key)}
      {draft !== null && <div style={{ marginTop: 6 }}>
        <textarea value={draft} onChange={e => setDraft(e.target.value)} rows={2} placeholder="What you decided (to change the plan itself, edit the record in Inventory)"
          style={{ width: "100%", boxSizing: "border-box", ...mono, fontSize: 12, border: `1px solid ${T.border}`, borderRadius: 6, padding: 6, background: T.bgCardAlt, color: T.text }} />
        <div style={{ display: "flex", gap: 6, justifyContent: "flex-end", marginTop: 4 }}>
          <button style={btn} onClick={() => setDraft(null)}>Cancel</button>
          <button style={{ ...btn, color: "#fff", background: T.accent, borderColor: T.accent }} disabled={busy || !draft.trim()} onClick={async () => { if (await onAnswer(q, "answered", draft.trim())) setDraft(null); }}>Save answer</button>
        </div>
      </div>}
    </div>
  );
}

// ─── Connections: your network and power topology ───────────────────────────
// One item's connections from both ends (each stored once, provider ->
// consumer), and adding several at once: pick a type, a direction, then any
// Personal Items. Your decision, journaled; nothing imported.
const KINDS = { network: "Network", power: "Power", poe: "PoE (network + power)" };
const VIA = { network: [["ethernet", "Ethernet"], ["wifi", "Wi-Fi"], ["fiber", "Fiber"], ["coax", "Coax"], ["usb", "USB"], ["other", "Other"]],
  power: [["ups", "UPS battery outlet"], ["outlet", "Wall outlet / surge only"], ["usb", "USB"], ["other", "Other"]] };
const PROVIDERS = /\b(modem|router|switch|access point|mesh|ups|hub|bridge|ont|poe)\b/i;
function Connections({ item, items, links, busy, demo, onChange }) {
  const [kind, setKind] = useState("network");
  const [dir, setDir] = useState(PROVIDERS.test(item.label) ? "to" : "from");
  const [via, setVia] = useState("ethernet");
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState(new Set());
  const [result, setResult] = useState("");
  const [loops, setLoops] = useState([]);
  const mine = links.filter(l => l.from === item.key || l.to === item.key);
  const name = k => items.find(e => e.key === k)?.label || k.replace(/^thing:/, "");
  const groups = [["Gets network from", l => l.type === "network" && l.to === item.key, "from"], ["Provides network to", l => l.type === "network" && l.from === item.key, "to"],
    ["Gets power from", l => l.type === "power" && l.to === item.key, "from"], ["Powers", l => l.type === "power" && l.from === item.key, "to"]];
  const types = kind === "poe" ? ["network", "power"] : [kind];
  const connected = k => types.every(t => links.some(l => l.type === t && (dir === "to" ? l.from === item.key && l.to === k : l.from === k && l.to === item.key)));
  const choices = items.filter(e => e.key !== item.key && (!q || `${e.label} ${e.category} ${e.place || ""}`.toLowerCase().includes(q.toLowerCase())));
  const toggle = k => setPicked(p => { const n = new Set(p); n.has(k) ? n.delete(k) : n.add(k); return n; });
  const connect = async () => {
    const add = [...picked].map(k => ({ type: kind, ...(kind === "poe" ? {} : { via }), from: dir === "to" ? item.key : k, to: dir === "to" ? k : item.key }));
    const r = await onChange({ add });
    if (r) { setPicked(new Set()); setLoops(r.refused.filter(x => x.confirmable).map(x => x.edge));
      setResult(`${r.added.length} added${r.already.length ? ` · ${r.already.length} already there` : ""}${r.refused.length ? ` · not added: ${[...new Set(r.refused.map(x => x.why))].join("; ")}` : ""}`); }
  };
  // A network link back the other way or closing a loop: added only if you
  // say it's a real redundant physical link (a ring, a second uplink).
  const confirmRedundant = async () => {
    const r = await onChange({ add: loops.map(e => ({ type: "network", via: e.via, from: e.from, to: e.to, redundant: true })) });
    if (r) { setLoops([]); setResult(`${r.added.length} redundant link${r.added.length === 1 ? "" : "s"} added`); }
  };
  const remove = async l => { if (window.confirm(`Remove: ${name(l.from)} → ${name(l.to)} (${l.type}, ${l.via})?`)) await onChange({ remove: [l.id] }); };
  return (
    <div style={{ background: T.bgCardAlt, border: `1px solid ${T.border}`, borderRadius: 10, padding: 10, margin: "4px 0 10px" }}>
      {groups.map(([title, f, side]) => { const ls = mine.filter(f); return ls.length ? (
        <div key={title} style={{ marginBottom: 6 }}>
          <div style={{ ...mono, fontSize: 10, color: T.textLight }}>{title}</div>
          {ls.map(l => <div key={l.id} style={{ display: "flex", justifyContent: "space-between", gap: 6, alignItems: "center", ...mono, color: l.missing ? T.orange : T.text, padding: "2px 0" }}>
            <span style={{ minWidth: 0 }}>{name(l[side])} <span style={{ color: T.textLight }}>· {l.via === "poe" ? "PoE" : (VIA[l.type].find(([v]) => v === l.via) || [, l.via])[1]}{l.redundant ? " · redundant" : ""}{l.missing ? " · no longer in Inventory" : ""}</span></span>
            <button style={btn} disabled={busy || demo} onClick={() => remove(l)} aria-label="Remove connection">✕</button></div>)}
        </div>) : null; })}
      {!mine.length && <div style={{ ...mono, color: T.textLight, marginBottom: 6 }}>No connections yet.</div>}
      <div style={{ borderTop: `1px solid ${T.border}`, paddingTop: 8, marginTop: 4 }}>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 6 }}>
          {Object.entries(KINDS).map(([k, l]) => <button key={k} style={{ ...btn, background: kind === k ? T.accent : T.bgCard, color: kind === k ? "#fff" : T.textMid }}
            onClick={() => { setKind(k); setVia(k === "power" ? "ups" : "ethernet"); }}>{l}</button>)}
        </div>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 6, alignItems: "center" }}>
          <select value={dir} onChange={e => setDir(e.target.value)} style={{ ...mono, fontSize: 11, border: `1px solid ${T.border}`, borderRadius: 6, background: T.bgCard, color: T.text }}>
            <option value="to">{item.label} {kind === "power" ? "powers" : "provides to"} …</option>
            <option value="from">{item.label} gets {kind === "power" ? "power" : kind === "poe" ? "network + power" : "network"} from …</option>
          </select>
          {kind !== "poe" && <select value={via} onChange={e => setVia(e.target.value)} style={{ ...mono, fontSize: 11, border: `1px solid ${T.border}`, borderRadius: 6, background: T.bgCard, color: T.text }}>
            {VIA[kind].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>}
        </div>
        <input value={q} onChange={e => setQ(e.target.value)} placeholder="Search all Personal Items…" style={{ width: "100%", boxSizing: "border-box", ...mono, fontSize: 12, border: `1px solid ${T.border}`, borderRadius: 6, padding: "6px 8px", background: T.bgCard, color: T.text, marginBottom: 6 }} />
        <div style={{ maxHeight: 220, overflowY: "auto", border: `1px solid ${T.border}`, borderRadius: 6, background: T.bgCard }}>
          {choices.map(e => { const on = connected(e.key); return (
            <label key={e.key} style={{ display: "flex", gap: 8, alignItems: "center", padding: "6px 8px", borderBottom: `1px solid ${T.border}`, ...mono, color: on ? T.textLight : T.text, cursor: on ? "default" : "pointer" }}>
              <input type="checkbox" disabled={on || busy || demo} checked={on || picked.has(e.key)} onChange={() => toggle(e.key)} />
              <span style={{ minWidth: 0 }}>{e.label} <span style={{ color: T.textLight, fontSize: 10 }}>· {(CATEGORY[e.category] || e.category).replace(/^\S+\s/, "")}{e.place ? ` · ${e.place}` : ""}{on ? " · connected" : ""}</span></span>
            </label>); })}
          {!choices.length && <div style={{ ...mono, color: T.textLight, padding: 8 }}>Nothing matches.</div>}
        </div>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, marginTop: 6, flexWrap: "wrap" }}>
          <span style={{ ...mono, fontSize: 10, color: T.textLight, minWidth: 0 }}>{result || "Your decision, journaled. Nothing is imported."}</span>
          {loops.length > 0 && <button style={btn} disabled={busy || demo} onClick={confirmRedundant} title="Only if it's a real second physical link (a ring or a second uplink)">Add as redundant link{loops.length > 1 ? "s" : ""}</button>}
          <button style={{ ...btn, color: "#fff", background: T.accent, borderColor: T.accent }} disabled={!picked.size || busy || demo} onClick={connect}>Connect {picked.size || ""}</button>
        </div>
      </div>
    </div>
  );
}

export function ItemsTab() {
  const [data, setData] = useState(undefined);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [cat, setCat] = useState("all");
  const [open, setOpen] = useState({});
  const [qShow, setQShow] = useState("open");
  const [linkOpen, setLinkOpen] = useState(null);
  const load = () => getItems().then(setData).catch(e => setError(e.message || "Couldn't load Personal Items."));
  useEffect(() => { load(); }, []);
  const items = useMemo(() => itemsOf(data), [data]);
  const places = useMemo(() => new Map((data?.groups || []).flatMap(g => g.body.entities).filter(e => ["room", "property"].includes(e.type)).map(e => [e.key, e.label])), [data]);
  const where = useMemo(() => { const m = new Map(); for (const g of data?.groups || []) for (const r of g.body.relationships) if (r.type === "locatedAt") m.set(r.from, places.get(r.to) || null); return m; }, [data, places]);
  const cats = [...new Set(items.map(e => e.category))];
  const shown = items.filter(e => cat === "all" || e.category === cat);
  const questions = data?.questions || [];
  const qOpen = questions.filter(q => !q.answer || q.answer.status === "open");
  const qList = qShow === "open" ? qOpen : qShow === "later" ? questions.filter(q => q.answer?.status === "later") : questions.filter(q => q.answer?.status === "answered");
  const prog = progressOf(data);
  const goGroup = id => { setOpen(o => ({ ...o, [id]: true })); setTimeout(() => document.getElementById(`items-group-${id}`)?.scrollIntoView({ behavior: "smooth", block: "start" }), 50); };
  const act = async (g, action) => {
    if (action === "confirm" && !window.confirm(`Confirm "${g.title}" for plan ${g.hash.slice(0, 8)}?\n\nThis records your review only. Nothing is imported: Inventory stays the record.`)) return;
    setBusy(g.id); setError("");
    try { await reviewItemGroup(g.id, action, g.hash, action === "hold" ? "held in the review" : null); await load(); } catch (e) { setError(e.message); } finally { setBusy(""); }
  };
  const answer = async (q, status, note) => {
    setBusy(q.id); setError("");
    try { await answerItemQuestion(q.id, status, note || null); await load(); return true; } catch (e) { setError(e.message); return false; } finally { setBusy(""); }
  };
  const links = data?.links || [];
  const withPlace = useMemo(() => items.map(e => ({ ...e, place: where.get(e.key) || null })), [items, where]);
  const relink = async body => {
    setBusy("links"); setError("");
    try { const r = await changeItemLinks(body); await load(); return r; } catch (e) { setError(e.message); return null; } finally { setBusy(""); }
  };
  const crit = async (e, level) => {
    if (!level) return;
    const note = level === "critical" ? window.prompt(`Why is "${e.label}" critical? (optional)`) || null : null;
    setBusy(e.key); setError("");
    try { await setItemCriticality(e.key, level, note); await load(); } catch (x) { setError(x.message); } finally { setBusy(""); }
  };
  const h = { fontFamily: "'Syne',sans-serif", fontWeight: 700, fontSize: 13, color: T.text, marginBottom: 6 };
  return (
    <div style={{ padding: "0 0 40px" }}>
      <div style={{ marginBottom: 12 }}>
        <div style={{ fontFamily: "'Syne',sans-serif", fontWeight: 800, fontSize: 15, color: T.text }}>🧰 Personal Items</div>
        <div style={{ ...mono, fontSize: 10, color: T.textLight, marginTop: 2 }}>Proposed from your Inventory · nothing imported · Inventory stays the record{data?.demo ? " · sample data" : ""}</div>
      </div>
      {error && <div style={{ ...mono, color: T.red, marginBottom: 8 }}>{error}</div>}
      {data === undefined && !error && <div style={{ ...mono, color: T.textLight }}>Loading…</div>}
      {data && <>
        {/* Open questions first: each one on its own. */}
        <div style={{ background: qOpen.length ? T.orangeBg : T.bgCardAlt, border: `1px solid ${qOpen.length ? T.orange : T.border}`, borderRadius: 12, padding: 12, marginBottom: 14 }}>
          <div style={{ ...h, marginBottom: 2 }}>❓ {qOpen.length} open question{qOpen.length === 1 ? "" : "s"} <span style={{ ...mono, fontSize: 10, color: T.textLight, fontWeight: 400 }}>of {questions.length}</span></div>
          <div style={{ ...mono, fontSize: 10, color: T.textLight, marginBottom: 8 }}>Answer each one, or leave it for later. Your answers are recorded; nothing is imported.</div>
          <div style={{ display: "flex", gap: 6, marginBottom: 8, flexWrap: "wrap" }}>
            {[["open", `Open (${qOpen.length})`], ["later", `Later (${questions.filter(q => q.answer?.status === "later").length})`], ["answered", `Answered (${questions.filter(q => q.answer?.status === "answered").length})`]].map(([k, l]) =>
              <button key={k} onClick={() => setQShow(k)} style={{ ...btn, background: qShow === k ? T.accent : T.bgCard, color: qShow === k ? "#fff" : T.textMid }}>{l}</button>)}
          </div>
          {qList.map(q => <Question key={q.id} q={q} busy={!!busy} demo={data.demo} onAnswer={answer} onGroup={goGroup}
            linkCount={k => withPlace.some(e => e.key === k) ? links.filter(l => l.from === k || l.to === k).length : null}
            renderLinks={k => <Connections item={withPlace.find(e => e.key === k)} items={withPlace} links={links} busy={!!busy} demo={data.demo} onChange={relink} />} />)}
          {!qList.length && <div style={{ ...mono, color: T.textLight }}>None here.</div>}
        </div>

        {/* Progress: what you've confirmed. */}
        <div style={{ background: T.bgCard, border: `1px solid ${T.border}`, borderRadius: 12, padding: 12, marginBottom: 14 }}>
          <div style={h}>Confirmed so far</div>
          <Bar label="Review groups" done={prog.groups} total={data.groups.length} color={T.green} />
          <Bar label="Proposed items" done={prog.items} total={data.counts.items} color={T.accent} />
          <Bar label="Proposed links" done={prog.links} total={data.counts.relationships} color={T.accent} />
          <div style={{ ...mono, fontSize: 10, color: T.textLight }}>🔒 {data.counts.protected.withSerial} with a serial kept in Inventory, not copied. Importing is a separate step that needs your authorization.</div>
        </div>

        {/* The review groups, each one tap away. */}
        <div style={h}>Review groups</div>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 8 }}>
          {data.groups.map(g => { const ok = g.review?.status === "confirmed" && g.review.current; const qs = questions.filter(q => q.group === g.id && (!q.answer || q.answer.status === "open")).length;
            return <button key={g.id} onClick={() => goGroup(g.id)} style={{ ...btn, color: ok ? T.green : T.textMid, borderColor: ok ? T.green + "77" : T.border }}>{ok ? "✓ " : ""}{g.title}{qs ? ` · ${qs}❓` : ""}</button>; })}
        </div>
        {data.groups.map(g => (
          <div key={g.id} id={`items-group-${g.id}`} style={{ borderTop: `1px solid ${T.border}`, padding: "8px 0", scrollMarginTop: 160 }}>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <span style={{ ...mono, color: T.text, cursor: "pointer", minWidth: 0 }} onClick={() => setOpen(o => ({ ...o, [g.id]: !o[g.id] }))}>{open[g.id] ? "▾" : "▸"} {g.title} <span style={{ color: T.textLight }}>({g.entities}{g.relationships ? ` + ${g.relationships} links` : ""}{g.conflicts.length ? ` · ${g.conflicts.length} questions` : ""})</span></span>
              <span style={{ display: "flex", gap: 6, alignItems: "center" }}>
                {g.review && <span style={{ ...mono, fontSize: 10, color: g.review.status === "confirmed" && g.review.current ? T.green : T.textLight }}>{g.review.status}{g.review.current ? "" : " (plan changed)"}</span>}
                <button style={btn} disabled={!!busy || data.demo} onClick={() => act(g, "confirm")}>Confirm</button>
                <button style={btn} disabled={!!busy || data.demo} onClick={() => act(g, "hold")}>Hold</button>
              </span>
            </div>
            {open[g.id] && <div style={{ marginTop: 4, marginLeft: 12 }}>
              <div style={{ ...mono, fontSize: 10, color: T.textLight }}>plan {g.hash.slice(0, 8)}</div>
              {questions.filter(q => q.group === g.id).map(q => <div key={q.id} style={{ ...mono, color: T.textMid }}>❓ {q.about.map(x => x.label).join(" · ")}: {q.why}{q.answer?.status === "answered" ? ` — ✓ ${q.answer.note}` : q.answer?.status === "later" ? " — later" : ""}</div>)}
              {g.body.entities.map(e => <div key={e.key} style={{ ...mono, color: T.textLight }}>{e.label} · {e.type === "item" ? (CATEGORY[e.category] || e.category) : e.type.replace(/_/g, " ")}{e.categoryWhy ? ` (from ${e.categoryWhy})` : ""}</div>)}
              {g.body.relationships.map((r, i) => <div key={i} style={{ ...mono, color: T.textLight }}>↳ {r.type}: {r.why}</div>)}
            </div>}
          </div>
        ))}

        {/* Every item, with your criticality and its connections. */}
        <div style={{ ...h, marginTop: 16 }}>All items</div>
        <div style={{ ...mono, fontSize: 10, color: T.textLight, marginBottom: 8 }}>🔌 {links.filter(l => l.type === "network").length} network and {links.filter(l => l.type === "power").length} power connections. Tap 🔌 on an item to connect it.</div>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 10 }}>
          {["all", ...cats].map(c => <button key={c} onClick={() => setCat(c)} style={{ ...btn, background: cat === c ? T.accent : T.bgCard, color: cat === c ? "#fff" : T.textMid }}>{c === "all" ? "All" : CATEGORY[c] || c}</button>)}
        </div>
        <div style={{ background: T.bgCard, border: `1px solid ${T.border}`, borderRadius: 12, padding: "4px 12px", marginBottom: 16 }}>
          {shown.map(e => (<div key={e.key} style={{ borderTop: `1px solid ${T.border}` }}>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "center", padding: "7px 0" }}>
              <div style={{ minWidth: 0 }}>
                <div style={{ ...mono, color: T.text }}>{e.label}{e.status === "retired" ? " (removed)" : ""}</div>
                <div style={{ ...mono, fontSize: 10, color: T.textLight }}>{CATEGORY[e.category] || e.category}{where.get(e.key) ? ` · ${where.get(e.key)}` : ""}{e.attributes?.partOfBuilding ? " · part of the building" : ""}{e.protected?.serial ? " · 🔒 serial in Inventory" : ""}</div>
              </div>
              <select value={data.criticality?.[e.key]?.level || ""} disabled={!!busy || data.demo} onChange={x => crit(e, x.target.value)} title="How critical this is to you (your decision)"
                style={{ ...mono, fontSize: 10, background: T.bgCardAlt, color: T.textMid, border: `1px solid ${T.border}`, borderRadius: 6, flexShrink: 0 }}>
                {LEVELS.map(l => <option key={l} value={l}>{l || "criticality…"}</option>)}
              </select>
              <button style={{ ...btn, flexShrink: 0, color: linkOpen === e.key ? "#fff" : T.textMid, background: linkOpen === e.key ? T.accent : T.bgCard }} aria-label={`Connections of ${e.label}`}
                onClick={() => setLinkOpen(o => o === e.key ? null : e.key)}>🔌 {links.filter(l => l.from === e.key || l.to === e.key).length || ""}</button>
            </div>
            {linkOpen === e.key && <Connections item={{ ...e, place: where.get(e.key) || null }} items={withPlace} links={links} busy={!!busy} demo={data.demo} onChange={relink} />}
          </div>))}
        </div>
      </>}
    </div>
  );
}
