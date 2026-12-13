// ─── LLM: ONE PLACE FOR EVERY MODEL CALL ─────────────────────────────────────
// Every Bedrock call in the app goes through ask(task, ...), on Bedrock's
// model-neutral Converse API, so the model behind a task is a setting, not
// code: Claude, Amazon Ergo or Nova take the same request.
//
// - MODELS: what can be picked (Bedrock id, price per million tokens, whether
//   it reads images/PDFs, any model-specific request fields).
// - TASKS: the jobs the app gives a model, each with a default model.
// - The owner's choice per task -- and an optional shadow model run on the
//   same request alongside it -- is the LLMCONFIG record (Settings > AI
//   models), read here with a one-minute cache. The shadow's answer is never
//   used; both answers are kept as an LLMRUN row and compared (compareJson),
//   so a model can be judged on real traffic before it takes over.
// - Replay tests (pending.js runLlmTest) re-run approved Inbox items through
//   a candidate and score it against what was saved.
// - Every call returns a run manifest (model id, inference parameters, a hash
//   of exactly what was sent), kept with shadow rows and evaluation runs
//   (evalset.js) so a result can say what produced it.
const crypto = require("crypto");
const { BedrockRuntimeClient, ConverseCommand } = require("@aws-sdk/client-bedrock-runtime");
const { DynamoDBClient } = require("@aws-sdk/client-dynamodb");
const { DynamoDBDocumentClient, GetCommand, PutCommand } = require("@aws-sdk/lib-dynamodb");
const { expiryFor } = require("./retention");

const bedrock = new BedrockRuntimeClient({ region: "us-east-1" });
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const TABLE = process.env.TABLE_NAME;
const OWNER = process.env.OWNER_SUB || process.env.OWNER_USER_SUB;

// in/out: USD per million tokens (Bedrock on-demand list price). A model is
// one line here; it shows up in Settings at once.
const MODELS = {
  sonnet: { id: "us.anthropic.claude-sonnet-4-6", label: "Claude Sonnet 4.6", vendor: "Anthropic", in: 3, out: 15, images: true, docs: true },
  haiku: { id: "us.anthropic.claude-haiku-4-5-20251001-v1:0", label: "Claude Haiku 4.5", vendor: "Anthropic", in: 1, out: 5, images: true, docs: true },
  // A reasoning model: a hard budget, since "low" effort alone sometimes
  // spent every output token thinking (see analyze.js). No temperature with
  // reasoning on. Text only: Bedrock rejects images and PDFs for it (checked 2026-12-04).
  ergo: { id: "us.amazon.ergo-1.0", label: "Amazon Ergo", vendor: "Amazon", in: 1, out: 3, images: false, docs: false,
    reasoning: 2048, extra: { reasoningConfig: { type: "enabled", budgetTokens: 2048 } } },
  nova: { id: "us.amazon.nova-pro-v1:0", label: "Amazon Nova Pro", vendor: "Amazon", in: 0.8, out: 3.2, images: true, docs: true },
};

// The jobs. "replay": Settings can replay approved Inbox items against it.
const TASKS = {
  map: { label: "Inbox → event", about: "Turns an approved Inbox item into a timeline event; flight terminal guesses", model: "sonnet", replay: true },
  extract: { label: "Email reader", about: "The Mac agent reading each email, PDF and photo into an Inbox item", model: "sonnet" },
  scan: { label: "Scan photos & bills", about: "Fill from photos; utility bill scans", model: "sonnet" },
  research: { label: "Travel help", about: "Port help, transfers, itineraries, show dates (with web search results)", model: "sonnet" },
  ask: { label: "Ask LifeDeck", about: "Answers questions across your records and suggests to-dos", model: "sonnet" },
  review: { label: "Review & watches", about: "AI review of your data; watch checks", model: "sonnet" },
  quick: { label: "Quick add & paste", about: "Ask → add event; Notes paste import (must answer inside 29 s)", model: "haiku" },
  prompt: { label: "Bedrock prompt", about: "The Bedrock button: your own text, sent as-is", model: "sonnet" },
  analyze: { label: "Analyze", about: "🔍 Analyze on AWS notices and the busy Mac", model: "ergo" },
};

let cache = null, cachedAt = 0;
async function getConfig(fresh = false) {
  if (!fresh && cache && Date.now() - cachedAt < 60e3) return cache;
  let item = null;
  if (TABLE && OWNER) {
    try { item = (await ddb.send(new GetCommand({ TableName: TABLE, Key: { PK: `USER#${OWNER}`, SK: "LLMCONFIG" } }))).Item; }
    catch (e) { console.error("llm config read failed, using defaults:", e.message); }
  }
  cache = { models: item?.models || {}, shadow: item?.shadow || {}, history: item?.history || [], updatedAt: item?.updatedAt || null };
  cachedAt = Date.now();
  return cache;
}
function setCachedConfig(c) { cache = c; cachedAt = Date.now(); }

