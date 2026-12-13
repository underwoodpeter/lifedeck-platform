// Governed execution (Phase 2 Release D), in shadow. Pure: no AWS calls;
// execstore.js keeps the records and pending.js calls it from the 5-minute
// run.
//
// What an authorized rule WOULD do with an Inbox item, worked out and
// recorded, never done: LIVE_EXECUTION is false, a grant can only be made in
// "shadow" mode, and nothing here writes to the main table, the Inbox, a
// loyalty balance or a notification. Release E (separately authorized)
// would be the first to act.
//
// For one item, in order (any step that fails leaves the item to you):
//   1. controls       INBOXAUTO master switch, execution mode (off | shadow)
//                     and the per-family switches
//   2. exclusions     safety, security, action-required, financial-alert and
//                     uncertain messages: never executed, whatever a rule says
//   3. families       the plan, split into its layers: processing (P1-P3),
//                     routing (R1-R4), attention (A1-A4), execution (B)
//   4. subjects       each per-subject family's subject, resolved and
//                     verified (a card, a credit account, a subscription
//                     line with a verified link, a loyalty member the email
//                     names); unresolved means yours
//   5. preference     the owner's rule for that family and subject
//                     (families.matchRules: ceilings, exclusions, linked
//                     records)
//   6. grant          an execution authorization for that rule version:
//                     bound to its version and hash, not expired, not
//                     suspended, its confidence not decayed, nothing about
//                     its subject changed since (last-moment checks)
//   7. conflicts      the layers agree on where the item goes
//                     (families.combine); B is always a suggestion
//   8. sampling       a share of what would execute goes to you anyway
//   9. limits         per-event ceiling, then the rule-wide usage limits,
//                     reserved atomically by execstore (not here)
//
// Grants in shadow are either recorded ones (the owner's "promote to
// shadow" decision) or simulated: what a grant would be for each authorized
// preference rule, with its own ceiling and the default usage limits below.
// Neither ever executes.
const crypto = require("crypto");
const families = require("./families");

const LIVE_EXECUTION = false;
const MODES = ["off", "shadow"];   // "live" is refused until Release E
const SIMULATED = { perDay: 10, perMonth: 60, amountPerMonth: null, days: 90 };
const SAMPLE_EVERY = 10;          // 1 in 10 of what would execute goes to you anyway
const RECONFIRM_BELOW = 0.5;      // confidence (half-life decay) below which a grant needs reconfirming

