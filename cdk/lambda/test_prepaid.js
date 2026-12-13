// node --test cdk/lambda/test_prepaid.js -- prepaid accounts with automatic
// replenishment (prepaid.js): a replenishment adjustment is a settings
// change, never a bill; a replenishment is prepaid funding, filed once; toll
// activity is drawn from the balance and never counted again; learning is by
// purpose, so rejecting one kind never teaches the Inbox to reject the
// sender's other kind. Synthetic emails (a fake account number).
const test = require("node:test");
const assert = require("node:assert/strict");
const pp = require("./prepaid");

const NOTICE = {
  event_type: "utility_bill", vendor: "Example Toll", amount_due: 30, account_number: "01-******1234", billing_cadence: "monthly",
  source_email_from: "donotreply@toll.example.invalid", source_email_subject: "Example Toll Account Replenishment Adjustment",
  email_body_preview: "RE: Example Toll Individual Account #: 01-******1234 In accordance with the Example Toll Customer Agreement, a review of your usage was performed recently for the period 06/01/2026 - 08/30/2026. Your current replenishment amount does not reflect your account monthly usages. Over the last three months, your average toll usage was: $0. We recommend that you replenish your account approximately once a month and are therefore adjusting your current toll replenishment amount from $40 to the new toll replenishment of $30, approximating your average monthly toll usage. If your account is replenished by cash or check, you will see a low balance message in the toll lane when your prepaid toll balance drops below 50% of your replenishment amount. If your account is replenished automatically by credit card, the charge for the new toll replenishment amount will be processed whenever your account balance is below $15.00 if you are an individual account holder. Please note that your account will be evaluated and adjusted every 90 days.",
};
const CHARGE = {
  event_type: "utility_bill", vendor: "Example Toll", amount_due: 30, account_number: "01-******1234",
  source_email_from: "donotreply@toll.example.invalid", source_email_subject: "Example Toll Account Replenishment",
  email_body_preview: "Your Example Toll account 01-******1234 has been replenished. A replenishment of $30.00 was charged to your credit card ending in 4321 on 12/20/2026. Transaction #: ZP100001.",
};
const USAGE = {
  event_type: "utility_bill", vendor: "Example Toll", amount_due: 4.5, account_number: "01-******1234",
  source_email_from: "donotreply@toll.example.invalid", source_email_subject: "Your Example Toll toll statement is ready",
  email_body_preview: "Your toll statement for November: 3 tolls, $4.50, paid from your prepaid balance.",
};

test("an adjustment notice is a settings change with its settings; nothing about it is a bill", () => {
  const p = pp.classify(NOTICE);
  assert.equal(p.purpose, "config");
  assert.equal(p.last4, "1234");
  assert.deepEqual(p.settings, { amount: 30, previousAmount: 40, threshold: 15, thresholdPercent: null, reviewEveryDays: 90, effectiveDate: null,
    reviewPeriod: { from: "2026-06-01", to: "2026-08-30" }, averageUsage: 0 });
  // A future "will be processed" is not money moved.
  assert.notEqual(p.purpose, "charge");
});

test("a replenishment is a charge (amount, card, date); toll activity is usage", () => {
  assert.deepEqual(pp.classify(CHARGE), { purpose: "charge", provider: "Example Toll", last4: "1234", amount: 30, card: "4321", date: "2026-12-20", reference: "ZP100001" });
  assert.equal(pp.classify(USAGE).purpose, "usage");
  // Other prepaid services, the same way.
  assert.equal(pp.classify({ vendor: "Synthetic Transit", email_body_preview: "Your auto-reload amount has been changed to $25. We'll reload when your balance falls below $5." }).purpose, "config");
  assert.equal(pp.classify({ vendor: "Synthetic Coffee", email_body_preview: "Auto-reload: $25.00 was charged to your card ending 9999." }).purpose, "charge");
  assert.equal(pp.classify({ vendor: "Synthetic Power", amount_due: 80, email_body_preview: "Your electric bill is ready. Amount due $80." }), null, "an ordinary bill isn't prepaid");
});

test("the account by its permanent record: the account number on file, else the provider name; two equally good, none", () => {
  const acct = { id: "e_ez", type: "utility_account", provider: "Example Toll", replenish: { amount: 30 } };
  const other = { id: "e_x", type: "utility_account", provider: "Synthetic Power" };
  assert.equal(pp.accountFor(pp.classify(NOTICE), [other, acct]).id, "e_ez");
  const byNumber = { ...acct, id: "e_ez2", provider: "Toll account", replenish: { accountLast4: "1234" } };
  assert.equal(pp.accountFor(pp.classify(NOTICE), [byNumber, other]).id, "e_ez2");
  assert.equal(pp.accountFor(pp.classify(NOTICE), [acct, { ...acct, id: "e_ez3" }]), null);
});

