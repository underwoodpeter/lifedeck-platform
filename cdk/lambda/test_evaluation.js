// node --test cdk/lambda/test_evaluation.js -- model-independent evaluation
// (evaluation.js, evalset.js; Phase 2 Release B): case classes never mixed,
// field-level validation, frozen datasets, versioned scorers, rescoring that
// reproduces exactly, held-out cases, small-sample honesty, attachments that
// outlive the Inbox, and erasure. The intel table, Inbox, main table and S3
// are in-memory stand-ins; no AWS calls.
const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");

// The AWS SDK modules the Lambda runtime provides, as plain command classes.
const cmd = n => ({ [n]: class { constructor(input) { this.input = input; } } })[n];
const fakes = {
  "@aws-sdk/lib-dynamodb": { DynamoDBDocumentClient: { from: () => ({ send: async () => ({}) }) },
    ...Object.fromEntries(["GetCommand", "PutCommand", "QueryCommand", "DeleteCommand", "ScanCommand", "UpdateCommand"].map(n => [n, cmd(n)])) },
  "@aws-sdk/client-dynamodb": { DynamoDBClient: class {} },
  "@aws-sdk/client-s3": Object.fromEntries(["GetObjectCommand", "PutObjectCommand", "ListObjectVersionsCommand", "DeleteObjectCommand"].map(n => [n, cmd(n)])),
};
const load = Module._load;
Module._load = function (request, ...rest) { return fakes[request] || load.call(this, request, ...rest); };

const { GetCommand, PutCommand, QueryCommand, DeleteCommand, ScanCommand, UpdateCommand } = require("@aws-sdk/lib-dynamodb");
const { GetObjectCommand, PutObjectCommand, ListObjectVersionsCommand, DeleteObjectCommand } = require("@aws-sdk/client-s3");
const ev = require("./evaluation");
const evidence = require("./evidence");
const FIXTURES = require("./eval_fixtures");
const { evalset } = require("./evalset");
const { MODELS } = require("./llm");

const OWNER = "owner-1";
const PK = `USER#${OWNER}`;

