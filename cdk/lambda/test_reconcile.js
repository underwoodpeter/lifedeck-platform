// node --test cdk/lambda/test_reconcile.js -- Apple subscription
// reconciliation (reconcile.js): amount and date only select candidates; a
// link needs merchant, instrument, currency, direction and identity, and a
// unique match both ways; ambiguity is reported, never linked; links are
// idempotent and reversible. Placeholder numbers only.
const test = require("node:test");
const assert = require("node:assert/strict");
const ins = require("./instruments");
const rec = require("./reconcile");
const corrections = require("./corrections");

const list = ins.validate([
  { type: "credit_card", institution: "Example Bank", product: "Gold", last4: "1111", holder: "primary", creditAccount: { accountId: "acct_cp", line: "Gold ··1111" },
    aliases: [{ last4: "6666", kind: "on-file", validFrom: "2026-01-01", evidence: "a merchant refund to ··6666 was credited to Gold" }] },
  { type: "credit_card", institution: "Example Bank", product: "Gold", last4: "2222", holder: "second cardholder", creditAccount: { accountId: "acct_cp", line: "Gold ··1111" } },
]);
const gold = list[0];
const bill = (id, date, amount, line, extra = {}) => ({ accountId: "acct_subs", bill: { id, statementDate: date, totalAmount: amount, accountNumber: line,
  paymentInstrument: { instrumentId: gold.id, label: "Gold ··1111" }, ...extra } });
const row = (date, amount, holder = "1111", desc = "APPLE.COM/BILL") => ({ card: "1111", holder, date, desc, amount, statement: "1111_x", linked: null });
const run = (bills, rows) => rec.plan({ bills, rows, list });

test("a verified, unique match links; every check is recorded", () => {
  const p = run([bill("b1", "2026-10-14", 9.99, "Cloud Storage")], [row("2026-10-14", 9.99)]);
  assert.equal(p.links.length, 1);
  assert.deepEqual(p.links[0].checks, { merchant: true, instrument: true, currency: true, direction: true, identity: true, purpose: true, receipt: true });
  assert.equal(p.links[0].auto, true);
  assert.deepEqual(p.links[0].bills, [{ accountId: "acct_subs", billId: "b1" }]);
});

test("amount and date alone are never enough: no instrument, no automatic link", () => {
  const { bill: b } = bill("b1", "2026-10-14", 9.99, "Cloud Storage");
  delete b.paymentInstrument;
  const p = run([{ accountId: "acct_subs", bill: b }], [row("2026-10-14", 9.99)]);
  assert.equal(p.links[0].checks.instrument, false);
  assert.equal(p.links[0].auto, false, "proposed for the owner, not written");
  // A card named in the receipt, through its alias, verifies it.
  const named = { accountId: "acct_subs", bill: { ...b, notes: "Charged to Visa ending 6666" } };
  assert.equal(run([named], [row("2026-10-14", 9.99)]).links[0].auto, true);
  // Not Apple, or an Apple Card payment: never a candidate.
  assert.equal(run([bill("b1", "2026-10-14", 9.99, "x")], [row("2026-10-14", 9.99, "1111", "OTHER STORE")]).links.length, 0);
  assert.equal(run([bill("b1", "2026-10-14", 9.99, "x")], [row("2026-10-14", 9.99, "1111", "APPLECARD GSBANK PAYMENT")]).links.length, 0);
});

test("two legitimate Apple charges of the same amount are never linked by guesswork", () => {
  const p = run([bill("a", "2026-10-14", 9.99, "Cloud Storage"), bill("b", "2026-10-14", 9.99, "Music")], [row("2026-10-14", 9.99), row("2026-10-15", 9.99)]);
  assert.equal(p.links.length, 0);
  assert.ok(p.ambiguous.length >= 2);
  // One bill, two charges: ambiguous too.
  assert.match(run([bill("a", "2026-10-14", 9.99, "Cloud Storage")], [row("2026-10-14", 9.99), row("2026-10-16", 9.99)]).ambiguous[0].why, /2 charges/);
});