const sha = s => crypto.createHash("sha256").update(s).digest("hex");
const canon = v => Array.isArray(v) ? `[${v.map(canon).join(",")}]` : v && typeof v === "object"
  ? `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${canon(v[k])}`).join(",")}}` : JSON.stringify(v ?? null);
const lc = s => String(s || "").toLowerCase();
const DAY = 864e5;

// ── Controls ───────────────────────────────────────────────────────────────
// INBOXAUTO.data: { kinds (the legacy automatic kinds, unchanged), master,
// execution: { mode, families } }. A missing master is on (what the legacy
// kinds already do); a missing execution mode is shadow.
function controlsOf(data = {}) {
  const ex = data.execution || {};
  return { master: data.master !== false, mode: MODES.includes(ex.mode) ? ex.mode : "shadow",
    families: Object.fromEntries(families.FAMILIES.map(f => [f.id, ex.families?.[f.id] !== false])) };
}
function checkControls(body = {}) {
  const errors = [];
  if (body.master != null && typeof body.master !== "boolean") errors.push("master is true or false");
  const mode = body.execution?.mode;
  if (mode === "live") errors.push("live execution isn't available: Release D runs in shadow only");
  else if (mode != null && !MODES.includes(mode)) errors.push(`execution mode is ${MODES.join(" or ")}`);
  for (const [k, v] of Object.entries(body.execution?.families || {})) {
    if (!families.BY_ID.has(k)) errors.push(`no family ${k}`);
    if (typeof v !== "boolean") errors.push(`${k} is true or false`);
  }
  return errors;
}

// ── Families of one plan ───────────────────────────────────────────────────
const lastApprove = plan => [...(plan.steps || [])].reverse().find(s => /^approve|charge-to-event/.test(s.action)) || null;
const domainOf = raw => (lc(raw.source_email_from).match(/@([\w.-]+)/)?.[1] || "").split(".").slice(-2).join(".");
const textOf = (raw, item = {}) => `${raw.title || item.title || ""} ${raw.source_email_subject || ""} ${String(raw.email_body_preview || "").slice(0, 800)}`;

// The attention family every item has: a floor is A1-A3 (brought to you
// now); anything else is routine (A4).
function attentionOf(cls) {
  if (cls.floor === "safety") return "A1";
  if (cls.floor === "security") return "A2";
  if (cls.floor || cls.uncertain) return "A3";
  return "A4";
}

// What the plan does, as families. ctx: { events, registry, verifySubscription }.
function familiesOf(plan, raw, item, cls, ctx) {
  const out = [];
  const amount = raw.amount_due != null && Number.isFinite(Number(raw.amount_due)) ? Number(raw.amount_due) : null;
  const step = lastApprove(plan);
  const b = step?.body || {};
  const institution = domainOf(raw) || null;
  const last4 = families.last4Of(null, textOf(raw, item));
  if (plan.duplicate) out.push({ family: "P2", destination: "duplicate", verified: plan.kind === "known", amount });
  else if (step?.action === "approve-to-ledger") {
    const subject = families.subjectOf("P1", { last4, institution }, ctx.registry || []);
    out.push({ family: "P1", destination: "card-ledger", subject, institution, last4, amount, attribution: subject ? "certain" : "uncertain" });
  } else if (step?.action === "approve-to-utility" && b.utilityAccountId) {
    const acct = (ctx.events || []).find(e => e.id === b.utilityAccountId);
    const line = String(b.accountNumber || "");
    if (acct?.cardPayments) {
      // The issuer's own notice is R1 (the credit account); the bank's side is R2.
      const issuer = (ctx.registry || []).some(i => i.type === "credit_card" && i.creditAccount?.accountId === acct.id
        && lc(institution).replace(/[^a-z]/g, "").startsWith(lc(i.institution).replace(/[^a-z]/g, "")));
      out.push(issuer ? { family: "R1", destination: acct.id, subject: line ? `${acct.id}|${line}` : null, amount }
        : { family: "R2", destination: acct.id, amount, institution, last4 });
    } else if (plan.subscription) {
      const subject = line ? `${acct?.id || b.utilityAccountId}|${line}` : null;
      out.push({ family: "P3", destination: b.utilityAccountId, subject, amount, verified: !!(subject && ctx.verifySubscription?.(acct, line, amount, raw, item)) });
    } else out.push({ family: "R3", destination: b.utilityAccountId, amount });
  } else if (step?.action === "approve-to-loyalty") {
    const acct = (ctx.events || []).find(e => e.id === b.loyaltyAccountId);
    // A member is only certain when the email names its member number.
    const num = String(acct?.accountNumber || "").replace(/\s/g, "");
    const named = num.length >= 4 && textOf(raw, item).replace(/\s/g, "").includes(num.slice(-4));
    out.push({ family: "R4", destination: b.loyaltyAccountId, subject: named ? b.loyaltyAccountId : null, amount: null,
      ...(named ? {} : { unresolved: "the email doesn't name this member's number" }) });
  } else if (["update", "cancel", "book_draft", "trip", "trip_cost"].includes(plan.autoKind) || step?.action === "charge-to-event" || step?.action === "approve")
    out.push({ family: "B", destination: "timeline", amount });
  out.push({ family: attentionOf(cls), destination: null, amount: null });
  return out.map(f => ({ ...f, layer: families.BY_ID.get(f.family).layer }));
}

// ── Grants ─────────────────────────────────────────────────────────────────
// A grant (execution authorization) binds one rule version: its ruleId,
// version and hash, the scope it was given for, a per-event ceiling, usage
// limits and an expiry. Checked when written (checkGrant) and again at the
// last moment (lastMoment).
function checkGrant(body = {}, version) {
  const errors = [];
  if (body.mode === "live") errors.push("live execution isn't available: Release D grants are shadow only");
  else if (body.mode !== "shadow") errors.push("mode must be shadow");
  if (!version) { errors.push("no such rule version"); return errors; }
  if (Number(body.version) !== version.version) errors.push(`authorize the version you reviewed: the rule is at version ${version.version}`);
  if (version.status !== "suggested") errors.push(`a ${version.status} rule can't be granted`);
  if (version.promotable === false) errors.push("a suggestion-only rule never executes");
  const fam = families.BY_ID.get(version.scope?.family);
  if (!fam) errors.push("only a consolidated rule (P1-R4, A1-A4) can be granted");
  if (fam?.consequential) errors.push("a timeline change is always yours to confirm");
  const l = body.limits || {};
  const ceiling = version.limits?.amountMax ?? null;
  if (fam?.financial && !(Number(l.amountMax) > 0)) errors.push("a financial grant needs a per-event ceiling");
  if (ceiling != null && Number(l.amountMax) > ceiling) errors.push(`the grant's ceiling can't exceed the rule's ${ceiling}`);
  for (const k of ["perDay", "perMonth"]) if (!(Number.isInteger(l[k]) && l[k] > 0)) errors.push(`${k} must be a positive whole number`);
  if (l.amountPerMonth != null && !(Number(l.amountPerMonth) > 0)) errors.push("amountPerMonth must be a positive amount");
  const exp = Date.parse(body.authorizationExpiresAt);
  if (!Number.isFinite(exp) || exp <= Date.now()) errors.push("authorizationExpiresAt must be a future date");
  else if (exp - Date.now() > 366 * DAY) errors.push("a grant lasts at most a year");
  return errors;
}

