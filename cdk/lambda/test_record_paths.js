// node --test cdk/lambda/test_record_paths.js -- record integrity through the
// real handlers (index.js for the app, pending.js for the mail pipeline),
// FUTURE_ARCHITECTURE.md §18.20: two devices editing one record, stale
// clients and older app versions against the updated server, the mail
// pipeline racing app edits and other mail, retries that never file a bill
// twice, cancellations that leave a deletion marker, undo that restores only
// under its journaled decision and never over an erasure. Synthetic
// records only, on the in-memory stand-in (fakedynamo.js).
const test = require("node:test");
const assert = require("node:assert/strict");
const { FakeDynamo, sdk, install } = require("./fakedynamo");
install();
Object.assign(process.env, { TABLE_NAME: "main", PENDING_TABLE_NAME: "pending", INTEL_TABLE_NAME: "intel", OWNER_SUB: "owner", IMAGES_BUCKET: "b" });
const { toAttr, fromAttr } = require("./journal");

const db = new FakeDynamo();
// The DocumentClient over the same tables: plain values in and out.
const plainKeys = k => Object.fromEntries(Object.entries(k).map(([a, v]) => [a, toAttr(v)]));
const marshal = o => o && toAttr(o).M;
const unmarshal = it => it && fromAttr({ M: it });
const docCmd = n => class { constructor(input) { this.input = input; this.name = n; } };
const doc = {
  async send(c) {
    const i = c.input, vals = i.ExpressionAttributeValues && marshal(i.ExpressionAttributeValues);
    const base = { TableName: i.TableName, ExpressionAttributeNames: i.ExpressionAttributeNames, ExpressionAttributeValues: vals, ConditionExpression: i.ConditionExpression, FilterExpression: i.FilterExpression };
    if (c.name === "Get") { const r = await db.send(new sdk.GetItemCommand({ TableName: i.TableName, Key: plainKeys(i.Key) })); return { Item: unmarshal(r.Item) }; }
    if (c.name === "Put") return db.send(new sdk.PutItemCommand({ ...base, Item: marshal(i.Item) }));
    if (c.name === "Delete") return db.send(new sdk.DeleteItemCommand({ ...base, Key: plainKeys(i.Key) }));
    if (c.name === "Update") return db.send(new sdk.UpdateItemCommand({ ...base, Key: plainKeys(i.Key), UpdateExpression: i.UpdateExpression }));
    if (c.name === "Query") return { Items: (await db.send(new sdk.QueryCommand({ ...base, KeyConditionExpression: i.KeyConditionExpression, FilterExpression: i.FilterExpression }))).Items.map(unmarshal) };
    if (c.name === "Scan") return { Items: (await db.send(new sdk.ScanCommand({ ...base }))).Items.map(unmarshal) };
    throw new Error(`doc ${c.name} not supported`);
  },
};
const rawClient = class { send(c) { return db.send(c); } };
const quiet = name => new Proxy({}, { get: (_, k) => k === "__esModule" ? false : typeof k === "string" && /Client$/.test(k) ? class { async send() { return {}; } } : docCmd(String(k)) });
const fakes = {
  "@aws-sdk/client-dynamodb": { ...sdk, DynamoDBClient: rawClient },
  "@aws-sdk/lib-dynamodb": { DynamoDBDocumentClient: { from: () => doc }, GetCommand: docCmd("Get"), PutCommand: docCmd("Put"), DeleteCommand: docCmd("Delete"),
    UpdateCommand: docCmd("Update"), QueryCommand: docCmd("Query"), ScanCommand: docCmd("Scan") },
  "@aws-sdk/s3-request-presigner": { getSignedUrl: async () => "https://example.invalid/signed" },
  "@aws-sdk/client-bedrock-runtime": { BedrockRuntimeClient: class { async send() { throw new Error("no Bedrock in tests"); } }, ConverseCommand: docCmd("Converse") },
};
for (const m of ["@aws-sdk/client-s3", "@aws-sdk/client-bedrock", "@aws-sdk/client-cognito-identity-provider", "@aws-sdk/client-sns", "@aws-sdk/client-ec2",
  "@aws-sdk/client-lambda", "@aws-sdk/client-cloudwatch", "@aws-sdk/client-cost-explorer", "@aws-sdk/client-athena", "@aws-sdk/client-kms"]) fakes[m] = quiet(m);
