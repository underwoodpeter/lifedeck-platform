// RECORDS_LIVE_TABLE=tripdeck node --test cdk/lambda/test_records_live.js --
// record integrity (records.js) against real DynamoDB: conditional writes,
// transactions and their cancellation reasons as the service evaluates them,
// not as a stand-in does. Synthetic records only, in a partition of their
// own (USER#synthetic-integrity-<run>) that no person owns; every item
// written is deleted at the end, and each carries expiresAt (the table's TTL)
// as a backstop. Skipped unless RECORDS_LIVE_TABLE is set; needs
// @aws-sdk/client-dynamodb resolvable (the Lambda runtime has it; locally,
// NODE_PATH to an install of it) and AWS credentials.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

const TABLE = process.env.RECORDS_LIVE_TABLE;
const skip = !TABLE && "RECORDS_LIVE_TABLE not set";
let sdk, dynamo, records, toAttr;
if (!skip) {
  sdk = require("@aws-sdk/client-dynamodb");
  dynamo = new sdk.DynamoDBClient({});
  records = require("./records");
  ({ toAttr } = require("./journal"));
}
const U = `synthetic-integrity-${crypto.randomBytes(4).toString("hex")}`;
const PK = `USER#${U}`;
const ttl = String(Math.floor(Date.now() / 1000) + 2 * 86400);
// Every write of this test carries expiresAt: a wrapper that adds it to Puts.
const withTtl = () => ({ send: c => {
  const add = it => it && it.PK?.S === PK ? { ...it, expiresAt: { N: ttl } } : it;
  if (c instanceof sdk.PutItemCommand) c.input.Item = add(c.input.Item);
  if (c instanceof sdk.TransactWriteItemsCommand) for (const op of c.input.TransactItems) if (op.Put) op.Put.Item = add(op.Put.Item);
  return dynamo.send(c);
} });
const fixedNow = () => "2026-12-13T12:00:00.000Z";
const store = () => records.store({ dynamo: withTtl(), table: TABLE, now: fixedNow });
const decision = id => ({ decisionId: id, put: { TableName: TABLE, Item: { PK: { S: PK }, SK: { S: `DECISION#${id}` }, decisionId: { S: id }, expiresAt: { N: ttl } },
  ConditionExpression: "attribute_not_exists(PK)" } });
const code = c => e => e.code === c;

test.after(async () => {
  if (skip) return;
  if (!PK.startsWith("USER#synthetic-integrity-")) throw new Error("refusing to clean anything but the synthetic partition");
  const r = await dynamo.send(new sdk.QueryCommand({ TableName: TABLE, KeyConditionExpression: "PK = :pk", ExpressionAttributeValues: { ":pk": { S: PK } }, ConsistentRead: true }));
  for (const it of r.Items || []) await dynamo.send(new sdk.DeleteItemCommand({ TableName: TABLE, Key: { PK: it.PK, SK: it.SK } }));
  const left = await dynamo.send(new sdk.QueryCommand({ TableName: TABLE, KeyConditionExpression: "PK = :pk", ExpressionAttributeValues: { ":pk": { S: PK } }, ConsistentRead: true }));
  console.log(`live test: ${r.Items?.length || 0} synthetic items written and deleted; ${left.Items?.length || 0} left`);
});

test("live: same-millisecond updates from one version, exactly one lands; a legacy record's first writes too", { skip }, async () => {
  const R = store();
  const { v } = await R.create(U, "EVENT", "e_live", { type: "note", title: "Synthetic" }, { idem: "c1" });
  const out = await Promise.allSettled(Array.from({ length: 5 }, (_, i) => R.update(U, "EVENT", "e_live", { type: "note", title: `device ${i}` }, v)));
  assert.equal(out.filter(o => o.status === "fulfilled").length, 1);
  assert.ok(out.filter(o => o.status === "rejected").every(o => o.reason.code === "changed"));
  await dynamo.send(new sdk.PutItemCommand({ TableName: TABLE, Item: { PK: { S: PK }, SK: { S: "EVENT#e_legacy" }, data: toAttr({ id: "e_legacy", type: "note" }),
    updatedAt: { S: "2026-11-13T20:16:17.572Z" }, expiresAt: { N: ttl } } }));
  const tok = "u.2026-11-13T20:16:17.572Z";
  const legacy = await Promise.allSettled([R.update(U, "EVENT", "e_legacy", { type: "note", t: 1 }, tok), R.update(U, "EVENT", "e_legacy", { type: "note", t: 2 }, tok)]);
  assert.equal(legacy.filter(o => o.status === "fulfilled").length, 1);
});

