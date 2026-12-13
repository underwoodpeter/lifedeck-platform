// The consolidated rules (Release C.1): twelve proposed rules that replace
// the 90 per-sender patterns of the one-time review, each in one of five
// layers. Pure: no AWS calls. rules.js versions them; rulestore.js serves
// the review cards and records your decisions.
//
//   processing   what an email is (a card purchase, a duplicate, a known
//                subscription): a recognizer, authorized once
//   routing      where a recognized item is filed: needs verified source
//                and destination identities
//   attention    whether you hear about it now, in a digest or not at all;
//                the record is always kept
//   preference   what your own explicit decisions show (the miner, rules.js)
//   execution    whether a rule may act without you (Release D)
//
// Every family excludes the guard's floors (guard.js): safety, security,
// action required, financial alerts and anything uncertain. No family rule
// can remove them; the attention families that hold those messages can't
// be quieter than a digest -- and safety and security can only be "now".
// Historical automatic decisions are shown as context only and never become
// evidence. Authorizing a family rule in C.1 grants no execution: every
// version carries executes: false until Release D promotion exists.
const guard = require("./guard");
const instruments = require("./instruments");

const LAYERS = ["processing", "routing", "attention", "preference", "execution"];
const MANDATORY = ["safety", "security", "action_required", "financial_alert", "uncertain"];
const NOTIFY = ["now", "digest", "quiet"];

