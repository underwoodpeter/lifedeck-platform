// ─── SETTINGS > AI MODELS ────────────────────────────────────────────────────
// Which model each task runs on (llm.js), proving a model before it takes a
// task over, and switching back.
//   GET  /settings/llm             tasks, models, the shadow scorecard, tests
//   PUT  /settings/llm             {task, model?, shadow?, confirm?}
//   GET  /settings/llm/runs?task=  the latest shadow comparisons, both answers
//   POST /settings/llm/test        {task: "map", model, n} -- a replay test
//   GET  /settings/llm/test/{id}
//   GET  /ingest/llm-config        the Mac agent's models (API key)
//   POST /ingest/llm-run           the agent's shadow comparison (API key)
// A switch wants evidence: a replay test of that model on that task in the
// last 30 days that scored within 5 points of the current model, or 5 shadow
// runs. Without it the PUT answers 409 needsConfirm and the app asks first.
// Replay tests run in the pending Lambda (5-minute limit; this one has 29 s
// behind API Gateway): POST starts the job, the app polls.
const { DynamoDBClient } = require("@aws-sdk/client-dynamodb");
const { DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand, UpdateCommand, ScanCommand } = require("@aws-sdk/lib-dynamodb");
const { LambdaClient, InvokeCommand } = require("@aws-sdk/client-lambda");
const { randomUUID } = require("crypto");
const llm = require("./llm");

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const lambda = new LambdaClient({ region: "us-east-1" });
const TABLE = process.env.TABLE_NAME;
const PENDING_TABLE = process.env.PENDING_TABLE_NAME;
const OWNER = process.env.OWNER_SUB || process.env.OWNER_USER_SUB;
const key = sk => ({ PK: `USER#${OWNER}`, SK: sk });
const DAY = 864e5;

const publicModels = () => Object.fromEntries(Object.entries(llm.MODELS).map(([k, m]) =>
  [k, { label: m.label, vendor: m.vendor, id: m.id, in: m.in, out: m.out, images: m.images, docs: m.docs }]));

async function queryPrefix(prefix, limit = 400) {
  const r = await ddb.send(new QueryCommand({ TableName: TABLE, KeyConditionExpression: "PK = :p AND begins_with(SK, :s)",
    ExpressionAttributeValues: { ":p": `USER#${OWNER}`, ":s": prefix }, ScanIndexForward: false, Limit: limit }));
  return r.Items || [];
}

// Shadow scorecard per task and shadow model, last 30 days.
function scorecard(runs) {
  const since = new Date(Date.now() - 30 * DAY).toISOString(), out = {};
  for (const r of runs) {
    if (r.at < since) continue;
    const k = `${r.task}|${r.shadow.model}`;
    const s = out[k] ||= { task: r.task, model: r.shadow.model, against: r.primary.model, runs: 0, errors: 0, agree: 0, fields: 0, same: 0, texts: 0, ms: [0, 0], cost: [0, 0], last: r.at };
    s.runs++;
    if (r.shadow.error) { s.errors++; continue; }
    if (r.compare?.json) { s.agree += r.compare.agree; s.fields += r.compare.total; }
    else { s.texts++; if (r.compare?.same) s.same++; }
    s.ms[0] += r.primary.ms || 0; s.ms[1] += r.shadow.ms || 0;
    s.cost[0] += r.primary.cost || 0; s.cost[1] += r.shadow.cost || 0;
  }
  return Object.values(out).map(s => {
    const ok = s.runs - s.errors;
    return { task: s.task, model: s.model, against: s.against, runs: s.runs, errors: s.errors, last: s.last,
      agreement: s.fields ? +(s.agree / s.fields).toFixed(3) : null, freeText: s.texts,
      ms: ok ? s.ms.map(x => Math.round(x / ok)) : null, cost: ok ? s.cost.map(x => +(x / ok).toFixed(5)) : null };
  });
}