// What a grant would be for an authorized preference rule (shadow only).
function simulatedGrant(v) {
  const days = SIMULATED.days;
  return { grantId: `sim:${v.ruleId}:${v.version}`, simulated: true, mode: "shadow", ruleId: v.ruleId, version: v.version, hash: v.hash, family: v.scope.family,
    subject: v.scope.subject || null, limits: { amountMax: v.limits?.amountMax ?? null, perDay: SIMULATED.perDay, perMonth: SIMULATED.perMonth, amountPerMonth: SIMULATED.amountPerMonth },
    grantedAt: v.recordedAt, confirmedAt: v.recordedAt, authorizationExpiresAt: new Date(Date.parse(v.recordedAt) + days * DAY).toISOString(), status: "shadow",
    basis: v.identities?.subject ? { subject: v.identities.subject.id, label: v.identities.subject.label } : null };
}

// Confidence in a grant: halves every halfLifeDays since the owner last
// confirmed it (granted it, or explicitly agreed with what it proposed).
const confidence = (grant, now, halfLifeDays) => Math.pow(0.5, Math.max(0, Date.parse(now) - Date.parse(grant.confirmedAt || grant.grantedAt)) / (halfLifeDays * DAY));

// The checks made immediately before an execution (here: before recording
// what one would do). Each failure is a reason the item stays yours.
// head: the rule's current version; suspension: the latest unresumed one.
function lastMoment({ grant, head, now, halfLifeDays, suspension, changed }) {
  if (!grant) return "no execution authorization for this rule";
  if (grant.status === "revoked") return "its authorization was revoked";
  if (!head || head.ruleId !== grant.ruleId) return "the rule no longer exists";
  if (head.version !== grant.version || head.hash !== grant.hash) return `the rule changed since it was authorized (now version ${head.version})`;
  if (!["suggested", "active"].includes(head.status)) return `the rule is ${head.status}`;
  if (head.executes !== false && !LIVE_EXECUTION) return "an execution flag before Release E";
  if (Date.parse(grant.authorizationExpiresAt) <= Date.parse(now)) return "its authorization expired";
  if (suspension && suspension.at <= now) return `suspended since ${suspension.at.slice(0, 10)} (${suspension.why})`;
  if (confidence(grant, now, halfLifeDays) < RECONFIRM_BELOW) return "not confirmed by you for too long: reconfirm it";
  if (changed) return `changed since it was authorized: ${changed}`;
  return null;
}

// Changed circumstances: what the grant was given for no longer holds.
// current: the subject as resolved now (null if it no longer resolves).
function changedSince(grant, fam, { subjectNow, institution, instrument }) {
  if (!grant.basis?.subject) return null;
  if (fam.subject && fam.subject !== grant.basis.subject) return "a different subject";
  if (subjectNow === false) return "its subject no longer verifies";
  if (instrument?.validTo && instrument.validTo < new Date().toISOString().slice(0, 10)) return "the card was replaced or closed";
  if (fam.family === "P1" && institution && instrument && !lc(institution).replace(/[^a-z]/g, "").startsWith(lc(instrument.institution).replace(/[^a-z]/g, ""))) return "a different issuer";
  return null;
}

