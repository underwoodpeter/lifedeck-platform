import { useState, useEffect, useRef } from "react";
import { getEval, getEvalCandidates, getEvalCases, validateEvalCase, eraseEvalCase, addHistoricalCases, publishEvalDataset, startEvalRun, getEvalRun, compareEvalRuns } from "../api";
import { T } from "../lib/theme";

// ─── EVALUATION (Systems → AI models) ─────────────────────────────────────────
// Frozen, versioned datasets for the Inbox → event task (cdk/lambda/evalset.js,
// evaluation.js) and model runs scored against them. Three classes, never
// mixed: ground truth (fields you validated here, one by one), historical
// (approved items as saved, unchecked) and synthetic fixtures. Below the
// minimum number of cases a score says "insufficient evidence" instead of a
// percentage. Infer runs call the model; rescore runs re-score saved answers
// and must reproduce exactly. Nothing here changes any Inbox decision.
const mono = { fontFamily: "'DM Mono',monospace" };
const small = { ...mono, fontSize: 10, color: T.textLight };
const sel = { ...mono, fontSize: 11, border: `1px solid ${T.border}`, borderRadius: 8, padding: "5px 6px", background: "#fff", color: T.text, maxWidth: "100%" };
const btn = { ...mono, fontSize: 11, border: `1px solid ${T.border}`, borderRadius: 8, padding: "5px 10px", background: "#fff", color: T.text, cursor: "pointer" };
const tiny = { ...btn, fontSize: 10, padding: "2px 7px" };
const pct = x => x == null ? "–" : `${Math.round(x * 100)}%`;
const usd = n => n == null ? "–" : n < 0.01 ? `$${n.toFixed(4)}` : `$${n.toFixed(2)}`;
const day = iso => iso ? new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "";
const when = iso => iso ? new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "";
const short = v => v == null || v === "" ? "—" : (typeof v === "object" ? JSON.stringify(v) : String(v)).slice(0, 60);
const CLASS = {
  ground_truth: { label: "Ground truth", about: "Fields you validated yourself. The only score that counts as yours." },
  historical: { label: "Historical", about: "Approved items as saved, never checked. They began as the current model's answers, so they favour it." },
  synthetic: { label: "Synthetic", about: "Invented regression fixtures that pin the mapping rules." },
};
const VERDICTS = [["correct", "✓", "Right as saved"], ["corrected", "✎", "Wrong; I'll give the right value"], ["incorrect", "✗", "Wrong; not sure of the right value"], ["unsure", "?", "Don't know"]];

// What a set of scores may claim: a percentage only with enough cases.
function Score({ s, label }) {
  if (!s || s.verdict === "no_cases") return null;
  const ci = s.ci95 ? ` (95%: ${pct(s.ci95[0])}–${pct(s.ci95[1])})` : "";
  return (
    <div style={{ ...mono, fontSize: 10, color: T.textMid }}>
      {label && <span>{label}: </span>}
      {s.verdict === "insufficient"
        ? <span><b style={{ color: T.text }}>Insufficient evidence</b> · {s.why} {s.hit}/{s.fields} fields matched{ci}</span>
        : <span><b style={{ color: T.text }}>{pct(s.accuracy)}</b> of {s.fields} fields over {s.cases} cases{ci}</span>}
      {s.failures > 0 && <span style={{ color: T.red }}> · {s.failures} unreadable or failed</span>}
    </div>
  );
}