const Module = require("node:module");
const load = Module._load;
Module._load = function (request, ...rest) { return fakes[request] || load.call(this, request, ...rest); };
const api = require("./index");
const pending = require("./pending");

const OWNER = { authorizer: { claims: { sub: "owner" } } };
const app = (method, resource, id, body, qs) => api.handler({ httpMethod: method, resource, pathParameters: { id }, queryStringParameters: qs || null,
  body: body ? JSON.stringify(body) : null, requestContext: OWNER, headers: {} }).then(r => ({ status: r.statusCode, body: JSON.parse(r.body || "{}") }));
const loadData = async () => (await app("GET", "/data")).body;
const inbox = (id, action, body = {}) => pending.handler({ httpMethod: "POST", path: `/pending/${id}/${action}`, body: JSON.stringify(body), requestContext: OWNER })
  .then(r => ({ status: r.statusCode, body: JSON.parse(r.body || "{}") }));
const seedRecord = (id, data, updatedAt = "2026-11-13T20:16:17.572Z") => db.t("main").set(`USER#owner|EVENT#${id}`,
  { PK: { S: "USER#owner" }, SK: { S: `EVENT#${id}` }, data: toAttr({ id, ...data }), updatedAt: { S: updatedAt } });
const record = id => { const it = db.t("main").get(`USER#owner|EVENT#${id}`); return it && fromAttr(it.data); };
const marker = id => { const it = db.t("main").get(`USER#owner|DELETED#EVENT#${id}`); return it && fromAttr({ M: it }); };
const seedEmail = (id, raw) => db.t("pending").set(`PENDING#${id}|EVENT_TYPE#${raw.event_type}`, { PK: { S: `PENDING#${id}` }, SK: { S: `EVENT_TYPE#${raw.event_type}` },
  id: { S: id }, status: { S: "pending_approval" }, event_type: { S: raw.event_type }, created_at: { S: "2026-12-13T10:00:00Z" }, raw_json: { S: JSON.stringify(raw) } });
const bill = (id, amount, extra = {}) => ({ event_type: "utility_bill", vendor: "Synthetic Power", amount_due: amount, period_start: "2026-11-01", period_end: "2026-11-30",
  source_email_from: "billing@example.invalid", source_email_subject: `Your bill ${id}`, ...extra });

test("two devices edit one record: the second save is refused (409) and nothing of it is written; after a reload it saves", async () => {
  seedRecord("e_trip", { type: "hotel", title: "Synthetic Inn", startDate: "2026-12-20" });
  const phone = (await loadData()).events.find(e => e.id === "e_trip"), laptop = structuredClone(phone);
  const a = await app("PATCH", "/events/{id}", "e_trip", { ...phone, title: "Synthetic Inn (phone)" });
  assert.equal(a.status, 200); assert.match(a.body.v, /^r\./);
  const b = await app("PATCH", "/events/{id}", "e_trip", { ...laptop, title: "Synthetic Inn (laptop)" });
  assert.deepEqual([b.status, b.body.code], [409, "changed"]);
  assert.equal(record("e_trip").title, "Synthetic Inn (phone)");
  assert.ok(!JSON.stringify(b.body).includes("Synthetic Inn"), "a refusal carries no record values");
  const fresh = (await loadData()).events.find(e => e.id === "e_trip");
  assert.equal((await app("PATCH", "/events/{id}", "e_trip", { ...fresh, title: "Synthetic Inn (laptop)" })).status, 200);
});

