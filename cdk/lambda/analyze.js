// Analyze: a diagnosis and plan for an alert, so it doesn't need pasting
// into Claude by hand. Two kinds so far:
//   - "pending": an Inbox item from AWS (a Health notice like "Lambda ends
//     Node.js 22"). Facts: the item's text, plus -- for a Lambda runtime
//     notice -- every function still on that runtime and which stack owns it.
//   - "mac": the always-on Mac overloaded. Facts: its latest heartbeat
//     (load, cpu, memory, disk, and its busiest processes).
// The facts are gathered here (read-only), then a Bedrock model writes the
// plan: the Analyze task's model (Settings > AI models; Amazon Ergo, a
// reasoning model, by default) or another model picked in the app to compare. Ergo at low effort takes ~15-20 s and Claude can too, close to
// API Gateway's 29 s, so POST /ai/analyze only starts a job: the Lambda
// invokes itself asynchronously ({ analyzeJob }) and the app polls
// GET /ai/analyze/{id}. Jobs are kept in the main table under the user
// (ANALYSIS#<id>, small; nothing reads them in bulk).
const llm = require("./llm");
const { LambdaClient, InvokeCommand, ListFunctionsCommand } = require("@aws-sdk/client-lambda");
const { DynamoDBClient } = require("@aws-sdk/client-dynamodb");
const { DynamoDBDocumentClient, GetCommand, PutCommand, UpdateCommand } = require("@aws-sdk/lib-dynamodb");
const { randomUUID } = require("crypto");

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const lambda = new LambdaClient({ region: "us-east-1" });
const TABLE = process.env.TABLE_NAME;
const PENDING_TABLE = process.env.PENDING_TABLE_NAME;
const BEATS = process.env.MINI_HEARTBEAT_TABLE;

// The app's two buttons: "ergo" and "claude" (Claude Sonnet); any llm.js
// model key works too. No pick: the Analyze task's model.
const pick = async model => model === "claude" ? "sonnet" : llm.MODELS[model] ? model : llm.modelKeyFor("analyze");
// Stacks this repo deploys, to tell its functions from other projects'.
const OWN_STACKS = ["TripdeckStackV2", "TripdeckStack", "LifeDeckDemoStack", "tripdeck-"];

const SYSTEM = `You are the operations analyst for one person's AWS account and home Mac (an always-on Mac mini that runs monitoring jobs and builds their LifeDeck app, repo "Tripdeck", deployed with AWS CDK). Given an alert and facts gathered live, say what is going on and what to do. Be specific to the facts; don't pad. Name the person's own resources. If something is outside the Tripdeck repo, say so.
Reply ONLY with JSON:
{"summary":"one sentence","cause":"what is causing it","urgency":"now|soon|later|none","deadline":"YYYY-MM-DD or null","plan":["short concrete step", "..."],"fix":{"possible":true|false,"where":"Tripdeck repo | backup-workstation repo | the Mac | AWS console | other project | none","prompt":"if possible: instructions a coding agent (Claude Code, working in that repo) could follow to make the fix, ending with: test, cdk diff, and stop for review before deploying"}}`;

const stackOf = name => {
  const own = OWN_STACKS.find(s => name.startsWith(s));
  return own ? (own === "tripdeck-" ? "TripdeckStack" : own) : null;
};

