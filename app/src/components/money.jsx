import { useState } from "react";
import { NUM_FONT, T } from "../lib/theme";
import { personaMoney, rentalMonth } from "../lib/money";
import { localToday } from "../autopay";

// ─── PERSONA MONEY CARD ───────────────────────────────────────────────────────
// Above a persona's Timeline: what went out (or came in) over the last two
// months and what's due over the next two (lib/money). Tap a line to open
// its account.
const usd = n => `$${Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const day = d => new Date(d + "T12:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric" });

function Column({ label, rows, color, onOpen }) {
  const total = rows.reduce((s, r) => s + r.amount, 0);
  return (
    <div style={{ flex: "1 1 240px", minWidth: 0 }}>
      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 10, color: T.textMid, marginBottom: 4 }}>
        <span>{label}</span><span style={{ ...NUM_FONT, color }}>{rows.length ? `${rows.some(r => r.est) ? "~" : ""}${usd(total)}` : ""}</span>
      </div>
      {!rows.length && <div style={{ fontSize: 11, color: T.textLight, padding: "4px 0" }}>Nothing</div>}
      {rows.map((r, i) => (
        <button key={i} onClick={() => onOpen?.(r.accountId)} style={{ display: "flex", width: "100%", gap: 8, alignItems: "baseline", background: "none", border: "none", borderTop: `1px solid ${T.border}`, padding: "5px 0", cursor: "pointer", fontFamily: "'DM Mono',monospace", textAlign: "left" }}>
          <span style={{ flexShrink: 0, width: 46, fontSize: 10, color: T.textMid }}>{day(r.date)}</span>
          <span style={{ flex: 1, minWidth: 0, fontSize: 11, color: T.text, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.name}{r.est && <span style={{ color: T.textLight }}> · est</span>}</span>
          <span style={{ ...NUM_FONT, flexShrink: 0, fontSize: 11, color: r.est ? T.textMid : T.text }}>{usd(r.amount)}</span>
        </button>
      ))}
    </div>
  );
}

// The rental, one month at a time (lib/money rentalMonth): rent in, each
// utility out, and what's left. Opens on this month; ‹ › step through.
const monthName = ym => new Date(`${ym}-15T12:00:00`).toLocaleDateString("en-US", { month: "long", year: "numeric" });
const stepMonth = (ym, k) => { const d = new Date(`${ym}-15T12:00:00`); d.setMonth(d.getMonth() + k); return d.toLocaleDateString("en-CA").slice(0, 7); };
function RentalMonth({ events, color, onOpen }) {
  const today = localToday();
  const [ym, setYm] = useState(today.slice(0, 7));
  const m = rentalMonth(events, ym, today);
  if (!m.rows.length) return null;
  const net = m.received - m.paid, tilde = m.est ? "~" : "";
  const nav = { background: T.bgCardAlt, border: `1px solid ${T.border}`, borderRadius: 8, width: 36, height: 32, cursor: "pointer", fontSize: 15, color: T.text };
  return (
    <div style={{ marginBottom: 8 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, margin: "2px 0 8px" }}>
        <div style={{ flex: 1, minWidth: 0, fontFamily: "'Syne',sans-serif", fontWeight: 700, fontSize: 13, color }}>{m.home} rental</div>
        <button onClick={() => setYm(stepMonth(ym, -1))} aria-label="Previous month" style={nav}>‹</button>
        <button onClick={() => setYm(today.slice(0, 7))} style={{ ...nav, width: "auto", padding: "0 10px", fontSize: 11, fontFamily: "'DM Mono',monospace", minWidth: 128, fontWeight: ym === today.slice(0, 7) ? 700 : 400 }}>{monthName(ym)}</button>
        <button onClick={() => setYm(stepMonth(ym, 1))} aria-label="Next month" style={nav}>›</button>
      </div>
      {m.rows.map(r => (
        <button key={r.accountId} onClick={() => onOpen?.(r.accountId)} style={{ display: "flex", width: "100%", gap: 8, alignItems: "baseline", background: "none", border: "none", borderTop: `1px solid ${T.border}`, padding: "7px 0", cursor: "pointer", fontFamily: "'DM Mono',monospace", textAlign: "left" }}>
          <span style={{ flex: 1, minWidth: 0, fontSize: 12, color: T.text, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {r.label}
            <span style={{ fontSize: 10, color: T.textLight }}>
              {r.name && r.name !== r.label && !new RegExp(`^${r.label}$`, "i").test(r.name) ? ` · ${r.name}` : ""}
              {r.usedIn ? ` · ${r.usedIn} use` : ""}
              {r.none ? (r.next ? ` · next ${day(r.next)}` : " · none this month") : r.est ? " · est" : ` · ${r.in ? "received" : r.dates.every(d => d > today) ? "due" : "paid"} ${[...new Set(r.dates.map(day))].join(", ")}`}
            </span>
          </span>
          <span style={{ ...NUM_FONT, flexShrink: 0, fontSize: 12, color: r.none ? T.textLight : r.in ? T.green : r.est ? T.textMid : T.text }}>
            {r.none ? "—" : `${r.in ? "+" : "−"}${r.est ? "~" : ""}${usd(r.amount)}`}
          </span>
        </button>
      ))}
      <div style={{ display: "flex", gap: 8, alignItems: "baseline", borderTop: `2px solid ${T.border}`, padding: "8px 0 2px", fontFamily: "'DM Mono',monospace" }}>
        <span style={{ flex: 1, fontSize: 11, color: T.textMid }}>In {usd(m.received)} · out {tilde}{usd(m.paid)}</span>
        <span style={{ ...NUM_FONT, fontSize: 13, fontWeight: 700, color: net >= 0 ? T.green : T.red }}>{net >= 0 ? "+" : "−"}{tilde}{usd(Math.abs(net))}</span>
      </div>
      <YearToDate events={events} ym={ym} today={today} />
    </div>
  );
}

// The year so far: January through the month shown, each month as
// rentalMonth adds it up (~ once any of it is an estimate).
function YearToDate({ events, ym, today }) {
  const months = Array.from({ length: Number(ym.slice(5)) }, (_, i) => rentalMonth(events, `${ym.slice(0, 4)}-${String(i + 1).padStart(2, "0")}`, today));
  const received = months.reduce((t, m) => t + m.received, 0), paid = months.reduce((t, m) => t + m.paid, 0);
  const net = received - paid, tilde = months.some(m => m.est) ? "~" : "";
  const span = ym.endsWith("-01") ? "Jan" : `Jan–${new Date(`${ym}-15T12:00:00`).toLocaleDateString("en-US", { month: "short" })}`;
  return (
    <div style={{ display: "flex", gap: 8, alignItems: "baseline", borderTop: `1px solid ${T.border}`, padding: "6px 0 2px", fontFamily: "'DM Mono',monospace" }}>
      <span style={{ flex: 1, fontSize: 11, color: T.textMid }}>{ym.slice(0, 4)} to date ({span}) · in {usd(received)} · out {tilde}{usd(paid)}</span>
      <span style={{ ...NUM_FONT, fontSize: 13, fontWeight: 700, color: net >= 0 ? T.green : T.red }}>{net >= 0 ? "+" : "−"}{tilde}{usd(Math.abs(net))}</span>
    </div>
  );
}

export function PersonaMoney({ view, events, onOpenAccount }) {
  const sections = personaMoney(view.id, events, localToday());
  const [open, setOpen] = useState({});
  if (!sections) return null;
  return (
    <div style={{ background: T.bgCard, border: `1px solid ${view.color}33`, borderRadius: 14, padding: "10px 14px", marginBottom: 14 }}>
      {view.id === "landlord" && <RentalMonth events={events} color={view.color} onOpen={onOpenAccount} />}
      {sections.map(s => s.merged ? (
        // One list, newest first; the projected toggle sits on top and opens
        // the coming lines above today's.
        <div key="merged" style={{ marginBottom: 8 }}>
          {s.next.length > 0 && (
            <button onClick={() => setOpen(o => ({ ...o, merged: !o.merged }))} aria-expanded={!!open.merged}
              style={{ display: "flex", width: "100%", justifyContent: "space-between", background: "none", border: "none", padding: "2px 0 7px", cursor: "pointer", fontFamily: "'DM Mono',monospace", fontSize: 10, color: view.color }}>
              <span>{open.merged ? `▾ ${s.nextLabel}` : `▸ ${s.nextLabel}`}</span>
              <span style={NUM_FONT}>{s.next.some(r => r.est) ? "~" : ""}{usd(s.next.reduce((t, r) => t + r.amount, 0))}</span>
            </button>
          )}
          {open.merged && <Column label={s.nextLabel} rows={s.next} color={view.color} onOpen={onOpenAccount} />}
          <Column label={s.pastLabel} rows={s.past} color={view.color} onOpen={onOpenAccount} />
        </div>
      ) : (
        <div key={s.title} style={{ marginBottom: 8 }}>
          <div style={{ fontFamily: "'Syne',sans-serif", fontWeight: 700, fontSize: 13, color: view.color, margin: "2px 0 6px" }}>{s.title}</div>
          {s.note && !s.past.length && !s.next.length
            ? <div style={{ fontSize: 11, color: T.textMid }}>{s.note}</div>
            : <div style={{ display: "flex", gap: "8px 20px", flexWrap: "wrap" }}>
                <Column label={s.pastLabel} rows={s.past} color={view.color} onOpen={onOpenAccount} />
                {!s.noNext && (!s.nextFolded || open[s.title]) && <Column label={s.nextLabel} rows={s.next} color={view.color} onOpen={onOpenAccount} />}
              </div>}
          {s.nextFolded && s.next.length > 0 && (
            <button onClick={() => setOpen(o => ({ ...o, [s.title]: !o[s.title] }))} aria-expanded={!!open[s.title]}
              style={{ display: "flex", width: "100%", justifyContent: "space-between", background: "none", border: "none", borderTop: `1px solid ${T.border}`, padding: "7px 0 2px", marginTop: 4, cursor: "pointer", fontFamily: "'DM Mono',monospace", fontSize: 10, color: view.color }}>
              <span>{open[s.title] ? "▾ Hide coming up" : `▸ ${s.nextLabel}`}</span>
              {!open[s.title] && <span style={NUM_FONT}>{s.next.some(r => r.est) ? "~" : ""}{usd(s.next.reduce((t, r) => t + r.amount, 0))}</span>}
            </button>
          )}
        </div>
      ))}
    </div>
  );
}