// Has this model earned this task? (see top)
async function evidence(task, model) {
  const since = new Date(Date.now() - 30 * DAY).toISOString();
  const tests = (await queryPrefix("LLMTEST#", 60)).filter(t => t.task === task && t.model === model && t.status === "done" && t.startedAt >= since);
  const passed = tests.find(t => t.result && t.result.candidate.score >= t.result.base.score - 0.05);
  if (passed) return { ok: true, why: `replay test ${passed.startedAt.slice(0, 10)}: ${Math.round(passed.result.candidate.score * 100)}% vs ${Math.round(passed.result.base.score * 100)}%` };
  const runs = (await queryPrefix(`LLMRUN#${task}#`, 200)).filter(r => r.at >= since && r.shadow.model === model && !r.shadow.error);
  if (runs.length >= 5) return { ok: true, why: `${runs.length} shadow runs in the last 30 days` };
  return { ok: false, why: tests.length ? `its replay test scored more than 5 points under the current model` : `no replay test or shadow runs of it on this task in the last 30 days` };
}

async function summary() {
  const config = await llm.getConfig(true);
  const runs = await queryPrefix("LLMRUN#");
  const tests = (await queryPrefix("LLMTEST#", 20)).map(({ PK, SK, ...t }) => t);
  const tasks = await Promise.all(Object.entries(llm.TASKS).map(async ([id, t]) => ({
    id, label: t.label, about: t.about, replay: !!t.replay, default: t.model,
    model: await llm.modelKeyFor(id), shadow: llm.MODELS[config.shadow[id]] ? config.shadow[id] : null })));
  return { models: publicModels(), tasks, scorecard: scorecard(runs), tests, history: (config.history || []).slice(-30).reverse() };
}

async function save(body) {
  const { task, confirm } = body;
  if (!llm.TASKS[task]) return { status: 400, body: { error: "unknown task" } };
  const cur = await llm.getConfig(true);
  const next = { models: { ...cur.models }, shadow: { ...cur.shadow }, history: [...(cur.history || [])] };
  const at = new Date().toISOString();
  if ("model" in body) {
    if (!llm.MODELS[body.model]) return { status: 400, body: { error: "unknown model" } };
    const from = await llm.modelKeyFor(task);
    const ev = body.model !== from ? await evidence(task, body.model) : null;
    if (ev && !ev.ok && !confirm) return { status: 409, body: { needsConfirm: true, reason: ev.why } };
    next.models[task] = body.model;
    if (next.shadow[task] === body.model) delete next.shadow[task];
    // The evidence behind the switch, kept with it: shadow runs expire after
    // 90 days (retention.js), the decision and its scorecard don't.
    const card = ev ? scorecard(await queryPrefix(`LLMRUN#${task}#`)).filter(c => c.model === body.model) : [];
    next.history.push({ at, task, kind: "model", from, to: body.model, ...(ev ? { evidence: { ok: ev.ok, why: ev.why, confirmed: !ev.ok, scorecard: card } } : {}) });
  }
  if ("shadow" in body) {
    if (body.shadow && !llm.MODELS[body.shadow]) return { status: 400, body: { error: "unknown model" } };
    next.history.push({ at, task, kind: "shadow", from: next.shadow[task] || null, to: body.shadow || null });
    if (body.shadow) next.shadow[task] = body.shadow; else delete next.shadow[task];
  }
  next.history = next.history.slice(-100);
  await ddb.send(new PutCommand({ TableName: TABLE, Item: { ...key("LLMCONFIG"), ...next, updatedAt: at } }));
  llm.setCachedConfig({ ...next, updatedAt: at });
  return { status: 200, body: await summary() };
}

async function runs(task) {
  const items = await queryPrefix(task && llm.TASKS[task] ? `LLMRUN#${task}#` : "LLMRUN#", 30);
  return items.map(({ PK, SK, ...r }) => r);
}

async function startTest(body) {
  const task = body.task || "map";
  if (!llm.TASKS[task]?.replay) return { status: 400, body: { error: "only the Inbox task can be replayed so far" } };
  if (!llm.MODELS[body.model]) return { status: 400, body: { error: "unknown model" } };
  const id = randomUUID(), n = Math.min(Math.max(parseInt(body.n) || 20, 5), 40);
  const base = await llm.modelKeyFor(task);
  const job = { id, task, model: body.model, base, n, status: "running", startedAt: new Date().toISOString(), done: 0 };
  await ddb.send(new PutCommand({ TableName: TABLE, Item: { ...key(`LLMTEST#${job.startedAt}#${id}`), ...job } }));
  await lambda.send(new InvokeCommand({ FunctionName: process.env.PENDING_FUNCTION_NAME, InvocationType: "Event",
    Payload: Buffer.from(JSON.stringify({ llmTest: { ...job, sk: `LLMTEST#${job.startedAt}#${id}` } })) }));
  return { status: 202, body: job };
}