test("the proposal lists only what changes; applying keeps the old settings and where the change came from", () => {
  const acct = { id: "e_ez", type: "utility_account", provider: "Example Toll", replenish: { amount: 40, threshold: 15 } };
  const prop = pp.proposal(acct, pp.classify(NOTICE));
  assert.deepEqual(prop.changes.map(c => [c.field, c.from, c.to]), [["amount", 40, 30], ["reviewEveryDays", null, 90], ["accountLast4", null, "1234"]]);
  const same = pp.proposal({ ...acct, replenish: { amount: 30, threshold: 15, reviewEveryDays: 90, accountLast4: "1234" } }, pp.classify(NOTICE));
  assert.deepEqual(same.changes, [], "already on file: nothing to change");
  const after = pp.applySettings(acct, pp.cleanSettings(prop.settings), { itemId: "p1" });
  assert.deepEqual([after.replenish.amount, after.replenish.threshold, after.replenish.history, after.replenish.source], [30, 15, [{ amount: 40, threshold: 15 }], { itemId: "p1" }]);
  assert.deepEqual(pp.cleanSettings({ amount: "30", threshold: -1, effectiveDate: "soon", accountLast4: "12345", extra: "x" }), { amount: 30 });
});

test("settings recorded by hand before (below, changedOn) are read in today's shape", () => {
  const acct = { id: "e_ez", type: "utility_account", provider: "Example Toll", replenish: { amount: 30, previousAmount: 40, below: 15, reviewEveryDays: 90, changedOn: "2026-12-11", source: "by hand" } };
  assert.deepEqual(pp.proposal(acct, pp.classify(NOTICE)).changes.map(c => c.field), ["accountLast4"], "only the account number is new");
  const after = pp.applySettings(acct, { accountLast4: "1234" }, { itemId: "n" }).replenish;
  assert.equal(after.threshold, 15); assert.equal(after.below, undefined);
  assert.deepEqual(after.history[0].recordedAs, { below: 15, changedOn: "2026-12-11" });
});

test("the card-ledger adapter: a prepaid account's top-ups match its merchant's card charges only", () => {
  const a = pp.adapterFor({ id: "e_ez", type: "utility_account", provider: "Example Toll", replenish: { amount: 30 } });
  assert.ok(a.charge("EXAMPLE TOLL 800-555-0100 NH")); assert.ok(!a.charge("EVERSOURCE ENERGY"));
  assert.equal(pp.adapterFor({ id: "e_p", type: "utility_account", provider: "Synthetic Power" }), null, "only accounts with replenishment settings");
});

// ── Through the real handlers (pending.js over the stand-in) ──────────────
const { loadHandlers } = require("./fakedynamo");
const H = loadHandlers();
const OWNER = { authorizer: { claims: { sub: "owner" } } };
const call = (method, path, body) => H.pending.handler({ httpMethod: method, path, body: body ? JSON.stringify(body) : null, requestContext: OWNER })
  .then(r => ({ status: r.statusCode, body: JSON.parse(r.body || "null") }));
const seedRecord = (id, data) => H.db.t("main").set(`USER#owner|EVENT#${id}`, { PK: { S: "USER#owner" }, SK: { S: `EVENT#${id}` }, data: H.toAttr({ id, ...data }), updatedAt: { S: "2026-12-01T00:00:00.000Z" } });
const record = id => H.fromAttr(H.db.t("main").get(`USER#owner|EVENT#${id}`)?.data);
const seedEmail = (id, raw) => H.db.t("pending").set(`PENDING#${id}|EVENT_TYPE#${raw.event_type}`, { PK: { S: `PENDING#${id}` }, SK: { S: `EVENT_TYPE#${raw.event_type}` },
  id: { S: id }, status: { S: "pending_approval" }, event_type: { S: raw.event_type }, created_at: { S: "2026-12-13T10:00:00Z" }, raw_json: { S: JSON.stringify(raw) } });
const planOf = async id => (await call("GET", "/pending")).body.items?.find(i => i.id === id)?.plan;
const uuid = () => require("crypto").randomUUID();

