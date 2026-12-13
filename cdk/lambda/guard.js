// The safety guard: messages LifeDeck never handles by itself, whatever the
// automatic kind, recognizer or history says. Pure.
//
// Floors (any one keeps the item for you, with the reason shown):
//   safety           LifeDeck's own monitoring (heat, doors, power, network,
//                    the always-on Mac) and alarm wording from anyone
//   security         sign-ins, new devices, wallet and virtual cards, Find My,
//                    passwords, codes, fraud and unusual activity
//   action_required  something asks you to do something: information or
//                    payment details required, secure messages, settlements
//                    and claims, past due, deadlines, signatures, tax forms
//   financial_alert  declines, failed or returned payments, overdrafts, low
//                    or zero balances, credit alerts, closures, limit and
//                    rate changes
// Records (statements, confirmations, trades, memberships, cancellations)
// aren't floors: they may be filed automatically, never dismissed.
// Uncertain: wording that may be one of these (an "alert", "important",
// "verify", a terms change) without being clearly routine. Uncertain is
// treated like a floor: you decide.
//
// Routine card alerts ("Purchase Alert", "Transaction Alert") and payment
// confirmations are not floors; their wording is excluded before the
// uncertain check.

const SAFETY = [
  /\b(leak(age)? (alert|alarm|detected)|water (leak|detected)|flood(ing)? (alert|detected)|freez(e|ing) (alert|alarm|warning)|frozen pipe|low temperature|high temperature alarm)\b/i,
  /\b(smoke (alarm|detected)|carbon monoxide|co alarm|fire alarm|alarm (triggered|activated)|intrusion|break-?in|device alarm)\b/i,
  /\b(power (outage|failure|loss|restored)|utility power|on battery( power)?|low battery|ups (not detected|monitor|offline|silent|alert|on battery|fault)|generator|sump pump|water heater)\b/i,
  /\b(heat(ing)?( unit| system| zone| pump)?|boiler|furnace|thermostat|mini-?split)\b[^.]{0,40}\b(offline|off ?line|down|fail(ed|ure)?|fault|not (responding|heating)|lost|silent)\b/i,
  /\b(door|lock|garage|gate)( controller)?\b[^.]{0,30}\b(offline|open(ed)?|unlocked|fail(ed|ure)?|jammed|left open)\b/i,
  /\b(router|access point|always-on mac|monitor|sensor|controller|camera|hub|bridge)\b[^.]{0,30}\b(offline|silent|down|not (detected|reporting|responding)|stopped reporting)\b/i,
  /\bnew device on the network\b/i,
];
const SECURITY = [
  /\b(sign-?in|signed in|log-?in|logged in)\b[^.]{0,30}\b(alert|notification|attempt|new|from|detected|confirm)/i,
  /\bnew (device|sign-?in|login|browser)\b/i,
  /\bdevice (registered|registration|added|verification|enrolled)\b|\bremember me device\b/i,
  /\b(added to|removed from|added|removed)\b[^.]{0,20}\b(apple pay|google pay|samsung pay|wallet)\b|\b(apple pay|google pay|wallet)\b[^.]{0,20}\b(added|removed)\b/i,
  /\bvirtual (card|number)\b[^.]{0,20}\b(created|added|issued)\b|\bnew virtual card\b/i,
  /\bfind my\b[^.]{0,20}\b(disabled|turned off|off|removed)\b/i,
  /\b(touch|face) ?id\b|\bpasskey\b|\btwo-?factor\b|\b2fa\b|\b(verification|security|one-?time) (code|passcode)\b/i,
  /\bpassword\b[^.]{0,20}\b(changed|reset|updated)\b|\b(email|phone number|recovery|address) (was |has been )?changed\b/i,
  /\b(security alert|security notification|suspicious|unusual activity|fraud|unauthori[sz]ed|account (locked|suspended|access))\b/i,
  /\bauthori[sz]ed user (added|removed)\b|\bcard (locked|frozen|replaced|reissued|compromised)\b/i,
];
const ACTION = [
  /\baction (is )?(required|needed)\b|\b(information|details|payment information|response) (is )?(required|needed)\b/i,
  /\b(verify|confirm|update) your (account|identity|payment|information|details|email)\b/i,
  /\b(encrypted |secure )message\b/i,
  /\b(class action|settlement (notice|claim|payment)|claim (form|deadline)|file a claim)\b/i,
  /\b(past due|overdue|final notice|collections?|respond by|deadline|expires? (soon|today|on)|expiring|renewal (required|needed))\b/i,
  /\b(signature|e-?sign|document(s)?) (required|needed|requested)\b|\bplease sign\b/i,
  /\b(tax form|form 1099|1099-|w-?2\b|tax document)/i,
];
const FINANCIAL = [
  /\b(declined|payment (failed|returned|unsuccessful|reversed)|insufficient funds|overdraft|nsf\b|returned payment)\b/i,
  /\b(low balance|balance (is )?(below|under|low)|reached \$0|account reached \$?0)\b/i,
  /\b(credit ?wise|credit (score|report) (change|alert|update)|credit alert|hard inquiry)\b/i,
  /\b(account (closed|closing|will be closed)|credit limit (change|decrease|increase)|limit (reached|exceeded)|rate (change|increase))\b/i,
];
// May be one of the above; you decide.
const UNCERTAIN = /\b(alert|important|urgent|warning|attention|verify|security|terms (of service |and conditions )?(update|change)|privacy policy|account (update|notice|change))\b/i;
// Routine wording that "alert" alone mustn't catch: card and account
// transaction alerts ("Purchase Alert", "Fidelity Alert: Direct debit
// withdrawal").
const ROUTINE = /\b(purchase|transaction|charge|spending|deposit|withdrawal|payment (received|scheduled|posted)) alert\b|\balerts?\b[^.]{0,6}\b(purchase|charge|direct (debit|deposit)|withdrawal|deposit|transfer|payment)\b/gi;
// Financial records: not alerts, but never discarded automatically -- a
// statement, a confirmation, a trade, a membership or a cancellation is kept
// for you even when it needs nothing done.
const RECORD = /\b(trade confirmation|statement (is )?(ready|available)|bank statement|payment (confirmation|confirmed)|autopay payment|auto ?pay(ment)? (scheduled|confirmed)|membership|cancel(l)?(ed|ation)|financial reports?|tax (statement|summary)|year-end summary|refund)\b/i;

