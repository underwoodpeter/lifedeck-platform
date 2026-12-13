import { useState, useEffect, useRef } from "react";
import { getLlmModels, saveLlmTask, getLlmRuns, startLlmTest, getLlmTest } from "../api";
import { T } from "../lib/theme";
import { EvaluationPanel } from "./evaluation";

// ─── AI MODELS (Systems) ──────────────────────────────────────────────────────
// Which Bedrock model runs each task (cdk/lambda/llm.js, models.js). A task
// can also run a shadow model on the same requests: its answers are never
// used, only compared with the real ones (same fields, time, cost). The
// Inbox task can be replay-tested against approved items. Switching asks
// first when the new model has no test or shadow runs behind it; every
// change is listed with an Undo. Below the tasks, evaluation against frozen
// datasets (evaluation.jsx).
const mono = { fontFamily: "'DM Mono',monospace" };
const small = { ...mono, fontSize: 10, color: T.textLight };
const sel = { ...mono, fontSize: 11, border: `1px solid ${T.border}`, borderRadius: 8, padding: "5px 6px", background: "#fff", color: T.text, maxWidth: "100%" };
const btn = { ...mono, fontSize: 11, border: `1px solid ${T.border}`, borderRadius: 8, padding: "5px 10px", background: "#fff", color: T.text, cursor: "pointer" };
const pct = x => x == null ? "–" : `${Math.round(x * 100)}%`;
const secs = ms => ms == null ? "–" : `${(ms / 1000).toFixed(1)} s`;
const usd = n => n == null ? "–" : n < 0.01 ? `$${n.toFixed(4)}` : `$${n.toFixed(2)}`;
const short = v => v == null ? "—" : (typeof v === "object" ? JSON.stringify(v) : String(v)).slice(0, 80);
const NEEDS_FILES = new Set(["scan", "extract"]);

function Runs({ task, models }) {
  const [runs, setRuns] = useState(null);
  useEffect(() => { getLlmRuns(task).then(r => setRuns(r.runs)).catch(() => setRuns([])); }, [task]);
  if (!runs) return <div style={small}>Loading…</div>;
  if (!runs.length) return <div style={small}>No shadow runs yet.</div>;
  return runs.slice(0, 12).map((r, i) => (
    <div key={i} style={{ borderTop: `1px solid ${T.border}`, padding: "6px 0", ...mono, fontSize: 10, color: T.textMid }}>
      <div>{new Date(r.at).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}
        {r.shadow.error ? <span style={{ color: T.red }}> · {models[r.shadow.model]?.label} failed: {r.shadow.error}</span>
          : r.compare?.json ? ` · ${r.compare.agree}/${r.compare.total} fields the same` : r.compare?.same ? " · same answer" : " · different wording"}</div>
      {(r.compare?.diffs || []).map(d => (
        <div key={d.field} style={{ paddingLeft: 8 }}>{d.field}: <b>{short(d.a)}</b> vs <b>{short(d.b)}</b></div>
      ))}
      {r.compare && !r.compare.json && !r.shadow.error && (
        <details><summary style={{ cursor: "pointer" }}>both answers</summary>
          <div style={{ whiteSpace: "pre-wrap", padding: "4px 0" }}><b>{models[r.primary.model]?.label}:</b> {r.primary.text}</div>
          <div style={{ whiteSpace: "pre-wrap" }}><b>{models[r.shadow.model]?.label}:</b> {r.shadow.text}</div>
        </details>
      )}
    </div>
  ));
}