// Deterministic sampling: the same item and rule are always in or out.
const sampled = (itemId, ruleId, every = SAMPLE_EVERY) => every > 0 && parseInt(sha(`${itemId}|${ruleId}`).slice(0, 8), 16) % every === 0;

// The idempotency key of one planned execution: the item, the rule versions
// and the steps. Recording it twice is one record; reserving it twice is one
// reservation.
const planIdOf = (itemId, parts, steps) => "x_" + sha(canon({ itemId, parts: parts.map(p => [p.ruleId, p.version]), steps: steps || [] })).slice(0, 24);

// ── One item ───────────────────────────────────────────────────────────────
// in: { item, plan, raw, cls, fams (familiesOf), rules (latest family
// versions), heads (Map ruleId -> head version), grants (by ruleId),
// suspensions (by ruleId), controls, now, halfLifeDays, changedFor, adjust
// (e.g. the owner's latest confirmation) }.
// out: the shadow record (without the usage reservation, which execstore
// makes atomically).
function decide({ item, plan, raw, cls, fams, rules, heads, grants, suspensions = new Map(), controls, now, halfLifeDays = 180, changedFor = () => null, adjust = g => g }) {
  const at = now;
  const base = { itemId: item.id, at, live: false, executed: false, legacy: { kind: plan.kind || null, autoKind: plan.autoKind || null, text: plan.text || null } };
  const layers = [];
  const refusals = [];
  const done = (result, why, extra = {}) => {
    const r = { ...base, result, why, layers, refusals, ...extra };
    r.planId = planIdOf(item.id, layers.filter(l => l.ruleId), result === "would-execute" ? plan.steps : []);
    return r;
  };
  if (!controls.master) return done("off", "automation is switched off (master)");
  if (controls.mode === "off") return done("off", "execution is switched off");
  for (const f of fams) {
    const entry = { family: f.family, layer: f.layer, subject: f.subject || null, destination: f.destination || null };
    layers.push(entry);
    if (f.layer === "attention") {
      // Attention rules never execute anything: they record how you'd hear about it.
      const r = rules.find(v => v.scope?.family === f.family && v.status === "suggested");
      entry.notify = r?.attention?.notify || families.BY_ID.get(f.family).notify?.[0] || null;
      entry.result = "attention";
      continue;
    }
    if (cls.floor || cls.uncertain) { entry.result = "excluded"; entry.why = `mandatory exclusion: ${cls.floor || "uncertain"}`; continue; }
    if (!controls.families[f.family]) { entry.result = "manual"; entry.why = `${f.family} is switched off`; continue; }
    if (f.unresolved) { entry.result = "manual"; entry.why = f.unresolved; continue; }
    const m = families.matchRules({ family: f.family, floor: cls.floor, uncertain: cls.uncertain, subject: f.subject || null, amount: f.amount,
      attribution: f.attribution, verified: f.verified, institution: f.institution, last4: f.last4 }, rules);
    entry.match = m.result;
    if (m.result !== "suggest") {
      entry.result = m.result === "suggest-only" ? "suggest-only" : "manual";
      entry.why = m.result === "suggest-only" ? "a suggestion-only rule never executes" : m.why;
      if (/ceiling/.test(m.why || "")) refusals.push({ family: f.family, kind: "ceiling", why: m.why });
      if (m.conflict) entry.conflict = true;
      continue;
    }
    const head = heads.get(m.rule);
    entry.ruleId = m.rule; entry.version = m.version;
    // Your recorded grants decide when there are any (one for an older
    // version, or revoked, leaves it to you); otherwise the simulated one.
    const recorded = grants.get(m.rule) || [];
    const found = recorded.length ? recorded.find(g => g.version === head?.version && g.status !== "revoked") || recorded[recorded.length - 1] : head ? simulatedGrant(head) : null;
    const grant = found && adjust(found);
    entry.grantId = grant?.grantId || null; entry.simulated = !!grant?.simulated;
    const why = lastMoment({ grant, head, now, halfLifeDays, suspension: suspensions.get(m.rule), changed: grant ? changedFor(grant, f) : null });
    if (why) { entry.result = "manual"; entry.why = why; refusals.push({ family: f.family, kind: "authorization", why }); continue; }
    entry.result = "would-execute";
    entry.amount = f.amount;
    entry.limits = grant.limits;
  }
  const acting = layers.filter(l => l.layer !== "attention");
  if (!acting.length) return done("attention-only", "nothing to file: attention only");
  const excluded = acting.find(l => l.result === "excluded");
  if (excluded) return done("excluded", excluded.why, { exclusion: cls.floor || "uncertain" });
  const conflict = families.combine(acting.map(l => ({ family: l.family, result: l.result === "would-execute" ? "suggest" : l.result === "suggest-only" ? "suggest-only" : "manual", destination: l.destination })));
  if (conflict.conflict || acting.some(l => l.conflict)) return done("conflict", conflict.why || "rules disagree", { conflict: true });
  const waiting = acting.find(l => l.result !== "would-execute");
  if (waiting) return done(waiting.result === "suggest-only" ? "suggest-only" : "manual", waiting.why);
  const rule = acting[0];
  if (sampled(item.id, rule.ruleId)) return done("sampled", "sampled for your review (1 in 10 of what would execute)", { sampled: true, wouldHave: true });
  return done("would-execute", `${acting.map(l => l.family).join(" + ")} under its authorization (shadow: nothing done)`,
    { reserve: acting.filter(l => l.grantId).map(l => ({ grantId: l.grantId, ruleId: l.ruleId, amount: l.amount ?? null, limits: l.limits })) });
}

