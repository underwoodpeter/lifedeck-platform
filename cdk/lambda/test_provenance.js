// node --test cdk/lambda/test_provenance.js -- who made an Inbox decision
// comes from how pending.js was called (autoRun), never from the request:
// a body claiming auto/autoKind/summary/actor/trusted changes nothing.
// DynamoDB, S3, Lambda and Bedrock are stubbed out.
const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");

// A tiny pending table: Scan filters are matched on their expression text,
// UpdateItem calls are recorded.
let pending = [], decided = [], updates = [], settings = {};
const cmd = name => class { constructor(input) { this.input = input; this.name = name; } };
const s = v => ({ S: v });
const dynamoSend = async c => {
  if (c.name === "Scan") {
    const f = c.input.FilterExpression || "";
    if (f.includes("IN (:a, :r)")) return { Items: decided };
    if (f.startsWith("id = :id")) return { Items: pending.filter(i => i.id.S === c.input.ExpressionAttributeValues[":id"].S) };
    if (f.includes("auto_at")) return { Items: [] };
    return { Items: pending.filter(i => i.status.S === "pending_approval") };
  }
  if (c.name === "Query") return { Items: [] };
  if (c.name === "UpdateItem") { updates.push(c.input); return {}; }
  return {};
};
const fakes = {
  "@aws-sdk/client-dynamodb": { DynamoDBClient: class { send(c) { return dynamoSend(c); } },
    UpdateItemCommand: cmd("UpdateItem"), PutItemCommand: cmd("PutItem"), DeleteItemCommand: cmd("DeleteItem"), ScanCommand: cmd("Scan"), QueryCommand: cmd("Query"),
    GetItemCommand: cmd("GetItem"), TransactWriteItemsCommand: cmd("TransactWriteItems") },
  "@aws-sdk/lib-dynamodb": { DynamoDBDocumentClient: { from: () => ({ send: async c => c.name === "Get" && c.input.Key.SK === "INBOXAUTO" ? { Item: { data: { kinds: settings } } } : {} }) },
    GetCommand: cmd("Get"), PutCommand: cmd("Put"), UpdateCommand: cmd("Update"), QueryCommand: cmd("Query"), ScanCommand: cmd("Scan") },
  "@aws-sdk/client-s3": { S3Client: class { async send() { return {}; } }, GetObjectCommand: cmd("GetObject"), PutObjectCommand: cmd("PutObject") },
  "@aws-sdk/client-lambda": { LambdaClient: class { async send() { return {}; } }, InvokeCommand: cmd("Invoke") },
  "@aws-sdk/s3-request-presigner": { getSignedUrl: async () => "https://example.invalid/signed" },
  "@aws-sdk/client-bedrock-runtime": { BedrockRuntimeClient: class { async send() { throw new Error("no Bedrock in tests"); } }, ConverseCommand: cmd("Converse") },
};
const load = Module._load;
Module._load = function (request, ...rest) { return fakes[request] || load.call(this, request, ...rest); };
process.env.TABLE_NAME = "t"; process.env.PENDING_TABLE_NAME = "p"; process.env.OWNER_SUB = "owner"; process.env.INTEL_TABLE_NAME = "intel";

const pendingLambda = require("./pending");

// "Your statement is ready" with no amount: the plan is a known dismiss
// (reject) once one like it was rejected before.
const notice = (id, status) => ({
  PK: s(`PENDING#${id}`), SK: s("v1"), id: s(id), status: s(status), event_type: s("utility_bill"), vendor: s("Example Power"),
  created_at: s("2026-12-01T00:00:00Z"), ...(status === "rejected" ? { rejected_at: s("2026-12-02T00:00:00Z") } : {}),
  raw_json: s(JSON.stringify({ event_type: "utility_bill", vendor: "Example Power", amount_due: null })),
});
const reset = () => { pending = [notice("n1", "pending_approval")]; decided = [notice("old", "rejected")]; updates = []; settings = {}; };
const call = (path, body, sub = "owner") => pendingLambda.handler({
  httpMethod: "POST", path, body: JSON.stringify(body), requestContext: { authorizer: { claims: { sub } } },
});
const autoFields = u => /auto_kind|auto_summary|auto_at/.test(u.UpdateExpression);

test("a request claiming to be automatic is recorded as a plain decision", async () => {
  reset();
  const res = await call("/pending/n1/reject", { auto: true, autoKind: "dismiss", summary: "forged", actor: "automatic", trusted: true });
  assert.equal(res.statusCode, 200);
  assert.ok(updates.some(u => /rejected_at/.test(u.UpdateExpression)), "the rejection itself still happens");
  assert.ok(!updates.some(autoFields), "no review-log fields from a request body");
  assert.ok(!JSON.stringify(updates).includes("forged"));
});

test("another account's request is refused before anything runs", async () => {
  reset();
  const res = await call("/pending/n1/reject", { auto: true, autoKind: "dismiss" }, "someone-else");
  assert.equal(res.statusCode, 403);
  assert.equal(updates.length, 0);
});

test("the automatic run still lands on the review log as before", async () => {
  reset();
  settings = { dismiss: true };
  const out = await pendingLambda.handler({ autoRun: true });
  assert.equal(out.ran, 1);
  const rec = updates.find(autoFields);
  assert.ok(rec, "review-log fields written");
  assert.equal(rec.ExpressionAttributeValues[":k"].S, "dismiss");
  assert.match(rec.ExpressionAttributeValues[":s"].S, /^📭 Example Power notice with no amount/);
  assert.ok(updates.some(u => /rejected_at/.test(u.UpdateExpression)));
});

test("a direct invoke shaped like autoRun's calls is still just a request", async () => {
  reset();
  // JSON can't carry the in-process marker, whatever the payload says.
  const res = await pendingLambda.handler(JSON.parse(JSON.stringify({
    httpMethod: "POST", path: "/pending/n1/reject", body: JSON.stringify({ auto: true, autoKind: "dismiss", summary: "forged" }),
    requestContext: { authorizer: { claims: { sub: "owner" } } }, auto: { kind: "dismiss", summary: "forged" },
  })));
  assert.equal(res.statusCode, 200);
  assert.ok(!updates.some(autoFields));
});