test("Inbox: the adjustment notice proposes the settings change on the existing account (never a bill, never automatic); confirmed, it's recorded, journaled and undoable", async () => {
  seedRecord("e_ez", { type: "utility_account", provider: "Example Toll", utilityType: "other", cashGroup: "Own Transportation", direction: "expense", billHistory: [],
    replenish: { amount: 40, threshold: 15 } });
  seedEmail("n1", NOTICE);
  const plan = await planOf("n1");
  assert.equal(plan.kind, "guess"); assert.equal(plan.autoKind, undefined, "a settings change is never made by itself");
  assert.match(plan.text, /Update Example Toll: top-up \$40 → \$30 · when the balance is below \$15 · reviewed every 90 days — a settings change, not a bill/);
  assert.deepEqual(plan.steps[0].body.utilityAccountId, "e_ez");
  assert.ok(!/Add \$/.test(plan.text));
  const r = await call("POST", "/pending/n1/approve-to-utility", { ...plan.steps[0].body, commandId: uuid() });
  assert.equal(r.status, 200);
  const acct = record("e_ez");
  assert.deepEqual([acct.replenish.amount, acct.replenish.threshold, acct.replenish.reviewEveryDays, acct.replenish.accountLast4], [30, 15, 90, "1234"]);
  assert.deepEqual(acct.replenish.history, [{ amount: 40, threshold: 15 }]);
  assert.equal(acct.replenish.source.itemId, "n1");
  assert.equal(acct.billHistory.length, 0, "no bill");
  const dec = H.db.items("intel").find(x => x.SK.S.startsWith("DECISION#") && x.action?.S === "approve-to-utility");
  assert.equal(dec.actor.S, "owner", "your decision, journaled");
  // Undo puts the old settings back.
  assert.equal((await call("POST", "/pending/n1/undo", { commandId: uuid() })).status, 200);
  assert.deepEqual(record("e_ez").replenish, { amount: 40, threshold: 15 });
  // The same notice when the settings are already on file: nothing to change.
  await call("POST", "/pending/n1/approve-to-utility", { ...plan.steps[0].body, commandId: uuid() });
  seedEmail("n2", NOTICE);
  assert.match((await planOf("n2")).text, /already on file .* nothing to file/);
});

test("Inbox: a top-up is prepaid funding filed once; a duplicate only on evidence (the same reference); two real same-day top-ups both kept", async () => {
  seedEmail("c1", CHARGE);
  const plan = await planOf("c1");
  assert.match(plan.text, /Add the \$30 top-up to Example Toll .* prepaid funding, card ending 4321/);
  assert.equal((await call("POST", "/pending/c1/approve-to-utility", { ...plan.steps[0].body, commandId: uuid() })).status, 200);
  const b = record("e_ez").billHistory.find(x => x.sourceItemId === "c1");
  assert.deepEqual([b.prepaidFunding, b.totalAmount, b.statementDate, b.reference], [true, 30, "2026-12-20", "ZP100001"]);
  assert.match(b.notes, /card ending 4321/);
  // The same transaction reported again (its reference): a duplicate.
  seedEmail("c2", CHARGE);
  assert.match((await planOf("c2")).text, /already filed .* reference ZP100001.* duplicate/);
  // A second top-up the same day, same amount, its own reference: a proposal, never assumed a duplicate.
  const second = { ...CHARGE, email_body_preview: CHARGE.email_body_preview.replace("ZP100001", "ZP100002") };
  seedEmail("c3", second);
  const p3 = await planOf("c3");
  assert.equal(p3.kind, "guess"); assert.equal(p3.autoKind, undefined);
  assert.match(p3.text, /Add another \$30 top-up .* One of that amount is already filed that day/);
  assert.equal((await call("POST", "/pending/c3/approve-to-utility", { ...p3.steps[0].body, commandId: uuid() })).status, 200);
  const same = record("e_ez").billHistory.filter(x => x.prepaidFunding && x.statementDate === "2026-12-20");
  assert.deepEqual(same.map(x => x.reference).sort(), ["ZP100001", "ZP100002"], "two real top-ups, both kept, never merged");
  // Without any reference, the same amount the same day is also only a proposal.
  seedEmail("c4", { ...CHARGE, email_body_preview: CHARGE.email_body_preview.replace(" Transaction #: ZP100001.", "") });
  assert.equal((await planOf("c4")).kind, "guess");
});