// The model key a task runs on now: the saved choice, else the task's default.
async function modelKeyFor(task) {
  const c = await getConfig();
  const k = c.models[task];
  return MODELS[k] ? k : TASKS[task]?.model || "sonnet";
}
async function modelFor(task) { return MODELS[await modelKeyFor(task)]; }

// Anthropic-style content (a string, or [{type:"text"|"image"|"document"}])
// → Converse blocks. Call sites build Anthropic-style content, so they
// didn't have to change shape.
function toBlocks(content) {
  if (typeof content === "string") return [{ text: content }];
  let doc = 0;
  return content.map(c => {
    if (c.text != null && (c.type === "text" || !c.type)) return { text: c.text };
    if (c.type === "image") {
      const format = c.source.media_type.split("/")[1].replace("jpg", "jpeg");
      return { image: { format, source: { bytes: Buffer.from(c.source.data, "base64") } } };
    }
    if (c.type === "document") {
      // Converse document names allow letters, digits, single spaces,
      // hyphens, parentheses and brackets only.
      return { document: { format: "pdf", name: `Document ${++doc}`, source: { bytes: Buffer.from(c.source.data, "base64") } } };
    }
    throw new Error(`llm: unsupported content block ${c.type}`);
  });
}

// What was sent, as a hash: the system text and every block, image and PDF
// bytes included, so a run can name its prompt without keeping it.
function promptHash(system, blocks) {
  const h = crypto.createHash("sha256");
  h.update(`s:${system || ""}\n`);
  for (const b of blocks) {
    if (b.text != null) h.update(`t:${b.text}\n`);
    else if (b.image) { h.update(`i:${b.image.format}:`); h.update(b.image.source.bytes); h.update("\n"); }
    else if (b.document) { h.update(`d:${b.document.format}:`); h.update(b.document.source.bytes); h.update("\n"); }
  }
  return h.digest("hex");
}

const costOf = (m, u) => u ? +(((u.inputTokens || 0) * m.in + (u.outputTokens || 0) * m.out) / 1e6).toFixed(6) : null;

const masking = require("./masking");

// One Converse call on a given model. Returns { text, model, ms, usage, cost,
// stopReason, manifest }.
// The attachments of a request (images and PDFs, in order), as one hash: a
// consent is for exactly these bytes.
function attachmentHash(content) {
  const h = require("crypto").createHash("sha256");
  let n = 0;
  for (const b of toBlocks(content)) {
    if (b.image) { h.update(`i:${b.image.format}:`); h.update(b.image.source.bytes); n++; }
    else if (b.document) { h.update(`d:${b.document.format}:`); h.update(b.document.source.bytes); n++; }
  }
  return n ? h.digest("hex") : null;
}
async function converse(key, { content, system: rawSystem, maxTokens = 1000, temperature, attachmentConsent = null }) {
  const m = MODELS[key];
  if (!m) throw new Error(`llm: unknown model ${key}`);
  // AI context never carries a full hardware identifier or an authentication
  // secret (masking.js, FUTURE_ARCHITECTURE §18.14, §18.17): every text the
  // model sees is masked here, the one place every call passes through.
  // unmask (on the result) puts your own values back into an answer that
  // becomes your record; the model never saw them.
  const pool = [];
  const hide = t => { const m = masking.maskText(t); pool.push(...m.found); return m.text; };
  const blocks = toBlocks(content).map(b => b.text != null ? { ...b, text: hide(b.text) } : b);
  const system = rawSystem ? hide(rawSystem) : rawSystem;
  // Images and PDFs can't be masked yet (FUTURE_ARCHITECTURE §18.19): none
  // goes to a model without your explicit authorization for that request.
  // The consent is the one you gave for these exact attachments (consumed by
  // the route, single use); anything else is refused.
  if (blocks.some(b => b.image || b.document) && !(attachmentConsent?.consentId && attachmentConsent.hash === attachmentHash(content)))
    throw Object.assign(new Error("images and PDFs go to the model unredacted (not masked): your explicit authorization for these attachments is needed"), { status: 428, needsAuthorization: "attachments" });
  if (!m.images && blocks.some(b => b.image)) throw new Error(`${m.label} doesn't read images here`);
  if (!m.docs && blocks.some(b => b.document)) throw new Error(`${m.label} doesn't read PDFs here`);
  // A reasoning budget comes out of maxTokens, so it's added on top.
  const inferenceConfig = { maxTokens: maxTokens + (m.reasoning || 0), ...(temperature != null && !m.reasoning ? { temperature } : {}) };
  const t0 = Date.now();
  const r = await bedrock.send(new ConverseCommand({
    modelId: m.id,
    ...(system ? { system: [{ text: system }] } : {}),
    messages: [{ role: "user", content: blocks }],
    inferenceConfig,
    ...(m.extra ? { additionalModelRequestFields: m.extra } : {}),
  }));
  const text = (r.output?.message?.content || []).map(c => c.text).filter(Boolean).join("\n");
  const manifest = { modelId: m.id, params: { ...inferenceConfig, reasoning: m.reasoning || 0, extra: m.extra || null },
    promptHash: promptHash(system, blocks), requestId: r.$metadata?.requestId || null };
  return { text, model: key, ms: Date.now() - t0, usage: r.usage || null, cost: costOf(m, r.usage), stopReason: r.stopReason || null, manifest,
    unmask: t => masking.restoreTokens(t, pool) };
}