// ── Stand-ins ──────────────────────────────────────────────────────────────
function world({ retentionDays = null } = {}) {
  const intelT = new Map(), mainT = new Map(), pendingT = new Map(), objects = new Map(); // key -> [{VersionId, Body, ContentType}]
  let clock = Date.parse("2026-12-11T12:00:00Z"), ver = 0;
  const now = () => new Date(clock += 1000).toISOString();
  const tables = { intel: intelT, main: mainT, pending: pendingT };
  const clone = v => v == null ? v : structuredClone(v);
  const doc = { async send(c) {
    const i = c.input, t = tables[i.TableName];
    const k = it => `${it.PK}|${it.SK}`;
    if (c instanceof PutCommand) {
      if (i.ConditionExpression === "attribute_not_exists(SK)" && t.has(k(i.Item)))
        throw Object.assign(new Error("conditional"), { name: "ConditionalCheckFailedException" });
      t.set(k(i.Item), clone(i.Item)); return {};
    }
    if (c instanceof GetCommand) return { Item: clone(t.get(k(i.Key))) };
    if (c instanceof DeleteCommand) { t.delete(k(i.Key)); return {}; }
    if (c instanceof UpdateCommand) {
      const it = t.get(k(i.Key));
      for (const part of i.UpdateExpression.replace(/^SET /, "").split(", ")) {
        const [n, v] = part.split(" = ");
        it[i.ExpressionAttributeNames[n]] = clone(i.ExpressionAttributeValues[v]);
      }
      return {};
    }
    if (c instanceof QueryCommand) {
      const v = i.ExpressionAttributeValues;
      let items = [...t.values()].filter(x => x.PK === v[":p"] && x.SK.startsWith(v[":s"])).sort((a, b) => a.SK.localeCompare(b.SK));
      if (i.ScanIndexForward === false) items.reverse();
      if (i.Limit) items = items.slice(0, i.Limit);
      return { Items: items.map(clone) };
    }
    if (c instanceof ScanCommand && i.FilterExpression === "id = :id") return { Items: [...t.values()].filter(x => x.id === i.ExpressionAttributeValues[":id"]).map(clone) };
    if (c instanceof ScanCommand) return { Items: [...t.values()].filter(x => x.status === "approved" && x.promoted_id).map(clone) };
    throw new Error(`unexpected ${c.constructor.name}`);
  } };
  const s3 = { async send(c) {
    const i = c.input;
    if (c instanceof GetObjectCommand) {
      const v = objects.get(i.Key)?.at(-1);
      if (!v || v.deleteMarker) throw Object.assign(new Error("NoSuchKey"), { name: "NoSuchKey" });
      return { Body: { transformToByteArray: async () => new Uint8Array(v.Body) }, ContentType: v.ContentType, VersionId: v.VersionId };
    }
    if (c instanceof PutObjectCommand) {
      const VersionId = `v${++ver}`;
      if (i.ChecksumSHA256) assert.equal(require("crypto").createHash("sha256").update(i.Body).digest("base64"), i.ChecksumSHA256);
      objects.set(i.Key, [...(objects.get(i.Key) || []), { VersionId, Body: Buffer.from(i.Body), ContentType: i.ContentType }]);
      return { VersionId };
    }
    if (c instanceof ListObjectVersionsCommand) {
      const Versions = [], DeleteMarkers = [];
      for (const [Key, vs] of objects) if (Key.startsWith(i.Prefix)) for (const v of vs) (v.deleteMarker ? DeleteMarkers : Versions).push({ Key, VersionId: v.VersionId });
      return { Versions, DeleteMarkers, IsTruncated: false };
    }
    if (c instanceof DeleteObjectCommand) {
      const left = (objects.get(i.Key) || []).filter(v => v.VersionId !== i.VersionId);
      if (left.length) objects.set(i.Key, left); else objects.delete(i.Key);
      return {};
    }
    throw new Error(`unexpected ${c.constructor.name}`);
  } };
  const decisions = [];
  const intel = {
    breakJournal: false,
    async config() { return { decide: "shadow", ...(retentionDays ? { evalOutputRetentionDays: retentionDays } : {}) }; },
    async record(d) {
      if (this.breakJournal) throw new Error("journal down");
      const id = `d_${decisions.length + 1}`;
      decisions.push({ decisionId: id, ...d }); return id;
    },
    async completed(cmd) { return cmd === "cmd-approve-1" ? { decisionId: "d_approval", outcome: "approved" } : null; },
  };
  const invoked = [];
  let answer = (raw, eventId) => JSON.stringify({ id: eventId });
  const calls = [];
  const mapper = { prompt: { version: "map@test", templateHash: "t".repeat(64), params: { maxTokens: 800, temperature: 0 }, inputs: ["raw", "event id"] },
    async run(raw, eventId, model) {
      calls.push({ raw, eventId, model });
      return { text: answer(raw, eventId, calls.length), ms: 1200, usage: { inputTokens: 4000, outputTokens: 300 }, cost: 0.0165, stopReason: "end_turn",
        manifest: { modelId: MODELS[model].id, promptHash: "p".repeat(64), params: { maxTokens: 800, temperature: 0 } } };
    } };
  const llm = { MODELS, modelKeyFor: async () => "sonnet" };
  const make = (extra = {}) => evalset({ doc, s3, bucket: "images", intelTable: "intel", mainTable: "main", pendingTable: "pending", owner: OWNER, intel, llm, mapper,
    invokeSelf: async p => { invoked.push(p); }, now, ...extra });
  const store = make();
  // An approved Inbox item, its event, and (optionally) its source PDF.
  function approved(id, { raw, saved, pdf = false } = {}) {
    raw = { event_type: "flight", vendor: "Example Air", flight_number: "EX 1", origin: "JFK", destination: "LHR", departure_time: "2026-12-20T10:00", ...raw };
    if (pdf) { raw.source_pdf_s3_key = `pending_/${id}.pdf`; objects.set(raw.source_pdf_s3_key, [{ VersionId: `v${++ver}`, Body: Buffer.from(`%PDF ${id}`), ContentType: "application/pdf" }]); }
    pendingT.set(`p|${id}`, { PK: "p", SK: id, id, status: "approved", promoted_id: `evt_${id}`, raw_json: JSON.stringify(raw),
      created_at: "2026-12-10T09:00:00Z", approved_at: "2026-12-10T10:00:00Z", done_cmds: new Set(["cmd-approve-1"]) });
    mainT.set(`${PK}|EVENT#evt_${id}`, { PK, SK: `EVENT#evt_${id}`, data: { id: `evt_${id}`, type: "flight", date: "2026-12-20", airline: "Example Air",
      flightNumber: "EX 1", fromCity: "JFK", toCity: "LHR", departureTime: "10:00", _source: "agent_ingest", ...saved } });
  }
  return { store, make, intel, decisions, intelT, mainT, pendingT, objects, invoked, calls, approved, setAnswer: f => { answer = f; } };
}
const itemsWith = (t, prefix) => [...t.values()].filter(x => x.SK.startsWith(prefix));
const perfect = (raw, eventId) => {
  const f = FIXTURES.find(x => `evt_fixture_${x.id}` === eventId);
  return "```json\n" + JSON.stringify({ id: eventId, ...f.expected }) + "\n```";
};