function TestResult({ t, models }) {
  if (t.status === "running") return <div style={small}>Replaying {t.done || 0}/{t.total ?? t.n} approved items on {models[t.model]?.label} and {models[t.base]?.label}…</div>;
  if (t.status === "error") return <div style={{ ...small, color: T.red }}>Test failed: {t.error}</div>;
  const r = t.result;
  if (!r) return null;
  const row = (k, s) => (
    <div style={{ display: "flex", gap: 8, ...mono, fontSize: 11, color: T.text }}>
      <span style={{ flex: 1 }}>{models[k]?.label}</span>
      <b>{pct(s.score)}</b><span style={{ color: T.textMid }}>{s.matched}/{s.fields} fields · {secs(s.avgMs)} · {usd(s.cost)}{s.failures ? ` · ${s.failures} failed` : ""}</span>
    </div>
  );
  return (
    <div style={{ marginTop: 6 }}>
      <div style={small}>{new Date(t.startedAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })} · {r.cases} approved items, scored against the events as saved</div>
      {row(t.model, r.candidate)}
      {row(t.base, r.base)}
      <div style={{ ...small, marginTop: 2 }}>The saved events began as {models[t.base]?.label}'s answers, so it starts ahead wherever nothing was edited -- read the differences.</div>
      {r.diffs?.length > 0 && (
        <details style={{ marginTop: 4 }}><summary style={{ ...small, cursor: "pointer" }}>{r.diffs.length} items where they differ</summary>
          {r.diffs.map((d, i) => (
            <div key={i} style={{ borderTop: `1px solid ${T.border}`, padding: "5px 0", ...mono, fontSize: 10, color: T.textMid }}>
              <div style={{ color: T.text }}>{d.title}{d.date ? ` · ${d.date}` : ""}</div>
              {d.candidateError && <div style={{ color: T.red }}>{models[t.model]?.label}: {d.candidateError}</div>}
              {d.baseError && <div style={{ color: T.red }}>{models[t.base]?.label}: {d.baseError}</div>}
              {d.fields.map(f => <div key={f.field} style={{ paddingLeft: 8 }}>{f.field}: saved <b>{short(f.saved)}</b> · {models[t.base]?.label} {short(f.base)} · {models[t.model]?.label} {short(f.candidate)}</div>)}
            </div>
          ))}
        </details>
      )}
    </div>
  );
}

function Task({ task, data, onSave }) {
  const { models, scorecard, tests } = data;
  const [open, setOpen] = useState(false);
  const [testModel, setTestModel] = useState(Object.keys(models).find(k => k !== task.model) || task.model);
  const [test, setTest] = useState(null);
  const poll = useRef(null);
  useEffect(() => () => clearTimeout(poll.current), []);
  const lastTest = test || tests.find(t => t.task === task.id);
  const shadowCard = scorecard.find(s => s.task === task.id && s.model === task.shadow) || scorecard.find(s => s.task === task.id);
  const label = k => `${models[k].label} · $${models[k].in}/$${models[k].out}${NEEDS_FILES.has(task.id) && !(models[k].images && models[k].docs) ? " · no images/PDFs" : ""}`;
  const runTest = async () => {
    try {
      const t = await startLlmTest({ task: task.id, model: testModel, n: 20 });
      setTest(t);
      const tick = async () => {
        const cur = await getLlmTest(t.id).catch(() => null);
        if (cur) setTest(cur);
        if (!cur || cur.status === "running") poll.current = setTimeout(tick, 4000);
      };
      poll.current = setTimeout(tick, 4000);
    } catch (e) { setTest({ status: "error", error: e.message }); }
  };
  return (
    <div style={{ borderTop: `1px solid ${T.border}`, padding: "10px 0" }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "baseline" }}>
        <div style={{ fontFamily: "'Syne',sans-serif", fontWeight: 700, fontSize: 12, color: T.text }}>{task.label}</div>
        <button onClick={() => setOpen(o => !o)} style={{ ...small, background: "none", border: "none", cursor: "pointer" }}>{open ? "▾ less" : "▸ details"}</button>
      </div>
      <div style={{ ...small, marginBottom: 6 }}>{task.about}</div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <select value={task.model} onChange={e => onSave({ task: task.id, model: e.target.value })} style={sel} aria-label={`${task.label} model`}>
          {Object.keys(models).map(k => <option key={k} value={k}>{label(k)}</option>)}
        </select>
        <select value={task.shadow || ""} onChange={e => onSave({ task: task.id, shadow: e.target.value || null })} style={sel} aria-label={`${task.label} shadow model`}>
          <option value="">No shadow</option>
          {Object.keys(models).filter(k => k !== task.model).map(k => <option key={k} value={k}>Shadow: {models[k].label}</option>)}
        </select>
      </div>
      {shadowCard && (
        <div style={{ ...mono, fontSize: 10, color: T.textMid, marginTop: 6 }}>
          {models[shadowCard.model]?.label} vs {models[shadowCard.against]?.label} · {shadowCard.runs} runs (30 d)
          {shadowCard.agreement != null && ` · ${pct(shadowCard.agreement)} of fields the same`}
          {shadowCard.ms && ` · ${secs(shadowCard.ms[1])} vs ${secs(shadowCard.ms[0])}`}
          {shadowCard.cost && ` · ${usd(shadowCard.cost[1])} vs ${usd(shadowCard.cost[0])} each`}
          {shadowCard.errors > 0 && <span style={{ color: T.red }}> · {shadowCard.errors} failed</span>}
        </div>
      )}
      {task.replay && (
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginTop: 8 }}>
          <select value={testModel} onChange={e => setTestModel(e.target.value)} style={sel} aria-label="Model to test">
            {Object.keys(models).filter(k => k !== task.model).map(k => <option key={k} value={k}>{models[k].label}</option>)}
          </select>
          <button onClick={runTest} disabled={test?.status === "running"} style={btn}>{test?.status === "running" ? "Testing…" : "Replay test"}</button>
        </div>
      )}
      {lastTest && <TestResult t={lastTest} models={models} />}
      {open && <div style={{ marginTop: 8 }}><Runs task={task.id} models={models} /></div>}
    </div>
  );
}