async function factsFor(job) {
  if (job.topic === "mac") {
    const { Item: b } = BEATS ? await ddb.send(new GetCommand({ TableName: BEATS, Key: { device_id: "mac-mini" } })) : {};
    return [
      `ALERT: ${job.alert || "The always-on Mac is overloaded"}`,
      b ? `HEARTBEAT (${b.heartbeat_at}): load ${b.load_1m} on ${b.cpu_count} cores, cpu ${b.cpu_used_pct ?? "?"}% busy, memory ${b.mem_used_pct ?? "?"}%, disk ${b.disk_used_pct ?? "?"}%.` : "HEARTBEAT: none found.",
      b?.top_procs ? `BUSIEST PROCESSES (%cpu command):\n${b.top_procs}` : "BUSIEST PROCESSES: not reported by this heartbeat version.",
      "CONTEXT: the Mac's ~/Documents is synced to iCloud Drive and holds the code repos (node_modules, cdk.out, .git); CDK synth/deploy runs there.",
    ].join("\n");
  }
  const { Item: p } = await ddb.send(new GetCommand({ TableName: PENDING_TABLE, Key: { PK: `PENDING#${job.pendingId}`, SK: `EVENT_TYPE#${job.eventType}` } }));
  if (!p) throw new Error("Inbox item not found");
  let raw = {}; try { raw = JSON.parse(p.raw_json || "{}"); } catch { /* keep {} */ }
  const text = [raw.source_email_subject, raw.notes, raw.email_body_preview].filter(Boolean).join("\n").slice(0, 6000);
  const out = [`ALERT: ${p.title}`, `FROM: ${raw.vendor || ""} ${raw.source_email_from || ""}`.trim(), `TEXT:\n${text}`];
  // A Lambda runtime notice: every function on that runtime, and its owner.
  const rt = (text + " " + p.title).match(/\b(Node\.?js|Python)\s*(\d+(?:\.\d+)?)/i);
  if (/lambda/i.test(text + p.title) && rt) {
    const runtime = rt[1].toLowerCase().startsWith("node") ? `nodejs${rt[2].split(".")[0]}.x` : `python${rt[2]}`;
    const fns = []; let Marker;
    do {
      const page = await lambda.send(new ListFunctionsCommand({ Marker }));
      fns.push(...(page.Functions || []).filter(f => f.Runtime === runtime));
      Marker = page.NextMarker;
    } while (Marker);
    out.push(`FUNCTIONS ON ${runtime} NOW (${fns.length}):`);
    fns.forEach(f => out.push(`- ${f.FunctionName} · last modified ${String(f.LastModified).slice(0, 10)} · ${stackOf(f.FunctionName) ? `Tripdeck repo, stack ${stackOf(f.FunctionName)}` : "not from the Tripdeck repo"}${/CustomS3AutoDelete|CustomResource/.test(f.FunctionName) ? " · a CDK-generated custom resource (its runtime follows the aws-cdk-lib version on the next deploy of that stack)" : ""}`));
    if (process.env.CDK_VERSION) out.push(`REPO NOW: Tripdeck's cdk/ uses aws-cdk-lib ${process.env.CDK_VERSION}, which gives the CDK-generated custom resources ${process.env.CDK_NODE_RUNTIME || "the latest Node runtime"}. A Tripdeck function still on an older runtime was last deployed before that (its "last modified" date is its stack's last deploy that changed it), so redeploying its stack with the current repo moves it; no further CDK upgrade is needed for it.`);
  }
  return out.join("\n");
}

async function run(job) {
  const t0 = Date.now();
  const key = { PK: `USER#${job.userId}`, SK: `ANALYSIS#${job.id}` };
  try {
    const facts = await factsFor(job);
    const key = await pick(job.model), m = llm.MODELS[key];
    const r = await llm.ask("analyze", { model: key, system: SYSTEM, content: facts, maxTokens: 8000 });
    const text = r.text;
    let analysis; try { analysis = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)); } catch {
      analysis = { summary: text.slice(0, 2000) || (r.stopReason === "max_tokens" ? `${m.label} ran out of room before answering -- try again, or the other model.` : "The model returned no answer."), plan: [] };
    }
    await ddb.send(new UpdateCommand({ TableName: TABLE, Key: key,
      UpdateExpression: "SET #s = :s, analysis = :a, facts = :f, ms = :ms, tokens = :t, stopReason = :r",
      ExpressionAttributeNames: { "#s": "status" },
      ExpressionAttributeValues: { ":s": "done", ":a": analysis, ":f": facts, ":ms": Date.now() - t0, ":t": r.usage || null, ":r": r.stopReason || null } }));
  } catch (e) {
    console.error("analyze", e);
    await ddb.send(new UpdateCommand({ TableName: TABLE, Key: key,
      UpdateExpression: "SET #s = :s, #e = :e, ms = :ms", ExpressionAttributeNames: { "#s": "status", "#e": "error" },
      ExpressionAttributeValues: { ":s": "error", ":e": e.message || String(e), ":ms": Date.now() - t0 } }));
  }
}

// POST /ai/analyze {topic: "pending", pendingId, eventType} | {topic: "mac", alert}, model: ergo|claude
exports.start = async (userId, body) => {
  const { topic } = body;
  const model = await pick(body.model);
  if (!["pending", "mac"].includes(topic)) return { status: 400, body: { error: "topic must be pending or mac" } };
  if (topic === "pending" && !(body.pendingId && body.eventType)) return { status: 400, body: { error: "pendingId and eventType required" } };
  const id = randomUUID();
  const job = { id, userId, topic, model, pendingId: body.pendingId, eventType: body.eventType, alert: String(body.alert || "").slice(0, 500) };
  await ddb.send(new PutCommand({ TableName: TABLE, Item: {
    PK: `USER#${userId}`, SK: `ANALYSIS#${id}`, id, topic, model, modelLabel: llm.MODELS[model].label, status: "running",
    startedAt: new Date().toISOString() } }));
  await lambda.send(new InvokeCommand({ FunctionName: process.env.AWS_LAMBDA_FUNCTION_NAME, InvocationType: "Event",
    Payload: Buffer.from(JSON.stringify({ analyzeJob: job })) }));
  return { status: 202, body: { id, status: "running", model, modelLabel: llm.MODELS[model].label } };
};

// GET /ai/analyze/{id}
exports.get = async (userId, id) => {
  const { Item } = await ddb.send(new GetCommand({ TableName: TABLE, Key: { PK: `USER#${userId}`, SK: `ANALYSIS#${id}` } }));
  if (!Item) return { status: 404, body: { error: "Not found" } };
  const { PK, SK, ...rest } = Item;
  return { status: 200, body: rest };
};

exports.run = run;