// Two answers that should be JSON: which top-level fields agree. Fields
// empty in both are skipped; ids and bookkeeping fields aren't compared.
const SKIP = new Set(["id", "_source", "_saved", "_needsReview"]);
const norm = v => v == null || v === "" || (Array.isArray(v) && !v.length) ? null
  : typeof v === "object" ? JSON.stringify(v).toLowerCase().replace(/[^a-z0-9]/g, "")
  : String(v).toLowerCase().replace(/[^a-z0-9.]/g, "").replace(/\.0+$/, "");
function parseJson(text) {
  if (text && typeof text === "object") return text;
  const s = String(text || ""), a = s.indexOf("{"), b = s.lastIndexOf("}");
  try { return a >= 0 ? JSON.parse(s.slice(a, b + 1)) : null; } catch { return null; }
}
function compareJson(aText, bText) {
  const a = parseJson(aText), b = parseJson(bText);
  if (!a || !b) return { json: false, same: norm(aText) === norm(bText) };
  const diffs = [];
  let total = 0;
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (SKIP.has(k)) continue;
    const x = norm(a[k]), y = norm(b[k]);
    if (x == null && y == null) continue;
    total++;
    if (x !== y) diffs.push({ field: k, a: a[k] ?? null, b: b[k] ?? null });
  }
  return { json: true, total, agree: total - diffs.length, diffs: diffs.slice(0, 25) };
}

const clip = (s, n = 6000) => (s && s.length > n ? s.slice(0, n) + "…" : s);

// Keep a shadow comparison: both answers, timing and cost (LLMRUN#<task>#<time>),
// for 90 days from now (retention.js; the main table's TTL attribute).
async function recordRun(task, primary, shadow, ref) {
  if (!TABLE || !OWNER) return;
  const at = new Date().toISOString();
  const side = r => r.error ? { model: r.model, error: String(r.error).slice(0, 500), ms: r.ms }
    : { model: r.model, text: clip(r.text), ms: r.ms, usage: r.usage, cost: r.cost, stopReason: r.stopReason, manifest: r.manifest || null };
  try {
    await ddb.send(new PutCommand({ TableName: TABLE, Item: {
      PK: `USER#${OWNER}`, SK: `LLMRUN#${task}#${at}#${Math.random().toString(36).slice(2, 7)}`,
      task, at, ref: ref || null, primary: side(primary), shadow: side(shadow),
      compare: shadow.error ? null : compareJson(primary.text, shadow.text), expiresAt: expiryFor(at),
    } }));
  } catch (e) { console.error("llm recordRun failed:", e.message); }
}

// THE call. ask("research", { content, maxTokens, temperature, system })
// → { text, model, ms, usage, cost }. opts.model forces a model (a replay, or
// Analyze's per-run pick) and skips the shadow, as does opts.noShadow; opts.ref tags the shadow row
// (e.g. the Inbox item).
async function ask(task, opts) {
  if (!TASKS[task]) throw new Error(`llm: unknown task ${task}`);
  if (opts.model) return converse(opts.model, opts);
  const key = await modelKeyFor(task);
  if (opts.noShadow) return converse(key, opts);
  const { shadow: shadows } = await getConfig();
  const shadowKey = MODELS[shadows[task]] && shadows[task] !== key ? shadows[task] : null;
  if (!shadowKey) return converse(key, opts);
  // Both at once; the shadow can't fail or slow the real answer by more
  // than a few seconds past it.
  const t0 = Date.now();
  const shadowP = converse(shadowKey, opts).catch(e => ({ model: shadowKey, error: e.message || String(e), ms: Date.now() - t0 }));
  const primary = await converse(key, opts);
  let timer;
  const late = new Promise(r => { timer = setTimeout(() => r({ model: shadowKey, error: "still running 8 s after the main answer", ms: Date.now() - t0 }), 8000); });
  const shadow = await Promise.race([shadowP, late]);
  clearTimeout(timer);
  await recordRun(task, primary, shadow, opts.ref);
  return primary;
}

module.exports = { MODELS, TASKS, ask, converse, attachmentHash, getConfig, setCachedConfig, modelKeyFor, modelFor, compareJson, parseJson, toBlocks, costOf, recordRun, norm, promptHash };
