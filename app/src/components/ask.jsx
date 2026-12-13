import { useState, useRef, useEffect } from "react";
import { T } from "../lib/theme";
import { askLifeDeck, getBoilerDays, getHeat } from "../api";
import { buildAskContext, heatContext, ASK_STARTERS } from "../lib/ask";
import { localToday } from "../autopay";
import { oilCost, oilFills } from "../lib/heatsystem";

// ─── ASK LIFEDECK ─────────────────────────────────────────────────────────────
// The ✦ AI sheet over the current view. Ask: the question goes to the one
// AI with this view's records (lib/ask); to-dos it suggests land in the
// Inbox to approve. Add: describe something and it opens in the editor
// filled in (auto), or pick a type and fill it in yourself (manual).
export function AskPanel({ view, data, views, settings, onClose, onOpenInbox, onQueued, onDraft, onManualAdd, onReview }) {
  const [mode, setMode] = useState("ask");
  const [q, setQ] = useState("");
  const [turns, setTurns] = useState([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const input = useRef(null), end = useRef(null);
  useEffect(() => { input.current?.focus(); }, []);
  useEffect(() => { end.current?.scrollIntoView({ block: "end" }); }, [turns, busy]);

  const ask = async text => {
    const question = (text ?? q).trim();
    if (!question || busy) return;
    setBusy(true); setErr(""); setQ("");
    if (mode === "add") {
      try { onDraft((await askLifeDeck({ mode: "add", question, scope: { id: view.id, label: view.label, kind: view.kind } })).event); }
      catch (e) { setErr(e.message || "Couldn't make an event from that"); setQ(question); setBusy(false); }
      return;
    }
    try {
      // The house views also get the heat zones' last 48 hours.
      // With the oil deliveries, what the burns cost (lib/heatsystem oilCost).
      const house = ["overview", "homeowner"].includes(view.id);
      const oilAcct = (data?.events || []).find(e => e.type === "utility_account" && e.utilityType === "oil");
      const fills = oilFills(oilAcct);
      const [heat, boiler] = house ? await Promise.all([getHeat(48).catch(() => null),
        fills.length ? getBoilerDays(fills[Math.max(0, fills.length - 2)].date).catch(() => null) : null]) : [null, null];
      const context = [heatContext(heat, 48, boiler ? oilCost(boiler.days || [], oilAcct) : null), buildAskContext(view, data, views, settings, localToday())].filter(Boolean).join("\n\n");
      const r = await askLifeDeck({ question, scope: { label: view.label, kind: view.kind }, context, history: turns.map(t => ({ q: t.q, a: t.a })) });
      setTurns(ts => [...ts, { q: question, a: r.answer, todos: r.todos || [] }]);
      if (r.todos?.length) onQueued?.();
    } catch (e) {
      setErr(e.message || "Ask failed"); setQ(question);
    }
    setBusy(false);
  };
  const starters = ASK_STARTERS[view.kind === "person" ? "person" : view.id] || ASK_STARTERS.overview;
  const pv = id => views.personas.find(v => v.id === id) || views.people.find(v => v.self) || view;

  return (
    <div onClick={onClose} style={{ position: "fixed", inset: 0, background: "rgba(15,39,68,.35)", zIndex: 300, display: "flex", alignItems: "flex-end", justifyContent: "center" }}>
      <div onClick={e => e.stopPropagation()} style={{ width: "100%", maxWidth: 640, maxHeight: "85vh", display: "flex", flexDirection: "column", background: T.bgCard, borderRadius: "16px 16px 0 0", boxShadow: "0 -8px 30px rgba(0,0,0,.18)", fontFamily: "'DM Mono',monospace" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "12px 16px", background: view.tint, borderRadius: "16px 16px 0 0", borderBottom: `1px solid ${view.color}33` }}>
          <span style={{ fontFamily: "'Syne',sans-serif", fontWeight: 700, fontSize: 14, color: view.color }}>✦</span>
          {[["ask", "Ask"], ["add", "+ Add"]].map(([m, l]) => (
            <button key={m} onClick={() => { setMode(m); setErr(""); input.current?.focus(); }} aria-pressed={mode === m} style={{ fontSize: 12, padding: "4px 12px", borderRadius: 20, background: mode === m ? view.color : "transparent", color: mode === m ? "#fff" : view.color, border: `1px solid ${view.color}66`, cursor: "pointer", fontFamily: "'Syne',sans-serif", fontWeight: 700 }}>{l}</button>
          ))}
          <span style={{ fontSize: 10, padding: "2px 8px", borderRadius: 20, background: "#fff", color: view.color, border: `1px solid ${view.color}55` }}>{view.label}</span>
          <span style={{ flex: 1 }} />
          <button onClick={onClose} aria-label="Close" style={{ background: "none", border: "none", fontSize: 18, color: T.textMid, cursor: "pointer" }}>×</button>
        </div>
        <div style={{ flex: 1, overflowY: "auto", padding: "12px 16px" }}>
          {mode === "add" && (
            <div>
              <div style={{ fontSize: 11, color: T.textMid, marginBottom: 8 }}>
                <b style={{ color: view.color, fontWeight: 500 }}>Auto:</b> describe it below (“dentist Tue 3pm with Dr Lee”, “flight BA 117 to London Mar 3”) and it opens in the editor filled in, for you to check and save.
              </div>
              <button onClick={onManualAdd} style={{ display: "block", width: "100%", textAlign: "left", fontSize: 12, padding: "10px 12px", borderRadius: 10, background: "#fff", color: view.color, border: `1px solid ${view.color}44`, cursor: "pointer", fontFamily: "'DM Mono',monospace" }}>
                <b style={{ fontWeight: 500 }}>Manual:</b> pick a type and fill it in yourself →
              </button>
              {busy && <div style={{ fontSize: 11, color: T.textMid, marginTop: 10 }}>Reading it…</div>}
            </div>
          )}
          {mode === "ask" && !turns.length && !busy && (
            <div>
              <div style={{ fontSize: 11, color: T.textMid, marginBottom: 8 }}>
                {view.kind === "overview" ? "Asks across everything." : `Asks with ${view.label}'s records.`} Suggested to-dos go to the Inbox for you to approve.
              </div>
              {starters.map(s => (
                <button key={s} onClick={() => ask(s)} style={{ display: "block", width: "100%", textAlign: "left", fontSize: 12, padding: "8px 10px", marginBottom: 6, borderRadius: 10, background: "#fff", color: view.color, border: `1px solid ${view.color}44`, cursor: "pointer", fontFamily: "'DM Mono',monospace" }}>{s}</button>
              ))}
              {onReview && <button onClick={onReview} style={{ display: "block", width: "100%", textAlign: "left", fontSize: 12, padding: "8px 10px", marginBottom: 6, borderRadius: 10, background: "#fff", color: T.textMid, border: `1px dashed ${T.borderMid}`, cursor: "pointer", fontFamily: "'DM Mono',monospace" }}>✦ Review all my data for problems</button>}
            </div>
          )}
          {mode === "ask" && turns.map((t, i) => (
            <div key={i} style={{ marginBottom: 14 }}>
              <div style={{ fontSize: 12, color: view.color, fontWeight: 500, marginBottom: 6 }}>{t.q}</div>
              <div style={{ fontSize: 12, color: T.text, lineHeight: 1.55 }}>
                {t.a.split("\n").filter(l => l.trim()).map((l, j) => /^\s*[-•]\s/.test(l)
                  ? <div key={j} style={{ paddingLeft: 12, textIndent: -10 }}>• {l.replace(/^\s*[-•]\s/, "")}</div>
                  : <p key={j} style={{ margin: "0 0 6px" }}>{l}</p>)}
              </div>
              {t.todos.length > 0 && (
                <div style={{ marginTop: 8, padding: "8px 10px", borderRadius: 10, background: T.bg, border: `1px solid ${T.border}` }}>
                  <div style={{ fontSize: 10, color: T.textMid, marginBottom: 4 }}>Sent to the Inbox to approve:</div>
                  {t.todos.map(td => (
                    <div key={td.id} style={{ display: "flex", gap: 6, alignItems: "baseline", fontSize: 11, padding: "3px 0" }}>
                      <span style={{ flexShrink: 0, fontSize: 9, padding: "1px 6px", borderRadius: 20, background: pv(td.persona).tint, color: pv(td.persona).color }}>{pv(td.persona).label}</span>
                      <span style={{ flex: 1, color: T.text }}>{td.title}</span>
                      <span style={{ flexShrink: 0, fontSize: 10, color: T.textMid }}>{td.date}</span>
                    </div>
                  ))}
                  <button onClick={onOpenInbox} style={{ marginTop: 4, fontSize: 10, background: "none", border: "none", color: view.color, cursor: "pointer", padding: 0, fontFamily: "'DM Mono',monospace" }}>Open the Inbox →</button>
                </div>
              )}
            </div>
          ))}
          {busy && mode === "ask" && <div style={{ fontSize: 11, color: T.textMid }}>Thinking…</div>}
          {err && <div style={{ fontSize: 11, color: T.red }}>{err}</div>}
          <div ref={end} />
        </div>
        <form onSubmit={e => { e.preventDefault(); ask(); }} style={{ display: "flex", gap: 8, padding: "10px 16px 14px", borderTop: `1px solid ${T.border}` }}>
          <input ref={input} value={q} onChange={e => setQ(e.target.value)} placeholder={mode === "add" ? "Describe it…" : turns.length ? "Ask a follow-up…" : "Ask anything…"} disabled={busy}
            style={{ flex: 1, minWidth: 0, fontSize: 16, padding: "8px 12px", borderRadius: 20, border: `1px solid ${T.borderMid}`, fontFamily: "'DM Mono',monospace", outline: "none" }} />
          <button type="submit" disabled={busy || !q.trim()} style={{ flexShrink: 0, padding: "8px 16px", borderRadius: 20, background: view.color, color: "#fff", border: "none", fontSize: 12, cursor: busy || !q.trim() ? "default" : "pointer", opacity: busy || !q.trim() ? .5 : 1, fontFamily: "'DM Mono',monospace" }}>{mode === "add" ? "Add" : "Ask"}</button>
        </form>
      </div>
    </div>
  );
}