export function AiModelsCard() {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  useEffect(() => { getLlmModels().then(setData).catch(e => setError(e.message || "Could not load AI models.")); }, []);
  const save = async body => {
    setError("");
    try {
      let r = await saveLlmTask(body);
      if (r.needsConfirm) {
        if (!window.confirm(`No proof yet: ${r.reason}.\n\nSwitch anyway? (Undo is one tap below.)`)) return;
        r = await saveLlmTask({ ...body, confirm: true });
      }
      setData(r);
    } catch (e) { setError(e.message || "Could not save."); }
  };
  const models = data?.models || {};
  return (
    <div style={{ background: T.bgCardAlt, border: `1px solid ${T.border}`, borderRadius: 12, padding: 14, marginBottom: 16 }}>
      <div style={{ fontFamily: "'Syne',sans-serif", fontWeight: 700, fontSize: 13, color: T.text, marginBottom: 4 }}>🧠 AI models</div>
      <div style={{ ...small, marginBottom: 6 }}>Bedrock Converse, so any model listed works for any task. Prices are $ per million tokens in/out. A shadow answers the same requests alongside, for comparison only.</div>
      {error && <div style={{ ...mono, fontSize: 11, color: T.red, marginBottom: 6 }}>{error}</div>}
      {!data && !error && <div style={small}>Loading…</div>}
      {data && data.tasks.map(t => <Task key={t.id} task={t} data={data} onSave={save} />)}
      {data && <EvaluationPanel models={models} />}
      {data?.history?.length > 0 && (
        <details style={{ marginTop: 6 }}><summary style={{ ...small, cursor: "pointer" }}>Changes</summary>
          {data.history.slice(0, 12).map((h, i) => {
            const task = data.tasks.find(t => t.id === h.task);
            const name = k => k ? models[k]?.label || k : "none";
            const current = h.kind === "model" ? task?.model === h.to : (task?.shadow || null) === h.to;
            return (
              <div key={i} style={{ display: "flex", gap: 8, alignItems: "center", borderTop: `1px solid ${T.border}`, padding: "5px 0", ...mono, fontSize: 10, color: T.textMid }}>
                <span style={{ flex: 1 }}>{new Date(h.at).toLocaleDateString("en-US", { month: "short", day: "numeric" })} · {task?.label} {h.kind === "shadow" ? "shadow" : ""}: {name(h.from)} → {name(h.to)}</span>
                {i === 0 && current && <button onClick={() => save(h.kind === "model" ? { task: h.task, model: h.from, confirm: true } : { task: h.task, shadow: h.from })} style={btn}>Undo</button>}
              </div>
            );
          })}
        </details>
      )}
    </div>
  );
}
