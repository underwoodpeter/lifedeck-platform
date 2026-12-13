import { useState, useEffect } from "react";
import { getRules, getRule, changeRule, mineRules, getRuleFamilies, previewRuleFamilies, authorRuleFamily } from "../api";
import { T } from "../lib/theme";

// ─── SUGGESTIONS (Inbox) ──────────────────────────────────────────────────────
// Rules LifeDeck proposes from your own decisions, the rules you've accepted
// or written, and the one-time review of what automation did before the
// Evidence Firewall (cdk/lambda/rules.js, rulestore.js). A suggestion needs
// at least three independent decisions of yours that agree, with nothing
// since that contradicts them; automatic and legacy decisions never count.
// Every button here is your decision, journaled with the rule's new version.
// Suggestion-only: nothing here makes the Inbox act by itself (Release D/E).
const greenBorder = "rgba(30,126,78,0.25)";   // as in PendingApprovals.jsx; not in the shared theme
const mono = { fontFamily: "'DM Mono',monospace" };
const small = { ...mono, fontSize: 10, color: T.textLight };
const btn = { ...mono, fontSize: 11, border: `1px solid ${T.border}`, borderRadius: 7, padding: "4px 10px", background: T.bgCardAlt, color: T.textMid, cursor: "pointer" };
const tiny = { ...btn, fontSize: 10, padding: "2px 8px" };
const good = { ...btn, background: T.greenBg, border: `1px solid ${greenBorder}`, color: T.green, fontWeight: 700 };
const bad = { ...btn, background: T.redBg, border: `1px solid ${T.redBorder}`, color: T.red };
const input = { ...mono, fontSize: 11, border: `1px solid ${T.border}`, borderRadius: 7, padding: "4px 6px", background: "#fff", color: T.text, width: 90 };
const sel = { ...input, width: "auto", maxWidth: 220 };
const head = { ...small, textTransform: "uppercase", letterSpacing: ".08em", margin: "12px 0 6px" };
const day = iso => iso ? new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "";
const usd = n => n == null ? null : `$${Number(n).toFixed(2)}`;
// "API 409: {"error":"…"}" → the server's own words.
const why = e => { const m = /API \d+: (.*)/s.exec(e?.message || ""); try { return JSON.parse(m[1]).error || e.message; } catch { return e?.message || String(e); } };
const STATUS = { candidate: "Suggested to you", suggested: "Your rule", active: "Runs by itself", suspended: "Paused", deferred: "Not now",
  rejected: "Declined", withdrawn: "Withdrawn", retired: "Retired" };

// "utility bill emails from billing@example.com with an amount"
function pattern(historyKey) {
  const [sender, type, amount] = String(historyKey || "").split("|");
  const kind = !type || type === "unknown" ? "emails" : `${type.replace(/_/g, " ")} emails`;
  return `${kind} from ${String(sender).replace(/^fwd\//, "you (forwarded) about ")}${amount ? " with an amount" : ""}`;
}
function scopeText(s) {
  const lim = [s.amountMin != null && `from ${usd(s.amountMin)}`, s.amountMax != null && `up to ${usd(s.amountMax)}`].filter(Boolean).join(" ");
  return `${pattern(s.historyKey)}${lim ? `, ${lim}` : ""}`;
}
const actionText = (a, actions) => `${actions?.[a.kind]?.label || a.kind}${a.target ? ` → ${a.target.label || a.target.id}` : ""}`;

function Badge({ children, tone = "mid" }) {
  const c = { mid: [T.bgCardAlt, T.textMid, T.border], green: [T.greenBg, T.green, greenBorder], yellow: [T.yellowBg, T.yellow, "rgba(212,160,23,.4)"], red: [T.redBg, T.red, T.redBorder] }[tone];
  return <span style={{ ...mono, fontSize: 9, background: c[0], color: c[1], border: `1px solid ${c[2]}`, borderRadius: 20, padding: "1px 7px", whiteSpace: "nowrap" }}>{children}</span>;
}

