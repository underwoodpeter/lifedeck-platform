import { useEffect, useRef, useState } from "react";
import { T } from "../lib/theme";
import { getAnalysis, startAnalysis } from "../api";

// 🔍 Analyze: a diagnosis and plan for an alert, written by a Bedrock model
// from facts the API gathers live (cdk/lambda/analyze.js) -- an AWS notice
// in the Inbox, or the always-on Mac overloaded. Amazon Ergo or Claude,
// picked here to compare. The model takes ~15-30 s, so this starts a job
// and checks back every 3 s. "Copy for Claude Code" hands the fix
// instructions over without retyping them.
//   <Analyze request={{ topic: "pending", pendingId, eventType }} />
//   <Analyze request={{ topic: "mac", alert: "..." }} label="Why so busy?" />
const URGENCY = { now: ["act now", "red"], soon: ["soon", "orange"], later: ["later", "textMid"], none: ["no action", "green"] };
const MODELS = [["ergo", "Ergo"], ["claude", "Claude"]];
const mono = { fontFamily: "'DM Mono',monospace" };

export function Analyze({ request, label = "🔍 Analyze" }) {
  const [model, setModel] = useState("ergo");
  const [job, setJob] = useState(null);       // { id, status, analysis, error, modelLabel, ms }
  const [err, setErr] = useState("");
  const [copied, setCopied] = useState(false);
  const [showFacts, setShowFacts] = useState(false);
  const poll = useRef(null);
  useEffect(() => () => clearTimeout(poll.current), []);

  const check = (id, tries = 0) => {
    poll.current = setTimeout(async () => {
      try {
        const j = await getAnalysis(id);
        setJob(j);
        if (j.status === "running" && tries < 40) check(id, tries + 1);
        else if (j.status === "running") setErr("Still running after 2 minutes -- try again.");
      } catch (e) { setErr(e.message || "Couldn't check the analysis"); }
    }, 3000);
  };
  const go = async e => {
    e?.stopPropagation();
    clearTimeout(poll.current);
    setErr(""); setCopied(false); setShowFacts(false);
    setJob({ status: "running" });
    try {
      const j = await startAnalysis({ ...request, model });
      setJob(j);
      check(j.id);
    } catch (e2) { setJob(null); setErr(e2.message || "Couldn't start the analysis"); }
  };
  const copy = async text => {
    try { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 2500); }
    catch { setErr("Couldn't copy -- select the text instead"); }
  };

  const running = job?.status === "running";
  const a = job?.status === "done" ? job.analysis || {} : null;
  const btn = { ...mono, fontSize: 11, borderRadius: 7, padding: "5px 10px", cursor: "pointer", border: `1px solid ${T.border}` };
  return (
    <div onClick={e => e.stopPropagation()} style={{ marginTop: 8 }}>
      <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
        <button onClick={go} disabled={running} style={{ ...btn, background: T.accentBg, color: T.accent, fontWeight: 700, opacity: running ? .6 : 1, cursor: running ? "default" : "pointer" }}>
          {running ? "⏳ Analyzing…" : a ? "↻ Again" : label}
        </button>
        <div role="group" aria-label="Model" style={{ display: "inline-flex", border: `1px solid ${T.border}`, borderRadius: 7, overflow: "hidden" }}>
          {MODELS.map(([k, name]) => (
            <button key={k} onClick={() => setModel(k)} disabled={running} aria-pressed={model === k}
              style={{ ...mono, fontSize: 10, padding: "4px 9px", border: "none", cursor: running ? "default" : "pointer",
                background: model === k ? T.accentBg : "#fff", color: model === k ? T.accent : T.textLight, fontWeight: model === k ? 700 : 400 }}>{name}</button>
          ))}
        </div>
        {running && <span style={{ ...mono, fontSize: 10, color: T.textLight }}>gathering facts, then {MODELS.find(m => m[0] === model)[1]} -- 15-30 s</span>}
      </div>
      {err && <div style={{ ...mono, fontSize: 11, color: T.red, marginTop: 6 }}>{err}</div>}
      {job?.status === "error" && <div style={{ ...mono, fontSize: 11, color: T.red, marginTop: 6 }}>Analysis failed: {job.error}</div>}
      {a && (
        <div style={{ marginTop: 8, padding: "10px 12px", background: T.bgCardAlt, border: `1px solid ${T.border}`, borderRadius: 8, fontSize: 12, color: T.text, lineHeight: 1.45 }}>
          <div style={{ display: "flex", gap: 8, alignItems: "baseline", flexWrap: "wrap", marginBottom: 6 }}>
            {a.urgency && URGENCY[a.urgency] && <span style={{ ...mono, fontSize: 10, fontWeight: 700, color: T[URGENCY[a.urgency][1]], textTransform: "uppercase" }}>{URGENCY[a.urgency][0]}</span>}
            {a.deadline && <span style={{ ...mono, fontSize: 10, color: T.textMid }}>by {a.deadline}</span>}
            <span style={{ ...mono, fontSize: 9, color: T.textLight, marginLeft: "auto" }}>{job.modelLabel}{job.ms ? ` · ${Math.round(job.ms / 1000)} s` : ""}</span>
          </div>
          <div style={{ fontWeight: 600 }}>{a.summary}</div>
          {a.cause && <div style={{ color: T.textMid, marginTop: 4 }}><b>Why:</b> {a.cause}</div>}
          {a.plan?.length > 0 && <ol style={{ margin: "6px 0 0", paddingLeft: 18 }}>{a.plan.map((p, i) => <li key={i} style={{ marginTop: 2 }}>{p}</li>)}</ol>}
          {a.fix?.possible && a.fix.prompt && (
            <div style={{ marginTop: 8, paddingTop: 8, borderTop: `1px solid ${T.border}` }}>
              <div style={{ ...mono, fontSize: 10, color: T.textMid, marginBottom: 4 }}>Fix -- in {a.fix.where || "the repo"}</div>
              <div style={{ ...mono, fontSize: 11, whiteSpace: "pre-wrap", background: "#fff", border: `1px solid ${T.border}`, borderRadius: 6, padding: "6px 8px", maxHeight: 160, overflow: "auto" }}>{a.fix.prompt}</div>
              <button onClick={() => copy(a.fix.prompt)} style={{ ...btn, marginTop: 6, background: copied ? T.greenBg : "#fff", color: copied ? T.green : T.text }}>
                {copied ? "✓ Copied" : "📋 Copy for Claude Code"}
              </button>
            </div>
          )}
          {a.fix && !a.fix.possible && <div style={{ ...mono, fontSize: 10, color: T.textLight, marginTop: 8 }}>No code fix -- {a.fix.where && a.fix.where !== "none" ? `handled in ${a.fix.where}` : "nothing to change"}.</div>}
          {job.facts && <div style={{ marginTop: 8 }}>
            <button onClick={() => setShowFacts(!showFacts)} style={{ ...mono, fontSize: 10, color: T.textLight, background: "none", border: "none", padding: 0, cursor: "pointer" }}>{showFacts ? "▾" : "▸"} facts it was given</button>
            {showFacts && <pre style={{ ...mono, fontSize: 10, color: T.textMid, whiteSpace: "pre-wrap", margin: "4px 0 0" }}>{job.facts}</pre>}
          </div>}
        </div>
      )}
    </div>
  );
}
