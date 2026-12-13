// Owner-approved corrections to filed financial records (one bill entry on
// one account at a time). Pure: pending.js reads and writes. A correction
// names exactly what it expects to find (the record as it stands), what it
// sets, why, and the sources that show it; it is refused if the record
// differs in any expected field, so it can only ever change what was
// reviewed. The original values are kept on the entry (corrections[]) and
// in the journal; the source records (Inbox items, emails, the card ledger)
// are never touched.
// duplicateOf marks an entry as another notice of a record kept elsewhere
// (the canonical one): { kind: "bill" | "card-ledger", ref, why }. The entry
// stays, with its amount; Cash Flow, payment matching and the card importer
// leave it out.
// paymentSource / destination: where a card payment came from and which card
// it paid ({ instrumentId, label }, instruments.js).
// cardCharge / reconcileRejected / paymentInstrument: a subscription bill's
// link to the card charge that paid it, links undone, and the instrument it
// was paid with (reconcile.js).
const FIELDS = ["totalAmount", "accountNumber", "rateComponents", "notes", "duplicateOf", "paymentSource", "destination", "cardCharge", "reconcileRejected", "paymentInstrument",
  "paid", "paymentDates"];
// paymentDates: a card payment's own dates, kept apart -- scheduled (the day
// the issuer said it would be paid; the entry's statementDate stays as it
// was) and confirmed (the day a completed-payment notice said it was
// received), each confirmation with the notices it rests on.
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const ID = /^fc-[a-z0-9-]{4,80}$/;

const { canonical } = require("./evaluation");
// Key order isn't kept in stored maps, so compare canonically.
const same = (a, b) => canonical(a ?? null) === canonical(b ?? null);
const round = n => Math.round(n * 100) / 100;

function check(c) {
  const errors = [];
  if (!ID.test(c?.id || "")) errors.push("id must look like fc-<words>");
  if (!c?.accountId || !c?.billId) errors.push("accountId and billId are required");
  if (!c?.reason || String(c.reason).length < 10) errors.push("a reason is required");
  if (!Array.isArray(c?.sources) || !c.sources.length) errors.push("at least one source is required");
  const keys = [...Object.keys(c?.expect || {}), ...Object.keys(c?.set || {})];
  if (!Object.keys(c?.set || {}).length) errors.push("nothing to set");
  for (const k of keys) if (!FIELDS.includes(k)) errors.push(`${k} can't be corrected here`);
  for (const k of Object.keys(c?.set || {})) if (!(k in (c.expect || {}))) errors.push(`expect the current ${k} before setting it`);
  if ("totalAmount" in (c?.set || {}) && !Number.isFinite(c.set.totalAmount)) errors.push("totalAmount must be a number");
  const dup = c?.set?.duplicateOf;
  if (dup !== undefined && dup !== null && !(["bill", "card-ledger"].includes(dup.kind) && dup.ref && String(dup.why || "").length >= 10))
    errors.push("duplicateOf needs kind (bill or card-ledger), the canonical record (ref) and why");
  const cc = c?.set?.cardCharge;
  if (cc !== undefined && cc !== null && !(cc.holder && cc.date && Number.isFinite(cc.amount) && cc.desc)) errors.push("cardCharge needs the charge's cardholder, date, description and amount");
  if (c?.set?.reconcileRejected !== undefined && !Array.isArray(c.set.reconcileRejected)) errors.push("reconcileRejected is a list");
  if (c?.set?.paid !== undefined && ![true, null].includes(c.set.paid)) errors.push("paid is true, or null to clear it");
  const pd = c?.set?.paymentDates;
  if (pd !== undefined && pd !== null) {
    if (![pd.scheduled, pd.confirmed].every(d => d == null || DATE.test(d))) errors.push("paymentDates.scheduled and .confirmed are YYYY-MM-DD dates");
    if (pd.confirmed && !(Array.isArray(pd.evidence) && pd.evidence.length && pd.evidence.every(e => DATE.test(e?.date || "") && String(e?.source || "").length >= 4 && e?.completed === true)))
      errors.push("a confirmed date needs the completed-payment notices it rests on (date, source, completed: true); a scheduled notice is never one");
    if (pd.scheduled && pd.confirmed && pd.confirmed < pd.scheduled) errors.push("confirmed before it was scheduled");
  }
  for (const k of ["paymentSource", "destination", "paymentInstrument"]) {
    const x = c?.set?.[k];
    if (x !== undefined && x !== null && !(/^ins_/.test(x.instrumentId || "") && x.label)) errors.push(`${k} needs the instrument's id and label`);
  }
  return errors;
}

// Monthly totals of an account's bills, by month and line, as Cash Flow
// counts them (a card-payment account isn't counted at all).
function monthOf(account, month) {
  const lines = {};
  let total = 0;
  for (const b of account.billHistory || []) {
    if (!String(b.statementDate || "").startsWith(month) || b.totalAmount == null || b.duplicateOf) continue;
    const line = b.accountNumber || "(no line)";
    lines[line] = round((lines[line] || 0) + Number(b.totalAmount));
    total = round(total + Number(b.totalAmount));
  }
  return { total, lines, countedInCashFlow: !account.cardPayments };
}

// What applying the correction would do, or why it can't.
function plan(account, c) {
  const errors = check(c);
  if (errors.length) return { ok: false, errors };
  const bill = (account?.billHistory || []).find(b => b.id === c.billId);
  if (!bill) return { ok: false, errors: ["no such bill on that account"] };
  if ((bill.corrections || []).some(x => x.id === c.id)) return { ok: false, applied: true, errors: ["already applied"] };
  const differs = Object.entries(c.expect).filter(([k, v]) => !same(bill[k], v)).map(([k, v]) => `${k} is ${JSON.stringify(bill[k] ?? null)}, not ${JSON.stringify(v)}`);
  if (differs.length) return { ok: false, errors: [`the record changed since it was reviewed: ${differs.join("; ")}`] };
  const before = Object.fromEntries(Object.keys(c.set).map(k => [k, bill[k] ?? null]));
  const after = { ...bill, ...c.set };
  const month = String(bill.statementDate || "").slice(0, 7);
  const next = { ...account, billHistory: account.billHistory.map(b => b.id === c.billId ? after : b) };
  const was = monthOf(account, month), will = monthOf(next, month);
  return { ok: true, before, after: c.set, bill: { id: bill.id, statementDate: bill.statementDate },
    impact: { account: account.provider || account.id, month, countedInCashFlow: was.countedInCashFlow, totalBefore: was.total, totalAfter: will.total,
      change: round(will.total - was.total), linesBefore: was.lines, linesAfter: will.lines } };
}

// The entry as written: the new values, and the old ones kept beside them.
const corrected = (bill, c, decisionId, at) => ({ ...bill, ...c.set,
  corrections: [...(bill.corrections || []), { id: c.id, at, decisionId, before: Object.fromEntries(Object.keys(c.set).map(k => [k, bill[k] ?? null])), reason: String(c.reason).slice(0, 400) }] });

module.exports = { FIELDS, check, plan, corrected, monthOf };