// needs: identities a routing family must have verified before you can
// authorize it -- source (a card's last four, or the account money comes
// from) and destination (the account it's filed to).
const FAMILIES = [
  { id: "P1", layer: "processing", title: "Card purchase alert → the posting card's spending ledger", action: "ledger", financial: true, needs: [], scopeBy: "instrument",
    about: "A card issuer's purchase alert is added to the card ledger under the card it posts under on the issuer's statement, recording the registered instrument that made it (a virtual card posts under its physical card). Merchants are data, not separate rules.",
    conditions: ["the alert names a registered credit instrument (issuer, product, last four and cardholder together; never the last four alone)",
      "the ledger row goes under the instrument's posting card (instruments.postsAs); the originating instrument is recorded when it differs",
      "one authorization per registered instrument, each with its own ceiling"],
    exceptions: ["an unknown or ambiguous card (uncertain attribution)", "a charge outside a virtual card's purpose", "an amount over the ceiling", "a charge P3 or P2 claims first"],
    risks: ["A Capital One statement line doesn't say which virtual card made a charge; attribution to a virtual card needs an alert or receipt naming it.", "A charge already filed on a biller's account must link to it, not count twice (P2)."] },
  { id: "P2", layer: "processing", title: "Already filed elsewhere → link to that record", action: "link", financial: false, needs: [],
    about: "A second notice of something already filed (the bank's side of a card payment, a repeat alert, a receipt for a charge already in the card ledger) is linked to that record and kept, never filed twice or discarded. It uses the existing mechanisms: card-payment counterparts and repeats (payments.js) and subscription reconciliation (reconcile.js).",
    conditions: ["a verified account or payment-instrument identity on both sides", "the same merchant or payee, where applicable", "the same amount and currency",
      "the same direction (a refund never matches a charge)", "compatible dates and event types (an issuer notice and the bank debit 0–5 days later; a receipt and its charge −1 to +3 days)",
      "exactly one candidate each way", "no existing link, no rejected pair, not already a duplicate", "the link is idempotent and reversible"],
    exceptions: ["two or more candidates", "an unverified identity", "a direction or currency mismatch", "the linked record's own rule is over its ceiling or excluded"],
    risks: ["Amount and date alone never establish a duplicate."] },
  { id: "P3", layer: "processing", title: "Verified subscription charge → its subscription line", action: "bill", financial: true, needs: [], scopeBy: "subscription",
    about: "A subscription line and the card charge that paid it are linked so the expense counts once. One reconciliation engine (reconcile.js) for every provider; what is provider-specific (recognizing its receipts and its charges on a statement) is an adapter. Apple is the only adapter so far.",
    conditions: ["the provider has an adapter (Apple)", "merchant, card (through the registry; a virtual card under its physical card), currency and direction verified",
      "the subscription line stays with the cardholder it was paid with before", "the card's purpose allows it", "several lines against one charge share one receipt",
      "exactly one candidate each way", "one authorization per subscription line, each with its own ceiling"],
    exceptions: ["a price change", "no card named on the receipt", "lines that only add up, with no shared receipt", "a charge outside the card's purpose", "a provider without an adapter (suggestion only)"],
    risks: ["Earlier months paid on one card are context, not proof that this month was."] },
  { id: "R1", layer: "routing", title: "Card issuer: statement and payment received → the credit account; scheduled → noted, never paid", action: "bill", financial: true, needs: [], scopeBy: "creditAccount",
    about: "Statements, balances and payments from a card issuer are filed against the verified credit account (its line on the card-payment account), not a card: two cardholders' cards and a virtual card on one account are one liability. Each payment still records the instrument it paid from and the card it named. A scheduled payment is never a payment until it is received.",
    conditions: ["the credit account is verified in the instrument registry (issuer, account and line)", "the statement or payment names that account's product",
      "payments record their source and destination instruments", "one authorization per credit account, each with its own ceiling"],
    exceptions: ["a statement whose product can't be named", "a payment whose card or source can't be told apart", "a scheduled payment (yours until it is received)", "a debit card or bank number as a card line (refused)"],
    risks: ["Misfiled before: one card's statement was filed under another card's number from the same issuer."] },
  { id: "R2", layer: "routing", title: "Bank direct debit → route by payee", action: "bill", financial: true, needs: ["source", "destination"],
    about: "A direct-debit alert from your bank is filed against the payee's account (a card payment, a utility, a premium); one exception per payee.",
    risks: ["One sender pays several payees; an unknown payee waits for you."] },
  { id: "R3", layer: "routing", title: "Biller statement → its account", action: "bill", financial: true, needs: ["destination"],
    about: "A bill from a biller you track is filed to that biller's account and line.",
    risks: ["Misfiled before: one subscription's renewal under another line of the same provider's account.", "Amount-only routing (a card payment of a fixed amount taken as a particular subscription) stays a suggestion."] },
  { id: "R4", layer: "routing", title: "Loyalty statement → balance", action: "loyalty", financial: false, needs: [], scopeBy: "member",
    about: "A loyalty programme's statement adds a dated balance observation to that member's account. Promotions never do; an older statement is kept as history and never overwrites a newer balance.",
    risks: ["Two members can have accounts with the same programme; each needs its own destination."] },
  { id: "A1", layer: "attention", title: "LifeDeck's own infrastructure alerts → Systems status", action: "attention", financial: false, needs: [], floor: "safety", notify: ["now"],
    about: "Heat, doors, power, network and the always-on Mac report to Systems. Kept, deduplicated, and always brought to you right away; never dismissed or held for a digest.",
    risks: ["131 were dismissed automatically before, including heat units offline in winter."] },
  { id: "A2", layer: "attention", title: "Security notices → security log", action: "attention", financial: false, needs: [], floor: "security", notify: ["now"],
    about: "Sign-ins, new devices, wallet and virtual cards, Find My, passwords and codes: kept in a log and brought to you right away. Never dismissed or held for a digest.",
    risks: ["18 were dismissed automatically before."] },
  { id: "A3", layer: "attention", title: "Financial and action-required notices → kept + digest", action: "attention", financial: false, needs: [], floor: "action_required", notify: ["now", "digest"],
    about: "Statements ready, confirmations, terms changes, settlements, secure messages and anything asking you to act: kept; action required escalates. Never dismissed.",
    risks: ["14 were dismissed automatically before, including a secure message with a viewing deadline."] },
  { id: "A4", layer: "attention", title: "Routine notifications → quiet, kept", action: "attention", financial: false, needs: [], notify: ["now", "digest", "quiet"],
    about: "Deliveries, recordings, social notifications, marketing and review requests: no notification, the record kept.",
    risks: ["Earlier streaks counted automatic dismissals as if they were yours."] },
  { id: "B", layer: "execution", title: "Booking and timeline changes", action: "update", financial: false, needs: [], consequential: true,
    about: "An email matched to a booking you have updates it, or adds an item to the timeline. It changes your timeline, so it is always a suggestion you confirm.",
    risks: ["A flight move and updates from marketing and luggage-tag emails were applied automatically before."] },
];
const BY_ID = new Map(FAMILIES.map(f => [f.id, f]));