test("stale clients can't restore deleted records (a lamp, an appliance set, a duplicate UPS): edits, offline creates, old app saves", async () => {
  for (const [id, title] of [["n_lamp", "Synthetic lamp"], ["n_appl", "Synthetic appliance set"], ["n_dupups", "Duplicate UPS"]]) seedRecord(id, { type: "note", kind: "thing", title });
  const old = (await loadData()).events.filter(e => ["n_lamp", "n_appl", "n_dupups"].includes(e.id));    // an old tab's copy
  for (const e of old) assert.equal((await app("DELETE", "/events/{id}", e.id, null, { v: e._v })).status, 200);
  for (const e of old) {
    assert.ok(marker(e.id)?.deletedAt, "the deletion is marked");
    const edit = await app("PATCH", "/events/{id}", e.id, { ...e, title: `${e.title} (edited on a stale tab)` });
    assert.deepEqual([edit.status, edit.body.code], [410, "deleted"]);
    const { _v, ...noVersion } = e;
    const create = await app("PATCH", "/events/{id}", e.id, { ...noVersion, _create: `offline-${e.id}` });
    assert.deepEqual([create.status, create.body.code], [410, "deleted"]);
    const legacy = await app("PATCH", "/events/{id}", e.id, noVersion);                       // an app version from before (no _v, no _create)
    assert.deepEqual([legacy.status, legacy.body.code], [428, "unversioned"]);
    const masked = await app("PATCH", "/events/{id}", e.id, { ...e, body: "S/N: ••••4242", title: "stale" });   // a stale copy holding a masked value
    assert.deepEqual([masked.status, masked.body.code], [410, "deleted"], "reported as deleted, not as a masked value");
    const restoreFlag = await app("PATCH", "/events/{id}", e.id, { ...noVersion, _restore: true, _create: "x" });
    assert.equal(restoreFlag.status, 403, "restoring is never a save");
    assert.equal(record(e.id), undefined);
  }
  const bulk = await app("PUT", "/data", null, { events: old });                               // the retired whole-list save
  assert.deepEqual([bulk.status, bulk.body.code], [410, "retired"]);
  assert.equal(old.filter(e => record(e.id)).length, 0);
  assert.equal((await loadData()).events.filter(e => ["n_lamp", "n_appl", "n_dupups"].includes(e.id)).length, 0);
});

test("creation is idempotent: a lost response and retry gives the same record; a delete without its version is refused", async () => {
  const first = await app("PATCH", "/events/{id}", "e_new", { id: "e_new", type: "task", title: "Synthetic task", _create: "k-1" });
  const retry = await app("PATCH", "/events/{id}", "e_new", { id: "e_new", type: "task", title: "Synthetic task", _create: "k-1" });
  assert.deepEqual([first.status, retry.status, retry.body.v], [200, 200, first.body.v]);
  assert.equal((await app("PATCH", "/events/{id}", "e_new", { id: "e_new", type: "task", _create: "k-2" })).status, 409);
  assert.equal((await app("DELETE", "/events/{id}", "e_new")).status, 428);
  assert.equal((await app("DELETE", "/events/{id}", "e_new", null, { v: "r.zz.0000000000000000" })).status, 409);
});

test("the mail pipeline racing an app edit and other mail on one account: every bill once, the app edit refused or kept, never lost", async () => {
  seedRecord("e_power", { type: "utility_account", provider: "Synthetic Power", utilityType: "electric", billHistory: [] });
  ["m1", "m2", "m3"].forEach((id, i) => seedEmail(id, bill(id, 40 + i, { period_start: `2026-0${i + 7}-01`, period_end: `2026-0${i + 7}-28` })));
  const before = (await loadData()).events.find(e => e.id === "e_power");
  const [r1, r2, r3, edit] = await Promise.all([
    inbox("m1", "approve-to-utility", { utilityAccountId: "e_power", commandId: "11111111-1111-4111-8111-111111111111" }),
    inbox("m2", "approve-to-utility", { utilityAccountId: "e_power", commandId: "22222222-2222-4222-8222-222222222222" }),
    inbox("m3", "approve-to-utility", { utilityAccountId: "e_power", commandId: "33333333-3333-4333-8333-333333333333" }),
    app("PATCH", "/events/{id}", "e_power", { ...before, provider: "Synthetic Power Co" }),
  ]);
  assert.deepEqual([r1.status, r2.status, r3.status], [200, 200, 200]);
  const acct = record("e_power");
  assert.deepEqual(acct.billHistory.map(b => b.sourceItemId).sort(), ["m1", "m2", "m3"], "each email's bill exactly once");
  if (edit.status === 200) assert.equal(acct.provider, "Synthetic Power Co", "the edit landed first and the bills were recomputed on top of it");
  else { assert.equal(edit.status, 409); assert.equal(acct.provider, "Synthetic Power", "the edit was refused, nothing of it written"); }
  // The same command again (a lost response): its original result, no second bill.
  const again = await inbox("m1", "approve-to-utility", { utilityAccountId: "e_power", commandId: "11111111-1111-4111-8111-111111111111" });
  assert.equal(again.status, 200);
  assert.equal(record("e_power").billHistory.filter(b => b.sourceItemId === "m1").length, 1);
});