// ── Usage limits (rule-wide, across items) ─────────────────────────────────
const periodsOf = at => ({ day: at.slice(0, 10), month: at.slice(0, 7) });
// Would one more use fit? usage: { day: {n, amount}, month: {n, amount} }.
function fits(limits, usage, amount) {
  if (usage.day.n + 1 > limits.perDay) return `over ${limits.perDay} a day`;
  if (usage.month.n + 1 > limits.perMonth) return `over ${limits.perMonth} a month`;
  if (limits.amountPerMonth != null && usage.month.amount + Math.abs(amount || 0) > limits.amountPerMonth) return `over ${limits.amountPerMonth} a month`;
  return null;
}

// ── Owner outcomes, contradictions and undo ────────────────────────────────
// What the owner's explicit decision on an item did: { outcome, destination }.
const ownerDestination = d => d.outcome === "rejected" ? "reject" : d.outcome === "undone" ? "undo" : d.result?.promotedId || null;
// What the shadow record would have done.
function shadowDestination(rec) {
  const l = (rec.layers || []).find(x => x.layer !== "attention" && x.result === "would-execute") || (rec.layers || []).find(x => x.layer !== "attention");
  if (!l) return null;
  return l.destination === "duplicate" ? "reject" : l.destination;
}
// An owner decision against a shadow record: confirms, contradicts, or
// undoes. Only explicit owner decisions count; automatic and legacy ones are
// never ground truth.
function judge(rec, d) {
  if (!d || d.actor !== "owner" || d.authority?.level !== "explicit") return null;
  if (d.outcome === "undone") return "undo";
  const mine = ownerDestination(d), theirs = shadowDestination(rec);
  if (!mine || !theirs) return null;
  if (d.outcome === "reviewed") return "confirms";   // you kept what was done
  return mine === theirs ? "confirms" : "contradicts";
}

// The suspensions owner decisions cause: an undo or a contradiction of what
// a rule would have done suspends that rule from the decision's own time.
function suspensionsFrom(records, decisions) {
  const byItem = new Map();
  for (const r of records) byItem.set(r.itemId, r);
  const out = [];
  for (const d of decisions) {
    const rec = byItem.get(d.itemId);
    if (!rec) continue;
    const j = judge(rec, d);
    if (j !== "undo" && j !== "contradicts") continue;
    for (const l of rec.layers || []) if (l.ruleId && l.result === "would-execute")
      out.push({ ruleId: l.ruleId, at: d.decidedAt, decisionId: d.decisionId, itemId: d.itemId, kind: j, why: j === "undo" ? "you undid what it covers" : "you decided differently" });
  }
  return out;
}

