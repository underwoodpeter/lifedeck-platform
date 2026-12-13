// Evaluation datasets, runs and the owner's validation (Phase 2 Release B,
// step 2g), in the intel table beside the journal. What a case is and how it
// is scored: evaluation.js. Records under USER#<owner>, none with expiresAt
// except, when you set a retention, saved model answers:
//
//   EVALCASE#<caseId>      one frozen case (input, context, attachments,
//                          expected fields, hashes). Immutable; erasable.
//                          gt_ ground truth, hi_ historical, sy_ synthetic.
//   EVALSET#<datasetId>#V#<nnnn>
//                          a published dataset version: case ids and their
//                          hashes, the scorer, its own hash. Written once,
//                          never changed.
//   EVALRUN#<runId>        a run: its manifest (dataset version and hash,
//                          scorer, model id, prompt version and template
//                          hash, inference parameters, context sent), status,
//                          summary and scoreHash.
//   EVALOUT#<runId>#<caseId>#<rep>
//                          one model answer from an infer run (text, hash,
//                          latency, tokens, cost, per-call manifest) and its
//                          score. What a rescore re-scores. Expires only if
//                          you set INTELCONFIG.evalOutputRetentionDays.
//   EVALERASED#<caseId>    an erased case: ids and hash only, so an old
//                          dataset version can say a case is gone.
//
// Attachments of a case are copied to eval/<caseId>/ in the images bucket
// (version id and SHA-256 in the case), so they outlive the Inbox item;
// erasing the case deletes every version of the copy.
//
// Validating a case and erasing one are owner decisions, journaled before
// they take effect (intel.record); neither is a vote, so neither reaches the
// evidence index.
const { createHash, randomBytes } = require("crypto");
const { GetCommand, PutCommand, QueryCommand, DeleteCommand, ScanCommand, UpdateCommand } = require("@aws-sdk/lib-dynamodb");
const { GetObjectCommand, PutObjectCommand, ListObjectVersionsCommand, DeleteObjectCommand } = require("@aws-sdk/client-s3");
const ev = require("./evaluation");
const FIXTURES = require("./eval_fixtures");
const { buildInfo } = require("./buildinfo");

const TASK = "map";
const MAX_CASE_BYTES = 300000;
const MAX_TEXT = 100000;
const MAX_ATTACHMENT_BYTES = 25e6;
const CANDIDATE_DAYS = 30;
// Rough size of one Inbox → event call, for the estimate shown before a run.
const EST_TOKENS = { in: 4500, out: 450 };
const SKIP_TYPES = new Set(["utility_account", "loyalty_account"]);
const SKIP_RAW = new Set(["utility_bill", "loyalty_statement"]);

const hex = s => createHash("sha256").update(s).digest("hex");
const pad4 = n => String(n).padStart(4, "0");
const strip = it => { if (!it) return it; const { PK, SK, ...rest } = it; return rest; };
// A projection with every name as a placeholder (several are reserved words).
const only = (...names) => ({ ProjectionExpression: names.map((_, i) => `#p${i}`).join(", "),
  ExpressionAttributeNames: Object.fromEntries(names.map((n, i) => [`#p${i}`, n])) });

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const fail = (status, msg) => { throw new HttpError(status, msg); };