// Where LifeDeck's own monitoring comes from: its SNS alerts and its home
// and heat tasks.
const ownMonitoring = (from, vendor, eventType, subject) =>
  /@sns\.amazonaws\.com$/i.test(from) && /\blifedeck\b/i.test(subject)
  || eventType === "task" && /^(home|heat)$/i.test(vendor || "");

function check(re, text) {
  for (const r of re) { const m = text.match(r); if (m) return m[0]; }
  return null;
}

// raw: the extraction (source_email_subject, title, email_body_preview,
// source_email_from, vendor, event_type, is_promotional); item: the Inbox row.
function classify(raw = {}, item = {}) {
  const subject = String(raw.source_email_subject || "");
  const title = String(raw.title || item.title || "");
  const body = String(raw.email_body_preview || raw.notes || "").slice(0, 600);
  const from = String(raw.source_email_from || "").toLowerCase().match(/[\w.+-]+@[\w.-]+/)?.[0] || "";
  const vendor = raw.vendor || item.vendor || "";
  const eventType = item.event_type || raw.event_type || "";
  const head = `${subject} ${title}`;
  if (ownMonitoring(from, vendor, eventType, head)) return { floor: "safety", uncertain: false, matched: "LifeDeck monitoring", why: "LifeDeck's own monitoring alert" };
  // Promotions can use alarming words ("Act now!"); they get no floor, but
  // no automatic action either if they also read as uncertain.
  const promo = raw.is_promotional === true;
  const text = `${head} ${body}`;
  for (const [floor, re, why] of [["safety", SAFETY, "safety alert"], ["security", SECURITY, "security notice"],
    ["action_required", ACTION, "asks you to act"], ["financial_alert", FINANCIAL, "financial alert"]]) {
    // The subject and title decide; the body only for safety and security,
    // whose wording rarely appears in routine mail.
    const m = check(re, head) || (["safety", "security"].includes(floor) && !promo ? check(re, body) : null);
    if (m && !(promo && floor !== "safety")) return { floor, uncertain: false, matched: m, why };
  }
  const plain = head.replace(ROUTINE, "");
  const u = plain.match(UNCERTAIN);
  if (u && !promo) return { floor: null, uncertain: true, matched: u[0], why: "may be a safety, security or action-required message" };
  const rec = head.match(RECORD);
  if (rec) return { floor: null, uncertain: false, retain: true, matched: rec[0], why: "a financial record: kept, never dismissed automatically" };
  return { floor: null, uncertain: false, matched: null, why: null };
}

const LABELS = { safety: "safety alert", security: "security notice", action_required: "asks you to act", financial_alert: "financial alert" };
// What the guard does to a plan: a floor or an uncertain message is never
// handled automatically (the plan stays, as a guess you confirm); a record is
// never dismissed automatically. null: no change.
function apply(plan, c) {
  if (c.floor || c.uncertain) return { ...plan, kind: plan.kind === "manual" ? "manual" : "guess", safety: true, floor: c.floor || "uncertain",
    why: c.floor ? `${LABELS[c.floor]} — always yours to decide, never handled automatically` : "may be a safety, security or action-required message — yours to decide" };
  if (c.retain && plan.autoKind === "dismiss") return { ...plan, kind: "guess", retain: true, why: "a financial record — kept for you, never dismissed automatically" };
  return null;
}

module.exports = { classify, apply, LABELS };