// ── Scorers ────────────────────────────────────────────────────────────────
test("scorer v1 compares each field by its kind", () => {
  const s = ev.SCORERS["map-v1"];
  const cmp = (f, a, b) => ev.compareField(s, f, a, b);
  assert.equal(cmp("date", "2027-03-04", "March 4, 2027"), true);
  assert.equal(cmp("date", "2027-03-04", "2027-03-05"), false);
  assert.equal(cmp("callTime", "14:40", "2:40 PM"), true);
  assert.equal(cmp("departureTime", "21:30", "2027-03-04T21:30"), true);
  assert.equal(cmp("pickupTime", "12:30", "12:30 AM"), false);
  assert.equal(cmp("cost", "$812.40", "812.4"), true, "within one cent");
  assert.equal(cmp("cost", "$812.40", "$812.42"), false);
  assert.equal(cmp("cost", "€106.98", "$106.98"), false, "a different currency is wrong");
  assert.equal(cmp("cost", "$2,210.50", "$2210.5"), true);
  assert.equal(cmp("venueName", "Example Dental, Inc.", "example dental"), true);
  assert.equal(cmp("confirmation", "HV-55821", "hv 55821"), true);
  assert.equal(cmp("returnDate", null, null), true, "expected empty and empty: right");
  assert.equal(cmp("returnDate", null, "2027-05-11"), false, "expected empty, filled: wrong");
  assert.equal(cmp("returnDate", "2027-03-05", ""), false);
  assert.equal(cmp("notes", "x", "y"), null, "a field the scorer doesn't know isn't scored");
});

test("scorer v1 is frozen: the same answers always score the same", () => {
  const cases = FIXTURES.map(f => ev.buildCase({ caseId: `sy_${f.id}`, cls: "synthetic", input: { raw: f.raw, eventId: `evt_fixture_${f.id}` },
    expected: { fields: Object.fromEntries(Object.entries(f.expected).map(([k, v]) => [k, { verdict: "fixture", value: v }])) }, createdAt: "x" }));
  // Deliberately imperfect answers: every other field dropped, times as written.
  const results = cases.map(c => ev.scoreCase("map-v1", c, Object.fromEntries(Object.entries(ev.scoredFields(c)).filter((_, i) => i % 2 === 0)
    .map(([k, v]) => [k, /Time$/.test(k) && v ? `${Number(v.slice(0, 2)) % 12 || 12}:${v.slice(3)} ${Number(v.slice(0, 2)) >= 12 ? "PM" : "AM"}` : v]))));
  assert.equal(ev.scoreHash(results), GOLDEN_V1, "map-v1's behaviour changed: add map-v2 instead of editing map-v1");
});
const GOLDEN_V1 = "d43f33c454feef94ff6b9e7df527456997c3ec402ddd58f1a7e55f78ae70126d";

// ── Cases: classes and field-level validation ──────────────────────────────
test("approving an item doesn't make every field ground truth: only fields you mark", () => {
  const saved = { type: "flight", date: "2026-12-20", airline: "Example Air", fromCity: "JFK", toCity: "LHR" };
  const expected = ev.expectedFromValidation(saved, { date: "correct", airline: { verdict: "corrected", value: "Other Air" }, toCity: "incorrect", fromCity: "unsure" });
  const c = ev.buildCase({ caseId: "gt_1", cls: "ground_truth", input: { raw: {}, eventId: "e" }, expected, createdAt: "x", validation: { by: "owner", at: "x", decisionId: "d" } });
  assert.deepEqual(ev.scoredFields(c), { date: "2026-12-20", airline: "Other Air" });
  const r = ev.scoreCase("map-v1", c, saved);
  assert.equal(r.scored, 2);
  assert.equal(r.hit, 1, "the saved airline was wrong; the corrected value is what counts");
  assert.throws(() => ev.expectedFromValidation(saved, { airline: { verdict: "corrected" } }), /needs its value/);
  assert.throws(() => ev.expectedFromValidation(saved, { airline: "probably" }), /unknown verdict/);
  assert.throws(() => ev.expectedFromValidation(saved, { secretField: "correct" }), /unknown field/);
});

