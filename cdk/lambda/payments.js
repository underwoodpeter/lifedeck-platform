// Paying a bill already on file (a town tax bill paid online): what a
// payment confirmation does to it. Pure. Five things stay apart:
//   the bill        what was owed: its totalAmount never changes on payment
//   the payments    each payment on it: amount, date, fee, confirmation,
//                   source Inbox item (bill.payments[]); split and partial
//                   payments add up until it is paid
//   the fee         a card or processing fee is part of a payment, never of
//                   the bill; it is counted where the card ledger counts it
//   the card ledger the card's own charges (tools/card-import), untouched;
//                   a fee charge found there is referenced, not copied
//   the expense     what Cash Flow counts: the bill, plus the fee once, from
//                   the card ledger
// Anything that can't be told apart -- a fee not yet seen in the card
// ledger, an overpayment, a second confirmation -- goes to the owner.

const PAYMENT_CONFIRM = /\b(payment (confirmation|received|processed|successful)|thank you for your payment|your payment has been)\b/i;
const REFUND = /\b(refund(ed)?|credit(ed)? (to|back)|reversal|reversed|chargeback|returned payment)\b/i;
const FEE_SHARE = 0.05;   // up to 5% over what is owed is a card fee
const round = n => Math.round(n * 100) / 100;
const day = s => Date.parse(String(s || "").slice(0, 10));

const paymentsOf = bill => bill.payments || [];
// What's been paid toward the bill itself (fees excluded).
const principalPaid = bill => round(paymentsOf(bill).reduce((n, p) => n + (p.amount - (p.fee || 0)), 0));
// A bill marked paid before payments were recorded separately.
const legacyPaid = bill => !paymentsOf(bill).length && (bill.paid === true || /\bpaid\b/i.test(bill.notes || ""));
const isPaid = bill => legacyPaid(bill) || principalPaid(bill) >= Number(bill.totalAmount) - 0.005;

