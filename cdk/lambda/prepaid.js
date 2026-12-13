// Prepaid accounts with automatic replenishment (E-ZPass and other toll
// tags, transit cards, store and app balances): what an email from one is
// FOR, independent of who sent it or the dollar amount in it.
//
//   config  a change to the account's replenishment settings ("we are
//           adjusting your replenishment amount from $40 to $30"): not a
//           bill. Proposed to you as a settings change; never automatic.
//   charge  money actually moved onto the prepaid balance ("your account
//           was replenished $30", "auto-reload of $25 charged to card
//           ending 1234"): the cost, filed once on the account as prepaid
//           funding. The card issuer's alert for the same charge is the
//           same money (reconcile.js links them; the card importer counts
//           it once, through the account).
//   usage   tolls or purchases drawn from the balance (a statement of
//           activity): already paid for by the top-ups, so never an
//           expense of its own -- counting it would count the money twice.
//
// Pure. The Inbox learns per purpose (historyKey appends it), so rejecting a
// settings notice never teaches the Inbox to reject that sender's charges.
const num = s => { const n = Number(String(s || "").replace(/,/g, "")); return Number.isFinite(n) ? n : null; };
const text = (raw, item = {}) => `${raw.title || item.title || ""} ${raw.source_email_subject || ""} ${raw.notes || ""} ${raw.email_body_preview || ""}`.replace(/\s+/g, " ");

const REPLENISH = /\b(replenish\w*|auto[- ]?reload\w*|reload amount|top[- ]?up|auto[- ]?recharge\w*|recharge amount)\b/i;
const CHANGE = /\b(adjust\w*|chang\w*|updat\w*|new (toll )?(replenishment|reload|top[- ]?up)|set to)\b/i;
const SETTING = /\b(amount|threshold|level)\b/i;
// Past tense: money moved (a future "will be processed" is not a charge).
const MOVED = /\b(has been|was|were|have been) (replenished|reloaded|recharged|charged|processed|topped up)\b|\breplenishment (of|in the amount of|payment of) \$|\bwe (charged|processed|replenished)\b|\bpayment (received|processed)\b|\breceipt\b/i;
const PAST = /\b(has been|was|were|have been) (replenished|reloaded|recharged|charged|processed|topped up)\b|\bwe (charged|processed|replenished)\b/i;
const USAGE = /\b(toll|usage|transaction|activity)\s+(statement|summary|activity|history|report)\b|\bstatement of (tolls|account activity)\b|\byour (monthly )?statement is (ready|available)\b/i;

