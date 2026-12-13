// Model-independent evaluation (Phase 2 Release B, step 2g). Pure: no AWS
// calls. evalset.js stores cases, datasets and runs in the intel table and
// runs models; this file decides what a case is, how a dataset version is
// frozen, how an answer is scored, and what a set of scores may claim.
//
// Cases come in three classes that are never mixed:
//   ground_truth  you validated it in the app, field by field (an explicit
//                 owner decision, journaled). Only the fields you marked
//                 correct or corrected are scored: approving an Inbox item
//                 doesn't say every field the model filled was right.
//   historical    built from approved Inbox items and the events as saved.
//                 Nobody checked them; the saved events began as the current
//                 model's answers, so they favour it.
//   synthetic     hand-written regression fixtures (eval_fixtures.js).
// A dataset holds one class only, so a historical or synthetic case can't
// reach the ground-truth score.
//
// A case freezes its input (the stored extraction and event id), its context
// (where it came from), its attachments (version id and SHA-256 of each copy)
// and its expected fields, and is content-hashed. A dataset version lists case
// ids with their hashes and is immutable once published; any change is a new
// version. A scorer version never changes behaviour; new criteria get a new
// version string, and every result carries the one it was scored with.
//
// Two kinds of run, never mixed:
//   infer    calls the model (possibly N times per case); answers vary, so
//            repeats are compared as distributions.
//   rescore  re-scores the saved answers of an earlier infer run; must
//            reproduce its scoreHash exactly with the same scorer.
//
// Small numbers: a summary carries a confidence interval and says
// "insufficient" below a minimum number of cases (default 30) instead of
// letting a percentage stand alone.
const crypto = require("crypto");

const CLASSES = ["ground_truth", "historical", "synthetic"];
// route: the current Inbox planner replayed on frozen cases (deterministic).
const MODES = ["infer", "rescore", "route"];
const DEFAULTS = { minCases: 30, maxRepeats: 5, maxCalls: 200 };
// The verdicts a ground-truth field can carry. Only the first two are scored.
const SCORED_VERDICTS = new Set(["correct", "corrected"]);
const VERDICTS = new Set(["correct", "corrected", "incorrect", "unsure"]);

// ── Hashing ────────────────────────────────────────────────────────────────
// Canonical JSON: keys sorted at every level, so a hash doesn't depend on the
// order DynamoDB hands a map back in.
const canonical = v => v === undefined ? "null" : JSON.stringify(sortKeys(v));
function sortKeys(v) {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === "object") return Object.fromEntries(Object.keys(v).sort().filter(k => v[k] !== undefined).map(k => [k, sortKeys(v[k])]));
  return v;
}
const sha256 = s => crypto.createHash("sha256").update(typeof s === "string" ? s : canonical(s)).digest("hex");

// ── Scorers ────────────────────────────────────────────────────────────────
const lower = v => String(v).toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "");
const empty = v => v == null || (typeof v === "string" && !v.trim()) || (Array.isArray(v) && !v.length);
const pad = n => String(n).padStart(2, "0");

function toDate(v) {
  const s = String(v).trim();
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const t = new Date(s);
  return Number.isFinite(t.getTime()) ? `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}` : lower(s);
}
function toTime(v) {
  const s = lower(v).trim();
  const tpart = /t(\d{2}):(\d{2})/.exec(s);
  if (tpart) return `${tpart[1]}:${tpart[2]}`;
  const m = /(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)?/.exec(s);
  if (!m) return s;
  let h = Number(m[1]);
  const ap = m[3]?.[0];
  if (ap === "p" && h < 12) h += 12;
  if (ap === "a" && h === 12) h = 0;
  return `${pad(h)}:${m[2] || "00"}`;
}
const SYMBOLS = { "$": "USD", usd: "USD", "€": "EUR", eur: "EUR", "£": "GBP", gbp: "GBP", "¥": "JPY", jpy: "JPY", cad: "CAD", aud: "AUD" };
function toAmount(v) {
  if (typeof v === "number") return { n: v, cur: null };
  const s = String(v);
  const n = Number((/-?\d[\d,]*(?:\.\d+)?/.exec(s)?.[0] || "").replace(/,/g, ""));
  const sym = /[$€£¥]|\b(usd|eur|gbp|jpy|cad|aud)\b/i.exec(s)?.[0];
  return { n: Number.isFinite(n) && /\d/.test(s) ? n : null, cur: sym ? SYMBOLS[sym.toLowerCase()] : null };
}
const NAME_NOISE = new Set(["inc", "llc", "ltd", "co", "corp", "corporation", "company", "the", "plc", "gmbh", "sa"]);
const toName = v => lower(v).replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter(w => w && !NAME_NOISE.has(w)).join("");
const toExact = v => lower(typeof v === "object" ? JSON.stringify(v) : v).replace(/[^a-z0-9]/g, "");