test("ground truth needs the owner; other classes can't carry a validation", () => {
  const base = { caseId: "c", input: { raw: {}, eventId: "e" }, expected: { fields: {} }, createdAt: "x" };
  assert.throws(() => ev.buildCase({ ...base, cls: "ground_truth" }), /owner's validation/);
  assert.throws(() => ev.buildCase({ ...base, cls: "ground_truth", validation: { by: "automatic" } }), /owner's validation/);
  assert.throws(() => ev.buildCase({ ...base, cls: "historical", validation: { by: "owner" } }), /only ground truth/);
});

test("a dataset holds one class: historical or synthetic cases can't reach the ground-truth score", () => {
  const gt = ev.buildCase({ caseId: "gt_1", cls: "ground_truth", input: { raw: {}, eventId: "e" }, expected: { fields: {} }, createdAt: "x", validation: { by: "owner" } });
  const hi = ev.buildCase({ caseId: "hi_1", cls: "historical", input: { raw: {}, eventId: "e" }, expected: { fields: {} }, createdAt: "x" });
  assert.throws(() => ev.datasetVersion({ datasetId: "map-ground_truth", version: 1, cases: [gt, hi], scorer: "map-v1", createdAt: "x" }), /takes ground_truth only/);
  assert.equal(ev.datasetVersion({ datasetId: "map-ground_truth", version: 1, cases: [gt], scorer: "map-v1", createdAt: "x" }).count, 1);
});

test("a case is content-hashed: a changed input, expectation or attachment no longer verifies", () => {
  const c = ev.buildCase({ caseId: "hi_1", cls: "historical", input: { raw: { vendor: "A" }, eventId: "e" }, expected: { fields: { date: { verdict: "unverified", value: "2026-01-01" } } },
    attachments: [{ key: "eval/hi_1/source.pdf", versionId: "v1", sha256: "a".repeat(64) }], createdAt: "x" });
  assert.equal(ev.verifyCase(c), true);
  for (const tamper of [x => { x.input.raw.vendor = "B"; }, x => { x.expected.fields.date.value = "2026-01-02"; }, x => { x.attachments[0].sha256 = "b".repeat(64); }, x => { x.heldOut = true; }]) {
    const t = structuredClone(c); tamper(t);
    assert.equal(ev.verifyCase(t), false);
    assert.throws(() => ev.datasetVersion({ datasetId: "map-historical", version: 1, cases: [t], scorer: "map-v1", createdAt: "x" }), /content hash/);
  }
});

// ── Small numbers ──────────────────────────────────────────────────────────
test("too few cases: the score says insufficient evidence, with its interval", () => {
  const r = (id, hit, n) => ({ caseId: id, scored: n, hit, fields: [], heldOut: false });
  const few = ev.stats([r("a", 5, 5), r("b", 4, 5), r("c", 5, 5)]);
  assert.equal(few.verdict, "insufficient");
  assert.match(few.why, /3 cases; at least 30/);
  assert.ok(few.ci95[0] < 0.75 && few.ci95[1] > 0.95, "a wide interval, not a bare 93%");
  const many = ev.stats(Array.from({ length: 30 }, (_, i) => r(`c${i}`, 9, 10)));
  assert.equal(many.verdict, "ok");
  assert.equal(ev.stats([]).verdict, "no_cases");
  assert.equal(ev.stats([r("a", 1, 1)], { minCases: 1 }).verdict, "ok", "the minimum is configurable");
});

test("comparing two models: too few paired cases is insufficient, not a winner", () => {
  const rs = (scores) => scores.map((h, i) => ({ caseId: `c${i}`, scored: 10, hit: h, fields: [] }));
  const small = ev.compare(rs([5, 5, 5, 5, 5]), rs([9, 9, 9, 9, 9]));
  assert.equal(small.verdict, "insufficient");
  const big = ev.compare(rs(Array(40).fill(5)), rs(Array(40).fill(9)));
  assert.equal(big.verdict, "b_better");
  assert.ok(big.p < 0.001);
  const tie = ev.compare(rs(Array(40).fill(7)), rs(Array.from({ length: 40 }, (_, i) => i % 2 ? 8 : 6)));
  assert.equal(tie.verdict, "no_clear_difference");
});

// ── Store: datasets ────────────────────────────────────────────────────────
test("a published dataset version is immutable; a change is a new version", async () => {
  const w = world();
  const v1 = await w.store.publish({ datasetId: "map-synthetic" });
  assert.equal(v1.dataset.version, 1);
  assert.equal(v1.dataset.count, FIXTURES.length);
  assert.equal((await w.store.publish({ datasetId: "map-synthetic" })).unchanged, true, "nothing changed, no new version");
  const before = structuredClone(w.intelT.get(`${PK}|EVALSET#map-synthetic#V#0001`));
  w.approved("a");
  await w.store.historical({ n: 5 });
  const h1 = await w.store.publish({ datasetId: "map-historical" });
  assert.equal(h1.dataset.version, 1);
  w.approved("b");
  await w.store.historical({ n: 5 });
  assert.equal((await w.store.publish({ datasetId: "map-historical" })).dataset.version, 2);
  assert.deepEqual(w.intelT.get(`${PK}|EVALSET#map-synthetic#V#0001`), before);
  assert.equal(ev.verifyDataset(await w.store.dataset("map-historical", 1)), true);
  assert.equal((await w.store.dataset("map-historical", 1)).count, 1, "v1 still lists only the case it was published with");
  assert.equal((await w.store.handle("POST", "/pending/eval/publish", { datasetId: "map-ground_truth" })).status, 400, "no validated cases yet: refused, not an empty v1");
});

test("a changed synthetic fixture is refused rather than silently rewritten", async () => {
  const w = world();
  await w.store.syncFixtures();
  const k = `${PK}|EVALCASE#sy_${FIXTURES[0].id}`;
  w.intelT.get(k).contentHash = "0".repeat(64);
  await assert.rejects(w.store.syncFixtures(), /changed since it was stored/);
});

test("nothing evaluation keeps carries the table's expiry, except saved answers under a retention you set", async () => {
  for (const retentionDays of [null, 90]) {
    const w = world({ retentionDays });
    w.setAnswer(perfect);
    w.approved("a", { pdf: true });
    await w.store.handle("POST", "/pending/eval/cases", { itemId: "a", fields: { date: "correct" } });
    await w.store.historical({ n: 5 });
    await w.store.publish({ datasetId: "map-synthetic" });
    const run = (await w.store.startRun({ mode: "infer", datasetId: "map-synthetic", model: "haiku" })).body;
    await w.store.runInfer({ runId: run.runId });
    await w.store.rescore({ sourceRunId: run.runId });
    for (const it of w.intelT.values()) {
      if (it.SK.startsWith("EVALOUT#")) assert.equal(it.expiresAt != null, retentionDays != null, it.SK);
      else assert.equal(it.expiresAt, undefined, it.SK);
    }
  }
});

// ── Store: validation ──────────────────────────────────────────────────────
test("validating is an owner decision, journaled first; it never becomes evidence", async () => {
  const w = world();
  w.approved("a", { pdf: true, saved: { airline: "Wrong Air" } });
  const res = await w.store.handle("POST", "/pending/eval/cases", { itemId: "a", fields: { date: "correct", airline: { verdict: "corrected", value: "Example Air" }, toCity: "unsure" } });
  assert.equal(res.status, 201);
  const c = w.intelT.get(`${PK}|EVALCASE#${res.body.caseId}`);
  assert.equal(c.class, "ground_truth");
  assert.equal(c.validation.by, "owner");
  assert.equal(c.validation.decisionId, w.decisions[0].decisionId);
  assert.equal(c.origin.approvalDecisionId, "d_approval");
  assert.deepEqual(w.decisions.map(d => [d.action, d.outcome, d.actor, d.trusted]), [["eval-validate", "validated", "owner", true]]);
  assert.equal(evidence.eligible({ ...w.decisions[0], evidence: { historyKey: "k" } }), false, "a validation is not a vote");
  assert.equal(ev.verifyCase(c), true);
  assert.equal((await w.store.handle("POST", "/pending/eval/cases", { itemId: "a", fields: { date: "correct" } })).status, 409, "once per item");
  assert.equal((await w.store.handle("POST", "/pending/eval/cases", { itemId: "nope", fields: { date: "correct" } })).status, 404);
});

test("journal down: no ground truth is written", async () => {
  const w = world();
  w.approved("a");
  w.intel.breakJournal = true;
  const res = await w.store.handle("POST", "/pending/eval/cases", { itemId: "a", fields: { date: "correct" } });
  assert.equal(res.status, 503);
  assert.equal(itemsWith(w.intelT, "EVALCASE#").length, 0);
});

test("a case's attachments outlive the Inbox item, with version and SHA-256", async () => {
  const w = world();
  w.approved("a", { pdf: true });
  const { body } = await w.store.handle("POST", "/pending/eval/cases", { itemId: "a", fields: { date: "correct" } });
  w.pendingT.clear();
  w.objects.delete("pending_/a.pdf");
  const c = w.intelT.get(`${PK}|EVALCASE#${body.caseId}`);
  const a = c.attachments[0];
  assert.equal(a.key, `eval/${body.caseId}/source.pdf`);
  const copy = w.objects.get(a.key).find(v => v.VersionId === a.versionId);
  assert.ok(copy, "the exact version recorded is there");
  assert.equal(require("crypto").createHash("sha256").update(copy.Body).digest("hex"), a.sha256);
  assert.equal(ev.verifyCase(c), true);
});

test("held-out cases are scored, never shown for development", async () => {
  const w = world();
  w.approved("a"); w.approved("b");
  const held = (await w.store.handle("POST", "/pending/eval/cases", { itemId: "a", fields: { date: "correct" }, heldOut: true })).body;
  const open = (await w.store.handle("POST", "/pending/eval/cases", { itemId: "b", fields: { date: "correct" } })).body;
  assert.equal((await w.store.handle("GET", `/pending/eval/cases/${held.caseId}`)).status, 403);
  assert.equal((await w.store.handle("GET", `/pending/eval/cases/${open.caseId}`)).status, 200);
  const d = (await w.store.publish({ datasetId: "map-ground_truth" })).dataset;
  assert.equal(d.heldOut, 1);
  w.setAnswer((raw, id) => JSON.stringify({ id, date: "2026-12-20" }));
  const run = (await w.store.startRun({ mode: "infer", datasetId: "map-ground_truth", model: "sonnet" })).body;
  await w.store.runInfer({ runId: run.runId });
  const s = (await w.store.handle("GET", `/pending/eval/runs/${run.runId}`)).body.summary;
  assert.equal(s.heldOut.cases, 1);
  assert.equal(s.development.cases, 1);
  assert.equal(s.all.cases, 2);
  assert.equal(ev.usableForDevelopment({ heldOut: true }), false);
  // The guard every future prompt-example builder calls.
  assert.throws(() => ev.developmentOnly([open, held]), new RegExp(held.caseId));
  assert.deepEqual(ev.developmentOnly([open]), [open]);
});

// ── Store: runs ────────────────────────────────────────────────────────────
test("an infer run records its manifest, latency and cost; a rescore reproduces it exactly", async () => {
  const w = world();
  w.setAnswer((raw, id, n) => n % 3 ? perfect(raw, id) : "not json");
  await w.store.publish({ datasetId: "map-synthetic" });
  const started = await w.store.handle("POST", "/pending/eval/runs", { mode: "infer", datasetId: "map-synthetic", model: "haiku", repeats: 2 });
  assert.equal(started.status, 202);
  assert.deepEqual(w.invoked, [{ evalRun: { runId: started.body.runId } }]);
  await w.store.runInfer({ runId: started.body.runId });
  const run = w.intelT.get(`${PK}|EVALRUN#${started.body.runId}`);
  assert.equal(run.status, "done");
  const m = run.manifest;
  assert.equal(m.mode, "infer");
  assert.equal(m.model.id, MODELS.haiku.id);
  assert.equal(m.prompt.version, "map@test");
  assert.equal(m.prompt.templateHash.length, 64);
  assert.equal(m.params.temperature, 0);
  assert.equal(m.scorer, "map-v1");
  assert.equal(m.datasetHash, (await w.store.dataset("map-synthetic", 1)).hash);
  const { buildId } = require("./buildinfo");
  assert.deepEqual(m.code, { commit: process.env.SOURCE_COMMIT || null, dirty: null, buildId: buildId() }, "the code that ran: commit and build id");
  assert.match(m.code.buildId, /^[0-9a-f]{64}$/);
  assert.equal(run.summary.cost.calls, FIXTURES.length * 2);
  assert.ok(run.summary.latency.meanMs > 0);
  assert.ok(run.summary.distribution, "repeats are reported as a distribution");
  assert.equal(run.summary.all.verdict, "insufficient", `${FIXTURES.length} fixtures are too few for a headline score`);
  const out = itemsWith(w.intelT, `EVALOUT#${started.body.runId}#`)[0];
  assert.equal(out.call.modelId, MODELS.haiku.id);
  assert.equal(out.outputHash.length, 64);
  const re = await w.store.rescore({ sourceRunId: started.body.runId });
  assert.equal(re.manifest.mode, "rescore");
  assert.deepEqual(re.manifest.sourceCode, m.code, "a rescore names the code that made the answers, and its own");
  assert.equal(re.manifest.code.buildId, m.code.buildId);
  assert.equal(re.summary.scoreHash, run.summary.scoreHash);
  assert.equal(re.reproduces, true);
  assert.equal(w.calls.length, FIXTURES.length * 2, "rescoring called no model");
  const again = await w.store.rescore({ sourceRunId: started.body.runId });
  assert.equal(again.summary.scoreHash, re.summary.scoreHash);
  const mixed = await w.store.handle("GET", "/pending/eval/compare", {}, { a: started.body.runId, b: re.runId });
  assert.equal(mixed.status, 400, "fresh answers and saved answers are never compared");
});

test("an infer run near the time limit saves what it has and resumes without repeating calls", async () => {
  const w = world();
  w.setAnswer(perfect);
  await w.store.publish({ datasetId: "map-synthetic" });
  const { body } = await w.store.startRun({ mode: "infer", datasetId: "map-synthetic", model: "sonnet" });
  let left = 5;
  const ctx = { getRemainingTimeInMillis: () => (left-- > 0 ? 120000 : 1000) };
  const first = await w.store.runInfer({ runId: body.runId }, ctx);
  assert.equal(first.resumed, true);
  assert.equal(w.invoked.length, 2);
  await w.store.runInfer({ runId: body.runId });
  assert.equal(w.calls.length, FIXTURES.length, "each case asked once");
  assert.equal(w.intelT.get(`${PK}|EVALRUN#${body.runId}`).status, "done");
});

test("a run's size is bounded, and only listed models run", async () => {
  const w = world();
  await w.store.publish({ datasetId: "map-synthetic" });
  assert.equal((await w.store.handle("POST", "/pending/eval/runs", { mode: "infer", datasetId: "map-synthetic", model: "gpt-x" })).status, 400);
  assert.equal((await w.store.handle("POST", "/pending/eval/runs", { mode: "infer", datasetId: "map-historical", model: "sonnet" })).status, 404);
  const r = await w.store.handle("POST", "/pending/eval/runs", { mode: "infer", datasetId: "map-synthetic", model: "sonnet", repeats: 99 });
  assert.equal(r.body.manifest.repeats, ev.DEFAULTS.maxRepeats);
});

// ── Store: erasure ─────────────────────────────────────────────────────────
test("erasing a case removes it, its attachments and saved answers, and publishes a version without it", async () => {
  const w = world();
  w.setAnswer((raw, id) => JSON.stringify({ id, date: "2026-12-20" }));
  w.approved("a", { pdf: true }); w.approved("b");
  const a = (await w.store.handle("POST", "/pending/eval/cases", { itemId: "a", fields: { date: "correct" } })).body;
  await w.store.handle("POST", "/pending/eval/cases", { itemId: "b", fields: { date: "correct" } });
  const v1 = (await w.store.publish({ datasetId: "map-ground_truth" })).dataset;
  const run = (await w.store.startRun({ mode: "infer", datasetId: "map-ground_truth", model: "sonnet" })).body;
  await w.store.runInfer({ runId: run.runId });
  const res = await w.store.handle("POST", `/pending/eval/cases/${a.caseId}/erase`, {});
  assert.equal(res.status, 200);
  assert.equal(w.intelT.has(`${PK}|EVALCASE#${a.caseId}`), false);
  assert.equal([...w.objects.keys()].some(k => k.startsWith(`eval/${a.caseId}/`)), false, "every version of the copy is gone");
  assert.equal(itemsWith(w.intelT, "EVALOUT#").some(o => o.caseId === a.caseId), false);
  const tomb = w.intelT.get(`${PK}|EVALERASED#${a.caseId}`);
  assert.deepEqual(Object.keys(tomb).sort(), ["PK", "SK", "caseId", "class", "decisionId", "erasedAt", "hash"], "ids and hash only");
  assert.equal(res.body.republished[0].version, 2);
  const v2 = await w.store.dataset("map-ground_truth", 2);
  assert.equal(v2.cases.some(x => x.caseId === a.caseId), false, "an erased case can't appear in a new version");
  assert.equal((await w.store.dataset("map-ground_truth", 1)).hash, v1.hash, "the old version is untouched (ids and hashes only)");
  assert.deepEqual(w.decisions.map(d => d.action), ["eval-validate", "eval-validate", "eval-erase"]);
  const re = await w.store.rescore({ sourceRunId: run.runId });
  assert.equal(re.summary.erased, 1);
  assert.equal(re.reproduces, null, "a run whose cases were erased since can't claim to reproduce");
  assert.equal((await w.store.handle("POST", `/pending/eval/cases/${a.caseId}/erase`, {})).status, 404);
  await w.store.syncFixtures();
  assert.equal((await w.store.handle("POST", `/pending/eval/cases/sy_${FIXTURES[0].id}/erase`, {})).status, 400, "a fixture is removed in code, not erased");
});

test("the candidates list shows approved items not yet validated, field by field", async () => {
  const w = world();
  w.approved("a"); w.approved("b");
  await w.store.handle("POST", "/pending/eval/cases", { itemId: "a", fields: { date: "correct" } });
  const { body } = await w.store.handle("GET", "/pending/eval/candidates");
  assert.deepEqual(body.candidates.map(c => c.itemId), ["b"]);
  assert.ok(body.candidates[0].fields.some(f => f.field === "flightNumber" && f.value === "EX 1"));
  const o = (await w.store.handle("GET", "/pending/eval")).body;
  assert.equal(o.datasets.find(d => d.class === "ground_truth").cases, 1);
  assert.equal(o.datasets.find(d => d.class === "ground_truth").unpublished, 1);
  assert.equal(o.datasets.find(d => d.class === "synthetic").unpublished, FIXTURES.length);
});

// ── Routing (task "route", route-v1) ───────────────────────────────────────
test("routing cases come from applied corrections: field-specific, held out, scored by a deterministic replay", async () => {
  const w = world();
  // An applied correction: its journal decision, and the bill carrying it.
  w.intelT.set(`${PK}|DECISION#2026-12-11T19:00:00.000Z#d_fc1`, { PK, SK: "DECISION#2026-12-11T19:00:00.000Z#d_fc1", decisionId: "d_fc1", category: "finance",
    action: "finance-correction", actor: "owner", decidedAt: "2026-12-11T19:00:00.000Z",
    result: { id: "fc-test-line", accountId: "acct_x", billId: "b1", before: { accountNumber: "Old line" }, after: { accountNumber: "New line" } } });
  w.mainT.set(`${PK}|EVENT#acct_x`, { PK, SK: "EVENT#acct_x", data: { id: "acct_x", type: "utility_account", billHistory: [
    { id: "b1", statementDate: "2026-11-20", accountNumber: "New line", totalAmount: 19.99, corrections: [{ id: "fc-test-line", decisionId: "d_fc1" }] }] } });
  w.pendingT.set("p|src-1", { PK: "p", SK: "src-1", id: "src-1", status: "approved", title: "Example — Renewal", raw_json: JSON.stringify({ vendor: "Example", amount_due: 19.99 }) });
  let answer = { accountId: "acct_x", line: "Old line", totalAmount: 19.99 };
  const s = w.make({ router: async () => answer });
  assert.equal((await s.handle("POST", "/pending/eval/route-cases", { correctionId: "fc-nope-nope", sourceItemId: "src-1" })).status, 404);
  assert.equal((await s.handle("POST", "/pending/eval/route-cases", { correctionId: "fc-test-line", sourceItemId: "gone" })).status, 404);
  const made = await s.handle("POST", "/pending/eval/route-cases", { correctionId: "fc-test-line", sourceItemId: "src-1" });
  assert.equal(made.status, 201);
  const c = w.intelT.get(`${PK}|EVALCASE#gt_route_test-line`);
  assert.deepEqual([c.task, c.class, c.heldOut, c.validation.decisionId], ["route", "ground_truth", true, "d_fc1"]);
  assert.deepEqual(c.expected.fields, { accountId: { verdict: "correct", value: "acct_x" }, line: { verdict: "corrected", value: "New line" },
    totalAmount: { verdict: "correct", value: 19.99 } }, "field-specific: what the correction changed, and what it confirmed");
  assert.equal(w.decisions.at(-1).action, "eval-route-case");
  assert.equal(evidence.eligible(w.decisions.at(-1)), false, "never evidence");
  assert.equal((await s.handle("GET", "/pending/eval/cases/gt_route_test-line")).status, 403, "held out: never shown for development");
  assert.equal((await s.handle("POST", "/pending/eval/route-cases", { correctionId: "fc-test-line", sourceItemId: "src-1" })).status, 409);
  // The route dataset holds only route cases; the map datasets never see them.
  const pub = (await s.publish({ datasetId: "route-ground_truth" })).dataset;
  assert.deepEqual([pub.count, pub.scorer, pub.heldOut], [1, "route-v1", 1]);
  assert.equal((await s.handle("POST", "/pending/eval/publish", { datasetId: "map-ground_truth" })).status, 400, "no map ground truth from a route case");
  const ov = await s.overview();
  assert.deepEqual(ov.datasets.find(d => d.datasetId === "route-ground_truth").cases, 1);
  assert.equal(ov.datasets.find(d => d.datasetId === "map-ground_truth").cases, 0);
  // A route run: the planner's answer, scored field by field.
  const run = (await s.handle("POST", "/pending/eval/runs", { mode: "route", datasetId: "route-ground_truth" })).body;
  assert.deepEqual([run.manifest.mode, run.manifest.scorer, run.summary.all.fields, run.summary.all.hit, run.summary.all.verdict], ["route", "route-v1", 3, 2, "insufficient"]);
  assert.match(run.manifest.code.buildId, /^[0-9a-f]{64}$/);
  assert.equal(run.summary.heldOut.cases, 1);
  const re = await s.rescore({ sourceRunId: run.runId });
  assert.equal(re.reproduces, true, "a route run's saved answers rescore exactly");
  answer = { accountId: "acct_x", line: "New line", totalAmount: -19.99 };
  const run2 = (await s.handle("POST", "/pending/eval/runs", { mode: "route", datasetId: "route-ground_truth" })).body;
  assert.equal(run2.summary.all.hit, 2, "the sign of an amount matters");
  assert.equal(ev.scoreCase("route-v1", c, { accountId: "acct_x", line: "new line", totalAmount: 19.99 }).hit, 3, "lines compare as names");
});