// A payment confirmation against the open bills of the same payee:
// { kind: "full" | "partial" | "duplicate", account, bill, amount, fee },
// { kind: "review", why } when it can't be told which bill (yours), or null.
// full: what's left of the bill, up to 5% more (the fee); partial: less than
// what's left; duplicate: the same payment already recorded within
// DUP_DAYS (a second notice of it).
//
// Never by amount alone. A bill is eligible only when every one of these
// holds: the payee is the account's; an account number the email names is
// the bill's; the payment date falls between EARLY_DAYS before the
// statement and LATE_DAYS after the due date; it is in dollars; it is money
// out to an obligation (not a refund, not an income account, not a
// card-payment account, whose entries are payments themselves); and a
// payment reference both sides carry agrees. Then exactly one bill must be
// eligible (a shared reference settles a tie). A scheduled payment is never
// proof that a payment was made.
const EARLY_DAYS = 5, LATE_DAYS = 45, DUP_DAYS = 5;
const SCHEDULED = /\b(is scheduled|payment scheduled|scheduled (for|payment)|will be (sent|processed|debited|withdrawn))\b/i;
const FOREIGN = /(converted|€|£|¥|\b(eur|gbp|jpy|cad|aud)\b)/i;
const digits4 = x => String(x || "").replace(/\D/g, "").slice(-4);
const namedNumbers = text => [...String(text || "").matchAll(/(?:ending(?: in)?|\.\.\.|…|x{3,}|\*{3,}|account (?:number |no\.? |#)?)\s*(\d{4})\b/gi)].map(m => m[1]);
const paidDates = bill => paymentsOf(bill).length ? paymentsOf(bill).map(p => p.date)
  : [...String(bill.notes || "").matchAll(/\bPaid (\d{4}-\d{2}-\d{2})/g)].map(m => m[1]).concat(bill.paid === true && !/\bPaid \d/.test(bill.notes || "") ? [bill.statementDate] : []);
const refsOf = bill => [bill.bookingRef, bill.confirmation, ...paymentsOf(bill).map(p => p.confirmation)].filter(Boolean).map(r => String(r).toUpperCase());

function matchPayment({ amount, text, payee, accounts, today, sameName, on = today, refs = [] }) {
  amount = Number(amount);
  if (!(amount > 0) || !PAYMENT_CONFIRM.test(text) || REFUND.test(text) || !payee) return null;
  if (SCHEDULED.test(text)) return null;
  if (FOREIGN.test(text)) return { kind: "review", why: "a payment in another currency: yours to match" };
  const named = namedNumbers(text);
  const mine = refs.filter(Boolean).map(r => String(r).toUpperCase());
  const when = day(on);
  const found = { full: [], duplicate: [], partial: [] };
  for (const account of accounts) {
    if (account.direction === "income" || account.cardPayments) continue;
    for (const bill of account.billHistory || []) {
      const owed = Number(bill.totalAmount);
      if (bill.duplicateOf || !(owed > 0) || FOREIGN.test(`${bill.notes || ""} ${bill.currency || ""}`)) continue;
      if (!sameName(bill.vendor) && !sameName(account.provider)) continue;
      const own = [bill.accountNumber, account.accountNumber].map(digits4).filter(x => x.length === 4);
      if (named.length && own.length && !named.some(n => own.includes(n))) continue;
      const theirs = refsOf(bill);
      if (mine.length && theirs.length && !mine.some(r => theirs.includes(r))) continue;
      const ref = mine.some(r => theirs.includes(r));
      // A payment already recorded (in full or in part) a few days either side: a second notice of it.
      const again = paymentsOf(bill).some(p => Math.abs(p.amount - amount) < 0.005 && Math.abs(day(p.date) - when) <= DUP_DAYS * 864e5)
        || (legacyPaid(bill) && Math.abs(owed - amount) < 0.005 && paidDates(bill).some(d => Math.abs(day(d) - when) <= DUP_DAYS * 864e5));
      if (again) { found.duplicate.push({ kind: "duplicate", account, bill, amount, fee: 0, ref }); continue; }
      if (isPaid(bill)) continue;
      const from = day(bill.statementDate || bill.dueDate) - EARLY_DAYS * 864e5, to = day(bill.dueDate || bill.statementDate) + LATE_DAYS * 864e5;
      if (!(when >= from && when <= to)) continue;
      const left = round(owed - principalPaid(bill));
      if (amount >= left - 0.005 && amount <= left * (1 + FEE_SHARE)) found.full.push({ kind: "full", account, bill, amount, fee: round(Math.max(0, amount - left)), ref });
      else if (amount < left - 0.005) found.partial.push({ kind: "partial", account, bill, amount, fee: 0, ref });
    }
  }
  const all = [...found.full, ...found.duplicate, ...found.partial];
  if (!all.length) return null;
  const byRef = all.filter(x => x.ref);
  if (byRef.length === 1) return strip(byRef[0]);
  if (all.length === 1) return strip(all[0]);
  const kinds = [...new Set(all.map(x => x.kind))];
  return { kind: "review", why: `a ${amount.toFixed(2)} payment could be ${all.length} records (${kinds.join(", ")}): yours to match` };
}
const strip = ({ ref: _r, ...m }) => m;

// The card-ledger charge that is this fee: the same amount, within 3 days
// of the payment. Referenced, never copied.
function feeInLedger(rows, fee, date) {
  if (!(fee > 0)) return null;
  const r = (rows || []).find(x => Math.abs(Number(x.amount) - fee) < 0.005 && Math.abs(day(x.date) - day(date)) <= 3 * 864e5);
  return r ? { card: r.card, date: r.date, desc: r.desc, amount: Number(r.amount) } : null;
}

// The bill after recording one payment of `amount` on `date`. Refuses
// (error) an overpayment beyond the fee share or a payment on a paid bill.
function applyPayment(bill, { amount, date, confirmation = null, sourceItemId = null, ledger = [] }) {
  amount = round(Number(amount));
  if (!(amount > 0)) return { error: "a payment needs a positive amount" };
  if (isPaid(bill)) return { error: "this bill is already paid" };
  const owed = Number(bill.totalAmount);
  const left = round(owed - principalPaid(bill));
  if (amount > left * (1 + FEE_SHARE) + 0.005) return { error: `$${amount} is more than the $${left} still owed plus a card fee; yours to sort out` };
  const fee = round(Math.max(0, amount - left));
  const counted = feeInLedger(ledger, fee, date);
  const payment = { amount, date, fee, feeCountedIn: fee > 0 ? (counted ? { where: "card ledger", ...counted } : { where: "unconfirmed" }) : null, confirmation, sourceItemId };
  const next = { ...bill, payments: [...paymentsOf(bill), payment] };
  const paid = isPaid(next);
  if (paid) {
    next.paid = true;
    // Dated the day it was paid (if before the due date), so it counts as paid now.
    next.statementDate = [bill.statementDate, date].filter(Boolean).sort()[0];
  }
  const feeText = fee > 0 ? (counted ? ` ($${fee.toFixed(2)} card fee, counted in card spending)` : ` ($${fee.toFixed(2)} card fee, not yet seen in the card ledger: check where it's counted)`) : "";
  next.notes = [bill.notes, `${paid ? "Paid" : `Part-paid $${amount.toFixed(2)}`} ${date}${feeText}${confirmation ? ` · confirmation #${confirmation}` : ""}`].filter(Boolean).join(" · ");
  return { bill: next, payment, paid, needsReview: fee > 0 && !counted };
}

// ── One card payment, two notices ──────────────────────────────────────────
// The card issuer's ("we've received your payment": names the card paid,
// the destination) and the bank's ("direct debit to Capital One": names the
// account it came from, the source). They are one payment only when each
// side's notice is the other's counterpart: same amount, on the same
// card-payment account, the bank's debit posting 0-LAG_DAYS days after the
// issuer's payment date -- and only one such record. An amount alone never
// decides: two records that could match, or none, go to the owner.
const LAG_DAYS = 5;
// Which side a recorded card payment came from. Records before notices were
// kept: a card line means the issuer's notice; no line, a "Fidelity" line or
// a funding-account number means the bank's.
function sidesOf(b, notCredit) {
  if (b.notices?.length) return new Set(b.notices.map(n => n.side));
  const line = String(b.accountNumber || "").trim();
  return new Set([!line || /^fidelity$/i.test(line) || notCredit.has(line.replace(/\D/g, "").slice(-4)) || b.paymentSource ? "bank" : "issuer"]);
}
function counterparts(account, { side, amount, date }, notCredit = new Set()) {
  const other = side === "bank" ? "issuer" : "bank";
  return (account?.billHistory || []).filter(b => {
    if (b.duplicateOf || Math.abs(Number(b.totalAmount) - Number(amount)) >= 0.005) return false;
    const sides = sidesOf(b, notCredit);
    if (!sides.has(other) || sides.has(side)) return false;
    const lag = (day(side === "bank" ? date : b.statementDate) - day(side === "bank" ? b.statementDate : date)) / 864e5;
    return lag >= 0 && lag <= LAG_DAYS;
  });
}
// The same side's notice again (a repeated email): same amount, same side,
// within two days.
function repeats(account, { side, amount, date }, notCredit = new Set()) {
  return (account?.billHistory || []).filter(b => !b.duplicateOf && Math.abs(Number(b.totalAmount) - Number(amount)) < 0.005 && sidesOf(b, notCredit).has(side)
    && Math.abs(day(b.statementDate) - day(date)) <= 2 * 864e5);
}

module.exports = { PAYMENT_CONFIRM, REFUND, SCHEDULED, LAG_DAYS, matchPayment, applyPayment, feeInLedger, principalPaid, isPaid, sidesOf, counterparts, repeats };