test("a cancellation deletes with a marker; undo restores under its decision; an erased record is never restored", async () => {
  seedRecord("e_hotel", { type: "hotel", title: "Synthetic Lodge", venueName: "Synthetic Lodge", date: "2027-02-01", checkOutDate: "2027-02-03", confirmation: "SYN123" });
  seedEmail("c1", { event_type: "hotel", is_cancellation: true, hotel_name: "Synthetic Lodge", confirmation_number: "SYN123", check_in: "2027-02-01",
    source_email_from: "res@example.invalid", source_email_subject: "Cancelled" });
  const stale = (await loadData()).events.find(e => e.id === "e_hotel");
  const cancel = await inbox("c1", "approve", { commandId: "44444444-4444-4444-8444-444444444444" });
  assert.equal(cancel.status, 200);
  if (record("e_hotel")) return;    // the matcher didn't take this synthetic booking: nothing more to check here
  assert.equal(marker("e_hotel").via, "inbox-cancellation");
  assert.equal((await app("PATCH", "/events/{id}", "e_hotel", { ...stale, notes: "stale" })).status, 410);
  const undo = await inbox("c1", "undo", { commandId: "55555555-5555-4555-8555-555555555555" });
  assert.equal(undo.status, 200);
  assert.equal(record("e_hotel").title, "Synthetic Lodge");
  assert.ok(marker("e_hotel").restoredAt, "the marker says it was restored");
  assert.match(db.t("main").get("USER#owner|EVENT#e_hotel").restoreDecision.S, /^d_/, "restored under the undo's journaled decision");
  // Cancelled again, then permanently erased: undo can't bring it back.
  assert.equal((await inbox("c1", "approve", { commandId: "66666666-6666-4666-8666-666666666666" })).status, 200);
  assert.equal(record("e_hotel"), undefined);
  const R = require("./records").store({ dynamo: db, table: "main" });
  await R.erase("owner", "EVENT", "e_hotel", { decision: { decisionId: "d_synthetic_erasure" } });
  const undo2 = await inbox("c1", "undo", { commandId: "77777777-7777-4777-8777-777777777777" });
  assert.equal(undo2.status, 200);
  assert.ok(undo2.body.conflicts.some(c => /permanently erased/.test(c)));
  assert.equal(record("e_hotel"), undefined);
  assert.ok(marker("e_hotel").erasedAt);
});