// The explanation, each date standing for its journal decision.
function Explanation({ x }) {
  if (!x) return null;
  return (
    <div style={{ ...mono, fontSize: 11, color: T.text, lineHeight: 1.5, marginTop: 4 }}>
      {x.text}
      {x.refs?.length > 0 && <div style={{ display: "flex", gap: 4, flexWrap: "wrap", marginTop: 3 }}>
        {x.refs.map(r => <span key={r.decisionId} title={`Journal decision ${r.decisionId}`} style={{ ...small, border: `1px dashed ${T.border}`, borderRadius: 5, padding: "0 5px", cursor: "help" }}>{r.day} · {r.decisionId.slice(0, 10)}…</span>)}
      </div>}
    </div>
  );
}

// Change a rule's limits or where it files: a new version, and a new decision.
function Modify({ rule, targets, onSave, onCancel }) {
  const [min, setMin] = useState(rule.scope.amountMin ?? "");
  const [max, setMax] = useState(rule.scope.amountMax ?? "");
  const [target, setTarget] = useState(rule.action.target?.id || "");
  const kind = rule.action.kind;
  const options = kind === "bill" ? targets.utility : kind === "loyalty" ? targets.loyalty : null;
  const save = () => {
    const t = options?.find(o => o.id === target);
    onSave({ scope: { amountMin: min === "" ? null : Number(min), amountMax: max === "" ? null : Number(max) },
      ...(options ? { action: { kind, target: t ? { type: kind === "bill" ? "utility" : "loyalty", id: t.id, label: t.label } : null } } : {}) });
  };
  return (
    <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap", marginTop: 6, padding: 8, background: T.bgCardAlt, borderRadius: 7 }}>
      <span style={small}>Amount</span>
      <input style={input} inputMode="decimal" placeholder="from" value={min} onChange={e => setMin(e.target.value)} />
      <input style={input} inputMode="decimal" placeholder="up to" value={max} onChange={e => setMax(e.target.value)} />
      {options && <select style={sel} value={target} onChange={e => setTarget(e.target.value)}>
        <option value="">Where it's filed today</option>
        {options.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}
      </select>}
      <button style={good} onClick={save}>Save as my rule</button>
      <button style={tiny} onClick={onCancel}>Cancel</button>
    </div>
  );
}

// Every version, the decision behind each, and history, confidence and
// authorization kept apart.
function History({ ruleId }) {
  const [d, setD] = useState(null);
  const [err, setErr] = useState(null);
  useEffect(() => { getRule(ruleId).then(setD, e => setErr(why(e))); }, [ruleId]);
  if (err) return <div style={{ ...small, color: T.red }}>{err}</div>;
  if (!d) return <div style={small}>Loading…</div>;
  const c = d.confidence || {};
  return (
    <div style={{ marginTop: 6, padding: 8, background: T.bgCardAlt, borderRadius: 7 }}>
      <div style={small}>Evidence confidence now (decays): {c.approved ?? 0} approvals, {c.rejected ?? 0} rejections, weighted · Authorization: {d.authorization.state === "none" ? "none (suggestion only)" : `${d.authorization.state} until ${day(d.authorization.expiresAt)}`}</div>
      {[...d.versions].reverse().map(v => (
        <div key={v.version} style={{ ...mono, fontSize: 10, color: T.textMid, borderTop: `1px solid ${T.border}`, padding: "4px 0" }}>
          <b style={{ color: T.text }}>v{v.version}</b> · {STATUS[v.status]} · {v.change.type}{v.change.from ? ` from ${v.change.from}` : ""} by {v.change.actor === "owner" ? "you" : v.change.actor} · recorded {day(v.recordedAt)}
          {v.validFrom && ` · applies ${day(v.validFrom)}${v.validTo ? `–${day(v.validTo)}` : " on"}`}
          {v.change.decisionId && <span title={`Journal decision ${v.change.decisionId}`}> · {v.change.decisionId.slice(0, 10)}…</span>}
          {v.change.note && <div>“{v.change.note}”</div>}
        </div>
      ))}
    </div>
  );
}