async function getTest(id) {
  const t = (await queryPrefix("LLMTEST#", 60)).find(x => x.id === id);
  if (!t) return { status: 404, body: { error: "Not found" } };
  const { PK, SK, ...rest } = t;
  return { status: 200, body: rest };
}

// ── Replay test (runs in the pending Lambda) ──────────────────────────────────
// Approved Inbox items the mapper turned into an event that's still on the
// timeline: re-map each with the current model and the candidate, and
// score both against the event as it stands now (with any edits made since).
// The saved events began as the current model's answer, so it starts ahead
// where nothing was edited -- the differences list is the real read.
const FIELDS = ["type", "date", "returnDate", "confirmation", "bookingRef", "ship", "cabinNumber", "fromCity", "toCity", "returnCity",
  "venueName", "venueAddress", "departureTime", "arrivalTime", "boardingTime", "portDepartureTime", "airline", "flightNumber", "cost",
  "pickupTime", "dropOffTime", "agency", "rentalNumber", "callTime", "withWhom", "hostName", "checkInTime", "checkOutDate",
  "operator", "trainNumber", "provider", "coverageEnd", "docType"];
const SKIP_TYPES = new Set(["utility_account", "loyalty_account"]);
const SKIP_RAW = new Set(["utility_bill", "loyalty_statement"]);
function fieldMatch(truth, got) {
  const a = llm.norm(truth), b = llm.norm(got);
  if (a == null) return null;
  if (b == null) return false;
  return a === b || (a.length >= 4 && b.length >= 4 && (a.includes(b) || b.includes(a)));
}
function scoreCase(truth, out) {
  let hit = 0, total = 0;
  const miss = [];
  for (const f of FIELDS) {
    const m = fieldMatch(truth[f], out?.[f]);
    if (m == null) continue;
    total++;
    if (m) hit++; else miss.push(f);
  }
  return { hit, total, miss };
}

