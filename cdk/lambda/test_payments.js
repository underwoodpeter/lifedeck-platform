// node --test cdk/lambda/test_payments.js -- paying a bill already on file
// (payments.js): the bill's obligation never changes, each payment is
// recorded beside it, a card fee is counted once (where the card ledger
// counts it), and anything that can't be told apart -- a fee not yet in the
// ledger, a part payment, an overpayment, a second notice, a refund -- goes
// to the owner. Placeholder data only.
const test = require("node:test");
const assert = require("node:assert/strict");
const payments = require("./payments");

const TODAY = "2026-12-03";
const taxBill = () => ({ id: "b_tax", statementDate: "2026-12-01", dueDate: "2026-12-15", totalAmount: 1000, vendor: "Example Town", notes: "2nd half" });
const account = bills => ({ id: "acct_tax", provider: "Property Tax", billHistory: bills });
const sameName = n => /example town|property tax/i.test(String(n || ""));
const match = (amount, bills, text = "Thank you for your payment") => payments.matchPayment({ amount, text, payee: "example town", accounts: [account(bills)], today: TODAY, sameName });
const ledger = [{ card: "1111", date: "2026-12-03", desc: "EXAMPLE TOWN", amount: 1000 }, { card: "1111", date: "2026-12-03", desc: "PROCESSOR FEE", amount: 29.5 }];