const COMPARATORS = {
  exact: (a, b) => toExact(a) === toExact(b),
  date: (a, b) => toDate(a) === toDate(b),
  time: (a, b) => toTime(a) === toTime(b),
  amount: (a, b) => {
    const x = toAmount(a), y = toAmount(b);
    if (x.n == null || y.n == null) return toExact(a) === toExact(b);
    if (x.cur && y.cur && x.cur !== y.cur) return false;
    return Math.abs(x.n - y.n) <= 0.01 + 1e-9;
  },
  name: (a, b) => toName(a) === toName(b),
};

// Version 1 of the Inbox → event scorer. Frozen: a golden-hash test fails if
// its behaviour changes. New criteria are a new entry, never an edit.
const MAP_V1_FIELDS = {
  type: "exact", date: "date", returnDate: "date", checkOutDate: "date", coverageEnd: "date",
  departureTime: "time", arrivalTime: "time", boardingTime: "time", portDepartureTime: "time", pickupTime: "time", dropOffTime: "time",
  callTime: "time", checkInTime: "time",
  cost: "amount",
  confirmation: "exact", bookingRef: "exact", cabinNumber: "exact", flightNumber: "exact", rentalNumber: "exact", trainNumber: "exact", docType: "exact",
  ship: "name", airline: "name", agency: "name", operator: "name", provider: "name", withWhom: "name", hostName: "name",
  venueName: "name", venueAddress: "name", fromCity: "name", toCity: "name", returnCity: "name",
};
// Version 1 of the routing scorer: where a financial item is filed -- the
// account, the line on it, and the signed amount that counts there.
const ROUTE_V1_FIELDS = { accountId: "exact", line: "name", totalAmount: "amount" };
const SCORERS = Object.freeze({
  "map-v1": Object.freeze({ version: "map-v1", task: "map", fields: Object.freeze(MAP_V1_FIELDS),
    about: "Inbox → event, field by field: exact ids, dates and times normalized, amounts within one cent (same currency), names without punctuation or company suffixes" }),
  "route-v1": Object.freeze({ version: "route-v1", task: "route", fields: Object.freeze(ROUTE_V1_FIELDS),
    about: "Inbox → filing: the account (exact), the line on it (name) and the signed amount (within one cent)" }),
});
const CURRENT_SCORER = { map: "map-v1", route: "route-v1" };
const TASKS = Object.keys(CURRENT_SCORER);

// One field: true/false, or null when the case doesn't score it. An expected
// empty value marked correct means "should be empty".
function compareField(scorer, field, expected, got) {
  const kind = scorer.fields[field];
  if (!kind) return null;
  if (empty(expected)) return empty(got);
  if (empty(got)) return false;
  return COMPARATORS[kind](expected, got);
}

// The fields a case scores, with their expected values.
function scoredFields(c) {
  const out = {};
  for (const [f, e] of Object.entries(c.expected?.fields || {})) {
    if (c.class === "ground_truth" ? SCORED_VERDICTS.has(e.verdict) : e.verdict !== "unsure") out[f] = e.value ?? null;
  }
  return out;
}

