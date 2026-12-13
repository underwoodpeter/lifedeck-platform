// node --test cdk/lambda/test_instruments.js -- payment instruments and card
// payments (instruments.js, payments.js, corrections.js, the app's duplicate
// boundary): funding account, instrument, destination, obligation and
// transaction kept apart; a debit card never a credit-card liability; two
// notices of one payment reconciled, coincidental amounts not; duplicates kept
// but never counted. Placeholder institutions and numbers only.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const ins = require("./instruments");
const payments = require("./payments");
const corrections = require("./corrections");

const CARD_ACCT = "acct_cardpay";
const REGISTRY = [
  { type: "credit_card", institution: "Example Bank", product: "Gold", last4: "1111", holder: "primary", creditAccount: { accountId: CARD_ACCT, line: "Gold ··1111" } },
  { type: "credit_card", institution: "Example Bank", product: "Gold", last4: "2222", holder: "second cardholder", creditAccount: { accountId: CARD_ACCT, line: "Gold ··1111" },
    spendingAccountId: "acct_second_spending" },
  { type: "credit_card", institution: "Example Bank", product: "Silver", last4: "3333", holder: "primary", creditAccount: { accountId: CARD_ACCT, line: "Silver ··3333" } },
  { type: "debit_card", institution: "Example Brokerage", last4: "7777", holder: "primary", fundingAccount: { type: "checking", last4: "7777" } },
];
const list = ins.validate(REGISTRY);
const bill = (id, date, amount, line, extra = {}) => ({ id, statementDate: date, totalAmount: amount, accountNumber: line, ...extra });

test("a debit card is never a credit-card liability; a credit card always names its credit account", () => {
  assert.throws(() => ins.normalize({ ...REGISTRY[3], creditAccount: { accountId: CARD_ACCT, line: "x" } }), /never a credit-card liability/);
  assert.throws(() => ins.normalize({ type: "credit_card", institution: "Example Bank", product: "Gold", last4: "1111" }), /credit account/);
  assert.throws(() => ins.normalize({ type: "debit_card", institution: "Example Brokerage", last4: "7777" }), /funding account/);
  assert.throws(() => ins.normalize({ ...REGISTRY[0], last4: "11" }), /four digits/);
  assert.deepEqual([...ins.notCreditNumbers(list)], ["7777"], "debit and bank numbers can never be a line on a card account");
  assert.equal(ins.label(list[3]), "Example Brokerage checking ··7777");
  // Debit spending can be recorded against the instrument later: it has an id and a funding account.
  assert.match(list[3].id, /^ins_/);
  assert.deepEqual(list[3].fundingAccount, { institution: "Example Brokerage", type: "checking", last4: "7777" });
});

test("different cardholders: two cards, one credit account, each with its own spending line", () => {
  const [primary, second] = list;
  assert.equal(primary.creditAccount.line, second.creditAccount.line, "one credit account");
  assert.notEqual(primary.last4, second.last4);
  assert.equal(second.spendingAccountId, "acct_second_spending");
  assert.equal(ins.creditByProduct(list, "Example Bank", "Example Bank Gold Payment").last4, "1111", "the primary card stands for the account");
  assert.throws(() => ins.validate([...REGISTRY, { ...REGISTRY[1] }]), /two instruments/);
  // The same last four at another institution is another instrument.
  const other = ins.validate([...REGISTRY, { ...REGISTRY[0], institution: "Other Bank" }]);
  assert.equal(ins.byLast4(other, "1111", "Example Bank").length, 1);
  assert.equal(ins.byLast4(other, "1111").length, 2, "the last four alone don't identify a card");
});

test("one payment, two notices: the bank's debit is linked to the issuer's record, not filed twice", () => {
  const acct = { id: CARD_ACCT, billHistory: [bill("b_issuer", "2026-10-16", 35.59, "Silver ··3333")] };
  const notCredit = ins.notCreditNumbers(list);
  const m = payments.counterparts(acct, { side: "bank", amount: 35.59, date: "2026-10-19" }, notCredit);
  assert.deepEqual(m.map(b => b.id), ["b_issuer"]);
  // Bank first, issuer later: the issuer's notice finds the bank's record.
  const bankFirst = { id: CARD_ACCT, billHistory: [bill("b_bank", "2026-11-10", 22.98, "", { paymentSource: { label: "checking ··7777" } })] };
  assert.deepEqual(payments.counterparts(bankFirst, { side: "issuer", amount: 22.98, date: "2026-11-08" }, notCredit).map(b => b.id), ["b_bank"]);
  // A record filed by the bank's notice under its account number counts as the bank's side.
  const legacy = { id: CARD_ACCT, billHistory: [bill("b_old", "2026-10-19", 35.59, "7777")] };
  assert.deepEqual([...payments.sidesOf(legacy.billHistory[0], notCredit)], ["bank"]);
});

