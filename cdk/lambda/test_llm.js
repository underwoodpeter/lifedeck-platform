// node --test cdk/lambda/test_llm.js -- the model layer (llm.js) and the
// AI models scoring (models.js), with Bedrock and DynamoDB stubbed out.
const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");

// The DynamoDB and Lambda clients come with the Lambda runtime, not this
// folder's node_modules: stand-ins that record what's sent.
const sent = [], puts = [];
let reply = () => ({ output: { message: { content: [{ text: '{"type":"flight","date":"2027-01-02"}' }] } }, usage: { inputTokens: 1000, outputTokens: 100 }, stopReason: "end_turn" });
const cmd = name => class { constructor(input) { this.input = input; this.name = name; } };
const fakes = {
  "@aws-sdk/client-bedrock-runtime": { BedrockRuntimeClient: class { async send(c) { sent.push(c.input); return reply(c.input); } }, ConverseCommand: cmd("Converse") },
  "@aws-sdk/client-dynamodb": { DynamoDBClient: class {} },
  "@aws-sdk/lib-dynamodb": { DynamoDBDocumentClient: { from: () => ({ send: async c => { puts.push(c.input); return {}; } }) },
    GetCommand: cmd("Get"), PutCommand: cmd("Put"), QueryCommand: cmd("Query"), UpdateCommand: cmd("Update"), ScanCommand: cmd("Scan") },
  "@aws-sdk/client-lambda": { LambdaClient: class { async send() { return {}; } }, InvokeCommand: cmd("Invoke") },
};
const load = Module._load;
Module._load = function (request, ...rest) { return fakes[request] || load.call(this, request, ...rest); };
process.env.TABLE_NAME = "t"; process.env.OWNER_SUB = "owner";

const llm = require("./llm");
const models = require("./models");

test("every task defaults to a model that exists", () => {
  for (const [id, t] of Object.entries(llm.TASKS)) assert.ok(llm.MODELS[t.model], id);
});

test("Anthropic-style content becomes Converse blocks", () => {
  const png = Buffer.from("png").toString("base64");
  const b = llm.toBlocks([
    { type: "image", source: { type: "base64", media_type: "image/jpg", data: png } },
    { type: "document", source: { type: "base64", media_type: "application/pdf", data: png } },
    { type: "text", text: "read these" },
  ]);
  assert.equal(b[0].image.format, "jpeg");
  assert.equal(b[0].image.source.bytes.toString(), "png");
  assert.equal(b[1].document.format, "pdf");
  assert.match(b[1].document.name, /^[A-Za-z0-9 ]+$/);
  assert.deepEqual(b[2], { text: "read these" });
  assert.deepEqual(llm.toBlocks("hi"), [{ text: "hi" }]);
});

test("ask runs the saved model for a task, with cost", async () => {
  llm.setCachedConfig({ models: { research: "haiku" }, shadow: {}, history: [] });
  sent.length = 0;
  const r = await llm.ask("research", { content: "q", maxTokens: 500, temperature: 0 });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].modelId, llm.MODELS.haiku.id);
  assert.equal(sent[0].inferenceConfig.maxTokens, 500);
  assert.equal(sent[0].inferenceConfig.temperature, 0);
  assert.equal(r.model, "haiku");
  assert.equal(r.cost, +((1000 * 1 + 100 * 5) / 1e6).toFixed(6));
});

test("a reasoning model gets its budget on top and no temperature", async () => {
  sent.length = 0;
  await llm.ask("map", { content: "q", maxTokens: 800, temperature: 0, model: "ergo" });
  assert.equal(sent[0].inferenceConfig.maxTokens, 800 + llm.MODELS.ergo.reasoning);
  assert.equal(sent[0].inferenceConfig.temperature, undefined);
  assert.ok(sent[0].additionalModelRequestFields.reasoningConfig);
});

test("a text-only model refuses images instead of sending them", async () => {
  const img = { type: "image", source: { media_type: "image/png", data: "eA==" } };
  await assert.rejects(llm.ask("scan", { content: [img, { type: "text", text: "x" }], model: "ergo" }), /images/);
});