async function replayCases(n) {
  const items = [];
  let ExclusiveStartKey;
  do {
    const r = await ddb.send(new ScanCommand({ TableName: PENDING_TABLE, ExclusiveStartKey,
      FilterExpression: "#s = :a AND attribute_exists(promoted_id)", ExpressionAttributeNames: { "#s": "status" }, ExpressionAttributeValues: { ":a": "approved" } }));
    items.push(...(r.Items || []));
    ExclusiveStartKey = r.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  items.sort((a, b) => String(b.updated_at || b.created_at || "").localeCompare(String(a.updated_at || a.created_at || "")));
  const cases = [];
  for (const it of items) {
    if (cases.length >= n) break;
    let raw; try { raw = JSON.parse(it.raw_json || "{}"); } catch { continue; }
    if (raw.lifedeck_event || SKIP_RAW.has(raw.event_type)) continue;
    const { Item } = await ddb.send(new GetCommand({ TableName: TABLE, Key: key(`EVENT#${it.promoted_id}`) }));
    const truth = Item?.data;
    if (!truth || truth._source !== "agent_ingest" || SKIP_TYPES.has(truth.type)) continue;
    cases.push({ pendingId: it.id, eventId: it.promoted_id, raw, truth, title: it.title || raw.title || raw.vendor || truth.venueName || "" });
  }
  return cases;
}

async function runTest(job) {
  const { bedrockMapToEvent } = require("./pending");
  const update = (fields) => {
    const names = {}, values = {}, sets = [];
    Object.entries(fields).forEach(([k, v], i) => { names[`#k${i}`] = k; values[`:v${i}`] = v; sets.push(`#k${i} = :v${i}`); });
    return ddb.send(new UpdateCommand({ TableName: TABLE, Key: key(job.sk), UpdateExpression: `SET ${sets.join(", ")}`, ExpressionAttributeNames: names, ExpressionAttributeValues: values }));
  };
  try {
    const cases = await replayCases(job.n);
    await update({ total: cases.length });
    const side = () => ({ hit: 0, total: 0, ms: 0, cost: 0, failures: 0 });
    const res = { base: side(), candidate: side() }, diffs = [];
    let done = 0;
    const one = async (c, model) => {
      const t0 = Date.now(), meta = {};
      try {
        const out = await bedrockMapToEvent(c.raw, c.eventId, { model, meta });
        return { out, ms: meta.ms ?? Date.now() - t0, cost: meta.cost || 0 };
      } catch (e) { return { error: e.message || String(e), ms: Date.now() - t0, cost: 0 }; }
    };
    const queue = [...cases];
    const worker = async () => {
      for (let c; (c = queue.shift());) {
        const [b, k] = await Promise.all([one(c, job.base), one(c, job.model)]);
        const row = { title: String(c.title).slice(0, 80), date: c.truth.date || null, fields: [] };
        for (const [name, r] of [["base", b], ["candidate", k]]) {
          const s = res[name];
          s.ms += r.ms; s.cost += r.cost;
          if (r.error) { s.failures++; row[`${name}Error`] = r.error.slice(0, 200); continue; }
          const sc = scoreCase(c.truth, r.out);
          s.hit += sc.hit; s.total += sc.total;
        }
        for (const f of FIELDS) {
          const t = c.truth[f], mb = fieldMatch(t, b.out?.[f]), mk = fieldMatch(t, k.out?.[f]);
          if (mb == null || mb === mk) continue;
          row.fields.push({ field: f, saved: t, base: b.out?.[f] ?? null, candidate: k.out?.[f] ?? null });
        }
        if (row.fields.length || row.baseError || row.candidateError) diffs.push(row);
        if (++done % 3 === 0) await update({ done });
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    const fin = s => ({ score: s.total ? +(s.hit / s.total).toFixed(3) : 0, fields: s.total, matched: s.hit, failures: s.failures, avgMs: cases.length ? Math.round(s.ms / cases.length) : 0, cost: +s.cost.toFixed(4) });
    await update({ status: "done", done, finishedAt: new Date().toISOString(),
      result: { cases: cases.length, base: fin(res.base), candidate: fin(res.candidate), diffs: diffs.slice(0, 40) } });
  } catch (e) {
    console.error("llm test", e);
    await update({ status: "error", error: e.message || String(e) });
  }
}

// ── Mac agent (API key) ───────────────────────────────────────────────────────
async function agentConfig() {
  const c = await llm.getConfig(true);
  const pick = k => k && llm.MODELS[k] ? { key: k, id: llm.MODELS[k].id, label: llm.MODELS[k].label, images: llm.MODELS[k].images, docs: llm.MODELS[k].docs,
    reasoning: llm.MODELS[k].reasoning || 0, extra: llm.MODELS[k].extra || null, in: llm.MODELS[k].in, out: llm.MODELS[k].out } : null;
  const out = {};
  for (const t of Object.keys(llm.TASKS)) {
    const m = await llm.modelKeyFor(t);
    // fallback: for an email with PDFs or photos when the chosen model reads text only.
    out[t] = { model: pick(m), shadow: c.shadow[t] !== m ? pick(c.shadow[t]) : null, fallback: pick(llm.TASKS[t].model) };
  }
  return out;
}
async function agentRun(body) {
  const { task, primary, shadow, ref } = body || {};
  if (!llm.TASKS[task] || !primary?.model || !shadow?.model) return { status: 400, body: { error: "task, primary and shadow required" } };
  const priced = r => {
    const m = llm.MODELS[r.model];
    return { model: r.model, text: r.text == null ? null : String(r.text), error: r.error || null, ms: +r.ms || 0, usage: r.usage || null,
      cost: m ? llm.costOf(m, r.usage) : null, stopReason: r.stopReason || null };
  };
  const p = priced(primary), s = priced(shadow);
  if (!s.error) delete s.error;
  await llm.recordRun(task, p, s, ref ? String(ref).slice(0, 200) : null);
  return { status: 200, body: { ok: true } };
}

module.exports = { summary, save, runs, startTest, getTest, runTest, agentConfig, agentRun, scorecard, scoreCase, fieldMatch, evidence };
