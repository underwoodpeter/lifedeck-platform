// node --test cdk/lambda/test_finance_rules.js -- owner-specific finance
// rules come only from private configuration (financerules.js): the code holds
// none; a rule from configuration places exactly what the same rule did when
// it was written into the code; with none configured nothing is placed.
// Synthetic senders and accounts.
const test = require("node:test");
const assert = require("node:assert/strict");
const fr = require("./financerules");

const RULE = { fromDomain: "billing.example.com", amount: 20, provider: "Subscriptions", segment: "Example Service", payment: true };

test("a configured rule matches exactly what a built-in one did: its sender domain, its amount; nothing else", () => {
  const [r] = fr.parse(JSON.stringify({ subscriptionCharges: [RULE] })).subscriptionCharges;
  const builtIn = /@billing\.example\.com$/;                                 // how the rule used to be written in code
  for (const from of ["statements@billing.example.com", "STATEMENTS@BILLING.EXAMPLE.COM", "x@notbilling.example.com", "x@billing.example.com.evil.test", "x@example.com"])
    assert.equal(r.from.test(from), builtIn.test(from.toLowerCase()), from);
  assert.deepEqual([r.amount, r.provider, r.segment, r.payment], [20, "Subscriptions", "Example Service", true]);
  const [v] = fr.parse(JSON.stringify({ subscriptionCharges: [{ vendor: "Example Video", amount: 4.99, provider: "Streaming", segment: "Video" }] })).subscriptionCharges;
  assert.ok(v.vendor.test("EXAMPLE VIDEO*AB12")); assert.ok(!v.vendor.test("Example Videos Plus")); assert.equal(v.from, null);
});

test("nothing configured, or nonsense: no rules (the code places nothing by itself)", () => {
  for (const json of [undefined, "", "{}", "not json", JSON.stringify({ subscriptionCharges: [{ amount: 20 }, { fromDomain: "x.example", amount: -1, provider: "A" }] })])
    assert.deepEqual(fr.parse(json).subscriptionCharges, [], String(json));
  const src = require("node:fs").readFileSync(require("node:path").join(__dirname, "pending.js"), "utf8");
  assert.doesNotMatch(src, /const SUBSCRIPTION_CHARGES = \[/, "no rule list in the code");
});

test("through the Inbox: with the rule configured, the payment is placed on its line", async () => {
  process.env.FINANCE_RULES = JSON.stringify({ subscriptionCharges: [RULE] });
  const { loadHandlers } = require("./fakedynamo");
  const H = loadHandlers();
  H.db.t("main").set("USER#owner|EVENT#e_subs", { PK: { S: "USER#owner" }, SK: { S: "EVENT#e_subs" }, data: H.toAttr({ id: "e_subs", type: "utility_account", provider: "Subscriptions", utilityType: "other", billHistory: [] }), updatedAt: { S: "2026-12-01T00:00:00Z" } });
  H.db.t("pending").set("PENDING#s1|EVENT_TYPE#utility_bill", { PK: { S: "PENDING#s1" }, SK: { S: "EVENT_TYPE#utility_bill" }, id: { S: "s1" }, status: { S: "pending_approval" },
    event_type: { S: "utility_bill" }, created_at: { S: "2026-12-10T10:00:00Z" },
    raw_json: { S: JSON.stringify({ event_type: "utility_bill", vendor: "Example Card", amount_due: 20, due_date: "2026-12-10", source_email_from: "statements@billing.example.com", source_email_subject: "Payment" }) } });
  const r = await H.pending.handler({ httpMethod: "GET", path: "/pending", requestContext: { authorizer: { claims: { sub: "owner" } } } });
  const plan = JSON.parse(r.body).items.find(i => i.id === "s1").plan;
  assert.match(plan.text, /Subscriptions · Example Service/);
  assert.equal(plan.steps[0].body.utilityAccountId, "e_subs");
});
