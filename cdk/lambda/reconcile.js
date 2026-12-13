// Subscription reconciliation: the subscription bill(s) filed from a
// provider's receipt and the card charge(s) that paid them (the card ledger)
// are one expense, and should count once. One engine for every provider;
// what is provider-specific -- which accounts are its subscriptions, how its
// charges read on a card statement, the merchant a card's purpose names --
// is an adapter (ADAPTERS). Apple is the only adapter so far; a provider
// without one is never reconciled automatically. Pure: pending.js and the
// card importer apply what this decides.
//
// Amount and date only select candidates. A link needs every one of:
//   merchant     the card charge is the provider's (the adapter says how it
//                reads; Apple's is never the Apple Card or a bank)
//   instrument   the bill's payment instrument (recorded on it, or named in
//                its notes, including a card's aliases) is the card and
//                cardholder the ledger charged -- a virtual card's charges
//                post under its physical card (instruments.postsAs)
//   currency     both in dollars
//   direction    a charge with a charge, a refund with a refund
//   identity     where a subscription line was linked before, the same
//                cardholder (a $2.99 on one cardholder's card is never
//                another's $2.99)
//   purpose      a purpose-restricted card (a virtual card for one merchant
//                and its lines) only for what it is for
//   receipt      several bills against one charge come from one receipt
//                (a shared receipt reference), never from amounts that
//                happen to add up
// and a unique match both ways: one candidate charge for the bill (or for
// one receipt's bills together), and no other bill wanting that charge.
// Anything else is reported for the owner, never linked.
//
// Relationships: one bill to one charge; several bills (one receipt) to one
// charge; and one bill to several charges, only when the owner names them
// (verifyLink) -- never found by combining amounts.
//
// A link is recorded on each bill (cardCharge: the charge, or `rows` when
// several) and the charges are left as they are; the card importer then
// counts them once, through the bills. A link already there is never redone
// (idempotent); undoing one (unlink) keeps a record (reconcileRejected) so
// it is not proposed again.
const instruments = require("./instruments");

// Provider adapters: what the engine needs to know about one provider.
const isApple = desc => /\bapple(\.com)?\b/i.test(desc || "") && !/\bapple ?card\b|gsbank/i.test(desc || "");
const ADAPTERS = {
  apple: { id: "apple", rule: "apple-subscription-v1", merchant: "Apple", accounts: a => /^apple\b/i.test(a?.provider || a?.label || ""), charge: isApple },
};
const adapterFor = account => Object.values(ADAPTERS).find(x => x.accounts(account)) || null;
const RULE = ADAPTERS.apple.rule;
const POSTING = { before: 1, after: 3 };   // days the charge may post before/after the receipt
const DAY = 864e5;
const day = s => Date.parse(String(s || "").slice(0, 10));
const round = n => Math.round(n * 100) / 100;
const dollars = b => !/(converted|€|£|¥|\b(eur|gbp|jpy|cad|aud)\b)/i.test(`${b.notes || ""} ${b.currency || ""}`);
const sign = n => Math.sign(Number(n) || 0);
const lag = (row, date) => (day(row.date) - day(date)) / DAY;
const inWindow = (row, date) => lag(row, date) >= -POSTING.before && lag(row, date) <= POSTING.after;

// The instrument a bill was paid with, if anything says: recorded on it, or
// named in its notes ("Charged to Visa ending NNNN").
function instrumentOf(bill, list) {
  if (bill.paymentInstrument?.instrumentId) return (list || []).find(i => i.id === bill.paymentInstrument.instrumentId) || null;
  const n = (String(bill.notes || "").match(/\bending(?: in)? (\d{4})\b/i) || [])[1] || (String(bill.accountNumber || "").match(/(?:\.{3}|…|··)\s*(\d{4})\b/) || [])[1];
  const hits = n ? instruments.byLast4(list, n, null, String(bill.statementDate || "").slice(0, 10)) : [];
  return hits.length === 1 ? hits[0] : null;
}
// A card-ledger charge belongs to an instrument when it posted under the
// card number the instrument posts as (the ledger's cardholder card).
const chargedTo = (row, inst, list) => !!inst && row.holder === instruments.postsAs(list, inst);

const key = r => `${r.card}|${r.holder}|${String(r.date).slice(0, 10)}|${round(Number(r.amount))}`;
const rowRef = r => ({ card: r.card, holder: r.holder, date: String(r.date).slice(0, 10), desc: r.desc, amount: round(Number(r.amount)), statement: r.statement || null });
// The charges a link names (one, or several).
const rowsOf = c => c ? (Array.isArray(c.rows) && c.rows.length ? c.rows : [c]) : [];

