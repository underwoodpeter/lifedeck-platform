// node --test cdk/lambda/test_execution.js -- governed execution in shadow
// (Phase 2 Release D; execution.js, execstore.js): no grant is ever live;
// controls, mandatory exclusions, layered families, verified subjects,
// last-moment checks (version, expiry, suspension, decay, changed
// circumstances), conflicts, sampling, atomic rule-wide usage limits across
// concurrent items, idempotent plans, suspension from the owner's own undo
// time, rollback to manual, and the evaluation (owner decisions only as
// ground truth). Isolated fixtures and simulated grants; an in-memory intel
// table as in test_rules.js; no AWS calls. Placeholder data only.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");

// ── A tiny DynamoDB expression evaluator (as in test_decisions.js) ─────────
function tokenize(src) {
  return src.match(/\(|\)|,|<>|<=|>=|=|<|>|[#:]?[A-Za-z_][\w.]*/g);
}
function evaluate(expr, item, names = {}, values = {}) {
  if (!expr) return true;
  const t = tokenize(expr); let i = 0;
  const peek = () => t[i], next = () => t[i++];
  const expect = tok => { const got = next(); if (got !== tok) throw new Error(`expected ${tok}, got ${got} in ${expr}`); };
  const operand = () => { const tok = next(); if (tok.startsWith(":")) return values[tok]; return item[tok.startsWith("#") ? names[tok] : tok]; };
  const scalar = v => v == null ? undefined : v.S ?? (v.N != null ? Number(v.N) : v.BOOL);
  const primary = () => {
    if (peek() === "(") { next(); const v = or(); expect(")"); return v; }
    if (["attribute_exists", "attribute_not_exists", "begins_with"].includes(peek())) {
      const fn = next(); expect("(");
      const a = operand();
      if (fn === "begins_with") { expect(","); const b = operand(); expect(")"); return !!a && String(a.S).startsWith(b.S); }
      expect(")");
      return fn === "attribute_exists" ? a !== undefined : a === undefined;
    }
    const a = scalar(operand()), op = next(), b = scalar(operand());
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
  for (const [, kw, body] of expr.matchAll(/(SET|REMOVE|ADD)\s+(.*?)(?=\s+(?:SET|REMOVE|ADD)\s|$)/g))
    for (const part of body.split(",").map(x => x.trim())) {
      if (kw === "SET") { const [k, v] = part.split("=").map(x => x.trim()); item[name(k)] = structuredClone(values[v]); }
      if (kw === "REMOVE") delete item[name(part)];
      if (kw === "ADD") { const [k, v] = part.split(/\s+/); item[name(k)] = { N: String(Number(item[name(k)]?.N || 0) + Number(values[v].N)) }; }
    }
}

// ── The intel table ────────────────────────────────────────────────────────
let table = new Map();
let failTransactions = false;
const tick = () => new Promise(r => setImmediate(r));
const cmd = n => class { constructor(input) { this.input = input; this.name = n; } };
const ccf = () => Object.assign(new Error("The conditional request failed"), { name: "ConditionalCheckFailedException" });
const keyOf = k => `${k.PK.S}|${k.SK.S}`;
const dynamo = { async send(c) {
  await tick();
  const i = c.input;
  if (c.name === "GetItem") { const it = table.get(keyOf(i.Key)); return it ? { Item: structuredClone(it) } : {}; }
  if (c.name === "Query") return { Items: [...table.values()].filter(it => evaluate(i.KeyConditionExpression, it, i.ExpressionAttributeNames, i.ExpressionAttributeValues)
    && evaluate(i.FilterExpression, it, i.ExpressionAttributeNames, i.ExpressionAttributeValues)).sort((a, b) => a.SK.S.localeCompare(b.SK.S)).map(x => structuredClone(x)) };
  if (c.name === "PutItem") {
    if (!evaluate(i.ConditionExpression, table.get(keyOf(i.Item)) || {}, i.ExpressionAttributeNames, i.ExpressionAttributeValues)) throw ccf();
    table.set(keyOf(i.Item), structuredClone(i.Item)); return {};
  }
  if (c.name === "UpdateItem") {
    const item = table.get(keyOf(i.Key)) || { PK: i.Key.PK, SK: i.Key.SK };
    if (!evaluate(i.ConditionExpression, item, i.ExpressionAttributeNames, i.ExpressionAttributeValues)) throw ccf();
    applyUpdate(i.UpdateExpression, item, i.ExpressionAttributeNames, i.ExpressionAttributeValues);
    table.set(keyOf(i.Key), item); return {};
  }
  if (c.name === "DeleteItem") { table.delete(keyOf(i.Key)); return {}; }
  if (c.name === "TransactWriteItems") {
    if (failTransactions) throw Object.assign(new Error("Throttled"), { name: "ProvisionedThroughputExceededException" });
    // All conditions first, then all writes: all or nothing.
    const ops = i.TransactItems.map(op => { const [kind, x] = Object.entries(op)[0]; return { kind, x, key: keyOf(x.Key || x.Item) }; });
    for (const o of ops)
      if (o.x.ConditionExpression && !evaluate(o.x.ConditionExpression, table.get(o.key) || {}, o.x.ExpressionAttributeNames, o.x.ExpressionAttributeValues))
        throw Object.assign(new Error("Transaction cancelled"), { name: "TransactionCanceledException" });
    for (const o of ops) {
      if (o.kind === "Put") table.set(o.key, structuredClone(o.x.Item));
      if (o.kind === "Delete") table.delete(o.key);
      if (o.kind === "Update") { const it = table.get(o.key) || { PK: o.x.Key.PK, SK: o.x.Key.SK }; applyUpdate(o.x.UpdateExpression, it, o.x.ExpressionAttributeNames, o.x.ExpressionAttributeValues); table.set(o.key, it); }
    }
    return {};
  }
  throw new Error(`unexpected ${c.name}`);
} };
const fakes = { "@aws-sdk/client-dynamodb": { DynamoDBClient: class {}, ...Object.fromEntries(["GetItemCommand", "QueryCommand", "PutItemCommand", "UpdateItemCommand",
  "DeleteItemCommand", "TransactWriteItemsCommand"].map(n => [n, cmd(n.replace(/Command$/, ""))])) } };
const load = Module._load;
Module._load = function (request, ...rest) { return fakes[request] || load.call(this, request, ...rest); };

process.env.INTEL_TABLE_NAME = "intel";
const evidence = require("./evidence");
const { journal, fromAttr, toAttr } = require("./journal");
const { rulestore } = require("./rulestore");
const { execstore } = require("./execstore");
const execution = require("./execution");
const families = require("./families");
const instruments = require("./instruments");

const OWNER = "owner-1";
const PK = { S: `USER#${OWNER}` };
const intel = journal(dynamo, OWNER);
const plain = it => { const { PK: _p, SK: _s, ...rest } = fromAttr({ M: it }); return rest; };
const items = prefix => [...table.values()].filter(it => it.SK.S.startsWith(prefix)).map(plain);
const reset = () => { table = new Map(); failTransactions = false; };

const REGISTRY = instruments.validate([
  { id: "ins_01JZZZZZZZZZZZZZZZZZZZZZZA", type: "credit_card", institution: "Example Bank", product: "Gold", last4: "1111", holder: "primary", creditAccount: { accountId: "acct_card", line: "Gold ··1111" } },
  { id: "ins_01JZZZZZZZZZZZZZZZZZZZZZZD", type: "credit_card", institution: "Example Bank", product: "Silver", last4: "3333", holder: "primary", creditAccount: { accountId: "acct_card", line: "Silver ··3333" } }]);
const EVENTS = [
  { id: "acct_card", type: "utility_account", provider: "Example Bank", cardPayments: true, billHistory: [] },
  { id: "acct_apple", type: "utility_account", provider: "Apple Subscriptions", billHistory: [{ id: "b1", accountNumber: "Care Plan", statementDate: "2026-11-20", totalAmount: 19.99 }] },
  { id: "acct_stream", type: "utility_account", provider: "Streamer", billHistory: [{ id: "b2", accountNumber: "Basic", statementDate: "2026-11-20", totalAmount: 9.99 }] },
  { id: "acct_electric", type: "utility_account", provider: "Electric", billHistory: [] },
  { id: "acct_rewards", type: "loyalty_account", provider: "Example Rewards", accountNumber: "EX12345678" }];
const ACCOUNTS = [{ id: "acct_card", type: "utility_account", label: "Example Bank", cardPayments: true, lines: ["Gold ··1111", "Silver ··3333"] },
  { id: "acct_apple", type: "utility_account", label: "Apple Subscriptions", provider: "Apple Subscriptions", billLines: ["Care Plan"] },
  { id: "acct_stream", type: "utility_account", label: "Streamer", provider: "Streamer", billLines: ["Basic"] },
  { id: "acct_electric", type: "utility_account", label: "Electric" }, { id: "acct_rewards", type: "loyalty_account", label: "Example Rewards" }];
const rstore = () => rulestore({ dynamo, table: "intel", owner: OWNER, intel, inboxRows: async () => new Map(), accounts: async () => ACCOUNTS,
  instrumentList: async () => ({ list: REGISTRY, version: 2 }), cardsSeen: async () => [{ last4: "1111", holders: ["1111"], rows: 10, last: "2026-12-01" }] });
let CONTROLS = {};
const xstore = (rs = rstore()) => execstore({ dynamo, table: "intel", owner: OWNER, intel, rules: rs, controls: async () => CONTROLS });
const ctx = { events: EVENTS, registry: REGISTRY, verifySubscription: (acct, line, amount) => acct?.id === "acct_apple" && line === "Care Plan" && amount === 19.99 };
const NOW = "2026-12-12T12:00:00.000Z";
const cls0 = { floor: null, uncertain: false };

// An Inbox item and its legacy plan.
const ledgerItem = (id, amount, last4 = "1111") => ({ item: { id, title: `Purchase alert ${amount}` },
  raw: { source_email_from: "alerts@notification.examplebank.com", title: `Purchase of $${amount} on card ending in ${last4}`, amount_due: amount },
  plan: { kind: "known", autoKind: "bill", ledger: true, text: "Add to card spending", steps: [{ action: "approve-to-ledger" }] } });
const withFams = (x, cls = cls0) => ({ ...x, cls, fams: execution.familiesOf(x.plan, x.raw, x.item, cls, ctx) });

// ── Controls ───────────────────────────────────────────────────────────────
test("controls: shadow by default, live refused, master and per-family switches; the legacy kinds untouched", () => {
  const c = execution.controlsOf({ kinds: { bill: true } });
  assert.deepEqual([c.master, c.mode, c.families.P1, c.families.B], [true, "shadow", true, true]);
  assert.equal(execution.LIVE_EXECUTION, false);
  assert.match(execution.checkControls({ execution: { mode: "live" } }).join(), /shadow only/);
  assert.match(execution.checkControls({ execution: { mode: "turbo" } }).join(), /off or shadow/);
  assert.match(execution.checkControls({ execution: { families: { Z9: false } } }).join(), /no family Z9/);
  assert.deepEqual(execution.checkControls({ master: false, execution: { mode: "off", families: { P1: false } } }), []);
  assert.equal(execution.controlsOf({ master: false }).master, false);
  assert.equal(execution.controlsOf({ execution: { families: { R1: false } } }).families.R1, false);
  // The settings handler changes only what it is sent: the kinds stay as they were.
  const src = fs.readFileSync(path.join(__dirname, "pending.js"), "utf8");
  const h = src.slice(src.indexOf('if (path.endsWith("/pending/auto-settings"))'), src.indexOf("// Auto actions from the last LOG_DAYS days"));
  assert.match(h, /const kinds = reqBody\.kinds \? .* : cur\.kinds \|\| \{\}/);
  assert.match(h, /intel\.record\(\{ action: "auto-settings"/, "journaled before it takes effect");
});

// ── Families of a plan, and their subjects ─────────────────────────────────
test("a plan's layers: processing, routing, attention, execution; subjects resolved and verified", () => {
  const p1 = withFams(ledgerItem("i1", 40));
  assert.deepEqual(p1.fams.map(f => [f.family, f.layer]), [["P1", "processing"], ["A4", "attention"]]);
  assert.equal(p1.fams[0].subject, "ins_01JZZZZZZZZZZZZZZZZZZZZZZA");
  assert.equal(withFams(ledgerItem("i2", 40, "9999")).fams[0].subject, null, "an unknown card: no subject");
  const pay = (from, line) => withFams({ item: { id: "i3" }, raw: { source_email_from: from, title: "Payment received", amount_due: 500 },
    plan: { kind: "known", autoKind: "bill", steps: [{ action: "approve-to-utility", body: { utilityAccountId: "acct_card", accountNumber: line } }] } });
  assert.deepEqual([pay("x@notification.examplebank.com", "Gold ··1111").fams[0].family, pay("x@notification.examplebank.com", "Gold ··1111").fams[0].subject], ["R1", "acct_card|Gold ··1111"]);
  assert.equal(pay("alerts@otherbank.com", "Gold ··1111").fams[0].family, "R2", "the bank's side of a card payment");
  const sub = (amount, line = "Care Plan", acct = "acct_apple") => withFams({ item: { id: "i4" }, raw: { title: `Receipt ${line}`, amount_due: amount },
    plan: { kind: "known", autoKind: "bill", subscription: true, steps: [{ action: "approve-to-utility", body: { utilityAccountId: acct, accountNumber: line } }] } }).fams[0];
  assert.deepEqual([sub(19.99).family, sub(19.99).subject, sub(19.99).verified], ["P3", "acct_apple|Care Plan", true]);
  assert.equal(sub(24.99).verified, false, "a price change isn't verified");
  assert.equal(sub(9.99, "Basic", "acct_stream").verified, false, "no adapter, no verification");
  const loyalty = text => withFams({ item: { id: "i5" }, raw: { title: text }, plan: { kind: "known", autoKind: "loyalty", steps: [{ action: "approve-to-loyalty", body: { loyaltyAccountId: "acct_rewards" } }] } }).fams[0];
  assert.deepEqual([loyalty("Statement for member ••5678").family, loyalty("Statement for member ••5678").subject], ["R4", "acct_rewards"]);
  assert.match(loyalty("Your statement").unresolved, /member's number/, "no member number: held for you");
  const b = withFams({ item: { id: "i6" }, raw: { title: "Flight change" }, plan: { kind: "known", autoKind: "update", steps: [{ action: "approve" }] } });
  assert.equal(b.fams[0].family, "B");
  for (const [cls, fam] of [[{ floor: "safety" }, "A1"], [{ floor: "security" }, "A2"], [{ floor: "action_required" }, "A3"], [{ floor: "financial_alert" }, "A3"], [{ floor: null, uncertain: true }, "A3"], [cls0, "A4"]])
    assert.equal(execution.attentionOf(cls), fam);
  const dup = withFams({ item: { id: "i7" }, raw: { title: "again" }, plan: { kind: "known", autoKind: "dismiss", duplicate: true, steps: [{ action: "reject" }] } });
  assert.deepEqual([dup.fams[0].family, dup.fams[0].verified], ["P2", true]);
});

// ── Deciding one item ──────────────────────────────────────────────────────
const version = (over = {}) => ({ ruleId: "rul_01JZZZZZZZZZZZZZZZZZZZZZZ1", version: 1, hash: "h1", status: "suggested", executes: false, promotable: true, recordedAt: "2026-12-10T00:00:00.000Z",
  scope: { family: "P1", subject: "ins_01JZZZZZZZZZZZZZZZZZZZZZZA" }, action: { kind: "ledger" }, conditions: {}, limits: { amountMax: 100 },
  identities: { subject: { id: "ins_01JZZZZZZZZZZZZZZZZZZZZZZA", label: "Gold ··1111" } }, ...over });
const decideWith = (x, { rules = [version()], grants = new Map(), suspensions = new Map(), controls = execution.controlsOf({}), now = NOW, changedFor = () => null, adjust } = {}) =>
  execution.decide({ ...withFams(x.cls ? x : { ...x }), ...(x.cls ? { cls: x.cls, fams: x.fams } : {}), rules, heads: new Map(rules.map(r => [r.ruleId, r])), grants, suspensions, controls, now, changedFor, adjust });
// An item id the sampler leaves alone for this rule, and one it picks.
const unsampled = (n, ruleId = version().ruleId) => { for (let i = 0; ; i++) if (!execution.sampled(`${n}-${i}`, ruleId)) return `${n}-${i}`; };
const picked = n => { for (let i = 0; ; i++) if (execution.sampled(`${n}-${i}`, version().ruleId)) return `${n}-${i}`; };

test("an authorized, granted rule would execute: recorded, never done", () => {
  const r = decideWith(ledgerItem(unsampled("ok"), 40));
  assert.deepEqual([r.result, r.live, r.executed], ["would-execute", false, false]);
  assert.equal(r.layers[0].simulated, true, "a simulated grant from the authorized rule");
  assert.equal(r.reserve[0].limits.amountMax, 100);
  assert.match(r.planId, /^x_[0-9a-f]{24}$/);
  assert.equal(decideWith(ledgerItem(r.itemId, 40)).planId, r.planId, "the same plan, the same id");
});

test("mandatory exclusions, suggestion-only rules, ceilings, missing rules and switches all leave it to you", () => {
  for (const floor of ["safety", "security", "action_required", "financial_alert"]) {
    const x = { ...ledgerItem(unsampled(floor), 40) };
    const r = decideWith({ ...withFams(x, { floor, uncertain: false }) });
    assert.deepEqual([r.result, r.exclusion], ["excluded", floor]);
  }
  assert.equal(decideWith(withFams(ledgerItem(unsampled("u"), 40), { floor: null, uncertain: true })).result, "excluded");
  assert.equal(decideWith(ledgerItem(unsampled("so"), 40), { rules: [version({ promotable: false })] }).result, "suggest-only");
  const over = decideWith(ledgerItem(unsampled("over"), 140));
  assert.deepEqual([over.result, over.refusals[0].kind], ["manual", "ceiling"]);
  assert.match(decideWith(ledgerItem(unsampled("none"), 40), { rules: [] }).why, /no rule/);
  assert.match(decideWith(ledgerItem(unsampled("other"), 40, "3333")).why, /no authorized rule covers/, "another card's rule never covers it");
  assert.equal(decideWith(ledgerItem(unsampled("off"), 40), { controls: execution.controlsOf({ master: false }) }).result, "off");
  assert.equal(decideWith(ledgerItem(unsampled("off2"), 40), { controls: execution.controlsOf({ execution: { mode: "off" } }) }).result, "off", "rollback to manual");
  assert.match(decideWith(ledgerItem(unsampled("fam"), 40), { controls: execution.controlsOf({ execution: { families: { P1: false } } }) }).why, /P1 is switched off/);
  const b = decideWith({ item: { id: "b" }, raw: { title: "Flight change" }, plan: { kind: "known", autoKind: "update", steps: [{ action: "approve" }] } },
    { rules: [version({ scope: { family: "B" }, promotable: false, limits: null })] });
  assert.equal(b.result, "suggest-only", "a timeline change is always yours");
});

test("last-moment checks: rule version, expiry, suspension from its own time, decay, changed circumstances", () => {
  const id = unsampled("lm");
  const g = (over = {}) => new Map([[version().ruleId, [{ ...execution.simulatedGrant(version()), grantId: "grt_x", simulated: false, ...over }]]]);
  assert.equal(decideWith(ledgerItem(id, 40), { grants: g() }).result, "would-execute");
  // The rule moved on to version 2: the grant was for version 1.
  const v2 = version({ version: 2, hash: "h2" });
  const r = decideWith(ledgerItem(id, 40), { rules: [v2], grants: new Map([[v2.ruleId, [{ ...execution.simulatedGrant(version()), grantId: "grt_x", simulated: false }]]]) });
  assert.match(r.layers[0].why || r.why, /no execution authorization|changed since/);
  assert.match(decideWith(ledgerItem(id, 40), { grants: g({ authorizationExpiresAt: "2026-12-01T00:00:00.000Z" }) }).why, /expired/);
  assert.match(decideWith(ledgerItem(id, 40), { grants: g({ status: "revoked" }) }).why, /no execution authorization|revoked/);
  // Suspended from the undo's own time: items before it weren't, items after are.
  const s = new Map([[version().ruleId, { at: "2026-12-11T09:00:00.000Z", why: "you undid what it covers" }]]);
  assert.match(decideWith(ledgerItem(id, 40), { suspensions: s }).why, /suspended since 2026-12-11/);
  assert.equal(decideWith(ledgerItem(id, 40), { suspensions: s, now: "2026-12-11T08:59:00.000Z" }).result, "would-execute");
  // Decay: not confirmed for longer than the half-life.
  const old = g({ grantedAt: "2026-01-01T00:00:00.000Z", confirmedAt: "2026-01-01T00:00:00.000Z" });
  assert.match(decideWith(ledgerItem(id, 40), { grants: old }).why, /reconfirm/);
  assert.equal(decideWith(ledgerItem(id, 40), { grants: old, adjust: x => ({ ...x, confirmedAt: "2026-12-01T00:00:00.000Z" }) }).result, "would-execute", "your confirmation resets it");
  assert.match(decideWith(ledgerItem(id, 40), { changedFor: () => "the card was replaced or closed" }).why, /changed since it was authorized: the card was replaced/);
  assert.equal(execution.changedSince({ basis: { subject: "a" } }, { family: "P1", subject: "a" }, { subjectNow: false }), "its subject no longer verifies");
});

test("conflicts and combined layers; sampling sends some to you", () => {
  const r3 = version({ ruleId: "rul_01JZZZZZZZZZZZZZZZZZZZZZZ3", scope: { family: "R3" }, action: { kind: "bill" }, limits: { amountMax: 500 }, identities: {} });
  const filing = { item: { id: unsampled("r3") }, raw: { title: "Electric bill", amount_due: 80 }, plan: { kind: "known", autoKind: "bill", steps: [{ action: "approve-to-utility", body: { utilityAccountId: "acct_electric" } }] } };
  assert.equal(decideWith(filing, { rules: [r3] }).result, "would-execute");
  assert.equal(families.combine([{ family: "P3", result: "suggest", destination: "a" }, { family: "R3", result: "suggest", destination: "b" }]).conflict, true);
  const s = decideWith(ledgerItem(picked("s"), 40));
  assert.deepEqual([s.result, s.sampled], ["sampled", true]);
  const n = 400, hits = Array.from({ length: n }, (_, i) => execution.sampled(`item-${i}`, "rul_x")).filter(Boolean).length;
  assert.ok(hits > n / 20 && hits < n / 5, `about 1 in 10 sampled (${hits}/${n})`);
});

// ── Grants, usage and the shadow run (the store) ───────────────────────────
async function authorizeP1(rs, amountMax = 100) {
  const r = await rs.handle("POST", "/pending/rules/families/P1", { mode: "authorize", subject: "ins_01JZZZZZZZZZZZZZZZZZZZZZZA", limits: { amountMax } }, {});
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
}

test("a grant is the owner's journaled decision, shadow only, bound to one rule version", async () => {
  reset();
  const rs = rstore(), xs = xstore(rs);
  const v = await authorizeP1(rs);
  const exp = new Date(Date.now() + 30 * 864e5).toISOString();
  const body = { mode: "shadow", version: 1, limits: { amountMax: 50, perDay: 3, perMonth: 20 }, authorizationExpiresAt: exp };
  await assert.rejects(xs.grant(v.ruleId, { ...body, mode: "live" }), e => e.status === 403);
  await assert.rejects(xs.grant(v.ruleId, { ...body, version: 2 }), /version you reviewed/);
  await assert.rejects(xs.grant(v.ruleId, { ...body, limits: { ...body.limits, amountMax: 500 } }), /can't exceed the rule's 100/);
  await assert.rejects(xs.grant(v.ruleId, { ...body, authorizationExpiresAt: "2020-01-01" }), /future date/);
  assert.equal(items("GRANT#").length, 0, "a refused grant writes nothing");
  const g = await xs.grant(v.ruleId, body);
  assert.deepEqual([g.mode, g.live, g.version, g.hash, g.limits.amountMax], ["shadow", false, 1, v.hash, 50]);
  const d = items("DECISION#").find(x => x.category === "execution");
  assert.deepEqual([d.actor, d.outcome, d.authority.level, evidence.eligible(d)], ["owner", "granted", "explicit", false]);
  assert.equal(items("RULEV#").every(x => x.executes === false), true, "the rule keeps executes: false");
  await xs.revoke(g.grantId, {});
  assert.equal(items("GRANT#")[0].status, "revoked");
  await assert.rejects(xs.revoke(g.grantId, {}), /Already revoked/);
});

test("rule-wide usage limits hold across concurrent items; the same plan is reserved once", async () => {
  reset();
  const xs = xstore();
  const r = { grantId: "grt_test", ruleId: "rul_t", amount: 40, limits: { perDay: 3, perMonth: 5, amountPerMonth: 200 } };
  const results = await Promise.all(Array.from({ length: 10 }, (_, i) => xs.reserve(r, `x_plan${i}`, NOW)));
  assert.equal(results.filter(x => x.ok).length, 3, "exactly the daily limit, however they interleave");
  assert.equal(items("RES#").length, 3);
  assert.equal(items("USE#grt_test#D#").find(Boolean).n, 3);
  assert.deepEqual(await xs.reserve(r, "x_plan0", NOW), { ok: true, duplicate: true }, "the same plan again is the same reservation");
  assert.equal(items("USE#grt_test#D#").find(Boolean).n, 3, "and isn't counted twice");
  // The monthly amount: two more days, but 200 a month stops it at 5 × 40.
  const next = await Promise.all(Array.from({ length: 4 }, (_, i) => xs.reserve(r, `x_next${i}`, "2026-12-13T12:00:00.000Z")));
  assert.equal(next.filter(x => x.ok).length, 2, "month total 5 uses / $200");
  assert.match((await xs.reserve({ ...r, amount: 250 }, "x_big", "2026-12-20T12:00:00.000Z")).why, /over 200 a month/);
});

test("the shadow run: recorded idempotently, nothing executed, the Inbox and main table untouched", async () => {
  reset(); CONTROLS = {};
  const rs = rstore(), xs = xstore(rs);
  const { ruleId } = await authorizeP1(rs);
  const its = [ledgerItem(unsampled("run1", ruleId), 40), ledgerItem(unsampled("run2", ruleId), 140), withFams(ledgerItem(unsampled("run3", ruleId), 40), { floor: "security", uncertain: false })].map(x => x.cls ? x : withFams(x));
  const before = new Set(table.keys());
  const out = await xs.run(its, { now: NOW });
  assert.deepEqual(out.byResult, { "would-execute": 1, manual: 1, excluded: 1 });
  const written = [...table.keys()].filter(k => !before.has(k)).map(k => k.split("|")[1].split("#")[0]);
  assert.deepEqual([...new Set(written)].sort(), ["EXEC", "RES", "USE"], "only shadow records in the intel table");
  const again = await xs.run(its, { now: NOW });
  assert.deepEqual([again.recorded, again.unchanged], [0, 3], "a second run changes nothing");
  assert.equal(items("USE#").find(u => u.n).n, 1, "the same plan isn't counted twice");
  const ex = await xs.forItems(its.map(x => x.item.id));
  assert.equal(ex[its[0].item.id].result, "would-execute");
  assert.match(ex[its[2].item.id].layers.find(l => l.family === "P1").why, /mandatory exclusion: security/);
  assert.equal(ex[its[2].item.id].layers.find(l => l.family === "A2").notify, "now");
  // Rollback: execution off and every item is yours; the kinds aren't touched.
  CONTROLS = { kinds: { bill: true }, execution: { mode: "off" } };
  assert.deepEqual((await xs.run(its, { now: NOW })).byResult, { off: 3 });
  assert.deepEqual(CONTROLS.kinds, { bill: true });
  // No evidence came of any of it.
  assert.equal(evidence.fold(items("DECISION#")).size, 0);
  // The shadow pass never acts: no handler calls, commands or Inbox writes.
  const src = fs.readFileSync(path.join(__dirname, "pending.js"), "utf8");
  const shadow = src.slice(src.indexOf("async function releaseDShadow("), src.indexOf("// ── Auto actions, review log and undo"));
  assert.doesNotMatch(shadow.slice(0, shadow.indexOf("\n}\n")), /exports\.handler|runCommand|sendPending|DocPutCommand|UpdateItemCommand/);
});

test("an owner's undo or different decision suspends the rule from that decision's time; agreeing confirms it; resuming is the owner's", async () => {
  reset(); CONTROLS = {};
  const rs = rstore(), xs = xstore(rs);
  const v = await authorizeP1(rs);
  const a = ledgerItem(unsampled("j1", v.ruleId), 40), b = ledgerItem(unsampled("j2", v.ruleId), 30);
  await xs.run([withFams(a), withFams(b)], { now: NOW });
  const put = d => table.set(`${PK.S}|DECISION#${d.decidedAt}#${d.decisionId}`, { PK, SK: { S: `DECISION#${d.decidedAt}#${d.decisionId}` }, ...toAttr(d).M });
  const owner = (id, itemId, at, outcome, promotedId) => ({ decisionId: id, itemId, decidedAt: at, actor: "owner", trusted: true, authority: { level: "explicit", decisionId: id, by: "owner" }, outcome, result: { promotedId } });
  // Legacy automation agreeing is never ground truth, and never confirms or suspends.
  put({ ...owner("d_auto", a.item.id, "2026-12-12T12:30:00.000Z", "rejected", null), actor: "automatic", authority: { level: "none" } });
  put(owner("d_yes", a.item.id, "2026-12-12T13:00:00.000Z", "approved", "card-ledger"));
  put(owner("d_no", b.item.id, "2026-12-12T14:15:00.000Z", "rejected", null));
  const n = await xs.noteDecisions();
  assert.deepEqual([n.checked, n.suspended, n.confirmed], [2, 1, 1]);
  const s = (await xs.suspensions()).get(v.ruleId);
  assert.deepEqual([s.at, s.decisionId, s.kind], ["2026-12-12T14:15:00.000Z", "d_no", "contradicts"], "dated at your decision, not when it was noticed");
  assert.equal((await xs.noteDecisions()).checked, 0, "each decision is looked at once");
  // After the suspension the rule waits for you; resuming is your journaled decision.
  const later = ledgerItem(unsampled("j3", v.ruleId), 20);
  await xs.run([withFams(later)], { now: "2026-12-12T15:00:00.000Z" });
  assert.match((await xs.forItems([later.item.id]))[later.item.id].why, /suspended since 2026-12-12 \(you decided differently\)/);
  await xs.resume(v.ruleId, { note: "checked" });
  assert.equal((await xs.suspensions()).size, 0);
  assert.equal(items("DECISION#").filter(d => d.action === "execution-resume").length, 1);
  await assert.rejects(xs.resume(v.ruleId, {}), /isn't suspended/);
});

test("evaluation: owner decisions only as ground truth; unauthorized, exclusions, refusals, coverage, workload, contamination", () => {
  const rec = (itemId, result, layers, extra = {}) => ({ itemId, result, at: NOW, layers, refusals: [], ...extra });
  const L = (family, result, over = {}) => ({ family, layer: families.BY_ID.get(family).layer, result, destination: "card-ledger", ruleId: "rul_a", grantId: "sim:a", limits: { amountMax: 100 }, amount: 40, ...over });
  const records = [
    rec("ok", "would-execute", [L("P1", "would-execute")]),
    rec("bad", "would-execute", [L("P1", "would-execute")]),
    rec("legacy", "would-execute", [L("P1", "would-execute")]),
    rec("over", "would-execute", [L("P1", "would-execute", { amount: 500 })]),
    rec("ex", "excluded", [L("P1", "excluded")], { exclusion: "security" }),
    rec("wait", "manual", [L("R3", "manual", { destination: "acct_electric" })], { refusals: [{ kind: "ceiling" }] }),
    rec("c", "conflict", [], { conflict: true }),
    rec("s", "sampled", [L("P1", "would-execute")], { sampled: true })];
  const own = (itemId, outcome, promotedId) => ({ itemId, decidedAt: NOW, actor: "owner", authority: { level: "explicit" }, outcome, result: { promotedId } });
  const decisions = [own("ok", "approved", "card-ledger"), own("bad", "rejected", null), { ...own("legacy", "rejected", null), actor: "automatic", authority: { level: "none" } },
    own("wait", "approved", "acct_other"), own("s", "approved", "card-ledger")];
  const e = execution.evaluate({ records, decisions, evidenceRefs: [{ decisionId: "d1" }, { decisionId: "d2" }], eligible: r => r.decisionId === "d1" });
  assert.deepEqual([e.ownerValidated, e.accuracy.proposals, e.accuracy.correct, e.accuracy.incorrect], [4, 3, 2, 1], "automatic decisions are not ground truth; a sampled proposal you confirmed is correct");
  assert.deepEqual(e.incorrectProposed.map(x => x.itemId), ["bad"]);
  assert.deepEqual(e.safeAbstention, { abstained: 1, ownerActedDifferently: 1, ownerConfirmedLegacy: 0 });
  assert.deepEqual(e.potentiallyUnauthorized, ["over"], "found independently of the decision");
  assert.deepEqual([e.mandatoryExclusions, e.refusals.ceiling, e.conflicts, e.workload.sampled, e.coverage.wouldExecute], [1, 1, 1, 1, 4]);
  assert.deepEqual(e.contamination, { evidenceRefs: 2, notEligible: 1 });
});

test("the observation period: begun once, by your journaled decision, with its earliest review 14 days on", async () => {
  reset(); CONTROLS = {};
  const xs = xstore();
  const o = await xs.setObservation({ startedAt: "2026-12-12T02:31:46.569Z", note: "first real shadow event" });
  assert.deepEqual([o.startedAt, o.earliestReviewAt], ["2026-12-12T02:31:46.569Z", "2026-12-26T02:31:46.569Z"]);
  await assert.rejects(xs.setObservation({ startedAt: "2026-12-13" }), /already began/);
  const d = items("DECISION#").find(x => x.action === "execution-observation");
  assert.deepEqual([d.actor, d.category, evidence.eligible(d)], ["owner", "execution", false]);
  const r = await xs.report();
  assert.deepEqual(r.observation, { startedAt: o.startedAt, earliestReviewAt: o.earliestReviewAt, decisionId: o.decisionId });
});