test("Inbox: toll activity is kept on the account as evidence, never an expense; an unfamiliar prepaid email is never a bill by itself", async () => {
  seedEmail("u1", USAGE);
  const usage = await planOf("u1");
  assert.match(usage.text, /Keep Example Toll activity \(\$4\.50\) on the account as a record — paid from the prepaid balance, so not counted again/);
  assert.equal(usage.autoKind, undefined);
  const bills = record("e_ez").billHistory.length;
  assert.equal((await call("POST", "/pending/u1/approve-to-utility", { ...usage.steps[0].body, commandId: uuid() })).status, 200);
  const acct = record("e_ez");
  assert.equal(acct.billHistory.length, bills, "no bill");
  assert.deepEqual([acct.prepaidActivity[0].sourceItemId, acct.prepaidActivity[0].amount, acct.prepaidActivity[0].subject], ["u1", 4.5, USAGE.source_email_subject]);
  seedEmail("x1", { ...CHARGE, source_email_subject: "Important information about your account", email_body_preview: "Please review the enclosed notice regarding account 01-******1234. Amount: $30.00." });
  const odd = await planOf("x1");
  assert.equal(odd.kind, "guess"); assert.equal(odd.autoKind, undefined, "never filed by itself");
  assert.match(odd.text, /not a recognized settings notice, top-up or activity statement/);
});

test("learning is by purpose: two rejected settings notices never dismiss the sender's top-ups, nor a notice that changes something", async () => {
  for (const id of ["r1", "r2"]) { seedEmail(id, { ...NOTICE, email_body_preview: NOTICE.email_body_preview.replace("$40", `$4${id.slice(1)}`) });
    await call("POST", `/pending/${id}/reject`, { commandId: uuid() }); }
  seedEmail("c5", { ...CHARGE, email_body_preview: CHARGE.email_body_preview.replace("12/20/2026", "01/03/2027").replace("ZP100001", "ZP100005") });
  const plan = await planOf("c5");
  assert.match(plan.text, /Add the \$30 top-up/, "the top-up isn't dismissed because notices were rejected");
  seedEmail("r3", { ...NOTICE, email_body_preview: NOTICE.email_body_preview.replace("$40 to the new toll replenishment of $30", "$30 to the new toll replenishment of $20") });
  assert.match((await planOf("r3")).text, /Update Example Toll: top-up \$30 → \$20/, "a settings change is still shown to you");
});

test("a top-up and the card's charge: linked once through the account (reconcile), never counted twice", () => {
  const ins = require("./instruments"), rec = require("./reconcile");
  const list = ins.validate([{ type: "credit_card", institution: "Example Bank", product: "Gold", last4: "4321", holder: "primary", creditAccount: { accountId: "acct_cp", line: "Gold ··4321" } }]);
  const acct = { id: "e_ez", type: "utility_account", provider: "Example Toll", replenish: { amount: 30 } };
  const top = { accountId: "e_ez", bill: { id: "t1", statementDate: "2026-12-20", totalAmount: 30, prepaidFunding: true, notes: "Top-up (prepaid funding), charged to card ending 4321." } };
  const rows = [{ card: "4321", holder: "4321", date: "2026-12-21", desc: "EXAMPLE TOLL 800-555-0100", amount: 30, statement: "alert", linked: null },
    { card: "4321", holder: "4321", date: "2026-12-20", desc: "APPLE.COM/BILL", amount: 30, statement: "alert", linked: null }];
  const p = rec.plan({ bills: [top], rows, list, adapter: pp.adapterFor(acct) });
  assert.equal(p.links.length, 1); assert.equal(p.links[0].auto, true);
  assert.equal(p.links[0].row.desc, "EXAMPLE TOLL 800-555-0100", "the toll merchant's charge, not another of the same amount");
  assert.equal(p.links[0].rule, "prepaid-funding-v1");
  // Two top-ups the same day and two charges: ambiguous, proposed, never linked by itself.
  const twin = { accountId: "e_ez", bill: { ...top.bill, id: "t2" } };
  const both = rec.plan({ bills: [top, twin], rows: [rows[0], { ...rows[0], date: "2026-12-20" }], list, adapter: pp.adapterFor(acct) });
  assert.equal(both.links.length, 0); assert.ok(both.ambiguous.length >= 1);
  // Without the card named, it's proposed, never written by itself.
  const unnamed = { ...top, bill: { ...top.bill, notes: "Top-up (prepaid funding)." } };
  assert.equal(rec.plan({ bills: [unnamed], rows, list, adapter: pp.adapterFor(acct) }).links[0].auto, false);
});

test("the card issuer's alert for the charge is an ordinary card purchase (not read as a prepaid notice)", () => {
  assert.equal(pp.classify({ vendor: "EXAMPLE TOLL", amount_due: 30, source_email_from: "alerts@notification.capitalone.com",
    email_body_preview: "As requested, we're notifying you that on Dec 21, 2026, at EXAMPLE TOLL, a pending authorization or purchase in the amount of $30.00 was placed on your card ending in 4321." }), null);
});
