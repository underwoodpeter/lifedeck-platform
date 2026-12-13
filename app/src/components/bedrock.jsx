import { useState, useRef, useEffect } from "react";
import { T } from "../lib/theme";
import { sendLlmPrompt } from "../api";

// ─── BEDROCK ──────────────────────────────────────────────────────────────────
// The Bedrock button: text goes to Bedrock as-is (no records, no
// instructions) on the model picked for "Bedrock prompt" in Systems → AI
// models. Answers stack up, newest at the bottom; Reset clears the box for
// new text.
export function BedrockPanel({ onClose }) {
  const [text, setText] = useState("");
  const [answers, setAnswers] = useState([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const input = useRef(null), end = useRef(null);
  useEffect(() => { input.current?.focus(); }, []);
  useEffect(() => { end.current?.scrollIntoView({ block: "end" }); }, [answers, busy]);

  const send = async () => {
    const t = text.trim();
    if (!t || busy) return;
    setBusy(true); setErr("");
    try { const r = await sendLlmPrompt(t); setAnswers(a => [...a, { q: t, ...r }]); }
    catch (e) { setErr(e.message || "Bedrock call failed"); }
    setBusy(false);
  };
  const reset = () => { setText(""); setErr(""); input.current?.focus(); };
  const btn = { fontSize: 12, padding: "6px 14px", borderRadius: 8, cursor: "pointer", fontFamily: "'Syne',sans-serif", fontWeight: 700 };

  return (
    <div onClick={onClose} style={{ position: "fixed", inset: 0, background: "rgba(15,39,68,.35)", zIndex: 300, display: "flex", alignItems: "flex-end", justifyContent: "center" }}>
      <div onClick={e => e.stopPropagation()} style={{ width: "100%", maxWidth: 720, height: "85vh", display: "flex", flexDirection: "column", background: T.bgCard, borderRadius: "16px 16px 0 0", boxShadow: "0 -8px 30px rgba(0,0,0,.18)", fontFamily: "'DM Mono',monospace" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "12px 16px", borderBottom: `1px solid ${T.border}` }}>
          <span style={{ fontFamily: "'Syne',sans-serif", fontWeight: 800, fontSize: 15, color: T.text }}>Bedrock</span>
          <span style={{ fontSize: 10, color: T.textLight }}>model: Systems → AI models → Bedrock prompt</span>
          <span style={{ flex: 1 }} />
          {answers.length > 0 && <button onClick={() => setAnswers([])} style={{ ...btn, fontSize: 11, padding: "3px 10px", background: "transparent", color: T.textMid, border: `1px solid ${T.border}` }}>Clear output</button>}
          <button onClick={onClose} aria-label="Close" style={{ background: "none", border: "none", fontSize: 18, color: T.textMid, cursor: "pointer" }}>×</button>
        </div>
        <div style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: "12px 16px", background: T.bgCardAlt }}>
          {!answers.length && !busy && <div style={{ fontSize: 12, color: T.textLight }}>The answer shows here.</div>}
          {answers.map((a, i) => (
            <div key={i} style={{ marginBottom: 16 }}>
              <div style={{ fontSize: 11, color: T.textMid, whiteSpace: "pre-wrap", borderLeft: `3px solid ${T.border}`, paddingLeft: 8, marginBottom: 6, maxHeight: 80, overflow: "hidden" }}>{a.q}</div>
              <div style={{ fontSize: 13, color: T.text, whiteSpace: "pre-wrap", lineHeight: 1.5 }}>{a.text}</div>
              <div style={{ fontSize: 10, color: T.textLight, marginTop: 4 }}>
                {a.model} · {(a.ms / 1000).toFixed(1)} s{a.usage ? ` · ${a.usage.inputTokens} in / ${a.usage.outputTokens} out` : ""}{a.cost != null ? ` · $${a.cost.toFixed(4)}` : ""}{a.stopReason === "max_tokens" ? " · cut off at the length limit" : ""}
              </div>
            </div>
          ))}
          {busy && <div style={{ fontSize: 12, color: T.textMid }}>Waiting for Bedrock…</div>}
          <div ref={end} />
        </div>
        <div style={{ padding: "10px 16px 16px", borderTop: `1px solid ${T.border}` }}>
          {err && <div style={{ fontSize: 11, color: "#b42318", marginBottom: 6 }}>{err}</div>}
          <textarea ref={input} value={text} onChange={e => setText(e.target.value)} onKeyDown={e => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) send(); }}
            placeholder="Text to send to Bedrock (⌘↵ sends)" rows={5}
            style={{ width: "100%", boxSizing: "border-box", resize: "vertical", fontFamily: "'DM Mono',monospace", fontSize: 13, padding: 10, borderRadius: 8, border: `1px solid ${T.border}`, background: T.bgCard, color: T.text }} />
          <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
            <button onClick={send} disabled={busy || !text.trim()} style={{ ...btn, background: "#232f3e", color: "#fff", border: "none", opacity: busy || !text.trim() ? 0.5 : 1 }}>{busy ? "Sending…" : "Send"}</button>
            <button onClick={reset} disabled={!text && !err} style={{ ...btn, background: "transparent", color: T.textMid, border: `1px solid ${T.border}`, opacity: !text && !err ? 0.5 : 1 }}>Reset</button>
          </div>
        </div>
      </div>
    </div>
  );
}