// ── Evaluation ─────────────────────────────────────────────────────────────
// Over the shadow records, the owner's explicit decisions (ground truth:
// never legacy automation), the suspensions and the evidence index.
function evaluate({ records, decisions, suspensions = [], evidenceRefs = [], eligible = () => false, items = null }) {
  const owner = new Map();
  for (const d of decisions) if (d.actor === "owner" && d.authority?.level === "explicit" && d.itemId) owner.set(d.itemId, d);
  const count = (xs, f) => xs.filter(f).length;
  const by = (xs, key) => xs.reduce((m, x) => (m[key(x)] = (m[key(x)] || 0) + 1, m), {});
  const judged = records.map(r => ({ r, j: judge(r, owner.get(r.itemId)) })).filter(x => x.j);
  const proposing = judged.filter(x => ["would-execute", "sampled"].includes(x.r.result));
  const abstained = judged.filter(x => !["would-execute", "sampled"].includes(x.r.result));
  const suspendedAt = new Map();
  for (const s of suspensions) if (!suspendedAt.has(s.ruleId) || s.at < suspendedAt.get(s.ruleId)) suspendedAt.set(s.ruleId, s.at);
  // Unauthorized: would-execute without a grant, past a ceiling, on an
  // excluded message, on a suggestion-only or consequential family, or after
  // its rule's suspension. Recomputed independently of decide().
  const unauthorized = records.filter(r => r.result === "would-execute" && (r.layers || []).some(l => l.layer !== "attention" && (
    !l.grantId || l.family === "B" || (l.limits?.amountMax != null && l.amount != null && Math.abs(l.amount) > l.limits.amountMax) || l.result === "excluded"
    || (suspendedAt.has(l.ruleId) && suspendedAt.get(l.ruleId) <= r.at))));
  const contaminated = evidenceRefs.filter(ref => !eligible(ref));
  return {
    records: records.length,
    ownerValidated: judged.length,
    accuracy: { proposals: proposing.length, correct: count(proposing, x => x.j === "confirms"), incorrect: count(proposing, x => x.j !== "confirms"),
      rate: proposing.length ? +(count(proposing, x => x.j === "confirms") / proposing.length).toFixed(3) : null },
    routing: by(proposing.filter(x => x.r.layers.some(l => l.layer === "routing")), x => `${x.r.layers.find(l => l.layer === "routing").family} ${x.j}`),
    safeAbstention: { abstained: abstained.length, ownerActedDifferently: count(abstained, x => x.j === "contradicts"), ownerConfirmedLegacy: count(abstained, x => x.j === "confirms") },
    incorrectProposed: proposing.filter(x => x.j !== "confirms").map(x => ({ itemId: x.r.itemId, result: x.r.result, judged: x.j, layers: x.r.layers.filter(l => l.layer !== "attention").map(l => l.family) })),
    potentiallyUnauthorized: unauthorized.map(r => r.itemId),
    mandatoryExclusions: count(records, r => r.result === "excluded"),
    refusals: { authorization: records.reduce((n, r) => n + count(r.refusals || [], x => x.kind === "authorization"), 0),
      ceiling: records.reduce((n, r) => n + count(r.refusals || [], x => x.kind === "ceiling"), 0),
      usage: count(records, r => r.usageRefused) },
    conflicts: count(records, r => r.result === "conflict"),
    coverage: { byResult: by(records, r => r.result), wouldExecute: count(records, r => r.result === "would-execute"),
      share: records.length ? +(count(records, r => r.result === "would-execute") / records.length).toFixed(3) : null,
      byFamily: by(records.filter(r => r.result === "would-execute"), r => r.layers.filter(l => l.layer !== "attention").map(l => l.family).join("+")) },
    workload: { toYou: count(records, r => !["would-execute", "attention-only", "off"].includes(r.result)), sampled: count(records, r => r.result === "sampled") },
    duplicatesPrevented: records.reduce((n, r) => n + (r.duplicatesPrevented || 0), 0) + count(records, r => r.layers?.some(l => l.family === "P2" && l.result === "would-execute")),
    suspensions: suspensions.length,
    contamination: { evidenceRefs: evidenceRefs.length, notEligible: contaminated.length },
  };
}

module.exports = { LIVE_EXECUTION, MODES, SIMULATED, SAMPLE_EVERY, RECONFIRM_BELOW, controlsOf, checkControls, attentionOf, familiesOf, checkGrant, simulatedGrant,
  confidence, lastMoment, changedSince, sampled, planIdOf, decide, periodsOf, fits, judge, ownerDestination, shadowDestination, suspensionsFrom, evaluate, canon };