// Which family a historical automatic decision belongs to. row: the Inbox
// row (title, summary = what automation logged), when it still exists.
function familyOf(d, row) {
  const hk = d.evidence?.historyKey || "";
  const sender = hk.split("|")[0];
  const kind = d.autoKind || (d.outcome === "rejected" ? "dismiss" : null);
  const s = row?.summary || "";
  if (/^(home|heat)$/i.test(sender) || /@sns\.amazonaws\.com$/i.test(sender)) return "A1";
  if (/^🔁/.test(s) || /\balready\b/i.test(s)) return "P2";
  if (/^📒/.test(s)) return "P1";
  if (["update", "cancel", "book_draft", "trip", "trip_cost"].includes(kind)) return "B";
  if (kind === "loyalty") return "R4";
  if (kind === "bill") {
    if (/capitalone\.com\/capital one$/i.test(sender)) return "R1";
    if (/capitalone\.com\//i.test(sender)) return row && /^💵/.test(s) ? "P3" : "P1";
    if (/^fidelity\.alerts@/i.test(sender)) return "R2";
    return "R3";
  }
  if (!row) return "A4";
  const c = guard.classify({ title: row.title, source_email_subject: row.subject || null }, { title: row.title });
  if (c.floor === "safety") return "A1";
  if (c.floor === "security") return "A2";
  if (c.floor || c.uncertain || c.retain || /^📭/.test(s) || /^fwd\/\|/.test(hk)) return "A3";
  return "A4";
}

// The card a historical item was filed to (the ledger target) or names.
const last4Of = (row, text = "") => {
  const t = (row?.targets || []).find(x => String(x.id).startsWith("ledger:"));
  if (t) return String(t.id).slice(7);
  const m = String(text || row?.title || "").match(/\b(?:ending(?: in)?|\.\.\.|…)\s*(\d{4})\b/i);
  return m ? m[1] : null;
};
const institutionOf = historyKey => { const host = (String(historyKey).split("|")[0].split("/")[0].split("@")[1] || "").toLowerCase(); return host.split(".").slice(-2).join(".") || null; };

// The one subject a card item belongs to, from the instrument registry: P1
// its card, R1 that card's credit account (accountId|line). Each card is on
// exactly one credit account, so a rule for one card product can never cover
// another product's item. Null when the card isn't certain (no number, unknown,
// or more than one match): a per-subject rule then covers nothing and the
// item stays yours.
function subjectOf(familyId, { last4, institution }, list) {
  const f = BY_ID.get(familyId);
  if (!f || !["instrument", "creditAccount"].includes(f.scopeBy) || !last4) return null;
  const flat = s => String(s || "").toLowerCase().replace(/[^a-z]/g, "");
  const cards = instruments.byLast4(list, last4).filter(i => i.type === "credit_card" && (!institution || flat(institution).startsWith(flat(i.institution))));
  if (cards.length !== 1) return null;
  return f.scopeBy === "instrument" ? cards[0].id : `${cards[0].creditAccount.accountId}|${cards[0].creditAccount.line}`;
}

// Your decision on a family, checked before it is written: the mode, the
// conditions, attention, limits and the identities a routing family needs
// (already verified by the caller: verified = { at, how }).
function checkAuthoring(f, body) {
  const errors = [];
  const mode = body.mode;
  if (!["authorize", "suggestion", "reject"].includes(mode)) errors.push("mode must be authorize, suggestion or reject");
  if (f.consequential && mode === "authorize") errors.push("a consequential family can only be a suggestion or rejected");
  const exclusions = [...new Set([...(body.exclusions || []), ...MANDATORY])];
  if (f.floor && (body.exclusions || []).length) errors.push("this family holds the protected messages; it has no exclusions to change");
  const attention = f.layer === "attention" ? { notify: body.attention?.notify || f.notify[0], retain: true } : null;
  if (attention && !f.notify.includes(attention.notify)) errors.push(`${f.id} can't be "${attention.notify}": it may be ${f.notify.join(" or ")}`);
  if (body.attention?.retain === false) errors.push("the record is always kept; only the notification can be quieted");
  const limits = body.limits?.amountMax != null ? { amountMax: Number(body.limits.amountMax) } : null;
  if (limits && !(limits.amountMax > 0)) errors.push("amountMax must be a positive amount");
  // A per-subject family (P1, P3, R1, R4) is authorized one subject at a
  // time: its identity verified against LifeDeck's records.
  if (f.scopeBy && mode !== "reject" && !body.identities?.subject?.verified) errors.push(`name the ${SUBJECT[f.scopeBy]} this decision is for (verified first)`);
  if (f.id === "P3" && mode === "authorize" && body.identities?.subject && !body.identities.subject.adapter) errors.push("only a provider with a reconciliation adapter can be authorized; others stay suggestions");
  if (mode === "authorize") for (const need of f.needs) {
    const id = body.identities?.[need];
    if (!id?.verified) errors.push(`${need === "source" ? "the card or account money comes from" : "the destination account"} must be verified first`);
    // A card is never identified by its last four alone: two issuers (or two
    // cards on one account) can share them.
    else if (id.type === "card" && !(id.institution && id.accountId && id.product)) errors.push("a card is identified by its issuer, card account and product as well as its last four");
  }
  if (mode === "authorize" && f.financial && !limits) errors.push("a financial family needs an amount ceiling");
  return { errors, exclusions: f.floor ? MANDATORY.filter(x => x !== f.floor) : exclusions, attention, limits };
}

const SUBJECT = { instrument: "registered card", creditAccount: "credit account", subscription: "subscription line", member: "loyalty member account" };

// What would happen to an item under the rules you've authorized (suggestion
// only in C.1). features: { family, floor, uncertain, institution, last4,
// subject, amount, components }; rules: latest versions of family rules. Ambiguity, conflicts,
// floors and limits all mean: you decide. sameSubject: how a rule's subject
// is compared with the item's (default: the registry's names, as always;
// subjects.js supplies the graph's for the Stage 3.2 dual read).
const sameName = (family, ruleSubject, itemSubject) => ruleSubject === itemSubject;
function matchRules(features, rules, { sameSubject = sameName } = {}) {
  if (features.floor || features.uncertain) return { result: "manual", why: `excluded: ${features.floor || "uncertain"} messages are always yours` };
  // Who made a charge, and whether its card may make it, before any rule.
  if (features.attribution === "uncertain") return { result: "manual", why: "which card made this charge isn't certain" };
  if (features.outsidePurpose) return { result: "manual", why: features.outsidePurpose };
  // A link (P2, P3) only from the reconciliation checks: verified and unique.
  if (["P2", "P3"].includes(features.family) && features.verified !== true) return { result: "manual", why: "not verified and unique by the reconciliation checks" };
  const live = rules.filter(r => r.scope?.family === features.family && ["suggested", "active"].includes(r.status));
  const fits = live.filter(r => {
    if (r.scope.subject && !sameSubject(features.family, r.scope.subject, features.subject)) return false;
    const c = r.conditions || {};
    if (c.institution && features.institution && c.institution !== features.institution) return false;
    // A card condition needs the issuer to match too, never the last four alone.
    if (c.last4 && (c.last4 !== features.last4 || !c.institution || c.institution !== features.institution)) return false;
    if (c.product && features.product && c.product !== features.product) return false;
    return true;
  });
  if (!fits.length) return { result: "manual", why: live.length ? "no authorized rule covers this card, account or sender" : "no rule you've authorized" };
  const actions = new Set(fits.map(r => JSON.stringify([r.action?.kind, r.identities?.destination?.accountId || null, r.attention?.notify || null])));
  if (actions.size > 1) return { result: "manual", conflict: true, why: `${fits.length} rules match and disagree`, rules: fits.map(r => r.ruleId) };
  const rule = fits[0];
  if (rule.limits?.amountMax != null && features.amount != null && Math.abs(features.amount) > rule.limits.amountMax) return { result: "manual", why: `over the ${rule.limits.amountMax} ceiling`, rule: rule.ruleId };
  // A grouped link (several bills, one charge): each part within the ceiling as well as the whole.
  if (rule.limits?.amountMax != null && (features.components || []).some(a => Math.abs(a) > rule.limits.amountMax)) return { result: "manual", why: `a part is over the ${rule.limits.amountMax} ceiling`, rule: rule.ruleId };
  // A link never carries past the rule of the record it links to: that
  // rule's ceiling and exclusions hold too.
  for (const other of features.related || []) {
    const m = matchRules(other, rules, { sameSubject });
    if (m.result === "manual" && !/^no (authorized )?rule/.test(m.why || "")) return { result: "manual", why: `the linked ${other.family} record: ${m.why}`, rule: rule.ruleId };
  }
  return { result: rule.promotable === false ? "suggest-only" : "suggest", rule: rule.ruleId, version: rule.version };
}

// Several families on one event (processing, routing and attention may all
// apply): compatible when they agree on where it goes; two destinations, or
// an execution family that isn't a plain suggestion, is yours to decide.
// results: [{ family, result, destination }].
function combine(results) {
  const filing = results.filter(r => BY_ID.get(r.family)?.layer !== "attention" && r.destination);
  const dests = new Set(filing.map(r => r.destination));
  if (dests.size > 1) return { result: "manual", conflict: true, why: `rules disagree on where this goes (${[...dests].join(", ")})` };
  if (results.some(r => r.result === "manual")) return { result: "manual", why: results.find(r => r.result === "manual").why };
  if (results.some(r => BY_ID.get(r.family)?.consequential)) return { result: "suggest-only", why: "a timeline or booking change is always yours to confirm" };
  return { result: results.every(r => r.result === "suggest") ? "suggest" : "suggest-only" };
}

module.exports = { LAYERS, MANDATORY, NOTIFY, FAMILIES, BY_ID, SUBJECT, familyOf, last4Of, institutionOf, subjectOf, checkAuthoring, matchRules, combine };