// One answer against one case. output: the parsed object (or null when the
// answer wasn't JSON; then every scored field misses).
function scoreCase(scorerVersion, c, output, { error } = {}) {
  const scorer = SCORERS[scorerVersion];
  if (!scorer) throw new Error(`evaluation: unknown scorer ${scorerVersion}`);
  const fields = [];
  for (const [f, expected] of Object.entries(scoredFields(c)).sort(([a], [b]) => a.localeCompare(b))) {
    const ok = output ? compareField(scorer, f, expected, output[f]) : false;
    if (ok != null) fields.push({ f, ok });
  }
  return { caseId: c.caseId, scorer: scorerVersion, heldOut: !!c.heldOut, scored: fields.length, hit: fields.filter(x => x.ok).length, fields,
    failed: error ? "error" : output ? null : "not_json" };
}

// The model's text → the object it should be (bedrockMapToEvent's rule).
function parseAnswer(text) {
  const clean = String(text || "").replace(/```json|```/g, "").trim();
  const a = clean.indexOf("{"), b = clean.lastIndexOf("}");
  if (a < 0 || b < a) return null;
  try { const v = JSON.parse(clean.slice(a, b + 1)); return v && typeof v === "object" && !Array.isArray(v) ? v : null; } catch { return null; }
}

// ── Cases ──────────────────────────────────────────────────────────────────
const FIELD_NAMES = Object.keys(MAP_V1_FIELDS);

// The owner's field verdicts → expected fields. Unknown fields and verdicts
// are refused; a corrected field needs its value.
function expectedFromValidation(saved, verdicts) {
  const fields = {};
  for (const [f, v] of Object.entries(verdicts || {})) {
    if (!FIELD_NAMES.includes(f)) throw new Error(`unknown field ${f}`);
    const verdict = typeof v === "string" ? v : v?.verdict;
    if (!VERDICTS.has(verdict)) throw new Error(`unknown verdict for ${f}`);
    if (verdict === "corrected" && empty(v.value) && v.value !== null) throw new Error(`${f}: a corrected field needs its value`);
    fields[f] = { verdict, value: verdict === "corrected" ? (v.value ?? null) : verdict === "correct" ? (saved?.[f] ?? null) : null };
  }
  return { fields };
}

// Expected fields for an unverified case: every scorable field the saved
// event (or fixture) has.
function expectedFromSaved(saved, verdict) {
  const fields = {};
  for (const f of FIELD_NAMES) if (!empty(saved?.[f])) fields[f] = { verdict, value: saved[f] };
  return { fields };
}

// A complete, hashed case. id: deterministic, so making the same case twice
// is refused rather than duplicated.
function buildCase({ caseId, cls, task = "map", input, context, attachments = [], expected, heldOut = false, validation = null, origin = null, createdAt }) {
  if (!CLASSES.includes(cls)) throw new Error(`unknown class ${cls}`);
  if (cls === "ground_truth" && validation?.by !== "owner") throw new Error("ground truth needs the owner's validation");
  if (cls !== "ground_truth" && validation) throw new Error("only ground truth carries a validation");
  const c = { caseId, class: cls, task, input, context: context || {}, attachments: attachments.map(a => ({ ...a })), expected, heldOut: !!heldOut,
    validation, origin, createdAt };
  c.inputHash = sha256(c.input);
  c.expectedHash = sha256(c.expected);
  c.contentHash = caseHash(c);
  return c;
}
const caseHash = c => sha256({ class: c.class, task: c.task, input: c.input, context: c.context, heldOut: !!c.heldOut,
  attachments: (c.attachments || []).map(a => ({ key: a.key, versionId: a.versionId || null, sha256: a.sha256 })), expected: c.expected });
const verifyCase = c => caseHash(c) === c.contentHash;

// Held-out cases are scored, never shown or used as examples while a prompt
// or rule is being developed.
const usableForDevelopment = c => !c.heldOut;
// The guard any future prompt-example or context builder must call before an
// evaluation case goes into a prompt (none does yet): a held-out case there
// would make every later score on it meaningless.
function developmentOnly(cases) {
  const held = (cases || []).filter(c => !usableForDevelopment(c));
  if (held.length) throw new Error(`Held-out evaluation cases can't be used as examples: ${held.map(c => c.caseId).join(", ")}`);
  return cases;
}