// Checks one proposed relationship: bills (one receipt) and rows (the
// charges). Returns { checks, instrument, why }.
function check({ bills, rows, list, known, adapter }) {
  const insts = bills.map(({ bill }) => instrumentOf(bill, list));
  const inst = insts.every(i => i && i.id === insts[0]?.id) ? insts[0] : null;
  const total = round(bills.reduce((n, x) => n + Number(x.bill.totalAmount), 0));
  const receipts = bills.map(({ bill }) => bill.receipt?.id || null);
  const outside = inst ? bills.map(({ bill }) => instruments.outsidePurpose(inst, { merchant: adapter.merchant, line: bill.accountNumber })).find(Boolean) || null : null;
  const holders = bills.map(({ bill }) => known.get(bill.accountNumber)).filter(Boolean);
  const checks = {
    merchant: rows.every(r => adapter.charge(r.desc)),
    instrument: rows.every(r => chargedTo(r, inst, list)),
    currency: bills.every(({ bill }) => dollars(bill)),
    direction: rows.every(r => sign(r.amount) === sign(total)),
    identity: rows.every(r => holders.every(h => h === r.holder)),
    purpose: !outside,
    receipt: bills.length === 1 || (receipts[0] !== null && receipts.every(r => r === receipts[0])),
  };
  return { checks, instrument: inst?.id || null, outside, total };
}

// What reconciliation would do. bills: [{ accountId, bill }] on subscription
// accounts; rows: card-ledger rows; list: the instrument registry.
// Returns { links: [{ bills, row, checks, auto }], ambiguous, unmatched, outsidePurpose }.
function plan({ bills, rows, list, adapter = ADAPTERS.apple }) {
  const open = bills.filter(({ bill }) => !bill.duplicateOf && !bill.cardCharge && bill.totalAmount != null && Number(bill.totalAmount) !== 0);
  // Earlier links of each subscription line: the cardholder it's paid with.
  const known = new Map();
  for (const { bill } of bills) if (bill.cardCharge && bill.accountNumber) known.set(bill.accountNumber, rowsOf(bill.cardCharge)[0].holder);
  // A unit is one bill, or one day's bills on one account together (a
  // receipt; the receipt check decides whether they really share one).
  const units = open.map(x => ({ bills: [x], amount: round(Number(x.bill.totalAmount)), date: x.bill.statementDate }));
  const byDay = new Map();
  for (const x of open) { const k = `${x.accountId}|${x.bill.statementDate}`; byDay.set(k, [...(byDay.get(k) || []), x]); }
  for (const group of byDay.values()) if (group.length > 1)
    units.push({ bills: group, amount: round(group.reduce((n, x) => n + Number(x.bill.totalAmount), 0)), date: group[0].bill.statementDate });
  const taken = new Set(bills.flatMap(({ bill }) => rowsOf(bill.cardCharge).map(key)));
  const candidates = units.map(u => ({ u, rows: (rows || []).filter(r =>
    !r.linked && !taken.has(key(r)) && adapter.charge(r.desc) && sign(r.amount) === sign(u.amount) && Math.abs(Math.abs(r.amount) - Math.abs(u.amount)) < 0.005 &&
    inWindow(r, u.date) && !u.bills.some(({ bill }) => (bill.reconcileRejected || []).some(x => key(x) === key(r)))) }));
  const wanted = new Map();
  for (const c of candidates) for (const r of c.rows) wanted.set(key(r), [...(wanted.get(key(r)) || []), c]);
  const links = [], ambiguous = [], unmatched = [], outsidePurpose = [];
  const linkedBills = new Set();
  for (const c of candidates) {
    if (!c.rows.length) continue;
    if (c.rows.length > 1 || wanted.get(key(c.rows[0])).length > 1) { ambiguous.push({ bills: c.u.bills.map(x => x.bill.id), rows: c.rows.map(rowRef),
      why: c.rows.length > 1 ? `${c.rows.length} charges could be this` : "another bill could be this charge" }); continue; }
    const row = c.rows[0];
    const { checks, instrument, outside } = check({ bills: c.u.bills, rows: [row], list, known, adapter });
    const link = { rule: adapter.rule, bills: c.u.bills.map(x => ({ accountId: x.accountId, billId: x.bill.id })), row: rowRef(row), checks, instrument, auto: Object.values(checks).every(Boolean) };
    if (outside) outsidePurpose.push({ bills: link.bills.map(b => b.billId), row: link.row, why: outside });
    if (!checks.identity || !checks.currency || !checks.purpose) { ambiguous.push({ bills: link.bills.map(b => b.billId), rows: [link.row],
      why: !checks.identity ? "this subscription was paid with another card before" : !checks.currency ? "not in dollars" : outside }); continue; }
    links.push(link);
    for (const b of link.bills) linkedBills.add(b.billId);
  }
  for (const x of open) if (!linkedBills.has(x.bill.id) && !ambiguous.some(a => a.bills.includes(x.bill.id))) unmatched.push(x.bill.id);
  // A bill in a receipt group isn't also linked alone; a verified group wins.
  links.sort((a, b) => (b.auto - a.auto) || (b.bills.length - a.bills.length));
  const seen = new Set();
  const unique = links.filter(l => { if (l.bills.some(b => seen.has(b.billId))) return false; l.bills.forEach(b => seen.add(b.billId)); return true; });
  return { rule: adapter.rule, adapter: adapter.id, links: unique, ambiguous, unmatched, outsidePurpose };
}