test("several subscriptions on one receipt match one charge together", () => {
  const receipt = { receipt: { id: "r-1" } };
  const p = run([bill("care", "2026-09-20", 19.99, "Care Plan", receipt), bill("addon", "2026-09-20", 5.99, "Care Plan Add-on", receipt)], [row("2026-09-20", 25.98)]);
  assert.equal(p.links.length, 1);
  assert.equal(p.links[0].auto, true);
  // Same day, amounts that add up, but no common receipt: proposed, never linked by itself.
  const loose = run([bill("care", "2026-09-20", 19.99, "Care Plan"), bill("addon", "2026-09-20", 5.99, "Care Plan Add-on")], [row("2026-09-20", 25.98)]);
  assert.deepEqual([loose.links[0].checks.receipt, loose.links[0].auto], [false, false]);
  assert.deepEqual(p.links[0].bills.map(b => b.billId).sort(), ["addon", "care"]);
  const charge = rec.cardCharge(p.links[0], { by: "owner", decisionId: "d1", at: "t" });
  assert.deepEqual(charge.group.sort(), ["addon", "care"]);
});

test("refunds match refunds, never charges", () => {
  assert.equal(run([bill("r", "2026-11-19", -0.77, "Care Plan")], [row("2026-11-19", 0.77)]).links.length, 0);
  const p = run([bill("r", "2026-11-19", -0.77, "Care Plan")], [row("2026-11-20", -0.77)]);
  assert.deepEqual([p.links.length, p.links[0].checks.direction], [1, true]);
});

test("different cardholders: one cardholder's charge is never another's subscription", () => {
  // The bill was paid on the primary card; the only $2.99 is the second cardholder's.
  const p = run([bill("b", "2026-10-15", 2.99, "Photos")], [row("2026-10-14", 2.99, "2222")]);
  assert.equal(p.links[0].checks.instrument, false);
  assert.equal(p.links[0].auto, false);
  // A line linked before to one cardholder isn't linked to another's charge.
  const before = { accountId: "acct_subs", bill: { id: "old", statementDate: "2026-09-14", totalAmount: 2.99, accountNumber: "Photos", cardCharge: { holder: "2222", date: "2026-09-14", amount: 2.99, card: "1111" } } };
  assert.match(run([before, bill("b", "2026-10-15", 2.99, "Photos")], [row("2026-10-14", 2.99, "1111")]).ambiguous[0].why, /another card before/);
});

test("delayed postings: up to three days after the receipt, one before; never further", () => {
  assert.equal(run([bill("b", "2026-10-14", 9.99, "x")], [row("2026-10-17", 9.99)]).links.length, 1);
  assert.equal(run([bill("b", "2026-10-14", 9.99, "x")], [row("2026-10-13", 9.99)]).links.length, 1);
  assert.equal(run([bill("b", "2026-10-14", 9.99, "x")], [row("2026-10-18", 9.99)]).links.length, 0);
  assert.equal(run([bill("b", "2026-10-14", 9.99, "x")], [row("2026-10-12", 9.99)]).links.length, 0);
});

test("idempotent, and reversible without being proposed again", () => {
  const linked = bill("b", "2026-10-14", 9.99, "x", { cardCharge: { card: "1111", holder: "1111", date: "2026-10-14", amount: 9.99, desc: "APPLE.COM/BILL" } });
  assert.equal(run([linked], [row("2026-10-14", 9.99)]).links.length, 0, "a link already there is never redone");
  assert.equal(run([linked, bill("c", "2026-10-14", 9.99, "y")], [row("2026-10-14", 9.99)]).links.length, 0, "nor is its charge given to another bill");
  // Undoing it: the owner's correction clears the link and records the charge as not this bill's.
  const undo = { id: "fc-test-unlink", accountId: "acct_subs", billId: "b", reason: "the link was wrong; this is a different charge",
    sources: [{ type: "owner" }], expect: { cardCharge: linked.bill.cardCharge, reconcileRejected: null },
    set: { cardCharge: null, reconcileRejected: [{ card: "1111", holder: "1111", date: "2026-10-14", amount: 9.99 }] } };
  const p = corrections.plan({ id: "acct_subs", billHistory: [linked.bill] }, undo);
  assert.equal(p.ok, true);
  const after = { accountId: "acct_subs", bill: { ...linked.bill, cardCharge: null, reconcileRejected: undo.set.reconcileRejected } };
  assert.equal(run([after], [row("2026-10-14", 9.99)]).links.length, 0, "not proposed again");
  assert.equal(corrections.corrected(linked.bill, undo, "d", "t").corrections[0].before.cardCharge.holder, "1111", "the link undone is kept in the history");
});