// ── Datasets ───────────────────────────────────────────────────────────────
const datasetIdOf = (task, cls) => `${task}-${cls}`;
function parseDatasetId(id) {
  const cls = CLASSES.find(k => id.endsWith(`-${k}`));
  return cls ? { task: id.slice(0, -cls.length - 1), cls } : null;
}

// The next version of a dataset: one class, sorted by case id, each with its
// content hash. Throws on a mixed class or a case that fails its hash.
function datasetVersion({ datasetId, version, cases, scorer, createdAt, note = "", previousHash = null }) {
  const p = parseDatasetId(datasetId);
  if (!p) throw new Error(`unknown dataset ${datasetId}`);
  if (!SCORERS[scorer] || SCORERS[scorer].task !== p.task) throw new Error(`scorer ${scorer} doesn't score ${p.task}`);
  for (const c of cases) {
    if (c.class !== p.cls) throw new Error(`${c.caseId} is ${c.class}; ${datasetId} takes ${p.cls} only`);
    if (c.task !== p.task) throw new Error(`${c.caseId} is a ${c.task} case`);
    if (!verifyCase(c)) throw new Error(`${c.caseId} doesn't match its content hash`);
  }
  const list = cases.map(c => ({ caseId: c.caseId, hash: c.contentHash, heldOut: !!c.heldOut })).sort((a, b) => a.caseId.localeCompare(b.caseId));
  if (new Set(list.map(x => x.caseId)).size !== list.length) throw new Error("a case appears twice");
  return { datasetId, task: p.task, class: p.cls, version, cases: list, count: list.length, heldOut: list.filter(x => x.heldOut).length,
    scorer, createdAt, note: String(note).slice(0, 200), previousHash, hash: sha256({ datasetId, version, cases: list, scorer }) };
}
const verifyDataset = d => d.hash === sha256({ datasetId: d.datasetId, version: d.version, cases: d.cases, scorer: d.scorer });

// ── Statistics ─────────────────────────────────────────────────────────────
// Wilson score interval, 95%.
function wilson(hit, n, z = 1.96) {
  if (!n) return null;
  const p = hit / n, d = 1 + z * z / n, c = p + z * z / (2 * n), m = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n));
  return [round((c - m) / d), round((c + m) / d)];
}
const round = (x, k = 4) => Math.round(x * 10 ** k) / 10 ** k;

// What a set of case results may claim.
function stats(results, { minCases = DEFAULTS.minCases } = {}) {
  const scored = results.filter(r => r.scored > 0 || r.failed);
  const fields = scored.reduce((n, r) => n + r.scored, 0);
  const hit = scored.reduce((n, r) => n + r.hit, 0);
  const byField = {};
  for (const r of scored) for (const x of r.fields) { const b = byField[x.f] ||= { n: 0, hit: 0 }; b.n++; if (x.ok) b.hit++; }
  const out = { cases: scored.length, fields, hit, accuracy: fields ? round(hit / fields) : null, ci95: wilson(hit, fields),
    failures: scored.filter(r => r.failed).length, byField };
  if (!scored.length) return { ...out, verdict: "no_cases", why: "No scored cases." };
  if (scored.length < minCases) return { ...out, verdict: "insufficient", why: `${scored.length} case${scored.length === 1 ? "" : "s"}; at least ${minCases} are needed before a score means much.` };
  return { ...out, verdict: "ok", why: null };
}

// A run's summary, held-out cases reported apart as well as within the whole.
function summarize(results, opts = {}) {
  return { all: stats(results, opts), heldOut: stats(results.filter(r => r.heldOut), opts), development: stats(results.filter(r => !r.heldOut), opts),
    scoreHash: scoreHash(results) };
}
// Bit-for-bit identity of a set of results: what rescoring must reproduce.
const scoreHash = results => sha256([...results].sort((a, b) => a.caseId.localeCompare(b.caseId) || (a.rep || 0) - (b.rep || 0))
  .map(r => ({ caseId: r.caseId, rep: r.rep || 0, scorer: r.scorer, scored: r.scored, hit: r.hit, fields: r.fields, failed: r.failed || null })));