// An owner-approved link the owner names: these bills (one receipt), these
// charges. Every check must pass; each charge must be unclaimed, within the
// posting window, and the only charge of its kind there (else it conflicts
// and stays with the owner); the amounts must agree exactly. Returns
// { ok, link } or { ok: false, errors }.
function verifyLink({ bills, rowKeys, allBills, rows, list, adapter = ADAPTERS.apple }) {
  const errors = [];
  const known = new Map();
  for (const { bill } of allBills) if (bill.cardCharge && bill.accountNumber) known.set(bill.accountNumber, rowsOf(bill.cardCharge)[0].holder);
  if (!bills.length || !rowKeys.length) return { ok: false, errors: ["name the bills and the charges"] };
  if (bills.length > 1 && rowKeys.length > 1) errors.push("several bills to several charges is never one link; split it");
  for (const { bill } of bills) {
    if (bill.cardCharge) errors.push(`${bill.id} is already linked`);
    if (bill.duplicateOf) errors.push(`${bill.id} is a duplicate`);
  }
  const taken = new Set(allBills.flatMap(({ bill }) => rowsOf(bill.cardCharge).map(key)));
  const named = rowKeys.map(k => (rows || []).filter(r => key(r) === key(k)));
  named.forEach((m, i) => { if (m.length !== 1) errors.push(`charge ${key(rowKeys[i])}: ${m.length ? "more than one" : "not in the card ledger"}`); });
  const chosen = named.filter(m => m.length === 1).map(m => m[0]);
  for (const r of chosen) {
    if (r.linked || taken.has(key(r))) errors.push(`charge ${key(r)} is already linked`);
    if (bills.some(({ bill }) => !inWindow(r, bill.statementDate))) errors.push(`charge ${key(r)} is outside the posting window`);
    if (bills.some(({ bill }) => (bill.reconcileRejected || []).some(x => key(x) === key(r)))) errors.push(`charge ${key(r)} was rejected for this bill before`);
    const rivals = (rows || []).filter(o => key(o) !== key(r) && !o.linked && !taken.has(key(o)) && adapter.charge(o.desc) && round(Number(o.amount)) === round(Number(r.amount)) &&
      o.holder === r.holder && bills.some(({ bill }) => inWindow(o, bill.statementDate)));
    if (rivals.length) errors.push(`charge ${key(r)} conflicts with ${rivals.length} other identical charge(s) in the window`);
  }
  const { checks, instrument, total } = check({ bills, rows: chosen, list, known, adapter });
  const sum = round(chosen.reduce((n, r) => n + Number(r.amount), 0));
  if (Math.abs(sum - total) >= 0.005) errors.push(`the charges total ${sum}, the bills ${total}`);
  for (const [k, v] of Object.entries(checks)) if (!v) errors.push(`${k} not verified`);
  if (errors.length) return { ok: false, errors, checks };
  return { ok: true, link: { rule: adapter.rule, bills: bills.map(x => ({ accountId: x.accountId, billId: x.bill.id })), row: rowRef(chosen[0]), rows: chosen.map(rowRef), checks, instrument, auto: true } };
}

// What a link writes on each bill.
const cardCharge = (link, { by, decisionId, at }) => ({ ...link.row, ...(link.rows?.length > 1 ? { rows: link.rows } : {}),
  group: link.bills.length > 1 ? link.bills.map(b => b.billId) : null, rule: link.rule || RULE, by, decisionId, at });
// Undoing a link: every bill of its group, the charges recorded as not theirs.
const unlink = bill => ({ cardCharge: null, reconcileRejected: [...(bill.reconcileRejected || []), ...rowsOf(bill.cardCharge).map(r => ({ card: r.card, holder: r.holder, date: r.date, amount: r.amount }))] });

module.exports = { RULE, POSTING, ADAPTERS, adapterFor, isApple, instrumentOf, plan, verifyLink, cardCharge, unlink, rowsOf, key };