// The provider's own reference for one transaction (a receipt, confirmation
// or transaction number): the evidence that two emails are one top-up.
function referenceOf(raw, t) {
  const m = t.match(/\b(?:transaction|confirmation|reference|receipt|payment|order)\s*(?:#|no\.?|number|id)\s*:?\s*([A-Z0-9][A-Z0-9-]{4,})/i);
  return m ? m[1].toUpperCase() : (raw.confirmation_number ? String(raw.confirmation_number).toUpperCase() : null);
}
// The account number's last four, from the extraction or the text.
function last4Of(raw, t) {
  const n = String(raw.account_number || "").replace(/\D/g, "");
  if (n.length >= 4) return n.slice(-4);
  return (t.match(/account\s*(?:#|no\.?|number)?\s*:?\s*[\d*•xX-]*?(\d{4})\b/i) || [])[1] || null;
}
const dateOf = s => {
  if (!s) return null;
  let m = String(s).match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (m) return `${m[3]}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`;
  const d = Date.parse(s);
  return Number.isNaN(d) ? null : new Date(d).toISOString().slice(0, 10);
};

// The settings an adjustment notice states (each null when it doesn't).
function settingsFrom(t) {
  const change = t.match(/from \$\s?([\d,]+(?:\.\d+)?) to (?:[^$]{0,60}?)\$\s?([\d,]+(?:\.\d+)?)/i);
  const plain = !change && t.match(/(?:replenishment|reload|top[- ]?up) amount (?:is|has been set to|will be|of)\s*\$\s?([\d,]+(?:\.\d+)?)/i);
  const threshold = t.match(/balance (?:is |drops |falls |goes )?(?:below|under|less than|reaches) \$\s?([\d,]+(?:\.\d+)?)/i);
  const pct = !threshold && t.match(/balance (?:is |drops |falls )?(?:below|under|at approximately) (\d{1,3})% of/i);
  const every = t.match(/(?:evaluated|reviewed|adjusted|review(?:ed)?)[^.]{0,40}?every (\d{1,3}) days/i) || t.match(/every (\d{1,3}) days/i);
  const eff = t.match(/effective (?:on |date:? ?|as of )?([A-Z][a-z]+ \d{1,2}, \d{4}|\d{1,2}\/\d{1,2}\/\d{4}|\d{4}-\d{2}-\d{2})/i);
  const period = t.match(/period (?:of )?(\d{1,2}\/\d{1,2}\/\d{4})\s*[-–]\s*(\d{1,2}\/\d{1,2}\/\d{4})/i);
  const avg = t.match(/average (?:monthly )?(?:toll )?usage (?:was|is|of)?:?\s*\$\s?([\d,]+(?:\.\d+)?)/i);
  return {
    amount: change ? num(change[2]) : plain ? num(plain[1]) : null,
    previousAmount: change ? num(change[1]) : null,
    threshold: threshold ? num(threshold[1]) : null,
    thresholdPercent: pct ? num(pct[1]) : null,
    reviewEveryDays: every ? num(every[1]) : null,
    effectiveDate: eff ? dateOf(eff[1]) : null,
    reviewPeriod: period ? { from: dateOf(period[1]), to: dateOf(period[2]) } : null,
    averageUsage: avg ? num(avg[1]) : null,
  };
}

// What this email is for, or null when it isn't about a prepaid balance.
function classify(raw, item = {}) {
  const t = text(raw, item);
  if (!REPLENISH.test(t) && !USAGE.test(t)) return null;
  const last4 = last4Of(raw, t);
  const provider = (raw.vendor || item.vendor || "").trim() || null;
  // A settings change wins over wording that merely sounds like money ("the
  // new replenishment of $30"), unless money is said to have moved.
  const settings = REPLENISH.test(t) && CHANGE.test(t) && SETTING.test(t) ? settingsFrom(t) : null;
  const isConfig = settings && (settings.amount != null || settings.threshold != null || settings.reviewEveryDays != null);
  if (REPLENISH.test(t) && MOVED.test(t) && !(isConfig && !PAST.test(t))) {
    const amount = num((t.match(/(?:replenish\w*|reload\w*|top[- ]?up|recharg\w*|charged|payment)[^$]{0,40}\$\s?([\d,]+(?:\.\d+)?)/i) || [])[1]) ?? num(raw.amount_due) ?? num(raw.amount_paid);
    if (!(amount > 0)) return null;
    const card = (t.match(/(?:card|account) ending (?:in )?(\d{4})/i) || [])[1] || null;
    const on = (t.match(/\bon (\d{1,2}\/\d{1,2}\/\d{4}|[A-Z][a-z]+ \d{1,2}, \d{4})/) || [])[1];
    return { purpose: "charge", provider, last4, amount, card, date: dateOf(on) || dateOf(raw.statement_date) || null, reference: referenceOf(raw, t) };
  }
  if (isConfig) return { purpose: "config", provider, last4, settings };
  if (USAGE.test(t)) return { purpose: "usage", provider, last4, amount: num(raw.amount_due) };
  return null;
}

// Provider name tokens that identify the account and its card charges
// ("NH E-ZPass" -> ezpass; the state code is too short to count).
const tokens = s => String(s || "").toLowerCase().replace(/[^a-z0-9 ]+/g, "").split(/\s+/).filter(w => w.length >= 4);
const flat = s => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
const namesMatch = (a, b) => { const ta = tokens(a); return ta.length > 0 && ta.every(w => flat(b).includes(w)); };

// The account this email is about: by its permanent record (the account's
// id) -- the one whose settings name the same account number, else the one
// whose provider is this sender's name. Several equally good: none (yours).
function accountFor(p, accounts) {
  const prepaid = accounts.filter(a => a.type === "utility_account");
  if (p.last4) { const byNumber = prepaid.filter(a => a.replenish?.accountLast4 === p.last4); if (byNumber.length === 1) return byNumber[0]; }
  const byName = prepaid.filter(a => p.provider && (namesMatch(a.provider, p.provider) || namesMatch(p.provider, a.provider)));
  return byName.length === 1 ? byName[0] : null;
}

// Settings recorded before notices could be read (12 Dec 2026, by hand:
// `below`, `changedOn`) in today's shape.
function current(r) {
  if (!r) return {};
  const { below, changedOn, ...rest } = r;
  return { ...rest, ...(rest.threshold == null && below != null ? { threshold: below } : {}) };
}
// The settings to record from a notice, and what changes on the account.
const FIELDS = ["amount", "threshold", "thresholdPercent", "reviewEveryDays", "effectiveDate"];
function proposal(account, p) {
  const cur = current(account?.replenish);
  const next = Object.fromEntries(FIELDS.filter(f => p.settings[f] != null).map(f => [f, p.settings[f]]));
  if (p.last4 && !cur.accountLast4) next.accountLast4 = p.last4;
  const changes = Object.entries(next).filter(([f, v]) => cur[f] !== v).map(([f, v]) => ({ field: f, from: cur[f] ?? (f === "amount" ? p.settings.previousAmount : null), to: v }));
  return { settings: next, changes, context: { previousAmount: p.settings.previousAmount, reviewPeriod: p.settings.reviewPeriod, averageUsage: p.settings.averageUsage } };
}
// Validated settings from a request (numbers and dates only).
function cleanSettings(s = {}) {
  const out = {};
  for (const f of ["amount", "previousAmount", "threshold", "thresholdPercent", "reviewEveryDays", "averageUsage"]) if (s[f] != null) { const n = Number(s[f]); if (Number.isFinite(n) && n >= 0 && n < 1e6) out[f] = n; }
  if (/^\d{4}-\d{2}-\d{2}$/.test(s.effectiveDate || "")) out.effectiveDate = s.effectiveDate;
  if (/^\d{4}$/.test(s.accountLast4 || "")) out.accountLast4 = s.accountLast4;
  if (s.reviewPeriod && /^\d{4}-\d{2}-\d{2}$/.test(s.reviewPeriod.from || "") && /^\d{4}-\d{2}-\d{2}$/.test(s.reviewPeriod.to || "")) out.reviewPeriod = { from: s.reviewPeriod.from, to: s.reviewPeriod.to };
  return out;
}
// The account's settings after your confirmation: what was there kept in
// history, with where the change came from (the email's item; the decision
// is in the journal).
function applySettings(account, settings, source) {
  const { history = [], ...prev } = current(account.replenish);
  if (account.replenish?.below != null || account.replenish?.changedOn) prev.recordedAs = { below: account.replenish.below ?? null, changedOn: account.replenish.changedOn ?? null };
  return { ...account, replenish: { ...prev, ...settings, history: Object.keys(prev).length ? [...history, prev] : history, source } };
}

// A card-ledger reconciliation adapter for one prepaid account (reconcile.js):
// its top-ups link to the card charges of the same merchant.
function adapterFor(account) {
  if (account?.type !== "utility_account" || !account.replenish || !tokens(account.provider).length) return null;
  return { id: `prepaid:${account.id}`, rule: "prepaid-funding-v1", merchant: account.provider, accounts: a => a?.id === account.id,
    charge: desc => namesMatch(account.provider, desc) };
}

module.exports = { classify, settingsFrom, accountFor, proposal, cleanSettings, applySettings, adapterFor, namesMatch, tokens };
