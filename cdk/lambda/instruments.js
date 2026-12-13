// Payment instruments and the accounts behind them (a small registry until
// the Phase 3 graph): one INSTRUMENTS record in the main table, written only
// by the owner's journaled decision. Pure: pending.js reads and writes it.
//
// Five things stay apart:
//   funding account   where money comes from (a checking account)
//   instrument        what pays (a credit card, a debit card) -- identified
//                     by institution + product + last four + holder, never
//                     the last four alone
//   destination       the account a payment goes to (a card's credit account
//                     and its line on the card-payment account)
//   obligation        what was owed (a statement, a bill)
//   transaction       a payment or a charge, as each source reports it
//
// A credit card points at its credit account (creditAccount: { accountId,
// line }); two cards on one account (a second cardholder) share it and may
// each have their own spending account. A debit card points at its funding
// account and never at a credit account: it is never a credit-card
// liability, and its number is never a line on a card-payment account.
// Debit spending can be recorded against it later (a unified instrument
// ledger); nothing here prevents that.
//
// Identities are stable and relationships historical, for the temporal
// knowledge graph (FUTURE_ARCHITECTURE §4, §6): an instrument's id never
// changes; a replacement card is a new instrument that `replaces` the old
// (validFrom/validTo bound each); other numbers the same card is known by --
// a wallet device number, the number a merchant keeps on file -- are
// `aliases`, each with its own validity and evidence (a virtual card is an
// instrument of its own, below). Every
// version of the registry is kept (INSTRUMENTS.history).
//
// A virtual card (form: "virtual") is its own instrument -- its own number,
// provenance and purpose -- on its physical card's credit account (parentId:
// the physical card, where verified). It is never a separate liability: it
// shares the credit account and line, and its charges post on the physical
// card's statement (postsAs), so spending is never counted twice. A purpose
// (merchant and the subscription lines it pays) marks anything else charged
// to it for the owner (outsidePurpose); nothing is ever assigned to it by
// purpose alone.
const { newId, isId } = require("./ids");

const TYPES = ["credit_card", "debit_card", "bank_account"];
const digits = s => String(s || "").replace(/\D/g, "");
const clip = (s, n = 80) => s == null || s === "" ? null : String(s).trim().slice(0, n);

// One instrument, checked. Throws with a reason.
function normalize(x) {
  const type = x?.type;
  if (!TYPES.includes(type)) throw new Error(`type must be one of ${TYPES.join(", ")}`);
  const last4 = digits(x.last4);
  if (last4.length !== 4) throw new Error("last4 must be four digits");
  const institution = clip(x.institution);
  if (!institution) throw new Error("institution is required");
  const date = d => d == null || d === "" ? null : /^\d{4}-\d{2}-\d{2}/.test(String(d)) ? String(d).slice(0, 10) : (() => { throw new Error(`not a date: ${d}`); })();
  const aliases = (x.aliases || []).map(a => {
    const n = digits(a.last4);
    if (n.length !== 4) throw new Error("an alias needs four digits");
    if (!["virtual", "device", "on-file", "replacement"].includes(a.kind)) throw new Error("an alias is virtual, device, on-file or replacement");
    if (!clip(a.evidence, 300)) throw new Error("an alias needs its evidence");
    return { last4: n, kind: a.kind, validFrom: date(a.validFrom), validTo: date(a.validTo), evidence: clip(a.evidence, 300) };
  });
  const form = x.form || "physical";
  if (!["physical", "virtual"].includes(form)) throw new Error("form is physical or virtual");
  if (form === "virtual" && type !== "credit_card") throw new Error("only a credit card can be virtual here");
  let purpose = null;
  if (x.purpose) {
    const lines = (x.purpose.lines || []).map(l => clip(l, 60)).filter(Boolean);
    if (!clip(x.purpose.merchant) || !lines.length) throw new Error("a purpose names its merchant and the lines it pays");
    purpose = { merchant: clip(x.purpose.merchant), lines };
  }
  const prov = x.provenance;
  if (prov && (!["owner", "statement", "receipt"].includes(prov.source) || !Array.isArray(prov.evidence))) throw new Error("provenance has a source (owner, statement, receipt) and evidence");
  const out = { id: isId(x.id, "ins") ? x.id : newId("ins"), type, form, institution, product: clip(x.product), last4, holder: clip(x.holder, 40) || "primary",
    creditAccount: null, spendingAccountId: clip(x.spendingAccountId), fundingAccount: null, aliases,
    parentId: isId(x.parentId, "ins") ? x.parentId : null, purpose,
    provenance: prov ? { source: prov.source, confirmedAt: date(prov.confirmedAt), firstEvidence: date(prov.firstEvidence), evidence: prov.evidence.map(e => clip(e, 300)).filter(Boolean) } : null,
    replaces: isId(x.replaces, "ins") ? x.replaces : null, validFrom: date(x.validFrom), validTo: date(x.validTo), note: clip(x.note, 200) };
  if (type === "credit_card") {
    if (!x.creditAccount?.accountId || !clip(x.creditAccount.line)) throw new Error("a credit card needs its credit account and line");
    if (!out.product) throw new Error("a credit card needs its product");
    out.creditAccount = { accountId: clip(x.creditAccount.accountId), line: clip(x.creditAccount.line) };
  } else {
    if (x.creditAccount) throw new Error(`a ${type.replace("_", " ")} is never a credit-card liability: it has no credit account`);
    if (!x.fundingAccount?.type || digits(x.fundingAccount.last4).length !== 4) throw new Error("a debit card or bank account needs its funding account (type and last four)");
    out.fundingAccount = { institution: clip(x.fundingAccount.institution) || institution, type: clip(x.fundingAccount.type, 20), last4: digits(x.fundingAccount.last4) };
  }
  return out;
}