function Rule({ r, actions, targets, onChange, busy }) {
  const [mode, setMode] = useState(null);   // "modify" | "history"
  const act = (change, extra) => onChange(r, change, extra).then(ok => ok && setMode(null));
  const ev = r.evidenceNow;
  return (
    <div style={{ borderTop: `1px solid ${T.border}`, padding: "8px 0", opacity: ["retired", "withdrawn", "rejected"].includes(r.status) ? 0.7 : 1 }}>
      <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
        <span style={{ ...mono, fontSize: 12, color: T.text, fontWeight: 700 }}>{actionText(r.action, actions)}</span>
        <Badge tone={r.status === "suggested" ? "green" : r.status === "candidate" ? "yellow" : "mid"}>{STATUS[r.status]}</Badge>
        <Badge>{r.origin === "owner" ? "Written by you" : "Learned from your decisions"}</Badge>
        {r.riskClass === "consequential" && <Badge tone="red">changes the timeline: never automatic</Badge>}
        <span style={{ ...small, marginLeft: "auto" }}>v{r.version}</span>
      </div>
      <div style={small}>{scopeText(r.scope)}</div>
      <Explanation x={r.explanation} />
      {ev && r.status !== "candidate" && <div style={small}>Your decisions now: {ev.supported ? `${ev.independent} independent agree` : ev.standing ? `${ev.agreeing} of ${ev.standing} agree; not enough to learn from` : "none yet"}{ev.lastContradiction ? ` · last contradicted ${day(ev.lastContradiction)}` : ""}</div>}
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 6 }}>
        {["candidate", "deferred", "rejected", "withdrawn"].includes(r.status) && <button style={good} disabled={busy} onClick={() => act("accept")}>Accept</button>}
        {["candidate", "deferred", "rejected", "withdrawn", "suggested"].includes(r.status) && <button style={btn} disabled={busy} onClick={() => setMode(mode === "modify" ? null : "modify")}>Change…</button>}
        {r.status === "candidate" && <button style={btn} disabled={busy} onClick={() => act("defer")}>Not now</button>}
        {["candidate", "deferred", "withdrawn"].includes(r.status) && <button style={bad} disabled={busy} onClick={() => act("reject")}>Reject</button>}
        {r.status === "suggested" && <button style={bad} disabled={busy} onClick={() => window.confirm("Retire this rule? It keeps its history.") && act("retire")}>Retire</button>}
        <button style={tiny} onClick={() => setMode(mode === "history" ? null : "history")}>{mode === "history" ? "Hide history" : `History (${r.versions})`}</button>
      </div>
      {mode === "modify" && <Modify rule={r} targets={targets} onCancel={() => setMode(null)} onSave={body => act("modify", body)} />}
      {mode === "history" && <History ruleId={r.ruleId} />}
    </div>
  );
}

// The consolidated review (Release C.1): one card per proposed rule
// (cdk/lambda/families.js) in place of the 90 per-sender patterns. Each card
// shows the earlier patterns it covers, with counts, destinations and
// examples (context only, never evidence), the exclusions it can never drop,
// its conflicts and risks, and asks for your decision: authorize (still a
// suggestion until Release D), suggestion only, or reject. Routing rules
// need a verified card or account and an amount ceiling first.
const LAYER = { processing: "Processing", routing: "Routing", attention: "Attention", preference: "Learned preference", execution: "Execution" };
const FLOOR = { safety: "safety", security: "security", action_required: "action required", financial_alert: "financial alerts", uncertain: "anything uncertain" };
const RULE_STATE = r => !r ? null : r.status === "suggested" ? (r.promotable === false ? "Suggestion only" : "Authorized — suggestion-only until Release D") : STATUS[r.status];