// Fresh inference repeated N times: per-repeat accuracy as a distribution,
// and how often a case got the very same answer every time.
function distribution(results, outputs, opts = {}) {
  const reps = [...new Set(results.map(r => r.rep || 0))].sort((a, b) => a - b);
  const per = reps.map(rep => ({ rep, ...stats(results.filter(r => (r.rep || 0) === rep), opts) }));
  const acc = per.map(p => p.accuracy).filter(x => x != null);
  const mean = acc.length ? acc.reduce((a, b) => a + b, 0) / acc.length : null;
  const sd = acc.length > 1 ? Math.sqrt(acc.reduce((s, x) => s + (x - mean) ** 2, 0) / (acc.length - 1)) : null;
  const byCase = new Map();
  for (const o of outputs || []) { const s = byCase.get(o.caseId) || new Set(); s.add(o.outputHash || o.error || ""); byCase.set(o.caseId, s); }
  const stable = [...byCase.values()].filter(s => s.size === 1).length;
  return { repeats: reps.length, perRepeat: per.map(p => ({ rep: p.rep, accuracy: p.accuracy, cases: p.cases, failures: p.failures })),
    mean: mean == null ? null : round(mean), min: acc.length ? Math.min(...acc) : null, max: acc.length ? Math.max(...acc) : null, sd: sd == null ? null : round(sd),
    identicalAnswers: byCase.size ? { cases: byCase.size, identical: stable, share: round(stable / byCase.size) } : null };
}

// Two runs on the same dataset version and scorer, paired by case: an exact
// two-sided sign test on the cases where they differ.
function compare(a, b, { minCases = DEFAULTS.minCases } = {}) {
  const caseScore = rs => {
    const m = new Map();
    for (const r of rs) { const s = m.get(r.caseId) || { hit: 0, n: 0 }; s.hit += r.hit; s.n += r.scored; m.set(r.caseId, s); }
    return new Map([...m].filter(([, s]) => s.n > 0).map(([k, s]) => [k, s.hit / s.n]));
  };
  const A = caseScore(a), B = caseScore(b);
  let better = 0, worse = 0, same = 0;
  for (const [k, x] of A) { if (!B.has(k)) continue; const y = B.get(k); if (y > x + 1e-12) better++; else if (y < x - 1e-12) worse++; else same++; }
  const paired = better + worse + same, n = better + worse;
  const p = n ? signTest(Math.min(better, worse), n) : 1;
  let verdict = "no_clear_difference";
  if (paired < minCases) verdict = "insufficient";
  else if (p < 0.05) verdict = better > worse ? "b_better" : "a_better";
  return { paired, better, worse, same, p: round(p), verdict,
    why: verdict === "insufficient" ? `${paired} paired case${paired === 1 ? "" : "s"}; at least ${minCases} are needed.` : null };
}
function signTest(k, n) {
  let s = 0;
  for (let i = 0; i <= k; i++) s += binom(n, i);
  return Math.min(1, 2 * s / 2 ** n);
}
function binom(n, k) { let r = 1; for (let i = 1; i <= k; i++) r = r * (n - k + i) / i; return r; }

module.exports = { CLASSES, MODES, DEFAULTS, SCORERS, CURRENT_SCORER, TASKS, ROUTE_V1_FIELDS, SCORED_VERDICTS, VERDICTS, FIELD_NAMES, canonical, sha256, compareField,
  scoredFields, scoreCase, parseAnswer, expectedFromValidation, expectedFromSaved, buildCase, caseHash, verifyCase, usableForDevelopment, developmentOnly,
  datasetIdOf, parseDatasetId, datasetVersion, verifyDataset, wilson, stats, summarize, scoreHash, distribution, compare, toDate, toTime, toAmount, toName };