test("a card is known by its aliases only while they are valid; replacements keep both identities", () => {
  assert.equal(ins.byLast4(list, "6666", null, "2026-06-01").length, 1);
  assert.equal(ins.byLast4(list, "6666", null, "2025-06-01").length, 0, "before the alias existed");
  const next = ins.validate([...list.map(i => ({ ...i, validTo: i.last4 === "1111" ? "2027-01-31" : null })),
    { type: "credit_card", institution: "Example Bank", product: "Gold", last4: "9999", holder: "primary", creditAccount: { accountId: "acct_cp", line: "Gold ··1111" },
      replaces: gold.id, validFrom: "2027-02-01" }]);
  assert.equal(ins.replacedBy(next, gold.id).last4, "9999");
  assert.equal(ins.byLast4(next, "1111", null, "2027-03-01").length, 0, "the old number after its card was replaced");
  assert.equal(ins.byLast4(next, "1111", null, "2026-12-01")[0].id, gold.id, "but still itself for its own history");
});

// A purpose-restricted virtual card on the primary card's credit account.
const withVirtual = ins.validate([...list, { type: "credit_card", form: "virtual", institution: "Example Bank", product: "Gold", last4: "6000", holder: "primary",
  creditAccount: { accountId: "acct_cp", line: "Gold ··1111" }, parentId: gold.id, purpose: { merchant: "Apple", lines: ["Care Plan"] },
  provenance: { source: "owner", confirmedAt: "2026-12-11", firstEvidence: "2026-09-20", evidence: ["receipt names Visa ending 6000"] } }]);
const virtual = withVirtual.find(i => i.last4 === "6000");
const vbill = (id, date, amount, line, extra = {}) => ({ accountId: "acct_subs", bill: { id, statementDate: date, totalAmount: amount, accountNumber: line,
  paymentInstrument: { instrumentId: virtual.id }, ...extra } });

test("a virtual card is its own instrument but never a separate liability or spending line", () => {
  assert.equal(ins.postsAs(withVirtual, virtual), "1111", "its charges post on the physical card's statement");
  assert.deepEqual(ins.creditAccounts(withVirtual).map(a => [a.line, a.instruments.length]), [["Gold ··1111", 3]], "one credit account: physical, second cardholder, virtual");
  assert.throws(() => ins.validate([...list, { ...virtual, id: undefined, creditAccount: { accountId: "acct_other", line: "Other" } }]), /never a separate liability/);
  assert.throws(() => ins.validate([...list, { ...virtual, id: undefined, parentId: null }]), /physical card/);
  assert.throws(() => ins.validate([...list, { ...virtual, id: undefined, spendingAccountId: "acct_elsewhere" }]), /spending line/);
  assert.equal(virtual.validFrom, null, "no invented dates");
  assert.equal(ins.label(virtual), "Gold virtual ··6000 (on Gold ··1111)");
  assert.equal(ins.creditByProduct(withVirtual, "Example Bank", "Gold payment").last4, "1111", "payments go to the account, never to the virtual card");
  assert.equal(virtual.provenance.firstEvidence, "2026-09-20");
  // The payments on the credit account are unchanged by it.
  assert.deepEqual(ins.paymentsByLine({ billHistory: [{ id: "p", statementDate: "2026-10-01", totalAmount: 50, accountNumber: "Gold ··1111" }] }), { "Gold ··1111": 50 });
});

test("a virtual card's charge links through its physical card; outside its purpose it goes to the owner", () => {
  const rec2 = (bills, rows) => rec.plan({ bills, rows, list: withVirtual });
  const ok = rec2([vbill("c", "2026-09-20", 19.99, "Care Plan")], [row("2026-09-20", 19.99)]);
  assert.deepEqual([ok.links[0].checks.instrument, ok.links[0].auto], [true, true]);
  const out = rec2([vbill("m", "2026-09-20", 9.99, "Cloud Storage")], [row("2026-09-20", 9.99)]);
  assert.equal(out.links.length, 0);
  assert.match(out.outsidePurpose[0].why, /pays Care Plan only/);
  assert.match(ins.outsidePurpose(virtual, { merchant: "Grocer", line: "Care Plan" }), /Apple only/);
  // Nothing is assigned to the virtual card by purpose: a bill naming no card stays unverified.
  const { bill: anon } = bill("n", "2026-09-20", 19.99, "Care Plan");
  delete anon.paymentInstrument;
  assert.equal(rec2([{ accountId: "acct_subs", bill: anon }], [row("2026-09-20", 19.99)]).links[0].auto, false);
});

