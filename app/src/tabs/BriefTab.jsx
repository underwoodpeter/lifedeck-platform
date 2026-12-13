import { T } from "../lib/theme";
import { fmt, uid } from "../lib/format";
import { getMissing, tripCoverage } from "../lib/travel";
import { buildTimeline } from "../lib/timeline";
import { tagOf } from "../lib/personas";
import { findRipples } from "../lib/ripples";
import { localToday } from "../autopay";

// ─── BRIEF ────────────────────────────────────────────────────────────────────
// Overview's first screen: what needs you (ranked by each persona's weight,
// then date) and the next 30 days, each line tagged with its persona or
// person. Tap a tag row to open that view.
const addDays = (d, n) => { const x = new Date(d + "T12:00:00"); x.setDate(x.getDate() + n); return x.toISOString().slice(0, 10); };
const code = s => (String(s || "").match(/\(([A-Z]{3})\)/) || [])[1] || String(s || "").split(",")[0].trim();
function titleOf(e) {
  if (e.type === "flight") return [[e.airline, e.flightNumber].filter(Boolean).join(" "), e.fromCity || e.toCity ? `${code(e.fromCity)} → ${code(e.toCity)}` : ""].filter(Boolean).join(" · ") || "Flight";
  if (e.type === "cruise") return e.ship || e.cruiseLine || "Cruise";
  if (["train", "bus", "ferry"].includes(e.type)) return [e.operator, e.fromCity && e.toCity ? `${code(e.fromCity)} → ${code(e.toCity)}` : ""].filter(Boolean).join(" · ") || e.type;
  if (e.type === "movie") return e.movieTitle || e.title || "Movie";
  if (e.type === "port_call") return e.port || e.venueName || "Port day";
  return e.venueName || e.title || e.provider || e.agency || e.type;
}

function Chip({ view }) {
  return <span style={{ flexShrink: 0, fontSize: 10, fontWeight: 500, padding: "2px 7px", borderRadius: 20, background: view.tint, color: view.color, border: `1px solid ${view.color}44`, whiteSpace: "nowrap" }}>{view.label}</span>;
}
function Row({ view, main, sub, date, onClick }) {
  return (
    <button onClick={onClick} disabled={!onClick} style={{ display: "flex", alignItems: "flex-start", gap: 8, width: "100%", textAlign: "left", background: "none", border: "none", borderTop: `1px solid ${T.border}`, padding: "8px 0", cursor: onClick ? "pointer" : "default", fontFamily: "'DM Mono',monospace" }}>
      {date && <span style={{ flexShrink: 0, width: 46, fontSize: 10, color: T.textMid, paddingTop: 2 }}>{date}</span>}
      <Chip view={view} />
      <span style={{ flex: 1, minWidth: 0 }}>
        <span style={{ display: "block", fontSize: 12, color: T.text }}>{main}</span>
        {sub && <span style={{ display: "block", fontSize: 10, color: T.textMid, marginTop: 2 }}>{sub}</span>}
      </span>
    </button>
  );
}
function Card({ title, note, children }) {
  return (
    <div style={{ background: T.bgCard, border: `1px solid ${T.border}`, borderRadius: 14, padding: "12px 14px 6px", marginBottom: 12 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8, marginBottom: 4 }}>
        <div style={{ fontFamily: "'Syne',sans-serif", fontWeight: 700, fontSize: 14, color: T.text }}>{title}</div>
        {note && <div style={{ fontSize: 10, color: T.textLight }}>{note}</div>}
      </div>
      {children}
    </div>
  );
}

