// node --test cdk/lambda/test_decisions.js -- the Inbox decision lock in
// pending.js: concurrent approvals, identical retries, lock expiry,
// interrupted execution, stale lock owners, and undo then reapproval.
// The pending table is an in-memory stand-in that evaluates the condition,
// filter and update expressions pending.js sends, one write at a time, so
// overlapping calls interleave the way they do against DynamoDB.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");

// ── A tiny DynamoDB expression evaluator ──────────────────────────────────
function tokenize(src) {
  return src.match(/\(|\)|,|<>|<=|>=|=|<|>|[#:]?[A-Za-z_][\w.]*/g);
}
function evaluate(expr, item, names = {}, values = {}) {
  if (!expr) return true;
  const t = tokenize(expr); let i = 0;
  const peek = () => t[i], next = () => t[i++];
  const expect = tok => { const got = next(); if (got !== tok) throw new Error(`expected ${tok}, got ${got} in ${expr}`); };
  const operand = () => {
    const tok = next();
    if (tok.startsWith(":")) return values[tok];
    return item[tok.startsWith("#") ? names[tok] : tok];
  };
  const scalar = v => v == null ? undefined : v.S ?? (v.N != null ? Number(v.N) : v.BOOL);
  const primary = () => {
    if (peek() === "(") { next(); const v = or(); expect(")"); return v; }
    if (["attribute_exists", "attribute_not_exists", "contains", "begins_with"].includes(peek())) {
      const fn = next(); expect("(");
      const a = operand();
      if (fn === "contains") { expect(","); const b = operand(); expect(")"); return !!a && (a.SS ? a.SS.includes(b.S) : String(a.S ?? "").includes(b.S)); }
      if (fn === "begins_with") { expect(","); const b = operand(); expect(")"); return !!a && String(a.S).startsWith(b.S); }
      expect(")");
      return fn === "attribute_exists" ? a !== undefined : a === undefined;
    }
    const a = scalar(operand());
    const op = next();
    if (op === "IN") {
      expect("("); const opts = [scalar(operand())];
      while (peek() === ",") { next(); opts.push(scalar(operand())); }
      expect(")"); return opts.includes(a);
    }
    const b = scalar(operand());
    if (a === undefined || b === undefined) return op === "<>";
    return { "=": a === b, "<>": a !== b, "<": a < b, "<=": a <= b, ">": a > b, ">=": a >= b }[op];
  };
  const not = () => { if (peek() === "NOT") { next(); return !not(); } return primary(); };
  const and = () => { let v = not(); while (peek() === "AND") { next(); const r = not(); v = v && r; } return v; };
  const or = () => { let v = and(); while (peek() === "OR") { next(); const r = and(); v = v || r; } return v; };
  const v = or();
  if (i !== t.length) throw new Error(`unparsed tail in ${expr}`);
  return v;
}
function applyUpdate(expr, item, names = {}, values = {}) {
  const name = n => n.startsWith("#") ? names[n] : n;
  for (const [, kw, body] of expr.matchAll(/(SET|REMOVE|ADD)\s+(.*?)(?=\s+(?:SET|REMOVE|ADD)\s|$)/g)) {
    for (const part of body.split(",").map(x => x.trim())) {
      if (kw === "SET") { const [k, v] = part.split("=").map(x => x.trim()); item[name(k)] = structuredClone(values[v]); }
      if (kw === "REMOVE") delete item[name(part)];
      if (kw === "ADD") {
        const [k, v] = part.split(/\s+/); const add = values[v];
        item[name(k)] = add.SS ? { SS: [...new Set([...(item[name(k)]?.SS || []), ...add.SS])] } : { N: String(Number(item[name(k)]?.N || 0) + Number(add.N)) };
      }
    }
  }
}

// ── Stand-ins ──────────────────────────────────────────────────────────────
const tables = { p: new Map(), intel: new Map() };   // "PK|SK" -> item (AttributeValue map)
const table = tables.p;
let ledgerReads = 0, ledger = [], gates = [], failNext = null, autoKinds = {}, onSend = null;
const tick = () => new Promise(r => setImmediate(r));
const cmd = n => class { constructor(input) { this.input = input; this.name = n; } };
const ccf = old => Object.assign(new Error("The conditional request failed"), { name: "ConditionalCheckFailedException", Item: old && structuredClone(old) });
const dynamoSend = async c => {
  await tick();
  if (onSend) await onSend(c);
  const i = c.input;
  const t = tables[i.TableName];
  if (c.name === "Scan") {
    return { Items: [...t.values()].filter(it => evaluate(i.FilterExpression, it, i.ExpressionAttributeNames, i.ExpressionAttributeValues)).map(x => structuredClone(x)) };
  }
  if (c.name === "Query") {
    if (!t) return { Items: [] };
    return { Items: [...t.values()].filter(it => evaluate(i.KeyConditionExpression, it, i.ExpressionAttributeNames, i.ExpressionAttributeValues)
      && evaluate(i.FilterExpression, it, i.ExpressionAttributeNames, i.ExpressionAttributeValues)).map(x => structuredClone(x)) };
  }
  if (c.name === "DeleteItem") { t.delete(`${i.Key.PK.S}|${i.Key.SK.S}`); return {}; }
  if (c.name === "GetItem") { const it = t.get(`${i.Key.PK.S}|${i.Key.SK.S}`); return it ? { Item: structuredClone(it) } : {}; }
  if (failNext && failNext(i, c.name)) { failNext = null; throw Object.assign(new Error("Throughput exceeded"), { name: "ProvisionedThroughputExceededException" }); }
  if (c.name === "TransactWriteItems") {
    // All conditions first, then all writes: all or nothing.
    const ops = i.TransactItems.map(op => { const [kind, x] = Object.entries(op)[0]; return { kind, x, t: tables[x.TableName], key: x.Key ? `${x.Key.PK.S}|${x.Key.SK.S}` : `${x.Item.PK.S}|${x.Item.SK.S}` }; });
    for (const o of ops) {
      const cur = o.t.get(o.key) || {};
      if (o.x.ConditionExpression && !evaluate(o.x.ConditionExpression, cur, o.x.ExpressionAttributeNames, o.x.ExpressionAttributeValues))
        throw Object.assign(new Error("Transaction cancelled"), { name: "TransactionCanceledException" });
    }
    for (const o of ops) {
      if (o.kind === "Put") o.t.set(o.key, structuredClone(o.x.Item));
      if (o.kind === "Update") { const it = o.t.get(o.key) || { PK: o.x.Key.PK, SK: o.x.Key.SK }; applyUpdate(o.x.UpdateExpression, it, o.x.ExpressionAttributeNames, o.x.ExpressionAttributeValues); o.t.set(o.key, it); }
    }
    return {};
  }
  if (c.name === "PutItem") {
    const key = `${i.Item.PK.S}|${i.Item.SK.S}`;
    if (!evaluate(i.ConditionExpression, t.get(key) || {}, i.ExpressionAttributeNames, i.ExpressionAttributeValues)) throw ccf(t.get(key));
    t.set(key, structuredClone(i.Item));
    return {};
  }
  if (c.name === "UpdateItem") {
    const key = `${i.Key.PK.S}|${i.Key.SK.S}`;
    const item = t.get(key) || { PK: i.Key.PK, SK: i.Key.SK };
    if (!evaluate(i.ConditionExpression, item, i.ExpressionAttributeNames, i.ExpressionAttributeValues)) throw ccf(t.get(key));
    applyUpdate(i.UpdateExpression, item, i.ExpressionAttributeNames, i.ExpressionAttributeValues);
    t.set(key, item);
    return {};
  }
  return {};
};
const s3Send = async c => {
  await tick();
  if (c.name === "GetObject") {
    ledgerReads++;
    if (gates.length) { const g = gates.shift(); await (typeof g === "function" ? g() : g); }
    if (!ledger.length) throw Object.assign(new Error("none"), { name: "NoSuchKey" });
    return { Body: { transformToString: async () => JSON.stringify(ledger) }, ETag: "e" };
  }
  if (c.name === "PutObject") { ledger = JSON.parse(c.input.Body); return {}; }
  return {};
};
const fakes = {
  "@aws-sdk/client-dynamodb": { DynamoDBClient: class { send(c) { return dynamoSend(c); } },
    UpdateItemCommand: cmd("UpdateItem"), PutItemCommand: cmd("PutItem"), DeleteItemCommand: cmd("DeleteItem"), ScanCommand: cmd("Scan"), QueryCommand: cmd("Query"),
    GetItemCommand: cmd("GetItem"), TransactWriteItemsCommand: cmd("TransactWriteItems") },
  "@aws-sdk/lib-dynamodb": { DynamoDBDocumentClient: { from: () => ({ send: async c => c.name === "Get" && c.input.Key.SK === "INBOXAUTO" ? { Item: { data: { kinds: autoKinds } } } : {} }) },
    GetCommand: cmd("Get"), PutCommand: cmd("Put"), UpdateCommand: cmd("Update"), QueryCommand: cmd("Query"), ScanCommand: cmd("Scan") },
  "@aws-sdk/client-s3": { S3Client: class { send(c) { return s3Send(c); } }, GetObjectCommand: cmd("GetObject"), PutObjectCommand: cmd("PutObject") },
  "@aws-sdk/client-lambda": { LambdaClient: class { async send() { return {}; } }, InvokeCommand: cmd("Invoke") },
  "@aws-sdk/s3-request-presigner": { getSignedUrl: async () => "https://example.invalid/signed" },
  "@aws-sdk/client-bedrock-runtime": { BedrockRuntimeClient: class { async send() { throw new Error("no Bedrock in tests"); } }, ConverseCommand: cmd("Converse") },
};
const load = Module._load;
Module._load = function (request, ...rest) { return fakes[request] || load.call(this, request, ...rest); };
process.env.TABLE_NAME = "t"; process.env.PENDING_TABLE_NAME = "p"; process.env.OWNER_SUB = "owner"; process.env.IMAGES_BUCKET = "b"; process.env.INTEL_TABLE_NAME = "intel";

const pending = require("./pending");

// One card purchase alert waiting in the Inbox (approve-to-ledger reads the
// card ledger once per run, so ledgerReads counts executions).
const s = v => ({ S: v });
const ITEM = "PENDING#a1|EVENT_TYPE#credit_card";
const reset = () => {
  table.clear(); tables.intel.clear(); ledgerReads = 0; ledger = []; gates = []; failNext = null; autoKinds = {}; onSend = null;
  table.set(ITEM, {
    PK: s("PENDING#a1"), SK: s("EVENT_TYPE#credit_card"), id: s("a1"), status: s("pending_approval"), event_type: s("credit_card"),
    created_at: s("2026-12-09T12:00:00Z"),
    raw_json: s(JSON.stringify({ event_type: "credit_card", vendor: "Example Store", amount_due: 12.34,
      source_email_from: "alerts@notification.capitalone.com", source_email_subject: "A purchase was charged to your card",
      email_body_preview: "As requested, we're notifying you that on Dec 9, 2026, at Example Store, a pending authorization or purchase in the amount of $12.34 was placed on your card ending in 1234." })),
  });
};
const item = () => table.get(ITEM);
const call = (action, commandId) => pending.handler({
  httpMethod: "POST", path: `/pending/a1/${action}`, body: JSON.stringify(commandId ? { commandId } : {}),
  requestContext: { authorizer: { claims: { sub: "owner" } } },
});
const intelOf = prefix => [...tables.intel.values()].filter(x => x.SK.S.startsWith(prefix));
const cmdRec = c => tables.intel.get(`USER#owner|CMD#${c}`);
const decisions = () => intelOf("DECISION#");
const gate = () => { let open; gates.push(new Promise(r => { open = r; })); return () => open(); };
const until = async cond => { for (let n = 0; n < 200 && !cond(); n++) await tick(); assert.ok(cond(), "timed out waiting"); };

test("the lease outlasts the pending Lambda's timeout", () => {
  const stack = fs.readFileSync(path.join(__dirname, "../lib/tripdeck-stack.ts"), "utf8");
  const def = stack.slice(stack.indexOf('"TripdeckPendingLambda"'));
  const secs = Number(def.match(/timeout:\s*cdk\.Duration\.seconds\((\d+)\)/)[1]);
  assert.ok(pending.LOCK_LEASE_MS > secs * 1000, `lease ${pending.LOCK_LEASE_MS} ms vs timeout ${secs} s`);
});

test("two approvals at once: exactly one runs, the other gets 409", async () => {
  reset();
  const [a, b] = await Promise.all([call("approve-to-ledger", "cmd-aaaaaaaa"), call("approve-to-ledger", "cmd-bbbbbbbb")]);
  assert.deepEqual([a.statusCode, b.statusCode].sort(), [200, 409]);
  assert.equal(ledgerReads, 1);
  assert.equal(ledger.length, 1);
  assert.equal(item().status.S, "approved");
  assert.equal(item().lock_owner, undefined, "released");
});

test("approve and reject at once: one wins, the item ends in one state", async () => {
  reset();
  const [a, r] = await Promise.all([call("approve-to-ledger", "cmd-aaaaaaaa"), call("reject", "cmd-rrrrrrrr")]);
  assert.deepEqual([a.statusCode, r.statusCode].sort(), [200, 409]);
  assert.equal(item().status.S, a.statusCode === 200 ? "approved" : "rejected");
  assert.equal(ledger.length, a.statusCode === 200 ? 1 : 0);
});

test("an identical retry returns without running again", async () => {
  reset();
  assert.equal((await call("approve-to-ledger", "cmd-aaaaaaaa")).statusCode, 200);
  const again = await call("approve-to-ledger", "cmd-aaaaaaaa");
  assert.equal(again.statusCode, 200);
  assert.equal(JSON.parse(again.body).duplicate, true);
  assert.equal(ledgerReads, 1);
});

test("an identical retry while the first is still running never runs twice", async () => {
  reset();
  const open = gate();
  const first = call("approve-to-ledger", "cmd-aaaaaaaa");
  await until(() => ledgerReads === 1);
  const second = await call("approve-to-ledger", "cmd-aaaaaaaa");
  assert.equal(second.statusCode, 409);
  open();
  assert.equal((await first).statusCode, 200);
  assert.equal(ledgerReads, 1);
});

test("a manual approval while autoRun holds the item gets 409; autoRun completes", async () => {
  reset();
  autoKinds = { bill: true };
  const open = gate();
  const run = pending.handler({ autoRun: true });
  await until(() => ledgerReads === 1);
  assert.equal((await call("reject", "cmd-rrrrrrrr")).statusCode, 409);
  open();
  assert.equal((await run).ran, 1);
  assert.equal(item().status.S, "approved");
  assert.equal(item().auto_kind.S, "bill", "on the review log as before");
  assert.equal(item().lock_owner, undefined);
  assert.equal(ledger.length, 1);
});

test("a crashed holder's lock lapses with its lease", async () => {
  reset();
  // A Lambda that died holding the item: the lock is still there, unexpired.
  Object.assign(item(), { lock_owner: s("dead"), lock_until: s(new Date(Date.now() + 60000).toISOString()) });
  assert.equal((await call("reject", "cmd-rrrrrrrr")).statusCode, 409);
  item().lock_until = s(new Date(Date.now() - 1000).toISOString());
  assert.equal((await call("reject", "cmd-rrrrrrr2")).statusCode, 200);
  assert.equal(item().status.S, "rejected");
  assert.equal(item().lock_owner, undefined);
});

test("an error mid-run releases the lock; pressing again (a new command) runs", async () => {
  reset();
  gates.push(() => Promise.reject(Object.assign(new Error("S3 down"), { name: "ServiceUnavailable" })));
  const res = await call("approve-to-ledger", "cmd-aaaaaaaa");
  assert.equal(res.statusCode, 500);
  assert.equal(item().lock_owner, undefined, "not left locked");
  assert.equal(item().status.S, "pending_approval");
  assert.equal(cmdRec("cmd-aaaaaaaa").state.S, "failed");
  assert.equal((await call("approve-to-ledger", "cmd-aaaaaaaa")).statusCode, 409, "a command id runs once");
  assert.equal((await call("approve-to-ledger", "cmd-bbbbbbbb")).statusCode, 200);
  assert.equal(ledger.length, 1);
});

test("interrupted after the first write: the same command is not run again", async () => {
  reset();
  // The ledger row and review record land, then the status write fails.
  failNext = i => /#s = :approved/.test(i.UpdateExpression);
  assert.equal((await call("approve-to-ledger", "cmd-aaaaaaaa")).statusCode, 500);
  assert.equal(item().lock_owner, undefined);
  assert.ok(item().done_cmds.SS.includes("cmd-aaaaaaaa"));
  const retry = await call("approve-to-ledger", "cmd-aaaaaaaa");
  assert.equal(JSON.parse(retry.body).duplicate, true);
  assert.equal(ledgerReads, 1);
});

test("a holder whose lease expired can't overwrite or release the next one's work", async () => {
  reset();
  const openA = gate();
  const a = call("approve-to-ledger", "cmd-aaaaaaaa");
  await until(() => ledgerReads === 1);
  // A stalls past its lease; B takes the item over and stalls in turn.
  item().lock_until = s(new Date(Date.now() - 1000).toISOString());
  const openB = gate();
  const b = call("approve-to-ledger", "cmd-bbbbbbbb");
  await until(() => ledgerReads === 2);
  const bOwner = item().lock_owner.S;
  openA();
  const resA = await a;
  assert.equal(resA.statusCode, 409, "A's status write is refused");
  assert.equal(item().lock_owner?.S, bOwner, "A's release left B's lock alone");
  assert.equal(item().status.S, "pending_approval");
  openB();
  assert.equal((await b).statusCode, 200);
  assert.equal(item().status.S, "approved");
  assert.equal(item().lock_owner, undefined);
});

test("undo, then an intentional reapproval runs; replaying the old command doesn't", async () => {
  reset();
  assert.equal((await call("reject", "cmd-rej-0001")).statusCode, 200);
  assert.equal((await call("undo", "cmd-undo-001")).statusCode, 200);
  assert.equal(item().status.S, "pending_approval");
  const replay = await call("reject", "cmd-rej-0001");
  assert.equal(JSON.parse(replay.body).duplicate, true);
  assert.equal(item().status.S, "pending_approval", "the old command did nothing");
  assert.equal((await call("approve-to-ledger", "cmd-appr-001")).statusCode, 200);
  assert.equal(item().status.S, "approved");
  assert.equal(ledger.length, 1);
});

test("an undo sent twice reverses once", async () => {
  reset();
  await call("reject", "cmd-rej-0001");
  await call("undo", "cmd-undo-001");
  await call("reject", "cmd-rej-0002");
  const again = await call("undo", "cmd-undo-001");
  assert.equal(JSON.parse(again.body).duplicate, true);
  assert.equal(item().status.S, "rejected", "the second rejection stands");
});

test("a decision without a command id still gets one, and the item is never left locked", async () => {
  reset();
  assert.equal((await call("reject")).statusCode, 200);
  assert.equal(item().lock_owner, undefined);
  assert.equal(item().done_cmds.SS.length, 1);
});

test("an unknown item is 404, and nothing is locked", async () => {
  reset();
  const res = await pending.handler({ httpMethod: "POST", path: "/pending/nope/reject", body: "{}", requestContext: { authorizer: { claims: { sub: "owner" } } } });
  assert.equal(res.statusCode, 404);
});

// ── The journal (step 1e) ─────────────────────────────────────────────────

test("a manual approval: one durable decision, owner and trusted, with a minimal completion record", async () => {
  reset();
  assert.equal((await call("approve-to-ledger", "cmd-aaaaaaaa")).statusCode, 200);
  const [d, ...more] = decisions();
  assert.equal(more.length, 0);
  assert.equal(d.actor.S, "owner");
  assert.equal(d.trusted.BOOL, true);
  assert.equal(d.outcome.S, "approved");
  assert.equal(d.action.S, "approve-to-ledger");
  assert.equal(d.evidence.M.vendor.S, "Example Store");
  assert.equal(d.evidence.M.eventType.S, "credit_card");
  assert.equal(d.expiresAt, undefined, "decisions never expire");
  assert.ok(!JSON.stringify(d).includes("ending in 1234"), "no email body in the decision");
  const c = cmdRec("cmd-aaaaaaaa");
  assert.equal(c.state.S, "done");
  assert.ok(Number(c.expiresAt.N) > Date.now() / 1000 + 29 * 86400, "a completed command expires in 30 days");
  const [done] = intelOf("CMDDONE#");
  assert.deepEqual(Object.keys(done).sort(), ["PK", "SK", "completedAt", "decisionId", "decisionSK", "outcome", "statusCode"]);
  assert.equal(done.decisionId.S, d.decisionId.S);
});

test("a rejection: one decision, rejected", async () => {
  reset();
  await call("reject", "cmd-rrrrrrrr");
  const ds = decisions();
  assert.equal(ds.length, 1);
  assert.equal(ds[0].outcome.S, "rejected");
  assert.equal(ds[0].actor.S, "owner");
});

test("an automatic approval: one decision, automatic and untrusted, with its kind and summary", async () => {
  reset();
  autoKinds = { bill: true };
  assert.equal((await pending.handler({ autoRun: true })).ran, 1);
  const [d, ...more] = decisions();
  assert.equal(more.length, 0);
  assert.equal(d.actor.S, "automatic");
  assert.equal(d.trusted.BOOL, false, "automatic decisions are never evidence for more automation");
  assert.equal(d.autoKind.S, "bill");
  assert.ok(d.autoSummary.S.length > 0);
  assert.equal(d.outcome.S, "approved");
});

test("the same command years later gets its original result from CMDDONE, not a rerun", async () => {
  reset();
  await call("approve-to-ledger", "cmd-aaaaaaaa");
  const decisionId = decisions()[0].decisionId.S;
  // The CMD# record has expired and the Inbox item is long gone.
  tables.intel.delete("USER#owner|CMD#cmd-aaaaaaaa");
  table.clear();
  const again = await call("approve-to-ledger", "cmd-aaaaaaaa");
  assert.equal(again.statusCode, 200);
  assert.deepEqual(JSON.parse(again.body), { duplicate: true, outcome: "approved", decisionId });
  assert.equal(ledgerReads, 1);
  assert.equal(decisions().length, 1);
});

test("no command record, no decision: a journal failure refuses before anything changes", async () => {
  reset();
  failNext = (i, name) => name === "PutItem" && i.TableName === "intel";
  const res = await call("approve-to-ledger", "cmd-aaaaaaaa");
  assert.equal(res.statusCode, 503);
  assert.equal(ledgerReads, 0, "nothing ran");
  assert.equal(item().status.S, "pending_approval");
  assert.equal(item().lock_owner, undefined);
  assert.equal((await call("approve-to-ledger", "cmd-bbbbbbbb")).statusCode, 200, "a later press works");
});

test("capture off: no decision but a counted gap; completion and the lock still work", async () => {
  reset();
  tables.intel.set("USER#owner|INTELCONFIG", { PK: s("USER#owner"), SK: s("INTELCONFIG"), capture: { BOOL: false } });
  assert.equal((await call("reject", "cmd-rrrrrrrr")).statusCode, 200);
  assert.equal(decisions().length, 0);
  assert.equal(intelOf("GAP#")[0].missed.N, "1");
  assert.equal(intelOf("CMDDONE#").length, 1);
});

test("unresolved commands never expire", async () => {
  reset();
  failNext = i => /#s = :approved/.test(i.UpdateExpression || "");
  await call("approve-to-ledger", "cmd-aaaaaaaa");          // partial: needs_review
  gates.push(() => Promise.reject(new Error("S3 down")));
  await call("approve-to-ledger", "cmd-bbbbbbbb");          // failed before touching the item
  for (const c of intelOf("CMD#")) {
    assert.notEqual(c.state.S, "done");
    assert.equal(c.expiresAt, undefined, `${c.commandId.S} (${c.state.S}) must not expire`);
  }
  assert.equal(cmdRec("cmd-aaaaaaaa").state.S, "needs_review");
});

// A Lambda that died after the item was decided but before the journal
// transaction: the command record is left "running".
const age = c => { cmdRec(c).startedAt = s(new Date(Date.now() - 11 * 60000).toISOString()); };

test("the sweeper finishes a command that completed, once, keeping its actor; it never reruns it", async () => {
  reset();
  failNext = (i, name) => name === "TransactWriteItems";
  assert.equal((await call("approve-to-ledger", "cmd-aaaaaaaa")).statusCode, 200, "the approval stands");
  assert.equal(cmdRec("cmd-aaaaaaaa").state.S, "running");
  assert.equal(decisions().length, 0);
  await pending.handler({ autoRun: true });
  assert.equal(decisions().length, 0, "not before the lease is up");
  age("cmd-aaaaaaaa");
  await pending.handler({ autoRun: true });
  await pending.handler({ autoRun: true });
  const [d, ...more] = decisions();
  assert.equal(more.length, 0, "exactly one decision");
  assert.equal(d.actor.S, "owner");
  assert.equal(d.recoveredBy.S, "sweeper");
  assert.equal(cmdRec("cmd-aaaaaaaa").state.S, "done");
  assert.equal(ledgerReads, 1, "nothing reran");
  assert.equal(ledger.length, 1);
});

test("the sweeper abandons a command that never touched the item, and flags a partial one", async () => {
  reset();
  const rec = (c, extra = {}) => tables.intel.set(`USER#owner|CMD#${c}`, { PK: s("USER#owner"), SK: s(`CMD#${c}`), commandId: s(c), itemId: s("a1"),
    action: s("approve-to-ledger"), actor: s("owner"), trusted: { BOOL: true }, state: s("running"), startedAt: s(new Date(Date.now() - 11 * 60000).toISOString()),
    lockOwner: s("x"), evidence: { M: {} }, ...extra });
  rec("cmd-never-ran");
  rec("cmd-half-ran");
  item().done_cmds = { SS: ["cmd-half-ran"] }; item().last_cmd = s("cmd-half-ran");   // wrote the item, never approved it
  await pending.handler({ autoRun: true });
  assert.equal(cmdRec("cmd-never-ran").state.S, "abandoned");
  assert.equal(cmdRec("cmd-half-ran").state.S, "needs_review");
  assert.equal(cmdRec("cmd-never-ran").expiresAt, undefined);
  assert.equal(cmdRec("cmd-half-ran").expiresAt, undefined);
  assert.equal(decisions().length, 0);
  assert.equal(ledgerReads, 0);
});

test("the sweeper can't record a command that finished itself meanwhile", async () => {
  reset();
  await call("reject", "cmd-rrrrrrrr");
  // Even forced back to "running" and aged, the CMDDONE and decision already
  // exist, so the transaction refuses and nothing is added.
  cmdRec("cmd-rrrrrrrr").state = s("running"); age("cmd-rrrrrrrr");
  await pending.handler({ autoRun: true });
  assert.equal(decisions().length, 1);
  assert.equal(intelOf("CMDDONE#").length, 1);
});

test("undo then reapproval: three decisions, each its own command", async () => {
  reset();
  await call("reject", "cmd-rej-0001");
  await call("undo", "cmd-undo-001");
  await call("approve-to-ledger", "cmd-appr-001");
  const outs = decisions().map(d => d.outcome.S).sort();
  assert.deepEqual(outs, ["approved", "rejected", "undone"]);
  assert.equal(new Set(decisions().map(d => d.commandId.S)).size, 3);
  const replay = await call("reject", "cmd-rej-0001");
  assert.equal(JSON.parse(replay.body).outcome, "rejected");
  assert.equal(item().status.S, "approved", "the replay changed nothing");
});

test("reviewing an automatic action is recorded as the owner's decision", async () => {
  reset();
  autoKinds = { bill: true };
  await pending.handler({ autoRun: true });
  assert.equal((await call("reviewed", "cmd-seen-001")).statusCode, 200);
  const seen = decisions().find(d => d.outcome.S === "reviewed");
  assert.equal(seen.actor.S, "owner");
  assert.ok(item().reviewed_at);
});

test("an auto-settings change is journaled before it takes effect", async () => {
  reset();
  const put = body => pending.handler({ httpMethod: "PUT", path: "/pending/auto-settings", body: JSON.stringify(body), requestContext: { authorizer: { claims: { sub: "owner" } } } });
  assert.equal((await put({ kinds: { bill: true } })).statusCode, 200);
  const d = decisions()[0];
  assert.equal(d.action.S, "auto-settings");
  assert.equal(d.actor.S, "owner");
  assert.equal(d.result.M.kinds.M.bill.BOOL, true);
  failNext = (i, name) => name === "PutItem" && i.TableName === "intel";
  assert.equal((await put({ kinds: {} })).statusCode, 503);
});

// ── Backfill plan (step 1f) ───────────────────────────────────────────────

test("backfill: legacy decisions are never the owner's and never trusted; ids are stable", () => {
  const raw = JSON.stringify({ event_type: "utility_bill", vendor: "Example Power", amount_due: 40, email_body_preview: "private text" });
  const items = [
    { id: "i1", status: "approved", approved_at: "2026-11-20T00:00:00Z", raw_json: raw, event_type: "utility_bill" },
    { id: "i2", status: "approved", approved_at: "2026-11-21T00:00:00Z", auto_kind: "bill", auto_summary: "💵 Add $40", reviewed_at: "2026-11-22T00:00:00Z", raw_json: raw },
    { id: "i8", status: "approved", approved_at: "2026-11-25T00:00:00Z", reviewed_at: "2026-11-25T00:00:00Z", auto_kind: "bill", raw_json: raw },
    { id: "i3", status: "rejected", rejected_at: "2026-11-23T00:00:00Z", raw_json: raw },
    { id: "i4", status: "pending_approval", undone_at: "2026-11-24T00:00:00Z", raw_json: raw },
    { id: "i5", status: "pending_approval", raw_json: raw },
    { id: "i6", status: "merged", raw_json: raw },
    { id: "i7", status: "approved", approved_at: "2026-12-11T00:00:00Z", raw_json: raw },
  ];
  const { decisions, skipped } = pending.planBackfill(items, new Set(["i7"]));
  assert.deepEqual(decisions.map(d => [d.commandId, d.outcome, d.actor]), [
    ["legacy-i1", "approved", "legacy_unknown"],
    ["legacy-i2", "approved", "automatic"],
    ["legacy-i2-reviewed", "reviewed", "legacy_unknown"],
    ["legacy-i8", "approved", "automatic"],
    ["legacy-i3", "rejected", "legacy_unknown"],
    ["legacy-i4-undone", "undone", "legacy_unknown"],
  ]);
  assert.ok(decisions.every(d => d.trusted === false && d.legacy === true));
  assert.deepEqual(skipped, { "reviewed by the system, not a review": 1, "still waiting": 1, "merged duplicate": 1, "already in the journal": 1 });
  assert.ok(!JSON.stringify(decisions).includes("private text"), "no email body");
  assert.deepEqual(pending.planBackfill(items, new Set(["i7"])).decisions.map(d => d.commandId), decisions.map(d => d.commandId));
});

test("backfill run: writes legacy decisions once, touches nothing else, leaves live decisions alone", async () => {
  reset();
  await call("reject", "cmd-live-001");                       // a live, journaled decision on a1
  table.set("PENDING#old|EVENT_TYPE#utility_bill", { PK: s("PENDING#old"), SK: s("EVENT_TYPE#utility_bill"), id: s("old"), status: s("approved"),
    approved_at: s("2026-11-20T00:00:00Z"), auto_kind: s("bill"), auto_summary: s("💵 Add $40"), raw_json: s(JSON.stringify({ event_type: "utility_bill", vendor: "Example Power", amount_due: 40 })) });
  const before = JSON.stringify([...table.values()]);
  const dry = await pending.handler({ backfill: { dryRun: true } });
  assert.equal(dry.wouldWrite, 1);
  assert.equal(decisions().length, 1, "a dry run writes nothing");
  const run = await pending.handler({ backfill: { dryRun: false } });
  assert.equal(run.written, 1);
  const again = await pending.handler({ backfill: { dryRun: false } });
  assert.equal(again.written, 0, "idempotent");
  assert.equal(JSON.stringify([...table.values()]), before, "the Inbox table is untouched");
  const legacy = decisions().filter(d => d.legacy);
  assert.equal(legacy.length, 1);
  assert.equal(legacy[0].actor.S, "automatic");
  assert.equal(legacy[0].trusted.BOOL, false);
  assert.equal(intelOf("CMD").filter(x => x.SK.S.startsWith("CMD#")).length, 1, "no commands created");
  assert.equal(ledgerReads, 0, "no automation ran");
});

// ── Evidence Firewall and index (Phase 2 Release A) ───────────────────────

const KEY = "alerts@notification.capitalone.com/example store|credit_card|$";
const gen = () => tables.intel.get("USER#owner|EVIDGEN")?.current?.S;
const evid = (key = KEY, g = gen()) => tables.intel.get(`USER#owner|EVID#${g}#${key}`);
const counts = (key = KEY) => { const r = evid(key); return r ? [Number(r.approved.N), Number(r.rejected.N)] : null; };
const rebuild = () => pending.handler({ rebuildEvidence: true });
const compare = () => pending.handler({ compareEvidence: true });
// Another Inbox item, a copy of the card alert unless raw/type say otherwise.
const addItem = (id, raw, type = "credit_card") => table.set(`PENDING#${id}|EVENT_TYPE#${type}`, {
  ...structuredClone(table.get(ITEM) || {}), PK: s(`PENDING#${id}`), SK: s(`EVENT_TYPE#${type}`), id: s(id), status: s("pending_approval"), event_type: s(type),
  created_at: s(new Date().toISOString()), ...(raw ? { raw_json: s(JSON.stringify(raw)) } : {}) });
const callOn = (id, action, commandId) => pending.handler({ httpMethod: "POST", path: `/pending/${id}/${action}`, body: JSON.stringify({ commandId }),
  requestContext: { authorizer: { claims: { sub: "owner" } } } });

test("the index: an owner decision counts in its own transaction; automatic, recognizer and reviewed decisions don't", async () => {
  reset();
  assert.equal((await rebuild()).generation, "g0001");
  assert.equal((await call("reject", "cmd-rej-0001")).statusCode, 200);
  assert.deepEqual(counts(), [0, 1]);
  await call("reject", "cmd-rej-0001");
  assert.deepEqual(counts(), [0, 1], "a retried command counts once");
  const d = decisions()[0];
  assert.equal(d.authority.M.level.S, "explicit");
  assert.equal(d.sourceAuthenticity.S, "unknown");
  addItem("a2");
  autoKinds = { bill: true };
  assert.equal((await pending.handler({ autoRun: true })).ran, 1);
  const auto = decisions().find(x => x.actor.S === "automatic");
  assert.equal(auto.autoRecognizer.S, "card-ledger", "a card-ledger match carries its recognizer");
  assert.equal(auto.authority.M.level.S, "delegated");
  assert.equal((await callOn("a2", "reviewed", "cmd-seen-001")).statusCode, 200);
  assert.deepEqual(counts(), [0, 1], "neither the automatic approval nor its review counted");
  assert.equal(evid().derived.BOOL, true);
  for (const x of intelOf("EVID")) assert.equal(x.expiresAt, undefined, `${x.SK.S} must not expire`);
});

test("an undo removes exactly one vote and marks the decision it reversed", async () => {
  reset();
  await rebuild();
  await call("reject", "cmd-rej-0001");
  await call("undo", "cmd-undo-001");
  assert.deepEqual(counts(), [0, 0]);
  const rej = decisions().find(x => x.outcome.S === "rejected"), undo = decisions().find(x => x.outcome.S === "undone");
  assert.equal(rej.supersededBy.S, undo.decisionId.S, "superseded, still in the journal");
  assert.equal(undo.supersedes.M.decisionId.S, rej.decisionId.S);
  assert.equal(evid().refs.L[0].M.superseded.BOOL, true);
  await call("approve-to-ledger", "cmd-appr-001");
  assert.deepEqual(counts(), [1, 0]);
  await call("undo", "cmd-undo-002");
  assert.deepEqual(counts(), [0, 0], "the second undo reverses the approval, not the old rejection again");
});

test("incremental evidence equals a rebuild from the journal", async () => {
  reset();
  await rebuild();
  await call("reject", "cmd-rej-0001");
  await call("undo", "cmd-undo-001");
  await call("approve-to-ledger", "cmd-appr-001");
  addItem("a2"); await callOn("a2", "reject", "cmd-rej-0002");
  addItem("a3", { event_type: "unknown", vendor: "Example News", source_email_from: "news@example.com" }, "unknown");
  await callOn("a3", "reject", "cmd-rej-0003");
  assert.deepEqual((await compare()).mismatched, []);
  const before = intelOf(`EVID#${gen()}#`).map(x => [x.historyKey.S, x.approved.N, x.rejected.N, JSON.stringify(x.refs)]).sort();
  const r = await rebuild();
  assert.equal(r.generation, "g0002");
  assert.equal(r.patterns, 2);
  const after = intelOf(`EVID#${gen()}#`).map(x => [x.historyKey.S, x.approved.N, x.rejected.N, JSON.stringify(x.refs)]).sort();
  assert.deepEqual(after, before);
  assert.ok(intelOf("EVID#g0001#").length > 0, "the previous generation is kept");
  await rebuild();
  assert.equal(intelOf("EVID#g0001#").length, 0, "older ones are dropped");
});

test("a decision made during a rebuild counts exactly once", async () => {
  reset();
  await rebuild();
  await call("reject", "cmd-rej-0001");
  addItem("a2");
  let fired = false;
  // After the rebuild has folded the journal, before it swaps generations.
  onSend = async c => {
    if (!fired && c.name === "PutItem" && c.input.Item?.SK?.S?.startsWith("EVID#g0002#")) { fired = true; await callOn("a2", "reject", "cmd-rej-0002"); }
  };
  const r = await rebuild();
  assert.ok(fired);
  assert.equal(r.generation, "g0002");
  assert.equal(r.attempts, 2, "the swap saw the new decision and folded again");
  assert.deepEqual(counts(), [0, 2]);
  assert.deepEqual((await compare()).mismatched, []);
});

test("one rebuild at a time", async () => {
  reset();
  const [a, b] = await Promise.all([rebuild(), rebuild()]);
  assert.equal([a, b].filter(x => x.busy).length, 1);
  assert.equal(tables.intel.get("USER#owner|EVIDGEN").rebuilding, undefined, "the lease is released");
});

const NEWS = { event_type: "unknown", vendor: "Example News", source_email_from: "news@example.com", title: "Weekly digest" };
const rejectNewsTwice = async () => {
  addItem("n1", NEWS, "unknown"); addItem("n2", NEWS, "unknown");
  await callOn("n1", "reject", "cmd-news-001");
  await callOn("n2", "reject", "cmd-news-002");
};

test("learning outlives the Inbox; shadow mode records the difference and never acts", async () => {
  reset();
  table.clear();
  await rebuild();
  await rejectNewsTwice();
  table.clear();                                  // the Inbox rows expired
  addItem("n3", NEWS, "unknown");
  autoKinds = { dismiss: true };
  const before = decisions().length;
  assert.equal((await pending.handler({ autoRun: true })).ran, 0, "the legacy path has forgotten, and it is the one that acts");
  assert.equal(decisions().length, before);
  assert.equal(table.get("PENDING#n3|EVENT_TYPE#unknown").status.S, "pending_approval");
  const [sh] = intelOf("SHADOW#");
  assert.equal(sh.direction.S, "firewall acts, legacy waits");
  assert.equal(sh.firewall.M.autoKind.S, "dismiss");
  await pending.handler({ autoRun: true });
  assert.equal(intelOf("SHADOW#").length, 1, "one entry per item, not one per run");
  const report = await pending.handler({ shadowReport: true });
  assert.equal(report.differing, 1);
  assert.equal(report.byKind.dismiss["firewall acts, legacy waits"], 1);
});

test("legacy mode: no shadow entries", async () => {
  reset();
  table.clear();
  tables.intel.set("USER#owner|INTELCONFIG", { PK: s("USER#owner"), SK: s("INTELCONFIG"), decide: s("legacy") });
  await rebuild();
  await rejectNewsTwice();
  table.clear();
  addItem("n3", NEWS, "unknown");
  autoKinds = { dismiss: true };
  await pending.handler({ autoRun: true });
  assert.equal(intelOf("SHADOW#").length, 0);
});

test("automatic dismissals don't feed the firewall's streak", async () => {
  reset();
  table.clear();
  await rebuild();
  await rejectNewsTwice();
  autoKinds = { dismiss: true };
  // The legacy path dismisses the next one by itself (its streak is 2)...
  addItem("n3", NEWS, "unknown");
  assert.equal((await pending.handler({ autoRun: true })).ran, 1);
  assert.equal(table.get("PENDING#n3|EVENT_TYPE#unknown").status.S, "rejected");
  // ...and that dismissal is in the journal, but not in the evidence.
  assert.deepEqual(counts("news@example.com|unknown|"), [0, 2]);
  assert.deepEqual((await compare()).mismatched, []);
});

// ── Filing lines the email doesn't support (Dec 2026 misroutes) ────────────
test("a filing line carried over from an earlier email, which this one contradicts, waits for you", () => {
  const { lineDoubt } = require("./pending");
  const card = { id: "acct_card", type: "utility_account", cardPayments: true, billHistory: [{ accountNumber: "Gold" }, { accountNumber: "Blue" }, { accountNumber: "1111" }] };
  const subs = { id: "acct_subs", type: "utility_account", billHistory: [{ accountNumber: "Videoco Cloud - Streaming DVR 30 Credits" }] };
  const meter = { id: "acct_power", type: "utility_account", billHistory: [{ accountNumber: "5618 605 8020" }] };
  const events = [card, subs, meter];
  const plan = (acct, line, extra = {}) => ({ kind: "known", autoKind: "bill", steps: [{ action: "approve-to-utility", body: { utilityAccountId: acct, accountNumber: line } }], ...extra });
  const raw = (title, extra = {}) => ({ title, ...extra });
  assert.match(lineDoubt(plan("acct_card", "1111"), raw("Example Card Gold Statement — Payment Due December 15"), {}, events), /names Gold, not 1111/, "a Gold statement filed under another card's number");
  assert.equal(lineDoubt(plan("acct_card", "1111"), raw("Card statement ending in 1111"), {}, events), null);
  assert.equal(lineDoubt(plan("acct_card", "Gold"), raw("Example Card Gold Payment Received"), {}, events), null);
  assert.match(lineDoubt(plan("acct_card", "Gold"), raw("Example Card Blue Payment Received"), {}, events), /names Blue, not Gold/);
  assert.match(lineDoubt(plan("acct_subs", "Videoco Cloud - Streaming DVR 30 Credits"), raw("Example — CarePlan One Individual"), {}, events), /doesn't mention/, "a renewal filed under another product's line");
  assert.equal(lineDoubt(plan("acct_subs", "Videoco Cloud - Streaming DVR 30 Credits"), raw("Example — Videoco Cloud Streaming DVR Storage Plan"), {}, events), null);
  assert.equal(lineDoubt(plan("acct_power", "5618 605 8020"), raw("Your electric bill is ready"), {}, events), null, "a meter number isn't expected in the email");
  assert.equal(lineDoubt(plan("acct_subs", "Videoco Cloud - Streaming DVR 30 Credits", { subscription: true }), raw("Card charge $4.99"), {}, events), null, "a recognizer's own rule isn't second-guessed");
  assert.equal(lineDoubt(plan("acct_subs", "Other", { kind: "guess" }), raw("x"), {}, events), null, "only plans that would act by themselves");
});

// ── Card payments: source, destination, and two notices of one payment ─────
test("card payments name their card and their source; a bank's notice links to the issuer's; a debit number is never a card line", () => {
  const { cardPaymentPick, lineDoubt, _useInstruments } = require("./pending");
  const instruments = require("./instruments");
  _useInstruments(instruments.validate([
    { type: "credit_card", institution: "Capital One", product: "Silver", last4: "3333", creditAccount: { accountId: "acct_co", line: "Silver ··3333" } },
    { type: "credit_card", institution: "Capital One", product: "Gold", last4: "1111", creditAccount: { accountId: "acct_co", line: "Gold ··1111" } },
    { type: "debit_card", institution: "Fidelity", last4: "7777", fundingAccount: { type: "checking", last4: "7777" } }]));
  const acct = (bills = []) => ({ id: "acct_co", type: "utility_account", provider: "Capital One", cardPayments: true, billHistory: bills });
  const issuer = { source_email_from: "capitalone@notification.capitalone.com", title: "Capital One Silver Payment Received — $35.59", amount_due: 35.59, due_date: "2026-10-16" };
  const bank = { source_email_from: "Fidelity.Alerts@Fidelity.com", title: "Fidelity Direct Debit — Capital One $35.59", amount_due: 35.59, account_number: "7777",
    notes: "Direct debit of $35.59 withdrawn from Fidelity account ending in 7777 to Capital One", extracted_at: "2026-10-19T09:00:00Z" };
  const a = cardPaymentPick(issuer, {}, [acct()]);
  assert.deepEqual([a.side, a.segment, a.destination.last4, a.counterpart], ["issuer", "Silver ··3333", "3333", null]);
  const b = cardPaymentPick(bank, {}, [acct([{ id: "b1", statementDate: "2026-10-16", totalAmount: 35.59, accountNumber: "Silver ··3333" }])]);
  assert.deepEqual([b.side, b.segment, b.source.last4, b.counterpart.id], ["bank", "", "7777", "b1"], "the debit is linked to the payment the issuer recorded");
  const alone = cardPaymentPick(bank, {}, [acct()]);
  assert.deepEqual([alone.counterpart, alone.destination], [null, null], "no issuer record yet: which card it paid is yours to say");
  const two = cardPaymentPick(bank, {}, [acct([{ id: "g", statementDate: "2026-10-16", totalAmount: 35.59, accountNumber: "Gold ··1111" },
    { id: "s", statementDate: "2026-10-17", totalAmount: 35.59, accountNumber: "Silver ··3333" }])]);
  assert.equal(two.ambiguous.length, 2, "two payments of that amount: never decided by amount");
  const again = cardPaymentPick(issuer, {}, [acct([{ id: "b1", statementDate: "2026-10-16", totalAmount: 35.59, accountNumber: "Silver ··3333" }])]);
  assert.equal(again.repeat.id, "b1", "the issuer's notice twice");
  const plan = { kind: "known", autoKind: "bill", steps: [{ action: "approve-to-utility", body: { utilityAccountId: "acct_co", accountNumber: "7777" } }] };
  assert.match(lineDoubt(plan, { title: "Direct debit" }, {}, [acct()]), /debit card or bank account/);
  _useInstruments([]);
});

test("a scheduled card payment is never a completed payment", () => {
  pending._useInstruments(require("./instruments").validate([
    { type: "credit_card", institution: "Capital One", product: "Travel Rewards", last4: "1111", holder: "primary", creditAccount: { accountId: "acct_cp", line: "Travel Rewards ··1111" } }]));
  const accounts = [{ id: "acct_cp", type: "utility_account", provider: "Capital One", cardPayments: true, billHistory: [] }];
  const notice = title => ({ source_email_from: "capitalone@notification.capitalone.com", source_email_subject: title, title, amount_due: 100, due_date: "2026-10-14" });
  assert.equal(pending.cardPaymentPick(notice("Capital One Travel Rewards One-time payment scheduled — $100.00"), {}, accounts).scheduled, true);
  assert.equal(pending.cardPaymentPick(notice("Capital One Travel Rewards Payment Received — $100.00"), {}, accounts).scheduled, false);
  const src = require("node:fs").readFileSync(require("node:path").join(__dirname, "pending.js"), "utf8");
  assert.match(src, /if \(pay\.scheduled\) return \{ \.\.\.manual,/, "the plan leaves a scheduled payment with you");
});