function FamilyPattern({ p }) {
  const [open, setOpen] = useState(false);
  return (
    <div style={{ borderTop: `1px solid ${T.border}`, padding: "4px 0" }}>
      <div style={{ ...small, color: T.textMid, overflowWrap: "anywhere" }}>
        <b style={{ color: T.text }}>{p.merchant || p.sender || p.vendor || p.domain}</b>{p.merchant ? ` · ${p.sender}` : ""} · {p.autoKind} · {p.count}{p.of > p.count ? ` of ${p.of}` : ""}× · last {day(p.last)}
        {p.destinations?.length > 0 && ` · → ${p.destinations.map(d => `${d.label || d.id}${p.destinations.length > 1 ? ` (${d.count})` : ""}`).join(", ")}`}
        {p.alsoIn?.length > 0 && <span style={{ color: T.yellow }}> · also in {p.alsoIn.join(", ")}</span>}
        {p.examples?.length > 0 && <button style={{ ...tiny, marginLeft: 6 }} onClick={() => setOpen(o => !o)}>{open ? "Hide" : `Examples (${p.examples.length})`}</button>}
      </div>
      {open && p.examples.map(x => <div key={x.decisionId} title={`Journal decision ${x.decisionId}`} style={{ ...small, paddingLeft: 10 }}>
        {day(x.at)} · {x.title || x.vendor || "(no title)"}{x.amount != null ? ` · ${usd(x.amount)}` : ""}{x.did ? ` — automation: ${x.did}` : ""}</div>)}
    </div>
  );
}