test("live: a create retried after a lost response returns the same record; another create of the id is refused", { skip }, async () => {
  const R = store();
  const a = await R.create(U, "EVENT", "e_idem", { type: "task" }, { idem: "k1" });
  const b = await R.create(U, "EVENT", "e_idem", { type: "task" }, { idem: "k1" });
  assert.deepEqual([b.v, b.repeated], [a.v, true]);
  await assert.rejects(R.create(U, "EVENT", "e_idem", { type: "task" }, { idem: "k2" }), code("exists"));
});

test("live: deletion and its marker in one transaction; stale edits, creates and automation get 410; delete racing an edit, one wins", { skip }, async () => {
  const R = store();
  for (const id of ["n_lamp", "n_appl", "n_dupups"]) {
    const { v } = await R.create(U, "EVENT", id, { type: "note", kind: "thing" }, { idem: id });
    await R.remove(U, "EVENT", id, v, { by: "owner", via: "app" });
    assert.ok((await R.marker(U, "EVENT", id)).deletedAt);
    await assert.rejects(R.update(U, "EVENT", id, { type: "note" }, v), code("deleted"));
    await assert.rejects(R.create(U, "EVENT", id, { type: "note" }, { idem: `q${id}` }), code("deleted"));
    await assert.rejects(R.mutate(U, "EVENT", id, d => ({ ...d, x: 1 })), code("deleted"));
  }
  const { v } = await R.create(U, "EVENT", "e_race", { type: "note" }, { idem: "r" });
  const race = await Promise.allSettled([R.remove(U, "EVENT", "e_race", v, { by: "owner" }), R.update(U, "EVENT", "e_race", { type: "note", late: true }, v)]);
  assert.equal(race.filter(o => o.status === "fulfilled").length, 1);
  const cur = await R.read(U, "EVENT", "e_race"), m = await R.marker(U, "EVENT", "e_race");
  assert.ok(cur ? !m : !!m, "edited and present, or deleted and marked: never both, never neither");
});

test("live: restore and erasure: one restore of two, all-or-nothing with its journal entry, never after an erasure", { skip }, async () => {
  const R = store();
  const { v } = await R.create(U, "EVENT", "e_rs", { type: "note" }, { idem: "c" });
  await R.remove(U, "EVENT", "e_rs", v, { by: "owner" });
  // A journal entry that can't be written cancels the whole restore.
  await dynamo.send(new sdk.PutItemCommand({ TableName: TABLE, Item: { PK: { S: PK }, SK: { S: "DECISION#d_taken" }, expiresAt: { N: ttl } } }));
  await assert.rejects(R.restore(U, "EVENT", "e_rs", { type: "note" }, { decision: decision("d_taken") }));
  assert.equal(await R.read(U, "EVENT", "e_rs"), null, "no record without its journal entry");
  const two = await Promise.allSettled([R.restore(U, "EVENT", "e_rs", { type: "note" }, { decision: decision("d_a") }), R.restore(U, "EVENT", "e_rs", { type: "note" }, { decision: decision("d_b") })]);
  assert.equal(two.filter(o => o.status === "fulfilled").length, 1);
  await R.erase(U, "EVENT", "e_rs", { decision: decision("d_erase") });
  await assert.rejects(R.restore(U, "EVENT", "e_rs", { type: "note" }, { decision: decision("d_c") }), code("erased"));
  await assert.rejects(R.create(U, "EVENT", "e_rs", { type: "note" }, { idem: "z" }), code("erased"));
  assert.equal(await R.read(U, "EVENT", "e_rs"), null);
});

test("live: eight bill filings at once on one account: all land, once each", { skip }, async () => {
  const R = store();
  await R.create(U, "EVENT", "e_acct", { type: "utility_account", billHistory: [] }, { idem: "a" });
  const file = id => R.mutate(U, "EVENT", "e_acct", d => (d.billHistory || []).some(b => b.id === id) ? null : { ...d, billHistory: [...(d.billHistory || []), { id }] });
  await Promise.all(["b1", "b2", "b3", "b4", "b5", "b6", "b7", "b8", "b1", "b4"].map(file));
  assert.deepEqual((await R.read(U, "EVENT", "e_acct")).data.billHistory.map(b => b.id).sort(), ["b1", "b2", "b3", "b4", "b5", "b6", "b7", "b8"]);
});