test("an owner-named link: many-to-one and one-to-many, exact amounts, no conflicts, no amount combinations", () => {
  const r = { receipt: { id: "r-9" } };
  const bills = [vbill("care", "2026-09-20", 19.99, "Care Plan", r), vbill("addon", "2026-09-20", 5.99, "Care Plan Add-on", r)];
  const rows = [row("2026-09-20", 25.98)];
  const v = rec.verifyLink({ bills, rowKeys: rows, allBills: bills, rows, list: withVirtual });
  assert.equal(v.ok, true, JSON.stringify(v.errors));
  assert.deepEqual(rec.cardCharge(v.link, { by: "owner", decisionId: "d", at: "t" }).group, ["care", "addon"]);
  // One bill, two charges the owner names (a split charge).
  const split = [row("2026-09-20", 10), row("2026-09-21", 9.99)];
  const one = [vbill("care", "2026-09-20", 19.99, "Care Plan")];
  const s1 = rec.verifyLink({ bills: one, rowKeys: split, allBills: one, rows: split, list: withVirtual });
  assert.equal(s1.ok, true, JSON.stringify(s1.errors));
  assert.equal(rec.cardCharge(s1.link, { by: "owner" }).rows.length, 2);
  // Amounts that don't agree, a rival identical charge, or bills from no common receipt: refused.
  assert.match(rec.verifyLink({ bills: one, rowKeys: [split[0]], allBills: one, rows: split, list: withVirtual }).errors.join(), /total/);
  const twin = [row("2026-09-20", 25.98), row("2026-09-22", 25.98)];
  assert.match(rec.verifyLink({ bills, rowKeys: [twin[0]], allBills: bills, rows: twin, list: withVirtual }).errors.join(), /conflicts/);
  const loose = [vbill("care", "2026-09-20", 19.99, "Care Plan"), vbill("addon", "2026-09-20", 5.99, "Care Plan Add-on")];
  assert.match(rec.verifyLink({ bills: loose, rowKeys: rows, allBills: loose, rows, list: withVirtual }).errors.join(), /receipt not verified/);
});

test("a group link is idempotent and undone as a whole", () => {
  const r = { receipt: { id: "r-9" } };
  const v = rec.verifyLink({ bills: [vbill("care", "2026-09-20", 19.99, "Care Plan", r), vbill("addon", "2026-09-20", 5.99, "Care Plan Add-on", r)],
    rowKeys: [row("2026-09-20", 25.98)], allBills: [], rows: [row("2026-09-20", 25.98)], list: withVirtual });
  const charge = rec.cardCharge(v.link, { by: "owner", decisionId: "d", at: "t" });
  const linked = [vbill("care", "2026-09-20", 19.99, "Care Plan", { ...r, cardCharge: charge }), vbill("addon", "2026-09-20", 5.99, "Care Plan Add-on", { ...r, cardCharge: charge })];
  assert.equal(rec.plan({ bills: linked, rows: [row("2026-09-20", 25.98)], list: withVirtual }).links.length, 0, "never redone");
  assert.match(rec.verifyLink({ bills: linked, rowKeys: [row("2026-09-20", 25.98)], allBills: linked, rows: [row("2026-09-20", 25.98)], list: withVirtual }).errors.join(), /already linked/);
  const undone = linked.map(x => ({ ...x, bill: { ...x.bill, ...rec.unlink(x.bill) } }));
  assert.ok(undone.every(x => x.bill.cardCharge === null && x.bill.reconcileRejected.length === 1));
  assert.equal(rec.plan({ bills: undone, rows: [row("2026-09-20", 25.98)], list: withVirtual }).links.length, 0, "not proposed again");
});