test("a payment in full: the bill keeps what was owed, the payment is recorded beside it", () => {
  const m = match(1000, [taxBill()]);
  assert.deepEqual([m.kind, m.fee], ["full", 0]);
  const r = payments.applyPayment(taxBill(), { amount: 1000, date: TODAY, confirmation: "C1", sourceItemId: "item-1", ledger });
  assert.equal(r.paid, true);
  assert.equal(r.bill.totalAmount, 1000, "the obligation is unchanged");
  assert.deepEqual(r.bill.payments, [{ amount: 1000, date: TODAY, fee: 0, feeCountedIn: null, confirmation: "C1", sourceItemId: "item-1" }]);
  assert.equal(r.bill.rateComponents, undefined, "no fee folded into the bill");
  assert.match(r.bill.notes, /^2nd half · Paid 2026-12-03 · confirmation #C1$/);
});

test("a card fee is never added to the bill; it is counted once, where the card ledger has it", () => {
  const m = match(1029.5, [taxBill()]);
  assert.deepEqual([m.kind, m.fee], ["full", 29.5]);
  const r = payments.applyPayment(taxBill(), { amount: 1029.5, date: TODAY, ledger });
  assert.equal(r.bill.totalAmount, 1000);
  assert.deepEqual(r.payment.feeCountedIn, { where: "card ledger", card: "1111", date: "2026-12-03", desc: "PROCESSOR FEE", amount: 29.5 });
  assert.equal(r.needsReview, false);
  assert.match(r.bill.notes, /\$29\.50 card fee, counted in card spending/);
  // Not in the ledger yet (or paid by a card that isn't ledgered): not counted twice, and flagged.
  const unseen = payments.applyPayment(taxBill(), { amount: 1029.5, date: TODAY, ledger: [] });
  assert.deepEqual([unseen.bill.totalAmount, unseen.payment.feeCountedIn.where, unseen.needsReview], [1000, "unconfirmed", true]);
  assert.match(unseen.bill.notes, /not yet seen in the card ledger/);
});

test("part payments keep the bill open; split payments add up to paid", () => {
  assert.equal(match(400, [taxBill()]).kind, "partial");
  const first = payments.applyPayment(taxBill(), { amount: 400, date: "2026-12-02" });
  assert.deepEqual([first.paid, first.bill.paid, first.bill.totalAmount], [false, undefined, 1000]);
  assert.match(first.bill.notes, /Part-paid \$400\.00 2026-12-02/);
  // The rest, with a card fee on it.
  const m = match(615, [first.bill]);
  assert.deepEqual([m.kind, m.fee], ["full", 15]);
  const second = payments.applyPayment(first.bill, { amount: 615, date: TODAY, ledger: [{ card: "1111", date: TODAY, desc: "FEE", amount: 15 }] });
  assert.equal(second.paid, true);
  assert.equal(payments.principalPaid(second.bill), 1000);
  assert.deepEqual(second.bill.payments.map(p => [p.amount, p.fee]), [[400, 0], [615, 15]], "each source amount kept");
  assert.equal(second.bill.totalAmount, 1000);
});

test("a second notice about a recorded payment is a duplicate, never a second payment or bill", () => {
  const paid = payments.applyPayment(taxBill(), { amount: 1000, date: TODAY }).bill;
  assert.equal(match(1000, [paid]).kind, "duplicate");
  assert.match(payments.applyPayment(paid, { amount: 1000, date: TODAY }).error, /already paid/);
  // A bill marked paid before payments were recorded separately.
  const legacy = { ...taxBill(), notes: "2nd half · Paid 2026-12-03" };
  assert.equal(match(1000, [legacy]).kind, "duplicate");
});

test("overpayments beyond a card fee and refunds go to you", () => {
  assert.equal(match(1200, [taxBill()]), null, "too much to be this bill plus a fee");
  assert.match(payments.applyPayment(taxBill(), { amount: 1200, date: TODAY }).error, /yours to sort out/);
  assert.equal(match(1000, [taxBill()], "Your refund has been processed: thank you for your payment"), null, "a refund is never a payment");
  assert.equal(match(-1000, [taxBill()]), null);
  assert.equal(match(1000, [taxBill()], "Your bill is ready"), null, "only a payment confirmation pays a bill");
  assert.equal(payments.applyPayment(taxBill(), { amount: 0, date: TODAY }).error, "a payment needs a positive amount");
});

test("only a plain payment in full is handled by itself; fees, part payments and duplicates wait for you", () => {
  const fs = require("node:fs"), path = require("node:path");
  const src = fs.readFileSync(path.join(__dirname, "pending.js"), "utf8");
  const plan = src.slice(src.indexOf("const match = isExpenseLike && !isTrip && openBillPayPick("), src.indexOf("const retirement = "));
  assert.match(plan, /kind: paid\.kind === "full" && !\(paid\.fee > 0\) \? "known" : "guess"/);
  assert.match(plan, /paid\?\.kind === "duplicate"\) return \{ kind: "guess"/);
  const handler = src.slice(src.indexOf("        if (owed) {"), src.indexOf("const paidBill = applied.bill;"));
  assert.match(handler, /payments\.applyPayment\(owed/);
  assert.doesNotMatch(handler, /totalAmount: bill\.totalAmount/, "the bill's amount is never overwritten by what was paid");
});

test("two bills a payment could pay go to you, even when one is exact; a shared reference settles it", () => {
  const older = { ...taxBill(), id: "b_old", totalAmount: 980, statementDate: "2026-11-20" };
  assert.equal(match(1000, [older, taxBill()]).kind, "review", "an amount is never enough to choose");
  const withRef = { ...taxBill(), bookingRef: "R-7" };
  const m = payments.matchPayment({ amount: 1000, text: "Thank you for your payment", payee: "example town", accounts: [account([older, withRef])], today: TODAY, sameName, refs: ["r-7"] });
  assert.deepEqual([m.kind, m.bill.id], ["full", "b_tax"]);
});

// ── Mark-paid matching: never by amount alone ───────────────────────────────
const pay = (amount, bills, { text = "Thank you for your payment", on = TODAY, refs = [], accounts } = {}) =>
  payments.matchPayment({ amount, text, payee: "example town", accounts: accounts || [account(bills)], today: TODAY, on, refs, sameName });
const monthly = (id, stmt, due, extra = {}) => ({ id, statementDate: stmt, dueDate: due, totalAmount: 50, vendor: "Example Town", ...extra });

test("recurring identical payments: each pays its own month; last month's payment is never this month's", () => {
  const nov = payments.applyPayment(monthly("b_nov", "2026-11-01", "2026-11-20"), { amount: 50, date: "2026-11-18" }).bill;
  const dec = monthly("b_dec", "2026-12-01", "2026-12-20");
  const m = pay(50, [nov, dec], { on: "2026-12-18" });
  assert.deepEqual([m.kind, m.bill.id], ["full", "b_dec"], "November's paid bill is a month away: not a duplicate");
  assert.equal(pay(50, [nov, dec], { on: "2026-11-20" }).kind, "duplicate", "a second notice of November's payment before December's bill exists");
  const late = payments.applyPayment(monthly("b_nov", "2026-11-01", "2026-11-20"), { amount: 50, date: "2026-11-25" }).bill;
  assert.equal(pay(50, [late, dec], { on: "2026-11-27" }).kind, "review", "a second notice of a late November payment, with December open: yours");
  assert.equal(pay(50, [monthly("b_oct", "2026-10-01", "2026-10-20"), dec], { on: "2026-12-18" }).bill.id, "b_dec", "October is too old to be paid on 18 Dec");
  assert.equal(pay(50, [monthly("b_a", "2026-12-01", "2026-12-20"), monthly("b_b", "2026-12-02", "2026-12-21")], { on: "2026-12-18" }).kind, "review", "two open bills of one amount");
});

test("delayed posting: a payment weeks after the due date still pays it; far beyond, or long before the statement, it doesn't", () => {
  assert.equal(pay(1000, [taxBill()], { on: "2027-01-20" }).kind, "full", "36 days late");
  assert.equal(pay(1000, [taxBill()], { on: "2027-02-15" }), null, "two months late: not this bill");
  assert.equal(pay(1000, [taxBill()], { on: "2026-11-15" }), null, "before the statement existed");
  assert.equal(pay(1000, [taxBill()], { on: "2026-11-28" }).kind, "full", "paid a few days before the statement date");
});

test("split payments: each part is a part payment until the rest arrives", () => {
  assert.equal(pay(600, [taxBill()]).kind, "partial");
  const first = payments.applyPayment(taxBill(), { amount: 600, date: TODAY }).bill;
  const m = pay(400, [first], { on: "2026-12-05" });
  assert.deepEqual([m.kind, m.fee], ["full", 0]);
  assert.equal(payments.applyPayment(first, { amount: 400, date: "2026-12-05" }).paid, true);
  assert.equal(pay(600, [first], { on: "2026-12-04" }).kind, "duplicate", "the first part's second notice");
});

test("duplicate notices: the same payment twice is one payment; a reference that differs is not it", () => {
  const paid = payments.applyPayment(taxBill(), { amount: 1000, date: TODAY, confirmation: "C1" }).bill;
  assert.equal(pay(1000, [paid], { on: "2026-12-05" }).kind, "duplicate");
  assert.equal(pay(1000, [paid], { on: "2026-12-05", refs: ["C1"] }).kind, "duplicate");
  assert.equal(pay(1000, [paid], { on: "2026-12-05", refs: ["C9"] }), null, "another confirmation number: another payment");
  assert.equal(pay(1000, [taxBill({})], { refs: ["X"] }).kind, "full", "a reference only one side has decides nothing");
});

test("scheduled versus completed: a scheduled payment is never proof; identity, currency and direction must agree", () => {
  assert.equal(pay(1000, [taxBill()], { text: "Your payment of $1,000.00 is scheduled for Dec. 3 — thank you for your payment" }), null);
  assert.equal(pay(1000, [taxBill()], { text: "Payment scheduled. Thank you for your payment" }), null);
  assert.equal(pay(1000, [taxBill()], { text: "Payment received — thank you for your payment" }).kind, "full", "received is completed");
  // Account identity: a number the email names must be the bill's.
  const numbered = { ...taxBill(), accountNumber: "Parcel 4411" };
  assert.equal(pay(1000, [numbered], { text: "Thank you for your payment to account ending 4411" }).kind, "full");
  assert.equal(pay(1000, [numbered], { text: "Thank you for your payment to account ending 9999" }), null);
  // Currency and direction.
  assert.equal(pay(1000, [taxBill()], { text: "Thank you for your payment of EUR 1,000" }).kind, "review");
  assert.equal(pay(1000, [], { accounts: [{ ...account([taxBill()]), direction: "income" }] }), null, "money in is never a bill paid");
  // A card-payment account's entries are payments, not bills: the 9 Dec receipt can't mark the 5 Nov payment paid.
  const cardPayments = { id: "acct_card", provider: "Example Town", cardPayments: true, billHistory: [{ id: "p1", statementDate: "2026-11-05", dueDate: "2026-11-05", totalAmount: 2000, vendor: "Example Town" }] };
  assert.equal(pay(2000, [], { accounts: [cardPayments], on: "2026-12-09" }), null);
});