function evalset({ doc, s3, bucket, intelTable, mainTable, pendingTable, owner, intel, llm, mapper, invokeSelf, router = null, now = () => new Date().toISOString() }) {
  const PK = `USER#${owner}`;
  const key = SK => ({ PK, SK });
  const get = async SK => strip((await doc.send(new GetCommand({ TableName: intelTable, Key: key(SK), ConsistentRead: true }))).Item);
  const putNew = (SK, item) => doc.send(new PutCommand({ TableName: intelTable, Item: { ...item, ...key(SK) }, ConditionExpression: "attribute_not_exists(SK)" }));
  async function query(prefix, { desc = false, limit, projection } = {}) {
    const out = [];
    let ExclusiveStartKey;
    do {
      const r = await doc.send(new QueryCommand({ TableName: intelTable, KeyConditionExpression: "PK = :p AND begins_with(SK, :s)", ConsistentRead: true,
        ExpressionAttributeValues: { ":p": PK, ":s": prefix }, ScanIndexForward: !desc, ExclusiveStartKey,
        ...(limit ? { Limit: limit - out.length } : {}), ...(projection || {}) }));
      out.push(...(r.Items || []).map(strip));
      ExclusiveStartKey = r.LastEvaluatedKey;
    } while (ExclusiveStartKey && (!limit || out.length < limit));
    return out;
  }
  const isConflict = e => e.name === "ConditionalCheckFailedException";

  async function settings() {
    const c = await intel.config();
    return { minCases: Number(c.evalMinCases) || ev.DEFAULTS.minCases, outputRetentionDays: Number(c.evalOutputRetentionDays) || null };
  }

  // ── Journal (fails closed) ───────────────────────────────────────────────
  async function journal(action, outcome, details) {
    let id;
    try { id = await intel.record({ action, outcome, actor: "owner", trusted: true, category: "evaluation", details }); }
    catch (e) { console.error("eval journal:", e.message); fail(503, "Couldn't record this in the journal, so nothing changed. Try again in a moment."); }
    if (!id) fail(409, "Journal capture is off, so nothing that needs your decision can be recorded. Turn capture on first.");
    return id;
  }

  // ── Attachments ──────────────────────────────────────────────────────────
  async function copyAttachments(caseId, raw) {
    const out = [];
    for (const [role, sourceKey, name] of [["source_pdf", raw.source_pdf_s3_key, "source.pdf"], ["qr", raw.source_qr_s3_key, "qr.png"]]) {
      if (!sourceKey) continue;
      let got;
      try { got = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: sourceKey })); }
      catch (e) { out.push({ role, sourceKey, key: null, versionId: null, sha256: null, missing: true }); continue; }
      const body = Buffer.from(await got.Body.transformToByteArray());
      if (body.length > MAX_ATTACHMENT_BYTES) { out.push({ role, sourceKey, key: null, versionId: null, sha256: null, missing: true, why: "too large" }); continue; }
      const sha = createHash("sha256").update(body).digest();
      const Key = `eval/${caseId}/${name}`;
      const put = await s3.send(new PutObjectCommand({ Bucket: bucket, Key, Body: body, ContentType: got.ContentType || undefined,
        ChecksumSHA256: sha.toString("base64"), Metadata: { case: caseId } }));
      out.push({ role, sourceKey, sourceVersionId: got.VersionId || null, key: Key, versionId: put.VersionId || null, sha256: sha.toString("hex"),
        bytes: body.length, contentType: got.ContentType || null });
    }
    return out;
  }
  async function deleteAttachments(caseId) {
    let n = 0, KeyMarker, VersionIdMarker;
    do {
      const r = await s3.send(new ListObjectVersionsCommand({ Bucket: bucket, Prefix: `eval/${caseId}/`, KeyMarker, VersionIdMarker }));
      for (const v of [...(r.Versions || []), ...(r.DeleteMarkers || [])]) {
        await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: v.Key, VersionId: v.VersionId }));
        n++;
      }
      KeyMarker = r.IsTruncated ? r.NextKeyMarker : undefined;
      VersionIdMarker = r.IsTruncated ? r.NextVersionIdMarker : undefined;
    } while (KeyMarker);
    return n;
  }

  // ── Inbox items and their events ─────────────────────────────────────────
  async function approvedItems() {
    const items = [];
    let ExclusiveStartKey;
    do {
      const r = await doc.send(new ScanCommand({ TableName: pendingTable, ExclusiveStartKey,
        FilterExpression: "#s = :a AND attribute_exists(promoted_id)", ExpressionAttributeNames: { "#s": "status" }, ExpressionAttributeValues: { ":a": "approved" } }));
      items.push(...(r.Items || []));
      ExclusiveStartKey = r.LastEvaluatedKey;
    } while (ExclusiveStartKey);
    return items.sort((a, b) => String(b.approved_at || b.updated_at || b.created_at || "").localeCompare(String(a.approved_at || a.updated_at || a.created_at || "")));
  }
  // An approved item the mapper turned into an event that's still there, or
  // a reason it can't be a case.
  async function source(it) {
    let raw;
    try { raw = JSON.parse(it.raw_json || "{}"); } catch { return { why: "its extraction isn't readable" }; }
    if (raw.lifedeck_event) return { why: "it didn't go through the model" };
    if (SKIP_RAW.has(raw.event_type)) return { why: "it was filed to an account, not mapped to an event" };
    const r = await doc.send(new GetCommand({ TableName: mainTable, Key: { PK, SK: `EVENT#${it.promoted_id}` } }));
    const saved = r.Item?.data;
    if (!saved) return { why: "its event is no longer on the timeline" };
    if (saved._source !== "agent_ingest" || SKIP_TYPES.has(saved.type)) return { why: "its event wasn't made by the model" };
    if (JSON.stringify(raw).length > MAX_CASE_BYTES) return { why: "its extraction is too large to freeze" };
    return { raw, saved };
  }
  async function approvalDecision(it) {
    for (const c of it.done_cmds ? [...it.done_cmds] : []) {
      const d = await intel.completed(c).catch(() => null);
      if (d?.outcome === "approved") return d.decisionId;
    }
    return null;
  }
  const contextOf = (it, raw, extra = {}) => ({ itemId: it.id, eventType: raw.event_type || null, receivedAt: it.created_at || null,
    approvedAt: it.approved_at || null, sourceAuthentication: raw.source_authentication ? true : false, ...extra });
  const titleOf = raw => String(raw.title || raw.vendor || raw.hotel_name || raw.ship_name || raw.event_type || "").slice(0, 80);

  // ── Cases ────────────────────────────────────────────────────────────────
  const caseIdFor = (prefix, id) => `${prefix}_${hex(String(id)).slice(0, 16)}`;

  async function candidates() {
    const since = new Date(Date.parse(now()) - CANDIDATE_DAYS * 864e5).toISOString();
    const out = [];
    for (const it of await approvedItems()) {
      if (out.length >= 25) break;
      if (String(it.approved_at || it.created_at || "") < since) continue;
      if (await get(`EVALCASE#${caseIdFor("gt", it.id)}`)) continue;
      const s = await source(it);
      if (!s.raw) continue;
      out.push({ itemId: it.id, title: titleOf(s.raw), eventType: s.raw.event_type || null, approvedAt: it.approved_at || null,
        fields: ev.FIELD_NAMES.filter(f => f === "type" || f === "date" || s.saved[f] != null && s.saved[f] !== "").map(f => ({ field: f, value: s.saved[f] ?? null })),
        attachments: ["source_pdf_s3_key", "source_qr_s3_key"].filter(k => s.raw[k]).length });
    }
    return { candidates: out, scorer: ev.CURRENT_SCORER[TASK] };
  }

  // The owner's field-by-field validation of a decided item.
  async function validate(body) {
    const { itemId, fields } = body || {};
    const heldOut = body?.heldOut === true;
    if (!itemId) fail(400, "itemId required");
    const it = (await approvedItems()).find(x => x.id === itemId);
    if (!it) fail(404, "Only an approved Inbox item that became an event can be validated.");
    const caseId = caseIdFor("gt", itemId);
    if (await get(`EVALCASE#${caseId}`)) fail(409, "This item is already a ground-truth case. Erase it first to validate it again.");
    const s = await source(it);
    if (!s.raw) fail(400, `This item can't be a case: ${s.why}.`);
    let expected;
    try { expected = ev.expectedFromValidation(s.saved, fields); } catch (e) { fail(400, e.message); }
    const scored = Object.values(expected.fields).filter(f => ev.SCORED_VERDICTS.has(f.verdict)).length;
    if (!scored) fail(400, "Mark at least one field correct or corrected.");
    const decisionId = await journal("eval-validate", "validated", { caseId, itemId, fields: Object.keys(expected.fields).length, scored, heldOut: !!heldOut });
    const attachments = await copyAttachments(caseId, s.raw);
    const at = now();
    const c = ev.buildCase({ caseId, cls: "ground_truth", task: TASK, input: { raw: s.raw, eventId: it.promoted_id },
      context: contextOf(it, s.raw), attachments, expected, heldOut, createdAt: at,
      validation: { by: "owner", at, decisionId }, origin: { itemId, eventId: it.promoted_id, approvalDecisionId: await approvalDecision(it) } });
    try { await putNew(`EVALCASE#${caseId}`, c); }
    catch (e) { if (isConflict(e)) fail(409, "This item was validated a moment ago."); throw e; }
    return caseSummary(c);
  }

  // Historical cases: approved items as saved, unverified.
  async function historical(body) {
    const n = Math.min(Math.max(parseInt(body?.n) || 40, 1), 100);
    let added = 0, existing = 0;
    const skipped = {};
    for (const it of await approvedItems()) {
      if (added >= n) break;
      const caseId = caseIdFor("hi", it.id);
      if (await get(`EVALCASE#${caseId}`)) { existing++; continue; }
      const s = await source(it);
      if (!s.raw) { skipped[s.why] = (skipped[s.why] || 0) + 1; continue; }
      const c = ev.buildCase({ caseId, cls: "historical", task: TASK, input: { raw: s.raw, eventId: it.promoted_id }, context: contextOf(it, s.raw),
        attachments: await copyAttachments(caseId, s.raw), expected: ev.expectedFromSaved(s.saved, "unverified"), createdAt: now(),
        origin: { itemId: it.id, eventId: it.promoted_id, approvalDecisionId: await approvalDecision(it) } });
      try { await putNew(`EVALCASE#${caseId}`, c); added++; } catch (e) { if (!isConflict(e)) throw e; existing++; }
    }
    return { added, existing, skipped };
  }

  // The synthetic fixtures as cases. A stored fixture is never rewritten: a
  // changed fixture needs a new id.
  async function syncFixtures() {
    const ids = [];
    for (const f of FIXTURES) {
      const caseId = `sy_${f.id}`;
      const fields = Object.fromEntries(Object.entries(f.expected).map(([k, v]) => [k, { verdict: "fixture", value: v }]));
      const c = ev.buildCase({ caseId, cls: "synthetic", task: TASK, input: { raw: f.raw, eventId: `evt_fixture_${f.id}` }, context: { fixture: f.id },
        expected: { fields }, createdAt: now() });
      const have = await get(`EVALCASE#${caseId}`);
      if (have && have.contentHash !== c.contentHash) fail(409, `Fixture ${f.id} changed since it was stored; give it a new id.`);
      if (!have) { try { await putNew(`EVALCASE#${caseId}`, c); } catch (e) { if (!isConflict(e)) throw e; } }
      ids.push(caseId);
    }
    return ids;
  }

  const CASE_FIELDS = only("caseId", "class", "heldOut", "createdAt", "contentHash", "validation", "origin", "expected", "attachments", "context", "input");
  function caseSummary(c) {
    const verdicts = {};
    for (const f of Object.values(c.expected?.fields || {})) verdicts[f.verdict] = (verdicts[f.verdict] || 0) + 1;
    return { caseId: c.caseId, class: c.class, heldOut: !!c.heldOut, createdAt: c.createdAt, hash: c.contentHash, title: titleOf(c.input?.raw || {}),
      eventType: c.input?.raw?.event_type || null, scored: Object.keys(ev.scoredFields(c)).length, verdicts,
      attachments: (c.attachments || []).length, validatedAt: c.validation?.at || null };
  }
  async function listCases(cls) {
    const all = await query("EVALCASE#", { projection: CASE_FIELDS });
    return all.filter(c => !cls || c.class === cls).map(caseSummary).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  }
  // A case's content, for prompt or rule development. Held-out cases are
  // scored only, never shown for development.
  async function caseContent(caseId) {
    const c = await get(`EVALCASE#${caseId}`);
    if (!c) fail(404, "No such case (it may have been erased).");
    if (!ev.usableForDevelopment(c)) fail(403, "Held-out case: it's only scored, never shown for development.");
    return { ...c, verified: ev.verifyCase(c) };
  }

  // ── Datasets ─────────────────────────────────────────────────────────────
  async function versions(datasetId) {
    return query(`EVALSET#${datasetId}#V#`, { desc: true, projection: only("datasetId", "version", "count", "heldOut", "createdAt", "hash", "scorer", "note") });
  }
  async function dataset(datasetId, version) {
    if (version) return get(`EVALSET#${datasetId}#V#${pad4(version)}`);
    return (await query(`EVALSET#${datasetId}#V#`, { desc: true, limit: 1 }))[0] || null;
  }

  async function publish(body) {
    const datasetId = body?.datasetId;
    const p = datasetId && ev.parseDatasetId(datasetId);
    if (!p || !ev.TASKS.includes(p.task) || (p.task === "route" && p.cls !== "ground_truth")) fail(400, "unknown dataset");
    const ids = p.cls === "synthetic" ? new Set(await syncFixtures()) : null;
    const cases = [];
    for (const s of await query("EVALCASE#", { projection: only("caseId", "class", "task") })) {
      if (s.class !== p.cls || (s.task || TASK) !== p.task || (ids && !ids.has(s.caseId))) continue;
      cases.push(await get(`EVALCASE#${s.caseId}`));
    }
    if (!cases.length) fail(400, p.cls === "ground_truth" ? "No validated cases yet. Validate an approved Inbox item first." : "No cases yet.");
    const latest = await dataset(datasetId);
    const scorer = ev.CURRENT_SCORER[p.task];
    const next = ev.datasetVersion({ datasetId, version: (latest?.version || 0) + 1, cases, scorer, createdAt: now(), note: body.note || "", previousHash: latest?.hash || null });
    if (latest && latest.scorer === scorer && ev.canonical(latest.cases) === ev.canonical(next.cases)) return { unchanged: true, dataset: datasetMeta(latest) };
    try { await putNew(`EVALSET#${datasetId}#V#${pad4(next.version)}`, next); }
    catch (e) { if (isConflict(e)) fail(409, "Another version was published a moment ago. Try again."); throw e; }
    return { unchanged: false, dataset: datasetMeta(next) };
  }
  const datasetMeta = d => d && { datasetId: d.datasetId, version: d.version, count: d.count, heldOut: d.heldOut, createdAt: d.createdAt, hash: d.hash, scorer: d.scorer, note: d.note };

  // ── Erasure ──────────────────────────────────────────────────────────────
  async function erase(caseId) {
    const c = await get(`EVALCASE#${caseId}`);
    if (!c) fail(404, (await get(`EVALERASED#${caseId}`)) ? "Already erased." : "No such case.");
    if (c.class === "synthetic") fail(400, "A synthetic fixture lives in eval_fixtures.js; remove it there.");
    const decisionId = await journal("eval-erase", "erased", { caseId, class: c.class });
    const objects = await deleteAttachments(caseId);
    let outputs = 0;
    for (const o of await query("EVALOUT#", { projection: only("runId", "caseId", "rep") })) {
      if (o.caseId !== caseId) continue;
      await doc.send(new DeleteCommand({ TableName: intelTable, Key: key(`EVALOUT#${o.runId}#${o.caseId}#${o.rep}`) }));
      outputs++;
    }
    await doc.send(new PutCommand({ TableName: intelTable, Item: { ...key(`EVALERASED#${caseId}`), caseId, class: c.class, hash: c.contentHash, erasedAt: now(), decisionId } }));
    await doc.send(new DeleteCommand({ TableName: intelTable, Key: key(`EVALCASE#${caseId}`) }));
    // Every dataset whose current version holds it gets a version without it.
    const republished = [];
    const datasetId = ev.datasetIdOf(c.task, c.class);
    const latest = await dataset(datasetId);
    if (latest?.cases.some(x => x.caseId === caseId)) {
      const left = await query("EVALCASE#", { projection: only("caseId", "class", "task") });
      if (left.some(x => x.class === c.class && (x.task || TASK) === c.task)) republished.push((await publish({ datasetId, note: `without erased case ${caseId}` })).dataset);
      else republished.push({ datasetId, version: null, note: "no cases left; no new version" });
    }
    return { erased: caseId, attachmentVersions: objects, outputs, republished };
  }

  // ── Runs ─────────────────────────────────────────────────────────────────
  const newRunId = () => `r_${now().replace(/[-:.]/g, "").slice(0, 15)}Z_${randomBytes(3).toString("hex")}`;
  const modelInfo = k => { const m = llm.MODELS[k]; return { key: k, id: m.id, label: m.label, vendor: m.vendor, price: { in: m.in, out: m.out },
    reasoning: m.reasoning || 0, extra: m.extra || null }; };
  const estimate = (k, calls) => { const m = llm.MODELS[k]; return +((calls * (EST_TOKENS.in * m.in + EST_TOKENS.out * m.out)) / 1e6).toFixed(4); };

  async function loadCases(d) {
    const cases = new Map(), erased = [];
    for (const x of d.cases) {
      const c = await get(`EVALCASE#${x.caseId}`);
      if (!c) { erased.push(x.caseId); continue; }
      if (c.contentHash !== x.hash || !ev.verifyCase(c)) fail(500, `case ${x.caseId} no longer matches dataset ${d.datasetId} v${d.version}`);
      cases.set(c.caseId, c);
    }
    return { cases, erased };
  }

  async function startRun(body) {
    const mode = body?.mode;
    if (mode === "rescore") return { status: 200, body: await rescore(body) };
    if (mode === "route") return { status: 200, body: await runRoute(body) };
    if (mode !== "infer") fail(400, "mode must be infer, rescore or route");
    const d = await dataset(body.datasetId, body.version);
    if (!d) fail(404, "No published version of that dataset.");
    if (d.task !== TASK) fail(400, "A routing dataset is replayed through the Inbox planner (mode route), not a model.");
    if (!llm.MODELS[body.model]) fail(400, "unknown model");
    const repeats = Math.min(Math.max(parseInt(body.repeats) || 1, 1), ev.DEFAULTS.maxRepeats);
    const calls = d.count * repeats;
    if (calls > ev.DEFAULTS.maxCalls) fail(400, `${calls} model calls; one run is limited to ${ev.DEFAULTS.maxCalls}.`);
    const runId = newRunId(), startedAt = now();
    const manifest = { runId, mode: "infer", task: d.task, datasetId: d.datasetId, datasetVersion: d.version, datasetHash: d.hash, datasetClass: d.class,
      scorer: d.scorer, model: modelInfo(body.model), prompt: { version: mapper.prompt.version, templateHash: mapper.prompt.templateHash },
      params: { ...mapper.prompt.params, reasoning: llm.MODELS[body.model].reasoning || 0 },
      context: { sent: mapper.prompt.inputs, attachmentsSent: false, examples: 0 }, code: buildInfo(), repeats, cases: d.count, startedAt };
    const run = { runId, manifest, status: "running", total: calls, done: 0, estimate: estimate(body.model, calls), startedAt };
    await putNew(`EVALRUN#${runId}`, run);
    await invokeSelf({ evalRun: { runId } });
    return { status: 202, body: run };
  }

  // The infer run itself, in the pending Lambda; resumes itself near the time
  // limit (answers already saved are skipped).
  async function runInfer({ runId }, context) {
    const run = await get(`EVALRUN#${runId}`);
    if (!run || run.status !== "running") return { skipped: true };
    const m = run.manifest;
    const update = fields => {
      const names = {}, values = {}, sets = [];
      Object.entries(fields).forEach(([k, v], i) => { names[`#k${i}`] = k; values[`:v${i}`] = v; sets.push(`#k${i} = :v${i}`); });
      return doc.send(new UpdateCommand({ TableName: intelTable, Key: key(`EVALRUN#${runId}`), UpdateExpression: `SET ${sets.join(", ")}`,
        ExpressionAttributeNames: names, ExpressionAttributeValues: values }));
    };
    try {
      const { minCases, outputRetentionDays } = await settings();
      const d = await dataset(m.datasetId, m.datasetVersion);
      const { cases, erased } = await loadCases(d);
      const have = new Set((await query(`EVALOUT#${runId}#`, { projection: only("caseId", "rep") })).map(o => `${o.caseId}#${o.rep}`));
      const queue = [];
      for (let rep = 0; rep < m.repeats; rep++) for (const c of cases.values()) if (!have.has(`${c.caseId}#${rep}`)) queue.push([c, rep]);
      let done = have.size, stopped = false;
      const worker = async () => {
        for (let job; !stopped && (job = queue.shift());) {
          if (context?.getRemainingTimeInMillis && context.getRemainingTimeInMillis() < 60000) { queue.unshift(job); stopped = true; break; }
          const [c, rep] = job;
          const t0 = Date.now();
          let r, error = null;
          try { r = await mapper.run(c.input.raw, c.input.eventId, m.model.key); } catch (e) { error = String(e.message || e).slice(0, 300); }
          const text = r ? String(r.text || "").slice(0, MAX_TEXT) : null;
          const result = ev.scoreCase(m.scorer, c, error ? null : ev.parseAnswer(text), { error: !!error });
          await doc.send(new PutCommand({ TableName: intelTable, Item: { ...key(`EVALOUT#${runId}#${c.caseId}#${rep}`), runId, caseId: c.caseId, rep,
            text, clipped: !!r && String(r.text || "").length > MAX_TEXT, outputHash: text == null ? null : hex(text), error,
            ms: r ? r.ms : Date.now() - t0, usage: r?.usage || null, cost: r?.cost ?? null, stopReason: r?.stopReason || null,
            call: r?.manifest || null, result, at: now(),
            ...(outputRetentionDays ? { expiresAt: Math.floor(Date.parse(now()) / 1000) + outputRetentionDays * 86400 } : {}) } }));
          if (++done % 5 === 0) await update({ done });
        }
      };
      await Promise.all([worker(), worker(), worker()]);
      if (stopped || queue.length) { await update({ done }); await invokeSelf({ evalRun: { runId } }); return { resumed: true, done }; }
      const outputs = await query(`EVALOUT#${runId}#`);
      const results = outputs.map(o => ({ ...o.result, rep: o.rep }));
      const ok = outputs.filter(o => !o.error);
      const ms = ok.map(o => o.ms).sort((a, b) => a - b);
      const sum = k => ok.reduce((n, o) => n + (o.usage?.[k] || 0), 0);
      const summary = { ...ev.summarize(results, { minCases }), ...(m.repeats > 1 ? { distribution: ev.distribution(results, outputs, { minCases }) } : {}),
        latency: ms.length ? { meanMs: Math.round(ms.reduce((a, b) => a + b, 0) / ms.length), p50Ms: ms[Math.floor(ms.length / 2)], maxMs: ms[ms.length - 1] } : null,
        cost: { total: +ok.reduce((n, o) => n + (o.cost || 0), 0).toFixed(6), calls: outputs.length, errors: outputs.length - ok.length },
        tokens: { input: sum("inputTokens"), output: sum("outputTokens") }, erased: erased.length };
      await update({ status: "done", done: outputs.length, finishedAt: now(), summary });
      return { done: true, scoreHash: summary.scoreHash };
    } catch (e) {
      console.error("eval run", e);
      await update({ status: "error", error: String(e.message || e).slice(0, 500), finishedAt: now() });
      return { error: e.message };
    }
  }

  // The scores of a run, case by case (a rescore run recomputes from its source's answers).
  async function resultsOf(run) {
    if (run.manifest.mode === "infer" || run.manifest.mode === "route") return (await query(`EVALOUT#${run.runId}#`)).map(o => ({ ...o.result, rep: o.rep }));
    const src = await get(`EVALRUN#${run.manifest.sourceRunId}`);
    return (await rescoreResults(src, run.manifest.scorer)).results;
  }
  async function rescoreResults(src, scorer) {
    const d = await dataset(src.manifest.datasetId, src.manifest.datasetVersion);
    const { cases, erased } = await loadCases(d);
    const results = [];
    let missing = 0;
    for (const o of await query(`EVALOUT#${src.runId}#`)) {
      const c = cases.get(o.caseId);
      if (!c) continue;
      results.push({ ...ev.scoreCase(scorer, c, o.error ? null : ev.parseAnswer(o.text), { error: !!o.error }), rep: o.rep });
    }
    const expected = cases.size * src.manifest.repeats;
    if (results.length < expected) missing = expected - results.length;
    return { results, erased, missing };
  }

  // Deterministic: the saved answers of an infer run, scored again.
  async function rescore(body) {
    const src = await get(`EVALRUN#${body.sourceRunId}`);
    if (!src || !["infer", "route"].includes(src.manifest.mode)) fail(404, "No infer or route run with that id.");
    if (src.status !== "done") fail(409, "That run hasn't finished.");
    const scorer = body.scorer || src.manifest.scorer;
    if (!ev.SCORERS[scorer] || ev.SCORERS[scorer].task !== src.manifest.task) fail(400, "unknown scorer");
    const { minCases } = await settings();
    const { results, erased, missing } = await rescoreResults(src, scorer);
    const summary = { ...ev.summarize(results, { minCases }), erased: erased.length, missingOutputs: missing };
    const sameScorer = scorer === src.manifest.scorer;
    // Comparable only when the same cases are there as when it ran.
    const reproduces = sameScorer && erased.length === (src.summary.erased || 0) && !missing ? summary.scoreHash === src.summary.scoreHash : null;
    const runId = newRunId(), at = now();
    const run = { runId, status: "done", startedAt: at, finishedAt: at, summary, reproduces,
      manifest: { runId, mode: "rescore", sourceRunId: src.runId, task: src.manifest.task, datasetId: src.manifest.datasetId, datasetVersion: src.manifest.datasetVersion,
        datasetHash: src.manifest.datasetHash, datasetClass: src.manifest.datasetClass, scorer, model: src.manifest.model ?? null, prompt: src.manifest.prompt ?? null,
        params: src.manifest.params ?? null, router: src.manifest.router ?? null, repeats: src.manifest.repeats, cases: src.manifest.cases, sourceCode: src.manifest.code || null, code: buildInfo(), startedAt: at } };
    await putNew(`EVALRUN#${runId}`, run);
    return run;
  }

  // ── Routing (task "route") ─────────────────────────────────────────────
  // A held-out ground-truth case from one of your applied financial
  // corrections (corrections.js): the email as the Inbox planner saw it
  // (frozen from its Inbox row), and the filing you validated -- the fields
  // the correction changed (corrected) and the ones it confirmed (correct).
  // Your approval of the correction is the validation; it is never evidence.
  async function routeCase(body) {
    const id = String(body?.correctionId || "");
    if (!/^fc-[a-z0-9-]{4,80}$/.test(id)) fail(400, "correctionId is required");
    const decs = (await query("DECISION#", { projection: only("decisionId", "category", "action", "actor", "decidedAt", "result") }))
      .filter(d => d.category === "finance" && d.action === "finance-correction" && d.actor === "owner" && d.result?.id === id);
    const dec = decs[0] || fail(404, "No applied correction with that id.");
    const det = dec.result;
    const acct = (await doc.send(new GetCommand({ TableName: mainTable, Key: { PK: `USER#${owner}`, SK: `EVENT#${det.accountId}` } }))).Item?.data;
    const bill = (acct?.billHistory || []).find(b => b.id === det.billId) || fail(404, "The corrected bill is no longer on its account.");
    if (!(bill.corrections || []).some(c => c.id === id && c.decisionId === dec.decisionId)) fail(409, "The bill doesn't carry that correction.");
    let row = null, ExclusiveStartKey;
    if (body.sourceItemId) do {
      const r = await doc.send(new ScanCommand({ TableName: pendingTable, FilterExpression: "id = :id", ExpressionAttributeValues: { ":id": String(body.sourceItemId) }, ExclusiveStartKey }));
      row = r.Items?.[0] || null;
      ExclusiveStartKey = row ? null : r.LastEvaluatedKey;
    } while (ExclusiveStartKey);
    if (!row) fail(404, "The source Inbox item is needed (it may have expired).");
    let raw = {};
    try { raw = JSON.parse(row.raw_json || "{}"); } catch {}
    const truth = { accountId: det.accountId, line: bill.accountNumber || "", totalAmount: Number(bill.totalAmount) };
    const changed = new Set(Object.keys(det.before || {}).map(k => k === "accountNumber" ? "line" : k));
    const fields = Object.fromEntries(Object.entries(truth).map(([f, v]) => [f, { verdict: changed.has(f) ? "corrected" : "correct", value: v }]));
    const caseId = `gt_route_${id.slice(3)}`;
    const c = ev.buildCase({ caseId, cls: "ground_truth", task: "route", input: { raw, itemId: row.id, title: row.title || null },
      context: { correction: id, decisionId: dec.decisionId }, expected: { fields }, heldOut: body.heldOut !== false,
      validation: { by: "owner", at: dec.decidedAt, decisionId: dec.decisionId, how: "approved financial correction" }, origin: { correctionId: id }, createdAt: now() });
    const decisionId = await journal("eval-route-case", "added", { caseId, correctionId: id, heldOut: c.heldOut });
    try { await putNew(`EVALCASE#${caseId}`, { ...c, journalDecisionId: decisionId }); }
    catch (e) { if (isConflict(e)) fail(409, "That case already exists."); throw e; }
    return caseSummary(c);
  }

  // A route run: the current Inbox planner (router) on each frozen case,
  // scored by route-v1. Deterministic for a given code and set of accounts.
  async function runRoute(body) {
    if (!router) fail(501, "No router here.");
    const d = await dataset(body?.datasetId || "route-ground_truth", body?.version);
    if (!d || d.task !== "route") fail(404, "No published route dataset.");
    const { minCases } = await settings();
    const { cases, erased } = await loadCases(d);
    const runId = newRunId(), startedAt = now();
    const results = [];
    // Each case is replayed as things stood before its own filing: the bill
    // its correction names is set aside (reopened if it was a payment).
    const fixes = new Map((await query("DECISION#", { projection: only("category", "action", "result") }))
      .filter(x => x.category === "finance" && x.action === "finance-correction").map(x => [x.result.id, x.result]));
    for (const c of cases.values()) {
      let out = null, error = null;
      const fix = fixes.get(c.origin?.correctionId || c.context?.correction);
      try { out = await router(c.input.raw, fix ? { accountId: fix.accountId, billId: fix.billId } : {}); } catch (e) { error = String(e.message || e).slice(0, 300); }
      const result = ev.scoreCase(d.scorer, c, out, { error: !!error });
      results.push({ ...result, rep: 0 });
      const text = out ? JSON.stringify(out) : null;
      await doc.send(new PutCommand({ TableName: intelTable, Item: { ...key(`EVALOUT#${runId}#${c.caseId}#0`), runId, caseId: c.caseId, rep: 0, text,
        outputHash: text == null ? null : hex(text), error, result, at: now() } }));
    }
    const summary = { ...ev.summarize(results, { minCases }), erased: erased.length };
    const run = { runId, status: "done", startedAt, finishedAt: now(), summary, total: cases.size, done: cases.size,
      manifest: { runId, mode: "route", task: "route", datasetId: d.datasetId, datasetVersion: d.version, datasetHash: d.hash, datasetClass: d.class, scorer: d.scorer,
        router: "pending.js planApproval (the current Inbox planner) with today's accounts and history, each case's own bill set aside", repeats: 1, cases: cases.size, code: buildInfo(), startedAt } };
    await putNew(`EVALRUN#${runId}`, run);
    return run;
  }

  async function compareRuns(a, b) {
    const [A, B] = await Promise.all([get(`EVALRUN#${a}`), get(`EVALRUN#${b}`)]);
    if (!A || !B) fail(404, "No such run.");
    if (A.status !== "done" || B.status !== "done") fail(409, "Both runs must have finished.");
    if (A.manifest.mode !== B.manifest.mode) fail(400, "An infer run and a rescore run aren't compared: fresh answers and saved answers are different evidence.");
    if (A.manifest.datasetHash !== B.manifest.datasetHash || A.manifest.scorer !== B.manifest.scorer) fail(400, "Runs compare only on the same dataset version and scorer.");
    const { minCases } = await settings();
    const out = ev.compare(await resultsOf(A), await resultsOf(B), { minCases });
    return { a: runMeta(A), b: runMeta(B), ...out };
  }

  const runMeta = r => r && { runId: r.runId, status: r.status, mode: r.manifest.mode, datasetId: r.manifest.datasetId, datasetVersion: r.manifest.datasetVersion,
    datasetClass: r.manifest.datasetClass, scorer: r.manifest.scorer, model: r.manifest.model?.key, modelLabel: r.manifest.model?.label,
    prompt: r.manifest.prompt?.version, repeats: r.manifest.repeats, startedAt: r.startedAt, finishedAt: r.finishedAt || null, done: r.done, total: r.total,
    estimate: r.estimate ?? null, sourceRunId: r.manifest.sourceRunId || null, reproduces: r.reproduces ?? null, error: r.error || null,
    summary: r.summary ? { all: r.summary.all, heldOut: r.summary.heldOut, development: r.summary.development, scoreHash: r.summary.scoreHash,
      latency: r.summary.latency || null, cost: r.summary.cost || null, tokens: r.summary.tokens || null, distribution: r.summary.distribution || null,
      erased: r.summary.erased || 0, missingOutputs: r.summary.missingOutputs || 0 } : null };

  async function overview() {
    const { minCases, outputRetentionDays } = await settings();
    const all = (await query("EVALCASE#", { projection: only("caseId", "class", "heldOut", "task") })).map(c => ({ ...c, task: c.task || TASK }));
    const datasets = [];
    for (const [task, cls] of [...ev.CLASSES.map(c => [TASK, c]), ["route", "ground_truth"]]) {
      const id = ev.datasetIdOf(task, cls);
      const vs = await versions(id);
      const latest = vs[0] ? await dataset(id, vs[0].version) : null;
      const inLatest = new Set((latest?.cases || []).map(x => x.caseId));
      const mine = all.filter(c => c.class === cls && c.task === task);
      datasets.push({ datasetId: id, task, class: cls, cases: mine.length, heldOut: mine.filter(c => c.heldOut).length,
        unpublished: cls === "synthetic" && task === TASK ? FIXTURES.filter(f => !inLatest.has(`sy_${f.id}`)).length : mine.filter(c => !inLatest.has(c.caseId)).length,
        latest: datasetMeta(latest), versions: vs.length });
    }
    const runs = (await query("EVALRUN#", { desc: true, limit: 20 })).map(runMeta);
    const current = await llm.modelKeyFor(TASK);
    return { task: TASK, datasets, runs, minCases, outputRetentionDays, scorers: Object.values(ev.SCORERS).map(s => ({ version: s.version, task: s.task, about: s.about })),
      currentScorer: ev.CURRENT_SCORER[TASK], prompt: mapper.prompt, currentModel: current,
      models: Object.fromEntries(Object.keys(llm.MODELS).map(k => [k, { label: llm.MODELS[k].label, perCall: estimate(k, 1) }])), limits: ev.DEFAULTS };
  }

  // ── Routes: /pending/eval... (owner only; pending.js checks) ─────────────
  async function handle(method, path, body, qs = {}) {
    const rest = path.replace(/^.*\/pending\/eval/, "").replace(/\/$/, "");
    const seg = rest.split("/").filter(Boolean);
    try {
      if (method === "GET" && !seg.length) return { status: 200, body: await overview() };
      if (method === "GET" && rest === "/candidates") return { status: 200, body: await candidates() };
      if (method === "GET" && rest === "/cases") return { status: 200, body: { cases: await listCases(qs.class) } };
      if (method === "GET" && seg[0] === "cases" && seg.length === 2) return { status: 200, body: await caseContent(seg[1]) };
      if (method === "POST" && rest === "/cases") return { status: 201, body: await validate(body) };
      if (method === "POST" && seg[0] === "cases" && seg[2] === "erase" && seg.length === 3) return { status: 200, body: await erase(seg[1]) };
      if (method === "POST" && rest === "/historical") return { status: 200, body: await historical(body) };
      if (method === "POST" && rest === "/publish") return { status: 200, body: await publish(body) };
      if (method === "POST" && rest === "/route-cases") return { status: 201, body: await routeCase(body) };
      if (method === "POST" && rest === "/runs") return await startRun(body);
      if (method === "GET" && seg[0] === "runs" && seg.length === 2) {
        const r = await get(`EVALRUN#${seg[1]}`);
        return r ? { status: 200, body: runMeta(r) } : { status: 404, body: { error: "No such run." } };
      }
      if (method === "GET" && rest === "/compare") return { status: 200, body: await compareRuns(qs.a, qs.b) };
      if (method === "GET" && seg[0] === "datasets" && seg.length === 2) return { status: 200, body: { versions: await versions(seg[1]) } };
      return { status: 404, body: { error: "Not found" } };
    } catch (e) {
      if (e instanceof HttpError) return { status: e.status, body: { error: e.message } };
      throw e;
    }
  }

  return { handle, overview, candidates, validate, historical, syncFixtures, publish, erase, listCases, caseContent, dataset, versions,
    startRun, runInfer, rescore, compareRuns, resultsOf, routeCase, runRoute };
}

module.exports = { evalset, HttpError };