// A whole registry, checked: no two instruments with the same institution,
// last four and holder; every credit line used by one credit account only.
function validate(list) {
  const out = (list || []).map(normalize);
  const seen = new Set();
  for (const i of out) {
    const k = `${i.institution.toLowerCase()}|${i.last4}|${i.holder}`;
    if (seen.has(k)) throw new Error(`two instruments are ${i.institution} ··${i.last4} (${i.holder})`);
    seen.add(k);
  }
  for (const v of out.filter(i => i.form === "virtual")) {
    const parent = out.find(i => i.id === v.parentId);
    if (!parent || parent.type !== "credit_card" || parent.form === "virtual") throw new Error(`virtual card ··${v.last4} needs its physical card (parentId)`);
    if (parent.creditAccount.accountId !== v.creditAccount.accountId || parent.creditAccount.line !== v.creditAccount.line)
      throw new Error(`virtual card ··${v.last4} must share its physical card's credit account and line: it is never a separate liability`);
    if (v.spendingAccountId && v.spendingAccountId !== parent.spendingAccountId) throw new Error(`virtual card ··${v.last4} spends on its physical card's spending line`);
  }
  return out;
}

// The instruments known by these last four on a date (their own number, or
// an alias valid then), optionally at this institution.
const within = (x, on) => !on || ((!x.validFrom || x.validFrom <= on) && (!x.validTo || on <= x.validTo));
const knownAs = (i, n, on) => (i.last4 === n && within(i, on)) || (i.aliases || []).some(a => a.last4 === n && within(a, on));
const byLast4 = (list, last4, institution, on) => (list || []).filter(i => knownAs(i, digits(last4), on) &&
  (!institution || i.institution.toLowerCase().includes(String(institution).toLowerCase()) || String(institution).toLowerCase().includes(i.institution.toLowerCase())));
// A credit card by its product ("Travel Rewards") at an institution; the primary
// holder's card stands for the credit account.
const creditByProduct = (list, institution, product) => (list || []).filter(i => i.type === "credit_card" && i.form !== "virtual" && byLast4([i], i.last4, institution).length &&
  i.product && String(product || "").toLowerCase().includes(i.product.toLowerCase())).sort((a, b) => (a.holder === "primary" ? -1 : 0) - (b.holder === "primary" ? -1 : 0))[0] || null;
// Numbers that must never be a line on a card-payment account: debit cards
// and bank accounts (and their funding accounts).
const notCreditNumbers = list => new Set((list || []).filter(i => i.type !== "credit_card").flatMap(i => [i.last4, i.fundingAccount?.last4].filter(Boolean)));
// A credit card's label is its credit line (where its payments go); a
// virtual card names itself and the line it is on.
const label = i => i.form === "virtual" ? `${i.product || i.institution} virtual ··${i.last4} (on ${i.creditAccount.line})` : i.type === "credit_card" ? i.creditAccount.line : `${i.institution} ${i.fundingAccount?.type || i.type.replace("_", " ")} ··${i.fundingAccount?.last4 || i.last4}`;
// The card itself, as a rule names it: its line, unless the line is another
// card's number (a second cardholder's card), then its own number on that line.
const cardLabel = i => i?.type === "credit_card" && i.form !== "virtual" && !String(i.creditAccount.line).includes(i.last4)
  ? `${i.product || i.institution} ··${i.last4} (${i.holder}, on ${i.creditAccount.line})` : label(i);

// Payments on a card-payment account by credit line, counted once: confirmed
// duplicates (duplicateOf) are kept on the record and left out here.
function paymentsByLine(account) {
  const out = {};
  for (const b of account?.billHistory || []) {
    if (b.duplicateOf || b.totalAmount == null) continue;
    const k = b.accountNumber || "(no line)";
    out[k] = Math.round(((out[k] || 0) + Number(b.totalAmount)) * 100) / 100;
  }
  return out;
}

// The card number a charge on this instrument posts under in the card
// ledger: a virtual card's charges post on its physical card's statement.
const postsAs = (list, i) => i?.form === "virtual" ? ((list || []).find(p => p.id === i.parentId)?.last4 || null) : i?.last4 || null;
// A charge on a purpose-restricted card outside its purpose: another
// merchant, or a line it isn't for. Null when within purpose (or none set).
function outsidePurpose(i, { merchant, line }) {
  if (!i?.purpose) return null;
  const has = (s, w) => String(s || "").toLowerCase().includes(String(w).toLowerCase());
  if (merchant && !has(merchant, i.purpose.merchant)) return `··${i.last4} is for ${i.purpose.merchant} only, not ${merchant}`;
  if (!i.purpose.lines.some(l => has(line, l))) return `··${i.last4} pays ${i.purpose.lines.join(", ")} only, not "${line || "an unnamed line"}"`;
  return null;
}
// One liability per credit account: its instruments (physical and virtual,
// every cardholder) listed under it, never counted apart.
function creditAccounts(list) {
  const out = new Map();
  for (const i of (list || []).filter(i => i.type === "credit_card")) {
    const k = `${i.creditAccount.accountId}|${i.creditAccount.line}`;
    out.set(k, { ...i.creditAccount, instruments: [...(out.get(k)?.instruments || []), i.id] });
  }
  return [...out.values()];
}

// The instrument a card replaced, and the one that replaced it.
const replacedBy = (list, id) => (list || []).find(i => i.replaces === id) || null;

module.exports = { TYPES, normalize, validate, byLast4, knownAs, replacedBy, postsAs, outsidePurpose, creditAccounts, creditByProduct, notCreditNumbers, label, cardLabel, paymentsByLine };