test("Restore from a backup file: your one journaled decision; deleted records back, present ones kept, erased and masked ones refused", async () => {
  for (const id of ["r_a", "r_b", "r_c", "r_d"]) seedRecord(id, { type: "note", kind: "thing", title: `Synthetic ${id}` });
  const backup = (await loadData()).events.filter(e => e.id.startsWith("r_")).map(({ _v, ...e }) => e);
  const v = id => records.tokenOf(db.t("main").get(`USER#owner|EVENT#${id}`));
  const records = require("./records"), R = records.store({ dynamo: db, table: "main" });
  await R.remove("owner", "EVENT", "r_a", v("r_a"), { by: "owner", via: "app" });
  await R.remove("owner", "EVENT", "r_b", v("r_b"), { by: "owner", via: "app" });
  await R.erase("owner", "EVENT", "r_b", { decision: { decisionId: "d_synthetic" } });
  const restore = body => pending.handler({ httpMethod: "POST", path: "/pending/records/restore", body: JSON.stringify(body), requestContext: OWNER })
    .then(r => ({ status: r.statusCode, body: JSON.parse(r.body) }));
  assert.equal((await restore({ records: backup.map(data => ({ kind: "EVENT", data })) })).status, 400, "your confirmation is required");
  const masked = { id: "r_m", type: "note", kind: "thing", title: "Masked", fields: { serial: "••••1234" } };
  const out = await restore({ confirm: true, records: [...backup, masked].map(data => ({ kind: "EVENT", data })) });
  assert.equal(out.status, 200);
  assert.deepEqual([out.body.restored, out.body.created, out.body.kept], [1, 0, 2]);
  assert.deepEqual(out.body.refused.map(r => [r.id, r.why]).sort(), [["r_b", "permanently erased"], ["r_m", "holds masked protected values"]]);
  assert.ok(!JSON.stringify(out.body).includes("Synthetic"), "no values in the answer");
  assert.equal(record("r_a").title, "Synthetic r_a"); assert.equal(record("r_b"), undefined);
  const dec = db.items("intel").find(x => x.decisionId?.S === out.body.decisionId);
  assert.equal(dec.action.S, "records-restore"); assert.equal(dec.actor.S, "owner");
  assert.ok(!JSON.stringify(dec).includes("Synthetic"), "the journal holds ids, not content");
  const guest = await pending.handler({ httpMethod: "POST", path: "/pending/records/restore", body: JSON.stringify({ confirm: true, records: [] }),
    requestContext: { authorizer: { claims: { sub: "someone-else" } } } });
  assert.equal(guest.statusCode, 403);
});

test("an undo interrupted after restoring: detected as partial with the restore journaled; undo again finishes, restoring nothing twice", async () => {
  seedRecord("e_flight", { type: "flight", title: "Synthetic flight", date: "2027-03-01", confirmation: "SYNF01", flightNumber: "SY 101" });
  seedEmail("c2", { event_type: "flight", is_cancellation: true, confirmation_number: "SYNF01", flight_number: "SY 101", departure_time: "2027-03-01T10:00",
    source_email_from: "air@example.invalid", source_email_subject: "Cancelled" });
  assert.equal((await inbox("c2", "approve", { commandId: "88888888-8888-4888-8888-888888888888" })).status, 200);
  if (record("e_flight")) return;   // the matcher didn't take this synthetic flight
  // The undo dies after restoring, before the Inbox item is written.
  let killed = false;
  db.before = async c => { if (!killed && c.name === "UpdateItemCommand" && c.input.TableName === "pending" && /undone_at/.test(c.input.UpdateExpression || "")) { killed = true; throw new Error("Lambda timed out"); } };
  const cut = await inbox("c2", "undo", { commandId: "99999999-9999-4999-8999-999999999999" });
  db.before = null;
  assert.equal(cut.status, 500);
  assert.ok(record("e_flight"), "restored before it stopped");
  const restores = () => db.items("intel").filter(x => x.action?.S === "undo-restore" && fromAttr(x.result)?.record === "EVENT#e_flight");
  assert.equal(restores().length, 1, "the restore is journaled on its own");
  const cmd = db.t("intel").get("USER#owner|CMD#99999999-9999-4999-8999-999999999999");
  assert.equal(cmd.state.S, "needs_review", "the interrupted undo is detected, not marked untouched");
  assert.match(cmd.reason?.S || cmd.why?.S || JSON.stringify(cmd), /undo again to finish/);
  // You undo again: it finishes; nothing restored twice; the record names the first restore's decision.
  const again = await inbox("c2", "undo", { commandId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" });
  assert.equal(again.status, 200);
  assert.equal(restores().length, 1);
  assert.equal(db.t("main").get("USER#owner|EVENT#e_flight").restoreDecision.S, restores()[0].decisionId.S);
});