export function BriefTab({ data, views, settings, pendingCount = 0, timelineEvents, people, coverTargets, onOpenView, onOpenTab, onEdit, onSave, onAsk }) {
  const today = localToday(), soon = addDays(today, 30);
  // byDate's keys aren't in date order -- sortedDates is; each day's items
  // are already in time order.
  const { byDate, sortedDates } = buildTimeline(timelineEvents, today, "present", coverTargets, people);
  const days = sortedDates.filter(d => d >= today);
  const items = days.filter(d => d <= soon).flatMap(d => byDate[d].map(i => ({ ...i, date: d })));
  const short = d => fmt(d).replace(/,? \d{4}$/, "");
  // "May 18", or "May 18 ’28" in another year.
  const md = d => new Date(d + "T12:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric" }) + (d.slice(0, 4) === today.slice(0, 4) ? "" : ` ’${d.slice(2, 4)}`);

  // Needs you: open to-dos due in the last two weeks or the next three days,
  // unanswered transfer gaps in the next two weeks, documents expiring and
  // trips without travel insurance within 60 days. Ranked by the tagging persona's weight, then date.
  const needs = [];
  for (const e of data.events) {
    if (!e.date) continue;
    const isDoc = e.type === "document" || e.type === "policy", exp = e.checkOutDate || e.coverageEnd;
    for (const a of e.actions || []) {
      if (a.done) continue;
      const anchor = (a.anchorTo || (isDoc && exp ? "expiry" : "event")) === "expiry" ? (exp || e.date) : e.date;
      const due = addDays(anchor, a.daysBefore || 0);
      if (due >= addDays(today, -14) && due <= addDays(today, 3)) needs.push({ view: tagOf(e, views), main: a.text, sub: titleOf(e), date: due, onClick: () => onEdit(e) });
    }
  }
  days.filter(d => d <= addDays(today, 60)).forEach(d => byDate[d].forEach(i => {
    if (i.kind === "gap" && d <= addDays(today, 14) && !i.gap.answer && i.gap.needsTransfer)
      needs.push({ view: views.personas.find(v => v.id === "traveler") || views.overview, main: `Getting from ${code(i.gap.fromPlace) || "?"} to ${code(i.gap.toPlace) || "?"}`, sub: "No transfer planned yet", date: d, onClick: () => onOpenTab("dashboard") });
    // A trip that needs medical/evacuation cover and isn't fully covered
    // (the Timeline's 🛡 line), unless marked self-insured.
    if (i.kind === "coverage" && !i.trip.first.coverageSkipped) {
      const c = tripCoverage(i.trip, data.events, coverTargets);
      const where = [...new Set(i.trip.events.filter(e => e.type === "cruise").map(e => e.ship).filter(Boolean))].join(" + ") || i.trip.events.map(e => e.toCity || e.hotelName || e.venueName).filter(Boolean).slice(0, 2).join(", ");
      needs.push({ view: views.personas.find(v => v.id === "traveler") || views.overview, date: d, onClick: () => onOpenTab("dashboard"),
        main: c.status === "none" ? (c.partial ? "Travel insurance ends before the trip does" : "Get travel insurance") : c.status === "low" ? "Travel insurance is below your limits" : "Add the travel policy's medical & evacuation limits",
        sub: `${where} · ${short(i.trip.start)} – ${short(i.trip.end)}` });
    }
    if (i.kind === "expiry") needs.push({ view: tagOf(i.event, views), main: `${titleOf(i.event)} expires`, sub: i.event.docType || i.event.policyCategory || "", date: d, onClick: () => onEdit(i.event) });
  }));
  const weight = v => v.weight ?? (v.kind === "person" ? 2 : 1);
  needs.sort((a, b) => weight(b.view) - weight(a.view) || a.date.localeCompare(b.date));
  const missing = items.filter(i => i.kind === "event").reduce((n, i) => n + getMissing(i.event).length, 0);

  // Next 30 days: real events, premieres and birthdays.
  const coming = items.filter(i => i.kind === "event" || i.kind === "birthday" || (i.kind === "episode" && i.drop?.premiere)).map(i =>
    i.kind === "birthday"
      ? { key: "b" + i.person.name + i.date, view: views.people.find(v => v.travelerId === i.person.traveler?.id) || views.overview, main: `${i.person.name.split(" ")[0]}'s birthday${i.ahead ? " in a week" : ""}`, sub: i.age ? `turns ${i.age}` : "", date: i.date }
      : { key: i.event.id + i.kind, view: tagOf(i.event, views), main: titleOf(i.event), sub: i.kind === "episode" ? "Premiere" : i.event.draft ? "Draft" : "", date: i.date, onClick: () => onEdit(i.event) });
  const counts = [...views.people, ...views.personas].map(v => ({ v, n: coming.filter(c => c.view.id === v.id).length })).filter(x => x.n);

  // Ripples: the next two long times away, each item a tap from a to-do
  // (tagged with its persona, so it lands on that Timeline too).
  const ripples = findRipples(data.events, data.travelers, settings, today).slice(0, 2);
  const selfId = settings?.selfTravelerId;
  const me = views.people.find(v => v.self) || views.overview;
  const viewFor = p => p === "me" ? me : views.personas.find(v => v.id === p) || views.overview;
  const taskFor = key => data.events.find(e => e.type === "task" && e.ripple === key);
  const addTask = (r, it) => onSave({ id: "e_" + uid(), type: "task", date: it.due < today ? today : it.due, venueName: it.text, notes: `${it.sub ? it.sub + ". " : ""}For the time away ${fmt(r.start)} – ${fmt(r.end)}.`,
    ...(it.persona === "me" ? {} : { persona: it.persona }), ...(selfId ? { travelerId: selfId } : {}), ripple: `${r.key}:${it.id}`, actions: [], _saved: true });

  return (
    <div>
      <div style={{ fontSize: 11, color: T.textMid, marginBottom: 10 }}>{new Date(today + "T12:00:00").toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" })}</div>
      {onAsk && <button onClick={onAsk} style={{ display: "flex", alignItems: "center", gap: 8, width: "100%", textAlign: "left", marginBottom: 12, padding: "10px 14px", borderRadius: 22, background: T.bgCard, border: `1px solid ${views.overview.color}33`, color: T.textMid, fontSize: 12, cursor: "pointer", fontFamily: "'DM Mono',monospace" }}>
        <span style={{ color: views.overview.color }}>✦</span> Ask LifeDeck… <span style={{ marginLeft: "auto", fontSize: 10, color: T.textLight }}>e.g. what do I need before the next trip?</span>
      </button>}
      <Card title="Needs you" note="ranked by persona">
        {pendingCount > 0 && <Row view={views.overview} main={`${pendingCount} waiting in the Inbox`} sub="Approve, file or reject" onClick={() => onOpenTab("inbox")} />}
        {needs.slice(0, 8).map((n, i) => <Row key={i} {...n} date={short(n.date)} />)}
        {missing > 0 && <Row view={views.overview} main={`${missing} missing detail${missing === 1 ? "" : "s"} on the next 30 days`} sub="Confirmation numbers, times…" onClick={() => onOpenTab("dashboard")} />}
        {!pendingCount && !needs.length && !missing && <div style={{ fontSize: 12, color: T.textMid, padding: "8px 0 10px" }}>Nothing needs you right now.</div>}
      </Card>
      <Card title="Next 30 days" note={`${short(today)} – ${short(soon)}`}>
        {counts.length > 0 && (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6, padding: "4px 0 8px" }}>
            {counts.map(({ v, n }) => (
              <button key={v.id} onClick={() => onOpenView(v.id)} style={{ fontSize: 10, padding: "3px 9px", borderRadius: 20, background: v.tint, color: v.color, border: `1px solid ${v.color}44`, cursor: "pointer", fontFamily: "'DM Mono',monospace" }}>{v.label} · {n}</button>
            ))}
          </div>
        )}
        {coming.slice(0, 25).map(c => <Row key={c.key} {...c} date={short(c.date)} />)}
        {coming.length > 25 && <Row view={views.overview} main={`${coming.length - 25} more`} sub="On the Timeline" onClick={() => onOpenTab("dashboard")} />}
        {!coming.length && <div style={{ fontSize: 12, color: T.textMid, padding: "8px 0 10px" }}>Nothing in the next 30 days.</div>}
      </Card>
      {ripples.map(r => (
        <Card key={r.key} title={`Ripple · away ${md(r.start)} – ${md(r.end)}`} note={`${r.days} days${r.drafts ? " · with drafts" : ""}`}>
          <div style={{ fontSize: 10, color: T.textMid, padding: "0 0 6px" }}>{r.rule.label}: what it touches beyond the trip.</div>
          {[...r.items].sort((a, b) => a.due.localeCompare(b.due)).map(it => {
            const t = taskFor(`${r.key}:${it.id}`);
            return (
              <div key={it.id} style={{ display: "flex", alignItems: "flex-start", gap: 8, borderTop: `1px solid ${T.border}`, padding: "8px 0" }}>
                <span style={{ flexShrink: 0, width: 46, fontSize: 10, color: T.textMid, paddingTop: 2 }}>{md(it.due)}</span>
                <Chip view={viewFor(it.persona)} />
                <span style={{ flex: 1, minWidth: 0 }}>
                  <span style={{ display: "block", fontSize: 12, color: T.text }}>{it.ok ? "✓ " : ""}{it.text}</span>
                  {it.sub && <span style={{ display: "block", fontSize: 10, color: T.textMid, marginTop: 2 }}>{it.sub}</span>}
                </span>
                {!it.ok && (t
                  ? <button onClick={() => onEdit(t)} style={{ flexShrink: 0, fontSize: 10, padding: "3px 8px", borderRadius: 14, background: T.greenBg, color: T.green, border: `1px solid ${T.green}55`, cursor: "pointer", fontFamily: "'DM Mono',monospace" }}>{t.done ? "✓ done" : "✓ to-do"}</button>
                  : <button onClick={() => addTask(r, it)} style={{ flexShrink: 0, fontSize: 10, padding: "3px 8px", borderRadius: 14, background: "#fff", color: viewFor(it.persona).color, border: `1px solid ${viewFor(it.persona).color}66`, cursor: "pointer", fontFamily: "'DM Mono',monospace" }}>+ to-do</button>)}
              </div>
            );
          })}
        </Card>
      ))}
    </div>
  );
}