test("a shadow runs alongside, its answer is kept but never returned", async () => {
  llm.setCachedConfig({ models: {}, shadow: { map: "ergo" }, history: [] });
  sent.length = 0; puts.length = 0;
  reply = input => ({ output: { message: { content: [{ text: input.modelId.includes("ergo") ? '{"type":"flight","date":"2027-01-03"}' : '{"type":"flight","date":"2027-01-02"}' }] } }, usage: { inputTokens: 10, outputTokens: 10 } });
  const r = await llm.ask("map", { content: "q", maxTokens: 100, ref: "p1" });
  assert.equal(sent.length, 2);
  assert.match(r.text, /01-02/);
  const row = puts.find(p => p.Item?.SK?.startsWith("LLMRUN#map#")).Item;
  assert.equal(row.ref, "p1");
  assert.equal(row.shadow.model, "ergo");
  assert.deepEqual(row.compare.diffs.map(d => d.field), ["date"]);
  assert.equal(row.compare.agree, 1);
});

// ── Retention of shadow comparisons (retention.js) ─────────────────────────
const fs = require("node:fs");
const path = require("node:path");
const retention = require("./retention");

test("a new shadow comparison expires 90 days after it was recorded", async () => {
  llm.setCachedConfig({ models: {}, shadow: { map: "ergo" }, history: [] });
  puts.length = 0;
  await llm.ask("map", { content: "q", maxTokens: 100 });
  const row = puts.find(p => p.Item?.SK?.startsWith("LLMRUN#map#")).Item;
  assert.equal(row.expiresAt, Math.floor(Date.parse(row.at) / 1000) + 90 * 86400);
  assert.ok(retention.isShadowRun(row));
});

test("the backfill touches only routine shadow comparisons, from their own recorded date, and keeps a switch's evidence", () => {
  const run = (task, at, model = "ergo", extra = {}) => ({ SK: `LLMRUN#${task}#${at}#abcde`, task, at, primary: { model: "sonnet" }, shadow: { model }, ...extra });
  const items = [
    run("extract", "2026-12-05T01:09:09.270Z"),
    run("map", "2026-12-11T13:09:25.765Z"),
    run("prompt", "2026-12-01T00:00:00.000Z"),                       // supported the switch below
    run("prompt", "2026-10-01T00:00:00.000Z"),                       // more than 30 days before it
    run("map", "2026-12-06T00:00:00.000Z", "ergo", { expiresAt: 1 }), // already set
    { SK: "LLMRUN#map#odd", task: "map", at: "2026-12-06T00:00:00.000Z" },   // not recordRun's shape
    { SK: "LLMCONFIG", models: {} }, { SK: "LLMTEST#2026-12-01#x" }, { SK: "MODELMIGRATION" }, { SK: "EVENT#e_1" },
  ];
  const history = [{ at: "2026-12-05T02:20:14.744Z", task: "prompt", kind: "model", from: "sonnet", to: "ergo" }, { at: "2026-12-05T00:58:48.678Z", task: "map", kind: "shadow", to: "ergo" }];
  const { expire, keep, report } = retention.planShadowExpiry(items, history, Date.parse("2026-12-11T00:00:00Z"));
  assert.deepEqual(expire.map(e => [e.SK.split("#")[1], new Date(e.expiresAt * 1000).toISOString()]), [
    ["extract", "2027-03-05T01:09:09.000Z"], ["map", "2027-03-11T13:09:25.000Z"], ["prompt", "2026-12-30T00:00:00.000Z"]]);
  assert.deepEqual(keep.map(k => k.why), ["supported the prompt switch to ergo on 2026-12-05", "already has an expiry", "not the shape of a shadow comparison"]);
  assert.equal(report.notShadowRuns, 4, "model settings, replay tests, migration decisions and events are never candidates");
  assert.equal(report.expiringWithin30Days, 1);
});