function Run({ r, onRescore, picked, onPick }) {
  const s = r.summary;
  return (
    <div style={{ borderTop: `1px solid ${T.border}`, padding: "6px 0" }}>
      <div style={{ display: "flex", gap: 6, alignItems: "baseline", flexWrap: "wrap", ...mono, fontSize: 10, color: T.text }}>
        {r.status === "done" && <input type="checkbox" checked={picked} onChange={onPick} aria-label="Pick to compare" />}
        <span style={{ flex: 1 }}>{when(r.startedAt)} · <b>{r.mode === "infer" ? "Fresh answers" : r.mode === "route" ? "Planner replay" : "Rescore"}</b> · {CLASS[r.datasetClass]?.label} v{r.datasetVersion} · {r.modelLabel}
          {r.repeats > 1 ? ` × ${r.repeats}` : ""} · {r.scorer} · {r.prompt}</span>
        {r.mode === "infer" && r.status === "done" && <button onClick={() => onRescore(r.runId)} style={tiny}>Rescore</button>}
      </div>
      {r.status === "running" && <div style={small}>Running {r.done || 0}/{r.total}… (estimated {usd(r.estimate)})</div>}
      {r.status === "error" && <div style={{ ...small, color: T.red }}>Failed: {r.error}</div>}
      {s && <>
        <Score s={s.all} />
        {s.heldOut?.cases > 0 && <Score s={s.heldOut} label="Held out" />}
        {r.mode === "rescore" && <div style={{ ...mono, fontSize: 10, color: r.reproduces ? T.green : r.reproduces === false ? T.red : T.textMid }}>
          {r.reproduces ? "✓ reproduces the original scores exactly" : r.reproduces === false ? "✗ does not reproduce the original scores" : "Not comparable with the original (another scorer, or cases erased since)"}</div>}
        {s.distribution && <div style={small}>Across {s.distribution.repeats} repeats: {pct(s.distribution.min)}–{pct(s.distribution.max)}{s.distribution.identicalAnswers ? ` · identical answers every time on ${s.distribution.identicalAnswers.identical}/${s.distribution.identicalAnswers.cases} cases` : ""}</div>}
        {(s.latency || s.cost) && <div style={small}>{s.latency ? `${(s.latency.meanMs / 1000).toFixed(1)} s average` : ""}{s.cost ? ` · ${usd(s.cost.total)} for ${s.cost.calls} calls` : ""}{s.erased ? ` · ${s.erased} cases erased since` : ""}</div>}
      </>}
    </div>
  );
}

function Validate({ c, onDone }) {
  const [marks, setMarks] = useState({});
  const [values, setValues] = useState({});
  const [heldOut, setHeldOut] = useState(false);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setErr(""); setBusy(true);
    const fields = Object.fromEntries(Object.entries(marks).filter(([, v]) => v).map(([f, v]) => [f, v === "corrected" ? { verdict: v, value: values[f] ?? "" } : v]));
    try { await validateEvalCase({ itemId: c.itemId, fields, heldOut }); onDone(); }
    catch (e) { setErr(e.message.replace(/^API \d+: /, "")); }
    setBusy(false);
  };
  const scored = Object.values(marks).filter(v => v === "correct" || v === "corrected").length;
  return (
    <div style={{ border: `1px solid ${T.border}`, borderRadius: 8, padding: 8, margin: "6px 0", background: "#fff" }}>
      <div style={{ ...small, marginBottom: 4 }}>Mark each field you can vouch for. Unmarked fields aren't scored: approving the item didn't say they were right.</div>
      {c.fields.map(({ field, value }) => (
        <div key={field} style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap", padding: "3px 0", borderTop: `1px solid ${T.border}`, ...mono, fontSize: 10 }}>
          <span style={{ width: 110, color: T.textMid }}>{field}</span>
          <span style={{ flex: 1, minWidth: 100, color: T.text }}>{short(value)}</span>
          {VERDICTS.map(([v, icon, title]) => (
            <button key={v} title={title} aria-label={`${field}: ${title}`} onClick={() => setMarks(m => ({ ...m, [field]: m[field] === v ? undefined : v }))}
              style={{ ...tiny, background: marks[field] === v ? T.accentBg : "#fff", borderColor: marks[field] === v ? T.accent : T.border }}>{icon}</button>
          ))}
          {marks[field] === "corrected" && <input value={values[field] ?? ""} onChange={e => setValues(x => ({ ...x, [field]: e.target.value }))} placeholder="right value"
            style={{ ...sel, width: "100%" }} aria-label={`${field} right value`} />}
        </div>
      ))}
      <label style={{ ...small, display: "flex", gap: 6, alignItems: "center", marginTop: 6 }}>
        <input type="checkbox" checked={heldOut} onChange={e => setHeldOut(e.target.checked)} />
        Hold out: only ever scored, never shown when prompts or rules are being developed
      </label>
      {err && <div style={{ ...small, color: T.red }}>{err}</div>}
      <button onClick={save} disabled={busy || !scored} style={{ ...btn, marginTop: 6 }}>{busy ? "Saving…" : `Save as ground truth (${scored} field${scored === 1 ? "" : "s"})`}</button>
    </div>
  );
}