function FamilyCard({ f, data, onDone }) {
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const r = f.rule;
  const inst = (() => { const c = {}; for (const p of f.patterns) if (p.institution) c[p.institution] = (c[p.institution] || 0) + p.count; return Object.entries(c).sort((a, b) => b[1] - a[1])[0]?.[0] || ""; })();
  const [form, setForm] = useState({ notify: r?.attention?.notify || f.notify?.[0] || "", institution: r?.conditions?.institution || inst, last4: r?.identities?.source?.last4 || "",
    cardAccount: r?.identities?.source?.accountId || r?.identities?.source?.id || "", product: r?.identities?.source?.product || "", sourceAccount: r?.identities?.source?.type === "account" ? r.identities.source.id : "", destination: r?.identities?.destination?.id || "",
    amountMax: r?.limits?.amountMax ?? "", exceptions: (r?.exceptions || []).map(e => e.note).join("\n"), note: "" });
  const set = (k, v) => setForm(x => ({ ...x, [k]: v }));
  const needs = new Set(f.needs);
  const cardSource = needs.has("source") && f.id !== "R2";
  const send = async mode => {
    const verb = { authorize: "authorize this rule (it stays a suggestion until Release D)", suggestion: "keep this rule as a suggestion only", reject: r?.status === "suggested" ? "retire this rule" : "reject this rule" }[mode];
    if (!window.confirm(`Record that you ${verb}? This is your decision, journaled with a new version.`)) return;
    const identities = {};
    if (needs.has("source")) identities.source = cardSource ? (form.last4 ? { type: "card", last4: form.last4, institution: form.institution, accountId: form.cardAccount || undefined, product: form.product || undefined } : undefined)
      : (form.sourceAccount ? { type: "account", id: form.sourceAccount } : undefined);
    if (needs.has("destination") && form.destination) identities.destination = { type: "account", id: form.destination };
    const body = { mode, expectedVersion: r?.version, note: form.note || undefined, conditions: { institution: form.institution || null },
      ...(f.layer === "attention" ? { attention: { notify: form.notify } } : {}),
      ...(form.amountMax !== "" ? { limits: { amountMax: Number(form.amountMax) } } : {}),
      ...(Object.values(identities).some(Boolean) ? { identities: Object.fromEntries(Object.entries(identities).filter(([, v]) => v)) } : {}),
      exceptions: form.exceptions.split("\n").map(x => x.trim()).filter(Boolean).map(note => ({ note, handling: "manual" })) };
    setBusy(true); setMsg(null);
    try { await authorRuleFamily(f.id, body); setMsg("Recorded."); onDone(); } catch (e) { setMsg(why(e)); }
    setBusy(false);
  };
  const shown = all ? f.patterns : f.patterns.slice(0, 8);
  const dismissed = f.automaticDismissals + f.ownDismissals;
  return (
    <div style={{ borderTop: `1px solid ${T.border}`, padding: "8px 0" }}>
      <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
        <button onClick={() => setOpen(o => !o)} style={{ ...mono, fontSize: 12, fontWeight: 700, color: T.text, background: "none", border: "none", padding: 0, cursor: "pointer", textAlign: "left" }}>
          {open ? "▾" : "▸"} {f.id} · {f.title}</button>
        <Badge>{LAYER[f.layer]}</Badge>
        {f.consequential && <Badge tone="red">changes the timeline: suggestion only</Badge>}
        {r ? <Badge tone={r.status === "suggested" ? "green" : "mid"}>{RULE_STATE(r)}</Badge> : <Badge tone="yellow">waiting for you</Badge>}
        <span style={{ ...small, marginLeft: "auto" }}>{f.patterns.length} patterns · {f.decisions} decisions</span>
      </div>
      {open && <div style={{ paddingLeft: 14 }}>
        <div style={{ ...mono, fontSize: 11, color: T.textMid, lineHeight: 1.5, marginTop: 4 }}>{f.about}</div>
        {!f.floor && <div style={{ ...small, marginTop: 4 }}>Never applies to: {data.mandatory.map(x => FLOOR[x]).join(", ")} — fixed, can't be removed.</div>}
        {f.floor && <div style={{ ...small, marginTop: 4 }}>Holds {FLOOR[f.floor]} messages: always kept, never dismissed; only how you're told can change.</div>}
        {dismissed > 0 && <div style={{ ...small, color: T.red }}>{f.automaticDismissals} of {dismissed} earlier dismissals in these patterns were automatic, not yours.</div>}
        {f.risks.map((x, i) => <div key={i} style={{ ...small, color: T.textMid }}>⚠ {x}</div>)}
        {f.conflicts.length > 0 && <div style={{ ...small, color: T.yellow, marginTop: 4 }}>Conflicts: {f.conflicts.length} pattern{f.conflicts.length === 1 ? "" : "s"} also fall under another rule or produced another action — these go to you, never to a rule.</div>}
        <div style={head}>Earlier patterns covered (context only, never evidence)</div>
        {shown.map(p => <FamilyPattern key={`${p.historyKey}|${p.autoKind}`} p={p} />)}
        {f.patterns.length > shown.length && <button style={tiny} onClick={() => setAll(true)}>Show all {f.patterns.length}</button>}
        <div style={head}>Your decision</div>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
          {f.layer === "attention" && <><span style={small}>Tell me</span>
            <select style={sel} value={form.notify} onChange={e => set("notify", e.target.value)}>{f.notify.map(n => <option key={n} value={n}>{n === "now" ? "right away" : n === "digest" ? "in a digest" : "not at all (kept quietly)"}</option>)}</select>
            {f.floor && ["safety", "security"].includes(f.floor) && <span style={small}>Safety and security always reach you right away.</span>}
            <span style={small}>The record is always kept.</span></>}
          {!f.floor && f.layer !== "attention" && <><span style={small}>Sender's institution</span><input style={{ ...input, width: 150 }} value={form.institution} onChange={e => set("institution", e.target.value)} /></>}
          {cardSource && <><span style={small}>Card</span>
            <select style={sel} value={form.last4} onChange={e => set("last4", e.target.value)}><option value="">choose…</option>
              {data.cards.map(c => <option key={c.last4} value={c.last4}>··{c.last4} ({c.rows} ledger rows)</option>)}</select>
            <select style={sel} value={form.cardAccount} onChange={e => { set("cardAccount", e.target.value); set("product", ""); }}><option value="">card account…</option>
              {data.accounts.filter(a => a.cardPayments).map(a => <option key={a.id} value={a.id}>{a.label}</option>)}</select>
            <select style={sel} value={form.product} onChange={e => set("product", e.target.value)}><option value="">product…</option>
              {(data.accounts.find(a => a.id === form.cardAccount)?.lines || []).map(l => <option key={l} value={l}>{l}</option>)}</select>
            <span style={small}>A card is identified by issuer, account, product and last four together.</span></>}
          {needs.has("source") && !cardSource && <><span style={small}>Paid from</span>
            <select style={sel} value={form.sourceAccount} onChange={e => set("sourceAccount", e.target.value)}><option value="">choose…</option>
              {data.accounts.map(a => <option key={a.id} value={a.id}>{a.label}</option>)}</select></>}
          {needs.has("destination") && <><span style={small}>Filed to</span>
            <select style={sel} value={form.destination} onChange={e => set("destination", e.target.value)}><option value="">choose…</option>
              {data.accounts.filter(a => f.id === "R4" ? a.type !== "utility_account" : a.type === "utility_account").map(a => <option key={a.id} value={a.id}>{a.label}</option>)}</select></>}
          {f.financial && <><span style={small}>Ceiling $</span><input style={input} inputMode="decimal" value={form.amountMax} onChange={e => set("amountMax", e.target.value)} /></>}
        </div>
        {!f.floor && <textarea placeholder="Exceptions, one per line (each goes to you, never to the rule)" value={form.exceptions} onChange={e => set("exceptions", e.target.value)}
          style={{ ...input, width: "100%", maxWidth: 520, height: 44, marginTop: 6, boxSizing: "border-box" }} />}
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center", marginTop: 6 }}>
          {!f.consequential && <button style={good} disabled={busy} onClick={() => send("authorize")}>Authorize as a suggestion</button>}
          <button style={btn} disabled={busy} onClick={() => send("suggestion")}>Suggestion only</button>
          <button style={bad} disabled={busy || r?.status === "rejected" || r?.status === "retired"} onClick={() => send("reject")}>{r?.status === "suggested" ? "Retire" : "Reject"}</button>
          {msg && <span style={{ ...small, color: msg === "Recorded." ? T.green : T.red }}>{msg}</span>}
        </div>
        <div style={small}>Authorizing records your preference. It grants no authority to act: nothing here runs by itself until a rule is separately promoted in Release D.</div>
        {r && <div style={small}>v{r.version} · {r.explanation?.text}</div>}
      </div>}
    </div>
  );
}

function Consolidated({ onCount }) {
  const [data, setData] = useState(null);
  const [err, setErr] = useState(null);
  const [preview, setPreview] = useState(null);
  const load = () => getRuleFamilies().then(d => { setData(d); onCount?.(d.families.filter(f => !f.rule).length); }, e => setErr(why(e)));
  useEffect(() => { load(); }, []);   // eslint-disable-line react-hooks/exhaustive-deps
  if (err) return <div style={{ ...small, color: T.red }}>{err}</div>;
  if (!data) return <div style={small}>Loading…</div>;
  const waiting = data.families.filter(f => !f.rule).length;
  return (
    <div>
      <div style={{ ...mono, fontSize: 11, color: T.textMid, lineHeight: 1.5 }}>
        The {data.totals.patterns} patterns automation acted on ({data.totals.decisions} automatic decisions) are consolidated into {data.families.length} proposed rules. Each needs your explicit decision; none is made for you, and none of the old automatic decisions counts as evidence. {waiting ? `${waiting} waiting.` : "All decided."} Everything stays suggestion-only until Release D.
      </div>
      {data.families.map(f => <FamilyCard key={f.id} f={f} data={data} onDone={load} />)}
      <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap", marginTop: 8 }}>
        <button style={tiny} onClick={() => previewRuleFamilies().then(setPreview, e => setErr(why(e)))}>What your rules would do with today's Inbox</button>
        {preview && <span style={small}>{preview.rules} rules · {Object.entries(preview.byFamily).map(([k, v]) => `${k}: ${v.suggest + v["suggest-only"]} suggested, ${v.manual + v.conflict} to you`).join(" · ")}</span>}
      </div>
    </div>
  );
}

export function SuggestionsPanel({ utilityAccounts = [], loyaltyAccounts = [], membershipCards = [] }) {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState(null);
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState("suggestions");
  const [familiesWaiting, setFamiliesWaiting] = useState(null);
  const load = () => getRules().then(d => { setData(d); setErr(null); }, e => setErr(why(e)));
  useEffect(() => { load(); }, []);
  const targets = {
    utility: utilityAccounts.map(a => ({ id: a.id, label: a.provider || "Account" })),
    loyalty: [...loyaltyAccounts.map(a => ({ id: a.id, label: a.provider || "Loyalty account" })), ...membershipCards.map(c => ({ id: c.id, label: c.venueName || "Membership card" }))],
  };
  const onChange = async (r, change, extra = {}) => {
    setBusy(true);
    try { await changeRule(r.ruleId, change, { expectedVersion: r.version, ...extra }); await load(); return true; }
    catch (e) { window.alert(why(e)); await load(); return false; }
    finally { setBusy(false); }
  };
  const check = async () => { setBusy(true); try { await mineRules(); await load(); } catch (e) { setErr(why(e)); } setBusy(false); };
  if (err && !data) return null;   // the Inbox works without it
  if (!data) return null;
  const waiting = familiesWaiting ?? 0;
  const count = data.suggestions.length;
  const tabs = [["suggestions", `Suggestions${count ? ` (${count})` : ""}`], ["review", `Proposed rules${waiting ? ` (${waiting} waiting)` : ""}`], ["rules", `Your rules (${data.rules.filter(r => !r.scope?.family).length})`]];
  return (
    <div style={{ background: T.bgCard, border: `1px solid ${T.border}`, borderLeft: `3px solid ${T.yellow}`, borderRadius: 10, padding: "10px 14px", marginBottom: 12 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <button onClick={() => setOpen(o => !o)} style={{ display: "flex", alignItems: "center", gap: 6, background: "none", border: "none", padding: 0, cursor: "pointer", fontFamily: "'Syne',sans-serif", fontWeight: 700, fontSize: 13, color: T.text }}>
          💡 Suggestions
          <span style={{ fontSize: 10, color: T.textLight, transform: open ? "rotate(180deg)" : "none", display: "inline-block", transition: "transform .15s" }}>▾</span>
        </button>
        {count > 0 && <Badge tone="yellow">{count} new</Badge>}
        {waiting > 0 && <Badge>{waiting} proposed rules waiting</Badge>}
      </div>
      {open && <div style={{ marginTop: 8 }}>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 6 }}>
          {tabs.map(([k, label]) => <button key={k} onClick={() => setTab(k)} style={{ ...tiny, background: tab === k ? T.accentBg : T.bgCardAlt, color: tab === k ? T.accent : T.textMid }}>{label}</button>)}
        </div>
        {tab === "suggestions" && <>
          {!count && <div style={{ ...mono, fontSize: 11, color: T.textMid, lineHeight: 1.5 }}>No suggestions yet. LifeDeck suggests a rule once at least {data.config.minAgreeing} of your own decisions about the same kind of email agree, each a separate email at least {data.config.independenceGapMinutes} minutes apart, with nothing since that contradicts them. Automatic and legacy decisions never count.</div>}
          {data.suggestions.map(r => <Rule key={r.ruleId} r={r} actions={data.actions} targets={targets} onChange={onChange} busy={busy} />)}
          {data.deferred.length > 0 && <>
            <div style={head}>Not now ({data.deferred.length}): back when new evidence arrives</div>
            {data.deferred.map(r => <Rule key={r.ruleId} r={r} actions={data.actions} targets={targets} onChange={onChange} busy={busy} />)}
          </>}
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginTop: 8 }}>
            <button style={tiny} disabled={busy} onClick={check}>Check for new suggestions</button>
            {data.mined && <span style={small}>Last checked {day(data.mined.finishedAt)}: {data.mined.patterns} patterns, {data.mined.supported} with enough evidence</span>}
          </div>
        </>}
        {tab === "review" && <Consolidated onCount={setFamiliesWaiting} />}
        {tab === "rules" && <>
          {!data.rules.length && <div style={small}>No rules yet: accept a suggestion, or keep a pattern in the review.</div>}
          {/* Family rules have their own cards under Proposed rules. */}
          {data.rules.filter(r => !r.scope?.family).map(r => <Rule key={r.ruleId} r={r} actions={data.actions} targets={targets} onChange={onChange} busy={busy} />)}
        </>}
        <div style={{ ...small, marginTop: 10 }}>Suggestion-only: accepting records your preference, versioned and journaled. Nothing here makes the Inbox act by itself yet.</div>
      </div>}
    </div>
  );
}