test("nothing but shadow comparisons can carry the main table's TTL attribute", () => {
  // Writers that may set expiresAt, and on which table: the intel table's
  // journal and evaluation answers, the shadow row in llm.js (its value from
  // retention.js), and the LLMRUN#-only backfill in pending.js. rules.js only
  // reports an authorization's expiresAt (test_rules.js checks no rule record
  // carries one). Anything else is a bug that would delete data.
  const allowed = { "journal.js": 1, "evalset.js": 1, "llm.js": 1, "pending.js": 1, "retention.js": 1, "rules.js": 1 };
  for (const f of fs.readdirSync(__dirname).filter(f => f.endsWith(".js") && !f.startsWith("test_"))) {
    const code = fs.readFileSync(path.join(__dirname, f), "utf8").split("\n").filter(l => !/^\s*\/\//.test(l)).join("\n");
    const sets = (code.match(/expiresAt(?!\w)\s*(:|=)(?!=)|SET[^"`]*\bexpiresAt\b/g) || []).length;
    if (!allowed[f]) assert.equal(sets, 0, `${f} sets expiresAt`);
  }
  const pending = fs.readFileSync(path.join(__dirname, "pending.js"), "utf8");
  for (const m of pending.matchAll(/SET expiresAt[^\n]*\n[^\n]*/g)) assert.match(m[0], /begins_with\(SK, :p\)/, "the backfill is conditional on LLMRUN#");
  assert.match(fs.readFileSync(path.join(__dirname, "llm.js"), "utf8"), /SK: `LLMRUN#\$\{task\}#[^\n]*\n[^\n]*\n[^\n]*expiresAt: expiryFor\(at\)/);
});

test("a failing shadow doesn't fail the real answer", async () => {
  reply = input => { if (input.modelId.includes("ergo")) throw new Error("throttled"); return { output: { message: { content: [{ text: "{}" }] } } }; };
  puts.length = 0;
  const r = await llm.ask("map", { content: "q" });
  assert.equal(r.model, "sonnet");
  assert.match(puts.find(p => p.Item?.SK?.startsWith("LLMRUN#")).Item.shadow.error, /throttled/);
});

test("noShadow and a forced model skip the shadow", async () => {
  reply = () => ({ output: { message: { content: [{ text: "x" }] } } });
  sent.length = 0;
  await llm.ask("map", { content: "q", noShadow: true });
  await llm.ask("map", { content: "q", model: "haiku" });
  assert.equal(sent.length, 2);
});

test("every call carries a run manifest: model id, parameters, a hash of what was sent", async () => {
  llm.setCachedConfig({ models: {}, shadow: { map: "haiku" }, history: [] });
  reply = () => ({ output: { message: { content: [{ text: "{}" }] } }, usage: { inputTokens: 5, outputTokens: 5 }, $metadata: { requestId: "req-1" } });
  sent.length = 0; puts.length = 0;
  const r = await llm.ask("map", { content: "q", maxTokens: 800, temperature: 0 });
  assert.equal(r.model, "sonnet", "the task's default model still answers");
  assert.deepEqual(sent.map(x => x.modelId).sort(), [llm.MODELS.haiku.id, llm.MODELS.sonnet.id].sort(), "and its shadow runs beside it, as before");
  for (const x of sent) assert.deepEqual(Object.keys(x).sort(), ["inferenceConfig", "messages", "modelId"], "nothing new is sent to Bedrock");
  assert.equal(r.manifest.modelId, llm.MODELS.sonnet.id);
  assert.deepEqual(r.manifest.params, { maxTokens: 800, temperature: 0, reasoning: 0, extra: null });
  assert.equal(r.manifest.requestId, "req-1");
  assert.equal(r.manifest.promptHash, llm.promptHash(undefined, [{ text: "q" }]));
  assert.notEqual(llm.promptHash(undefined, [{ text: "q" }]), llm.promptHash(undefined, [{ text: "q " }]), "one character changes the hash");
  assert.notEqual(llm.promptHash("sys", [{ text: "q" }]), llm.promptHash(undefined, [{ text: "q" }]), "so does the system text");
  const img = b => [{ image: { format: "png", source: { bytes: Buffer.from(b) } } }];
  assert.notEqual(llm.promptHash(undefined, img("a")), llm.promptHash(undefined, img("b")), "and image bytes");
  const row = puts.find(p => p.Item?.SK?.startsWith("LLMRUN#map#")).Item;
  assert.equal(row.primary.manifest.modelId, llm.MODELS.sonnet.id);
  assert.equal(row.shadow.manifest.modelId, llm.MODELS.haiku.id);
  const ergo = await llm.ask("map", { content: "q", maxTokens: 800, temperature: 0, model: "ergo" });
  assert.deepEqual(ergo.manifest.params, { maxTokens: 800 + llm.MODELS.ergo.reasoning, reasoning: llm.MODELS.ergo.reasoning, extra: llm.MODELS.ergo.extra },
    "a reasoning model's real parameters: budget on top, no temperature");
  llm.setCachedConfig({ models: {}, shadow: {}, history: [] });
});

test("compareJson ignores ids and fields empty in both", () => {
  const c = llm.compareJson('{"id":"a","cost":"$10.00","notes":null,"venueName":"Logan"}', '```json\n{"id":"b","cost":"$10","notes":"","venueName":"Logan"}```');
  assert.equal(c.total, 2);
  assert.equal(c.agree, 2);
  assert.equal(llm.compareJson("plain words", "plain  words!").same, true);
});

test("replay scoring: saved fields only, lenient on longer names", () => {
  assert.equal(models.fieldMatch(null, "x"), null);
  assert.equal(models.fieldMatch("Port Everglades Terminal 25", "Terminal 25"), true);
  assert.equal(models.fieldMatch("2027-01-02", null), false);
  const s = models.scoreCase({ type: "cruise", date: "2027-01-02", ship: "Wonder", cost: "$100" }, { type: "cruise", date: "2027-01-03", ship: "Wonder of the Seas" });
  assert.equal(s.total, 4);
  assert.equal(s.hit, 2);
  assert.deepEqual(s.miss.sort(), ["cost", "date"]);
});

test("scorecard averages agreement, time and cost per shadow model", () => {
  const at = new Date().toISOString();
  const run = (agree, error) => ({ task: "map", at, primary: { model: "sonnet", ms: 1000, cost: 0.01 },
    shadow: error ? { model: "ergo", error: "x" } : { model: "ergo", ms: 500, cost: 0.002 }, compare: error ? null : { json: true, agree, total: 4 } });
  const [s] = models.scorecard([run(4), run(2), run(0, true)]);
  assert.equal(s.runs, 3);
  assert.equal(s.errors, 1);
  assert.equal(s.agreement, 0.75);
  assert.deepEqual(s.ms, [1000, 500]);
  assert.deepEqual(s.cost, [0.01, 0.002]);
});

test("AI context never carries a hardware identifier or a secret; unmask puts your own values back into a record it makes", async () => {
  llm.setCachedConfig({ models: { quick: "haiku" }, shadow: {}, history: [] });
  sent.length = 0;
  const saved = reply;
  // The model echoes what it was given, as a record would.
  reply = input => ({ output: { message: { content: [{ text: `{"notes":"${input.messages[0].content[0].text.replace(/"/g, "'")}"}` }] } } });
  try {
    const r = await llm.ask("quick", { content: "Router S/N: SYN123456, MAC aa:bb:cc:dd:ee:ff, Wi-Fi password: hunter22", system: "IMEI 490154203237518", maxTokens: 100 });
    const seen = JSON.stringify(sent[0]);
    for (const secret of ["SYN123456", "aa:bb:cc:dd:ee:ff", "hunter22", "490154203237518"]) assert.ok(!seen.includes(secret), `the model saw ${secret}`);
    assert.match(r.text, /••••3456/, "the answer itself stays masked");
    const record = r.unmask(r.text);
    for (const v of ["SYN123456", "aa:bb:cc:dd:ee:ff", "hunter22"]) assert.ok(record.includes(v), `${v} back in your record`);
  } finally { reply = saved; }
});

test("separate AI requests never share values; images and PDFs need explicit authorization (they aren't masked)", async () => {
  llm.setCachedConfig({ models: { quick: "haiku", scan: "haiku" }, shadow: {}, history: [] });
  const saved = reply;
  reply = input => ({ output: { message: { content: [{ text: input.messages[0].content.map(b => b.text || "").join(" ") }] } } });
  try {
    const a = await llm.ask("quick", { content: "S/N: AAAA7001" }), b = await llm.ask("quick", { content: "S/N: BBBB7002" });
    assert.equal(a.unmask(b.text), b.text, "request A's values never fill request B's answer");
    assert.equal(b.unmask(b.text), "S/N: BBBB7002");
    const img = { type: "image", source: { type: "base64", media_type: "image/png", data: Buffer.from("x").toString("base64") } };
    const content = [img, { type: "text", text: "read it" }];
    const refused = e => e.status === 428 && e.needsAuthorization === "attachments";
    await assert.rejects(llm.ask("scan", { content }), refused);
    await assert.rejects(llm.ask("scan", { content, attachmentConsent: { consentId: "c1", hash: "0".repeat(64) } }), refused, "a consent for other attachments");
    await assert.rejects(llm.ask("scan", { content, attachmentConsent: { hash: llm.attachmentHash(content) } }), refused, "no consent id");
    const other = [{ ...img, source: { ...img.source, data: Buffer.from("y").toString("base64") } }];
    assert.notEqual(llm.attachmentHash(other), llm.attachmentHash(content), "bound to the bytes");
    assert.equal(llm.attachmentHash([{ type: "text", text: "no attachments" }]), null);
    sent.length = 0;
    await llm.ask("scan", { content, attachmentConsent: { consentId: "c1", hash: llm.attachmentHash(content) } });
    assert.equal(sent.length, 1, "sent only with your consent for these exact attachments");
  } finally { reply = saved; }
});