test("coincidentally identical amounts are never reconciled by amount alone", () => {
  const notCredit = ins.notCreditNumbers(list);
  // Two cards paid the same amount the same day: which one the debit belongs to is yours to say.
  const two = { id: CARD_ACCT, billHistory: [bill("b_gold", "2026-10-16", 35.59, "Gold ··1111"), bill("b_silver", "2026-10-16", 35.59, "Silver ··3333")] };
  assert.equal(payments.counterparts(two, { side: "bank", amount: 35.59, date: "2026-10-19" }, notCredit).length, 2);
  // The same amount a month apart: a different payment.
  const month = { id: CARD_ACCT, billHistory: [bill("b_sep", "2026-09-16", 35.59, "Silver ··3333")] };
  assert.equal(payments.counterparts(month, { side: "bank", amount: 35.59, date: "2026-10-19" }, notCredit).length, 0);
  // A debit dated before the issuer's payment can't be its bank side.
  const after = { id: CARD_ACCT, billHistory: [bill("b_late", "2026-10-22", 35.59, "Silver ··3333")] };
  assert.equal(payments.counterparts(after, { side: "bank", amount: 35.59, date: "2026-10-19" }, notCredit).length, 0);
  // Two issuer-side records never pair with each other.
  assert.equal(payments.counterparts({ billHistory: [bill("b1", "2026-10-16", 35.59, "Silver ··3333")] }, { side: "issuer", amount: 35.59, date: "2026-10-17" }, notCredit).length, 0);
});

test("duplicate notifications: the same side's notice twice is a repeat, never a second payment", () => {
  const acct = { id: CARD_ACCT, billHistory: [bill("b_issuer", "2026-10-16", 35.59, "Silver ··3333")] };
  const notCredit = ins.notCreditNumbers(list);
  assert.deepEqual(payments.repeats(acct, { side: "issuer", amount: 35.59, date: "2026-10-17" }, notCredit).map(b => b.id), ["b_issuer"]);
  assert.equal(payments.repeats(acct, { side: "bank", amount: 35.59, date: "2026-10-19" }, notCredit).length, 0, "the other side is not a repeat");
  // A confirmed duplicate is never matched again.
  const marked = { billHistory: [bill("b_dup", "2026-10-19", 35.59, "", { duplicateOf: { kind: "bill", ref: "b_issuer", why: "bank-side notice" } })] };
  assert.equal(payments.counterparts(marked, { side: "issuer", amount: 35.59, date: "2026-10-16" }, notCredit).length, 0);
  assert.equal(payments.repeats(marked, { side: "bank", amount: 35.59, date: "2026-10-19" }, notCredit).length, 0);
});

test("recurring subscriptions and account totals count a confirmed duplicate once", () => {
  const subs = { id: "acct_subs", provider: "Example Subscriptions", billHistory: [
    bill("b_sep", "2026-09-14", 2.99, "Example Cloud"), bill("b_oct", "2026-10-15", 2.99, "Example Cloud ··2222"), bill("b_nov", "2026-11-14", 2.99, "Example Cloud")] };
  const c = { id: "fc-test-dup", accountId: "acct_subs", billId: "b_oct", reason: "the same charge is counted on the second cardholder's spending line",
    sources: [{ type: "card-ledger" }], expect: { duplicateOf: null }, set: { duplicateOf: { kind: "card-ledger", ref: { card: "1111", holder: "2222", date: "2026-10-14", amount: 2.99 }, why: "same Oct charge" } } };
  const p = corrections.plan(subs, c);
  assert.deepEqual([p.ok, p.impact.totalBefore, p.impact.totalAfter, p.impact.change], [true, 2.99, 0, -2.99]);
  const done = corrections.corrected(subs.billHistory[1], c, "d_1", "2026-12-12T00:00:00Z");
  assert.equal(done.totalAmount, 2.99, "the duplicate keeps its own amount");
  assert.deepEqual(done.corrections[0].before, { duplicateOf: null });
  assert.match(corrections.plan(subs, { ...c, set: { duplicateOf: { kind: "bill" } } }).errors.join(), /canonical record/);
  // Account level: payments by credit line, the duplicate left out; both cardholders' payments in one line.
  const acct = { billHistory: [bill("p1", "2026-10-16", 100, "Gold ··1111"), bill("p2", "2026-10-19", 100, "Gold ··1111", { duplicateOf: { kind: "bill", ref: "p1", why: "bank notice" } }),
    bill("p3", "2026-11-02", 50, "Gold ··1111"), bill("p4", "2026-11-03", 20, "Silver ··3333")] };
  assert.deepEqual(ins.paymentsByLine(acct), { "Gold ··1111": 150, "Silver ··3333": 20 });
});

test("the app never adds a confirmed duplicate, and never loses one when it saves", async () => {
  const { splitDuplicates, joinDuplicates } = await import(path.join(__dirname, "../../app/src/lib/duplicates.js"));
  const ev = { id: "acct_subs", billHistory: [bill("a", "2026-10-01", 5, ""), bill("b", "2026-10-02", 5, "", { duplicateOf: { kind: "bill", ref: "a", why: "same" } })] };
  const loaded = splitDuplicates(ev);
  assert.deepEqual(loaded.billHistory.map(b => b.id), ["a"], "totals in the app see only counted entries");
  assert.deepEqual(loaded.duplicateBills.map(b => b.id), ["b"]);
  const edited = { ...loaded, billHistory: [...loaded.billHistory, bill("c", "2026-10-03", 7, "")] };
  assert.deepEqual(joinDuplicates(edited).billHistory.map(b => b.id), ["a", "c", "b"], "saving puts the duplicate back");
  assert.equal(joinDuplicates(edited).duplicateBills, undefined);
  assert.equal(splitDuplicates({ id: "x", billHistory: [bill("a", "2026-10-01", 5, "")] }).duplicateBills, undefined, "nothing changes without duplicates");
});