export function EvaluationPanel({ models }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [candidates, setCandidates] = useState(null);
  const [open, setOpen] = useState(null);
  const [cases, setCases] = useState(null);
  const [form, setForm] = useState({ datasetId: "map-synthetic", model: "", repeats: 1 });
  const [picked, setPicked] = useState([]);
  const [comparison, setComparison] = useState(null);
  const poll = useRef(null);
  const load = () => getEval().then(d => { setData(d); setForm(f => ({ ...f, model: f.model || d.currentModel })); return d; }).catch(e => setError(e.message));
  useEffect(() => { load(); return () => clearTimeout(poll.current); }, []);
  const act = async (fn, after) => {
    setError("");
    try { const r = await fn(); await load(); after?.(r); } catch (e) { setError(e.message.replace(/^API \d+: /, "")); }
  };
  const watch = runId => {
    const tick = async () => {
      const r = await getEvalRun(runId).catch(() => null);
      if (!r || r.status === "running") { poll.current = setTimeout(tick, 5000); return; }
      load();
    };
    poll.current = setTimeout(tick, 5000);
  };
  if (!data) return error ? <div style={{ ...small, color: T.red }}>{error}</div> : <div style={small}>Loading evaluation…</div>;
  const ds = data.datasets.find(d => d.datasetId === form.datasetId);
  const calls = (ds?.latest?.count || 0) * form.repeats;
  const est = data.models[form.model] ? data.models[form.model].perCall * calls : null;
  const run = () => {
    if (!window.confirm(`Ask ${data.models[form.model]?.label} ${calls} time${calls === 1 ? "" : "s"} (about ${usd(est)} of Bedrock usage)?`)) return;
    act(() => startEvalRun({ mode: "infer", datasetId: form.datasetId, model: form.model, repeats: form.repeats }), r => watch(r.runId));
  };
  const pick = id => setPicked(p => p.includes(id) ? p.filter(x => x !== id) : [...p, id].slice(-2));
  return (
    <div style={{ borderTop: `1px solid ${T.border}`, paddingTop: 10, marginTop: 6 }}>
      <div style={{ fontFamily: "'Syne',sans-serif", fontWeight: 700, fontSize: 12, color: T.text }}>📏 Evaluation · Inbox → event</div>
      <div style={{ ...small, marginBottom: 6 }}>Frozen datasets scored by {data.currentScorer}. Below {data.minCases} cases a score reads "insufficient evidence". Prompt {data.prompt?.version}.</div>
      {error && <div style={{ ...mono, fontSize: 11, color: T.red, marginBottom: 6 }}>{error}</div>}
      {data.datasets.map(d => (
        <div key={d.datasetId} style={{ borderTop: `1px solid ${T.border}`, padding: "6px 0" }}>
          <div style={{ display: "flex", gap: 6, alignItems: "baseline", flexWrap: "wrap" }}>
            <span style={{ ...mono, fontSize: 11, color: T.text, flex: 1 }}><b>{d.task === "route" ? "Routing · " : ""}{CLASS[d.class].label}</b> · {d.cases} case{d.cases === 1 ? "" : "s"}{d.heldOut ? ` (${d.heldOut} held out)` : ""}
              {d.latest ? ` · v${d.latest.version} (${d.latest.count}, ${day(d.latest.createdAt)}, ${d.latest.hash.slice(0, 8)})` : " · not published"}</span>
            {d.class === "historical" && <button onClick={() => act(() => addHistoricalCases(40))} style={tiny}>Add from Inbox</button>}
            {d.unpublished > 0 && <button onClick={() => act(() => publishEvalDataset(d.datasetId, ""))} style={tiny}>Publish v{(d.latest?.version || 0) + 1}</button>}
            {d.task === "route" && d.latest && <button onClick={() => act(() => startEvalRun({ mode: "route", datasetId: d.datasetId }))} style={tiny}>Replay the Inbox planner</button>}
          </div>
          <div style={small}>{d.task === "route" ? "Where financial items are filed (account, line, signed amount), from your applied corrections. Held out; replayed through today's Inbox planner, no model. " : ""}{CLASS[d.class].about}{d.unpublished > 0 ? ` ${d.unpublished} not in a published version yet.` : ""}</div>
        </div>
      ))}
      <details style={{ marginTop: 6 }} onToggle={e => { if (e.target.open && !candidates) getEvalCandidates().then(r => setCandidates(r.candidates)).catch(x => setError(x.message)); }}>
        <summary style={{ ...small, cursor: "pointer" }}>Validate approved Inbox items as ground truth</summary>
        {!candidates ? <div style={small}>Loading…</div> : !candidates.length ? <div style={small}>Nothing to validate: no approved items from the last 30 days that became events.</div>
          : candidates.map(c => (
            <div key={c.itemId} style={{ borderTop: `1px solid ${T.border}`, padding: "5px 0" }}>
              <div style={{ display: "flex", gap: 6, ...mono, fontSize: 10, color: T.text }}>
                <span style={{ flex: 1 }}>{c.title} · {c.eventType} · approved {day(c.approvedAt)}{c.attachments ? ` · ${c.attachments} attachment${c.attachments === 1 ? "" : "s"}` : ""}</span>
                <button onClick={() => setOpen(open === c.itemId ? null : c.itemId)} style={tiny}>{open === c.itemId ? "Close" : "Validate"}</button>
              </div>
              {open === c.itemId && <Validate c={c} onDone={() => { setOpen(null); setCandidates(cs => cs.filter(x => x.itemId !== c.itemId)); load(); }} />}
            </div>
          ))}
      </details>
      <details style={{ marginTop: 4 }} onToggle={e => { if (e.target.open) getEvalCases().then(r => setCases(r.cases)).catch(x => setError(x.message)); }}>
        <summary style={{ ...small, cursor: "pointer" }}>Cases (erase)</summary>
        {!cases ? <div style={small}>Loading…</div> : cases.filter(c => c.class !== "synthetic").map(c => (
          <div key={c.caseId} style={{ display: "flex", gap: 6, alignItems: "center", borderTop: `1px solid ${T.border}`, padding: "4px 0", ...mono, fontSize: 10, color: T.textMid }}>
            <span style={{ flex: 1 }}>{CLASS[c.class].label} · {c.title} · {c.scored} field{c.scored === 1 ? "" : "s"} scored{c.heldOut ? " · held out" : ""}{c.attachments ? ` · ${c.attachments} attachment${c.attachments === 1 ? "" : "s"}` : ""} · {day(c.createdAt)}</span>
            <button style={tiny} onClick={() => window.confirm("Erase this case, its attachment copies and saved model answers? Datasets that hold it get a new version without it.")
              && act(() => eraseEvalCase(c.caseId), () => setCases(cs => cs.filter(x => x.caseId !== c.caseId)))}>Erase</button>
          </div>
        ))}
      </details>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center", marginTop: 8 }}>
        <select value={form.datasetId} onChange={e => setForm(f => ({ ...f, datasetId: e.target.value }))} style={sel} aria-label="Dataset">
          {data.datasets.filter(d => d.latest && d.task !== "route").map(d => <option key={d.datasetId} value={d.datasetId}>{CLASS[d.class].label} v{d.latest.version}</option>)}
        </select>
        <select value={form.model} onChange={e => setForm(f => ({ ...f, model: e.target.value }))} style={sel} aria-label="Model">
          {Object.keys(data.models).map(k => <option key={k} value={k}>{models?.[k]?.label || data.models[k].label}{k === data.currentModel ? " (current)" : ""}</option>)}
        </select>
        <select value={form.repeats} onChange={e => setForm(f => ({ ...f, repeats: Number(e.target.value) }))} style={sel} aria-label="Repeats">
          {[1, 2, 3, 5].map(n => <option key={n} value={n}>{n === 1 ? "once" : `${n} times`}</option>)}
        </select>
        <button onClick={run} disabled={!ds?.latest || calls > data.limits.maxCalls} style={btn}>Run{est != null && ds?.latest ? ` (~${usd(est)})` : ""}</button>
      </div>
      {picked.length === 2 && <button onClick={() => compareEvalRuns(picked[0], picked[1]).then(setComparison).catch(e => setComparison({ error: e.message.replace(/^API \d+: /, "") }))} style={{ ...btn, marginTop: 6 }}>Compare the two picked runs</button>}
      {comparison && <div style={{ ...mono, fontSize: 10, color: comparison.error ? T.red : T.textMid, marginTop: 4 }}>
        {comparison.error || (comparison.verdict === "insufficient" ? `Insufficient evidence: ${comparison.why}`
          : `${comparison.paired} paired cases: ${comparison.b.modelLabel} better on ${comparison.better}, worse on ${comparison.worse}, same on ${comparison.same} (p = ${comparison.p}) · ${
            comparison.verdict === "no_clear_difference" ? "no clear difference" : `${comparison.verdict === "b_better" ? comparison.b.modelLabel : comparison.a.modelLabel} is better`}`)}
      </div>}
      {data.runs.length > 0 && <div style={{ marginTop: 6 }}>{data.runs.map(r => (
        <Run key={r.runId} r={r} picked={picked.includes(r.runId)} onPick={() => pick(r.runId)}
          onRescore={id => act(() => startEvalRun({ mode: "rescore", sourceRunId: id }))} />
      ))}</div>}
    </div>
  );
}
