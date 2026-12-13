// Versioned rules, learned preferences and the candidate miner (Phase 2
// Release C, steps 2c and 2d). Pure: no AWS calls. rulestore.js reads and
// writes the records; pending.js serves them.
//
// A rule has a stable id (rul_…, ids.js) and an immutable history: every
// change writes version n+1 (RULEV#<ruleId>#<000000n>), hash-chained to the
// one before, and only an owner decision gives a version authority. Status:
//   candidate   proposed by the miner from evidence (or by an agent); no authority
//   suggested   you accepted it (or wrote it): your standing preference
//   active      may act by itself -- Release D/E only; refused here
//   suspended   stopped by a safeguard or by you (Release D)
//   deferred    "Not now": quiet until new evidence arrives
//   rejected    you said no; proposed again only on enough newer evidence
//   withdrawn   the evidence stopped supporting a proposal you hadn't decided
//   retired     you ended it; it stays in force until validTo, then never
//
// Three things kept apart (the plan's amendment): history (versions and the
// evidence they rest on, never expires), confidence (computed from the
// evidence index when read, decays) and authorization (authorizationExpiresAt
// on an active version, set only at promotion). None uses the intel table's
// TTL attribute.
//
// Bitemporal: each version has validFrom/validTo (when it applies in the
// world) and recordedAt (when LifeDeck learned it). ruleAt() answers "which
// version applied on this date, as known then".
const evidence = require("./evidence");
const { canonical, sha256 } = require("./evaluation");
const families = require("./families");

// 2: family rules (Release C.1) -- layer, conditions, exclusions,
// exceptions, attention, limits and verified identities.
const SCHEMA = 2;
// Promotion to active is Release D/E. Until then the server refuses it.
const ACTIVATION_ENABLED = false;
const STATUSES = ["candidate", "suggested", "active", "suspended", "deferred", "rejected", "withdrawn", "retired"];
const IN_FORCE = new Set(["suggested", "active"]);
const DEFAULTS = { minAgreeing: 3, independenceGapMinutes: evidence.DEFAULTS.independenceGapMinutes };

// What a rule does, and its risk class (FUTURE_ARCHITECTURE §15.1): low-risk
// bounded kinds may one day be promoted; consequential ones change the
// timeline and can only ever be suggested.
const ACTIONS = {
  dismiss: { risk: "low", label: "Dismiss" },
  bill: { risk: "low", label: "File as a bill", target: "utility" },
  loyalty: { risk: "low", label: "File to a loyalty account", target: "loyalty" },
  trip_cost: { risk: "low", label: "Add as a trip cost" },
  approve: { risk: "consequential", label: "Add to the timeline" },
  trip: { risk: "consequential", label: "Add to a trip" },
  update: { risk: "consequential", label: "Update a booking" },
  cancel: { risk: "consequential", label: "Cancel a booking" },
  book_draft: { risk: "consequential", label: "Promote a draft booking" },
  ledger: { risk: "low", label: "File to the card's spending ledger" },
  link: { risk: "low", label: "Link to the record already filed" },
  attention: { risk: "low", label: "Notification policy (the record is always kept)", executable: false },
};

// change -> { from: statuses it may follow (null = a new rule), to, by }
// by: "owner" needs a journaled owner decision; "system" is the miner;
// "proposer" is the miner or an agent.
const CHANGES = {
  propose: { from: [null], to: "candidate", by: "proposer" },
  refresh: { from: ["candidate", "deferred", "rejected", "withdrawn", "retired"], to: "candidate", by: "system" },
  withdraw: { from: ["candidate", "deferred"], to: "withdrawn", by: "system" },
  author: { from: [null], to: "suggested", by: "owner" },
  accept: { from: ["candidate", "deferred", "rejected", "withdrawn"], to: "suggested", by: "owner" },
  modify: { from: ["candidate", "deferred", "rejected", "withdrawn", "suggested"], to: "suggested", by: "owner" },
  defer: { from: ["candidate"], to: "deferred", by: "owner" },
  reject: { from: [null, "candidate", "deferred", "withdrawn"], to: "rejected", by: "owner" },
  retire: { from: ["suggested", "active", "suspended"], to: "retired", by: "owner" },
  promote: { from: ["suggested"], to: "active", by: "owner" },
  suspend: { from: ["active"], to: "suspended", by: "owner" },
};

const PAST = { propose: "proposed", refresh: "refreshed", withdraw: "withdrawn", author: "written", accept: "accepted", modify: "modified",
  defer: "deferred", reject: "rejected", retire: "retired", promote: "promoted", suspend: "suspended" };

class RuleError extends Error { constructor(status, message) { super(message); this.status = status; } }
const fail = (status, message) => { throw new RuleError(status, message); };

const isOwner = actor => actor === "owner";
const isProposer = actor => actor === "system:miner" || /^agent:[\w-]{1,64}$/.test(String(actor || ""));

// ── Scope and action ───────────────────────────────────────────────────────
const num = v => v == null || v === "" ? null : Number.isFinite(Number(v)) ? Math.round(Number(v) * 100) / 100 : fail(400, "amounts must be numbers");

function normScope(s) {
  // A family rule's scope is the family; its conditions narrow it.
  if (s?.family) {
    if (!families.BY_ID.has(s.family)) fail(400, `unknown family: ${s.family}`);
    // A per-subject family names what it covers (a card, a credit account,
    // a subscription line, a loyalty member account); the rest cover all.
    const subject = families.BY_ID.get(s.family).scopeBy ? String(s.subject || "").trim().slice(0, 160) || null : null;
    return { family: s.family, subject, historyKey: null, eventType: null, amountMin: null, amountMax: null };
  }
  const historyKey = String(s?.historyKey || "").trim();
  if (!historyKey || historyKey.length > 300) fail(400, "scope.historyKey is required");
  const amountMin = num(s.amountMin), amountMax = num(s.amountMax);
  if (amountMin != null && amountMax != null && amountMin > amountMax) fail(400, "amountMin is above amountMax");
  const eventType = s.eventType ? String(s.eventType).slice(0, 40) : null;
  return { historyKey, eventType, amountMin, amountMax };
}

function normAction(a) {
  const kind = String(a?.kind || "");
  const def = ACTIONS[kind] || fail(400, `unknown action kind: ${kind}`);
  let target = null;
  if (a.target) {
    if (!def.target || a.target.type !== def.target) fail(400, `${kind} takes no ${a.target.type || ""} target`.replace("  ", " "));
    const id = String(a.target.id || "").trim() || fail(400, "target.id is required");
    target = { type: def.target, id: id.slice(0, 100), segment: a.target.segment ? String(a.target.segment).slice(0, 60) : null,
      label: a.target.label ? String(a.target.label).slice(0, 80) : null };
  }
  return { kind, target };
}

const riskOf = kind => ACTIONS[kind]?.risk || "consequential";

// One rule per pattern and action: the key a second proposal of the same
// thing finds (RULEKEY#), so mining twice can't make two rules.
const patternKey = (historyKey, kind, targetId) => sha256(canonical({ historyKey, kind, target: targetId || null })).slice(0, 32);
const patternKeyOf = v => v.scope.family ? patternKey(`family:${v.scope.family}${v.scope.subject ? `|${v.scope.subject}` : ""}`, v.action.kind, null) : patternKey(v.scope.historyKey, v.action.kind, v.action.target?.id);

// What a promotion would be bound to: any change to scope, action or limits
// is a new hash, so an authorization can't carry over to it.
const scopeHash = v => sha256(canonical({ scope: v.scope, action: { kind: v.action.kind, target: v.action.target ? { type: v.action.target.type, id: v.action.target.id, segment: v.action.target.segment } : null },
  limits: v.limits || null, ...(v.scope.family ? { conditions: v.conditions || null, exclusions: v.exclusions || null, exceptions: v.exceptions || null,
    attention: v.attention || null, identities: v.identities ? Object.fromEntries(Object.entries(v.identities).map(([k, x]) => [k, x ? { type: x.type, id: x.id, last4: x.last4 || null } : null])) : null,
    promotable: v.promotable ?? null } : {}) }));

const sameContent = (a, b) => canonical({ s: a.scope, k: a.action.kind, t: a.action.target?.id || null, g: a.action.target?.segment || null })
  === canonical({ s: b.scope, k: b.action.kind, t: b.action.target?.id || null, g: b.action.target?.segment || null });

// ── Versions ───────────────────────────────────────────────────────────────
const hashOf = v => { const { hash, ...rest } = v; return sha256(canonical(rest)); };
// Stored maps keep a null where a value is missing, so a version is hashed
// the same way: undefined becomes null before hashing and storing.
const clean = v => Array.isArray(v) ? v.map(clean) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clean(x)])) : v === undefined ? null : v;

// The next version of a rule (prev null for a new one). ctx: { ruleId,
// actor, decisionId (owner changes), now }. input: what the change sets --
// scope/action (propose, refresh, author, modify), evidence/explanation
// (propose, refresh), validFrom/validTo, note, reauth.
function nextVersion(prev, change, input, ctx) {
  const def = CHANGES[change] || fail(400, `unknown change: ${change}`);
  const from = prev ? prev.status : null;
  if (!def.from.includes(from)) fail(409, `A ${from || "new"} rule can't be ${PAST[change]}.`);
  if (change === "promote" && !ACTIVATION_ENABLED) fail(403, "Automatic execution isn't available yet: promotion to active comes with Release D/E.");
  if (def.by === "owner" && !(isOwner(ctx.actor) && ctx.decisionId)) fail(403, "Only your own recorded decision can make this change.");
  if (def.by === "system" && ctx.actor !== "system:miner") fail(403, "Only the miner can make this change.");
  if (def.by === "proposer" && !isProposer(ctx.actor)) fail(403, "Only the miner or an agent can propose a rule.");
  if (change === "reject" && !prev && !input.reauth) fail(400, "A new rule can be rejected only from the re-authorization review.");
  const now = ctx.now;
  const base = prev ? { scope: prev.scope, action: prev.action } : {};
  const content = ["propose", "refresh", "author", "modify", "reject"].includes(change) && input.scope
    ? { scope: normScope(input.scope), action: normAction(input.action) } : base;
  if (!content.scope) fail(400, "scope and action are required");
  if (prev && ["refresh"].includes(change) && patternKeyOf(content) !== patternKeyOf(prev)) fail(400, "a refresh can't change the pattern");
  const learned = change === "propose" || change === "refresh";
  const origin = learned ? "learned"
    : change === "author" || (change === "reject" && !prev) ? "owner"
    : change === "modify" ? (prev.origin === "learned" && sameContent(content, prev) ? "learned" : "owner")
    : prev.origin;
  const status = def.to;
  const validFrom = ["accept", "modify", "author"].includes(change) ? (input.validFrom || now)
    : change === "retire" ? prev.validFrom : prev?.validFrom && !learned ? prev.validFrom : now;
  const validTo = change === "retire" ? (input.validTo || now) : null;
  if (validTo && validFrom && validTo < validFrom) fail(400, "validTo is before validFrom");
  const authority = def.by === "owner" ? { level: "explicit", decisionId: ctx.decisionId, by: "owner" } : { level: "none" };
  // Family rules: what the change sets, or what the last version had.
  const fam = content.scope.family ? families.BY_ID.get(content.scope.family) : null;
  const pick = k => input[k] !== undefined ? input[k] : prev?.[k] ?? null;
  const famFields = fam ? { layer: fam.layer, conditions: pick("conditions"), exclusions: pick("exclusions"), exceptions: pick("exceptions"),
    attention: pick("attention"), identities: pick("identities"), promotable: pick("promotable"),
    // C.1 authorization is a preference, never permission to act.
    executes: false } : {};
  if (fam) {
    const need = families.MANDATORY.filter(x => x !== fam.floor);
    if (need.some(x => !(famFields.exclusions || []).includes(x))) fail(400, `${fam.id} must exclude ${need.join(", ")}`);
    if (famFields.attention && famFields.attention.retain !== true) fail(400, "the record is always kept");
    if (fam.consequential && famFields.promotable !== false && status !== "rejected") fail(400, `${fam.id} changes the timeline: it can only be a suggestion`);
  }
  const v = clean({
    entityType: "rule", schema: SCHEMA, ruleId: ctx.ruleId, version: (prev?.version || 0) + 1, status, origin,
    scope: content.scope, action: content.action, riskClass: fam?.consequential ? "consequential" : riskOf(content.action.kind),
    limits: fam ? pick("limits") : prev?.limits || null, ...famFields,
    validFrom, validTo, statusBefore: change === "retire" ? prev.status : null, recordedAt: now,
    evidence: learned ? input.evidence || null : prev?.evidence || null,
    explanation: learned ? input.explanation || null : input.explanation || prev?.explanation || null,
    authority, authorizationExpiresAt: null,
    reauth: input.reauth || prev?.reauth || null,
    change: { type: change, from, actor: ctx.actor, decisionId: ctx.decisionId || null, note: input.note ? String(input.note).slice(0, 300) : null, at: now },
    provenance: { source: origin === "owner" ? "owner" : learned ? "derived" : prev?.provenance?.source || "derived", actor: ctx.actor,
      authenticity: isOwner(ctx.actor) ? "verified" : "unknown", authority, trusted: false, recordedAt: now },
    ownership: { household: "default", owners: [{ person: "owner" }], sharing: { scope: "private", inherit: false }, consequentialApproval: "any-owner" },
    prevHash: prev?.hash || null,
  });
  v.patternKey = patternKeyOf(v);
  v.scopeHash = scopeHash(v);
  v.hash = hashOf(v);
  return v;
}

// The head (RULE#<ruleId>) that points at a version.
const headOf = v => ({ ruleId: v.ruleId, version: v.version, status: v.status, origin: v.origin, patternKey: v.patternKey, scopeHash: v.scopeHash,
  historyKey: v.scope.historyKey, family: v.scope.family || null, layer: v.layer || null, actionKind: v.action.kind, riskClass: v.riskClass, updatedAt: v.recordedAt, hash: v.hash });

// Which version applied at validAt as known at knownAt (ISO strings, default
// now): the highest version recorded by knownAt whose validFrom is on or
// before validAt. It is in force if that version (or, for a retired one,
// the status it retired from) is suggested or active and validAt is before
// its validTo.
function ruleAt(versions, { validAt, knownAt } = {}, now = new Date().toISOString()) {
  const va = validAt || now, ka = knownAt || now;
  const v = [...versions].filter(x => x.recordedAt <= ka && (x.validFrom || x.recordedAt) <= va).sort((a, b) => b.version - a.version)[0];
  if (!v) return { version: null, inForce: false, status: null };
  const status = v.status === "retired" ? v.statusBefore : v.status;
  return { version: v.version, rule: v, status: v.status, inForce: IN_FORCE.has(status) && (!v.validTo || va < v.validTo) };
}

// Authorization, separate from history and confidence: only an active
// version can hold one (Release D sets authorizationExpiresAt at promotion).
function authorization(v, now = new Date().toISOString()) {
  if (!v || v.status !== "active" || !v.authorizationExpiresAt) return { state: "none", expiresAt: null };
  return { state: v.authorizationExpiresAt > now ? "valid" : "expired", expiresAt: v.authorizationExpiresAt };
}

// ── The miner ──────────────────────────────────────────────────────────────
// A vote's action: rejected -> dismiss; approved and filed -> that filing and
// account; approved otherwise -> add to the timeline.
function signatureOf(vote) {
  if (vote.outcome === "rejected") return { kind: "dismiss", target: null };
  const c = vote.choice || {};
  if (c.utilityAccountId) return { kind: "bill", target: { type: "utility", id: String(c.utilityAccountId) } };
  if (c.loyaltyAccountId) return { kind: "loyalty", target: { type: "loyalty", id: String(c.loyaltyAccountId) } };
  return { kind: "approve", target: null };
}
const sigKey = s => `${s.kind}|${s.target?.id || ""}`;
const timeOf = r => Date.parse(r.eventAt || r.at);

// The analysis behind a proposal, from one pattern's references. votes:
// standing eligible votes; undone: votes later undone. For each action: the
// votes after its last contradiction (an eligible vote for anything else, or
// any undo), and of those, the independent ones (different Inbox items, at
// least gapMinutes apart by when the email arrived). At most one action can
// be supported, since a supported action's votes are all newer than every
// other action's.
function analyze(votes, undone, cfg = DEFAULTS) {
  const gap = (cfg.independenceGapMinutes ?? DEFAULTS.independenceGapMinutes) * 60000;
  const min = Math.max(DEFAULTS.minAgreeing, cfg.minAgreeing || 0);
  const all = [...votes].sort((a, b) => timeOf(a) - timeOf(b) || a.decisionId.localeCompare(b.decisionId));
  const sigs = new Map();
  for (const v of all) { const s = signatureOf(v); sigs.set(sigKey(s), s); }
  const out = [];
  for (const [key, sig] of sigs) {
    const contradictions = [...all.filter(v => sigKey(signatureOf(v)) !== key), ...undone];
    const lastContra = contradictions.reduce((m, r) => Math.max(m, timeOf(r)), -Infinity);
    const after = all.filter(v => sigKey(signatureOf(v)) === key && timeOf(v) > lastContra);
    const chosen = [];
    const items = new Set();
    for (const v of after) {
      const item = v.itemId || v.decisionId;
      if (items.has(item)) continue;
      if (chosen.length && timeOf(v) - timeOf(chosen[chosen.length - 1]) < gap) continue;
      chosen.push(v); items.add(item);
    }
    const agreeing = all.filter(v => sigKey(signatureOf(v)) === key);
    out.push({ signature: sig, key, supported: chosen.length >= min, independent: chosen, after, agreeing: agreeing.length, standing: all.length,
      lastContradiction: Number.isFinite(lastContra) ? new Date(lastContra).toISOString() : null, minAgreeing: min });
  }
  return out;
}

// The firewall, again, for every reference a proposal would rest on: the
// journal decision must exist, be eligible (evidence.eligible: the owner's
// explicit decision, never automatic, system, agent, legacy or a recognizer)
// and not be superseded. decisions: Map decisionId -> journal decision.
function verifiedRefs(rec, decisions) {
  const votes = [], undone = [], dropped = [];
  for (const r of rec.refs || []) {
    const d = decisions.get(r.decisionId);
    if (r.superseded || d?.supersededBy) { undone.push(r); continue; }
    if (!d || !evidence.eligible(d) || d.outcome !== r.outcome || d.evidence?.historyKey !== rec.historyKey) { dropped.push(r.decisionId); continue; }
    votes.push(r);
  }
  return { votes, undone, dropped };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const dayOf = iso => { const d = new Date(iso); return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`; };
const list = xs => xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`;

// "from example.com, bills with an amount"
function describePattern(historyKey) {
  const [sender, type, amount] = String(historyKey).split("|");
  const kind = !type || type === "unknown" ? "emails" : `${type.replace(/_/g, " ")} emails`;
  return `${kind} from ${sender.replace(/^fwd\//, "you (forwarded) about ")}${amount ? " with an amount" : ""}`;
}

// Generated from the evidence, never by a model. Each date links to its
// journal decision.
function explain(historyKey, a, label) {
  const verb = a.signature.kind === "dismiss" ? "rejected" : "approved";
  const where = a.signature.target ? `, filed to ${label || "the same account"}` : "";
  const refs = a.independent.map(v => ({ decisionId: v.decisionId, at: v.at, eventAt: v.eventAt || null, day: dayOf(v.eventAt || v.at) }));
  let text = `You ${verb} ${a.agreeing} of ${a.standing} ${describePattern(historyKey)}${where}, on ${list(refs.map(r => r.day))}.`;
  if (a.lastContradiction) text += ` You decided otherwise on ${dayOf(a.lastContradiction)}, before these.`;
  return { text, refs, generatedBy: "rules.explain" };
}

// What mining should write. records: EVID# records (evidence.js shape);
// decisions: Map decisionId -> journal decision (to verify each reference);
// rules: Map patternKey -> latest version; labels: account id -> name.
// Returns [{ op: "propose"|"refresh"|"withdraw", ruleId?, scope, action,
// evidence, explanation }] -- candidates only, never authority.
function mine({ records, decisions, rules, labels = {}, config = {}, generation = null }) {
  const cfg = { ...DEFAULTS, ...config };
  const ops = [], seen = new Set(), report = { patterns: 0, supported: 0, dropped: 0 };
  for (const rec of records) {
    report.patterns++;
    const { votes, undone, dropped } = verifiedRefs(rec, decisions);
    report.dropped += dropped.length;
    for (const a of analyze(votes, undone, cfg)) {
      if (!a.supported) continue;
      report.supported++;
      const scope = { historyKey: rec.historyKey, eventType: null, amountMin: null, amountMax: null };
      const label = a.signature.target ? labels[a.signature.target.id] || null : null;
      const action = { kind: a.signature.kind, target: a.signature.target ? { ...a.signature.target, segment: null, label } : null };
      const key = patternKey(rec.historyKey, action.kind, action.target?.id);
      seen.add(key);
      const ev = { decisionIds: a.independent.map(v => v.decisionId), agreeingAfterContradiction: a.after.map(v => v.decisionId),
        counts: { agreeing: a.agreeing, standing: votes.length, undone: undone.length, independent: a.independent.length },
        lastContradiction: a.lastContradiction, minAgreeing: a.minAgreeing, independenceGapMinutes: cfg.independenceGapMinutes, generation,
        through: a.after.reduce((m, v) => v.at > m ? v.at : m, "") };
      const explanation = explain(rec.historyKey, a, label);
      const cur = rules.get(key);
      if (!cur) { ops.push({ op: "propose", scope, action, evidence: ev, explanation }); continue; }
      const since = cur.change?.at || cur.recordedAt;
      const newer = a.independent.filter(v => v.at > since);
      const fresh = cur.status === "candidate" ? canonical(cur.evidence?.decisionIds || []) !== canonical(ev.decisionIds)
        : cur.status === "deferred" ? newer.length > 0
        : cur.status === "withdrawn" ? true
        : ["rejected", "retired"].includes(cur.status) ? newer.length >= a.minAgreeing
        : false;
      if (fresh) ops.push({ op: "refresh", ruleId: cur.ruleId, expectedVersion: cur.version, scope, action, evidence: ev, explanation });
    }
  }
  // Proposals you haven't decided whose evidence no longer holds.
  for (const [key, cur] of rules)
    if (!seen.has(key) && cur.origin === "learned" && ["candidate", "deferred"].includes(cur.status))
      ops.push({ op: "withdraw", ruleId: cur.ruleId, expectedVersion: cur.version, note: "the evidence no longer supports it" });
  return { ops, report };
}

// ── The one-time re-authorization review ───────────────────────────────────
// Who a pattern is from, for grouping: the registrable domain, the address
// (or vendor, when the email had none), and for card alerts the merchant.
function senderOf(historyKey) {
  let who = String(historyKey || "").split("|")[0];
  const forwarded = who.startsWith("fwd/");
  if (forwarded) who = who.slice(4);
  const [address, merchant] = forwarded ? [null, who] : who.split("/");
  const host = address && address.includes("@") ? address.split("@")[1] : address && /\./.test(address) ? address : null;
  const labels = host ? host.split(".") : [];
  const n = labels.length >= 3 && labels[labels.length - 1].length === 2 && labels[labels.length - 2].length <= 3 ? 3 : 2;
  return { domain: host ? labels.slice(-n).join(".") : forwarded ? "forwarded by you" : "no sender address", sender: address || null,
    merchant: merchant || null, forwarded };
}

// Where a pattern's items went and what they looked like, from the Inbox
// rows still there (they expire after 30 days, so this is kept as a
// snapshot: REAUTHCTX#). decisions: the pattern's automatic decisions;
// rows: Map itemId -> { title, vendor, amount, createdAt, choice, targets,
// summary }: choice is the account you picked; targets what the action
// changed ({ id, label? }: an account, a booking, or a card's ledger);
// summary the one line automation logged for it.
function reviewContext(decisions, rows, labels = {}) {
  const dest = new Map(), seen = [];
  for (const d of decisions) {
    const r = rows.get(d.itemId || d.evidence?.itemId);
    if (!r) continue;
    seen.push({ d, r });
    const picked = r.choice?.utilityAccountId || r.choice?.loyaltyAccountId || null;
    const targets = picked ? [{ id: picked }] : (r.targets || []).slice(0, 1);
    for (const t of targets) { const x = dest.get(t.id) || { id: t.id, label: labels[t.id] || t.label || null, count: 0 }; x.count++; dest.set(t.id, x); }
  }
  seen.sort((a, b) => b.d.decidedAt.localeCompare(a.d.decidedAt));
  const pick = seen.length <= 3 ? seen : [seen[0], seen[Math.floor(seen.length / 2)], seen[seen.length - 1]];
  // Each decision's family (families.js), while its row still says what automation did.
  const assigned = Object.fromEntries(seen.map(({ d, r }) => [d.decisionId, families.familyOf(d, r)]));
  return { destinations: [...dest.values()].sort((a, b) => b.count - a.count), found: seen.length, missing: decisions.length - seen.length, assigned,
    examples: pick.map(({ d, r }) => ({ decisionId: d.decisionId, at: d.decidedAt, title: r.title ? String(r.title).slice(0, 120) : null,
      vendor: r.vendor || d.evidence?.vendor || null, amount: r.amount ?? d.evidence?.amount ?? null, did: r.summary ? String(r.summary).slice(0, 160) : null })) };
}

// The better of two snapshots of one pattern: the one that saw more items,
// with every destination either saw.
function mergeContext(old, now) {
  if (!old) return now;
  const best = (now.found || 0) >= (old.found || 0) ? now : old;
  const dest = new Map(old.destinations.map(x => [x.id, x]));
  for (const x of now.destinations) dest.set(x.id, { ...x, count: Math.max(x.count, dest.get(x.id)?.count || 0), label: x.label || dest.get(x.id)?.label || null });
  return { ...best, destinations: [...dest.values()].sort((a, b) => b.count - a.count), assigned: { ...(old.assigned || {}), ...(now.assigned || {}) } };
}

// The patterns automation acted on (journal decisions with actor
// "automatic", legacy or live), grouped by pattern and kind. Shown for
// context only: none of these decisions is evidence. Deterministic
// recognitions (duplicates, auto-pay subscriptions, card-ledger matches)
// stay authorized by their INBOXAUTO kind and are listed apart.
function reauthPatterns(decisions, rulesByKey = new Map(), contexts = new Map()) {
  const groups = new Map(), recognized = new Map();
  for (const d of decisions) {
    if (d.actor !== "automatic" || !d.evidence?.historyKey) continue;
    const kind = d.autoKind || (d.outcome === "rejected" ? "dismiss" : null);
    if (!kind) continue;
    const into = d.autoRecognizer ? recognized : groups;
    const key = `${d.evidence.historyKey}\u0000${kind}${d.autoRecognizer ? `\u0000${d.autoRecognizer}` : ""}`;
    const g = into.get(key) || { historyKey: d.evidence.historyKey, autoKind: kind, recognizer: d.autoRecognizer || null, count: 0, legacy: 0, live: 0,
      first: d.decidedAt, last: d.decidedAt, sample: [], vendor: d.evidence.vendor || null };
    g.count++; d.legacy ? g.legacy++ : g.live++;
    if (d.decidedAt < g.first) g.first = d.decidedAt;
    if (d.decidedAt > g.last) { g.last = d.decidedAt; g.vendor = d.evidence.vendor || g.vendor; }
    g.sample.push({ decisionId: d.decisionId, at: d.decidedAt, legacy: !!d.legacy });
    (g.decisions ||= []).push(d);
    into.set(key, g);
  }
  const finish = g => {
    g.sample = g.sample.sort((a, b) => b.at.localeCompare(a.at)).slice(0, 5);
    g.key = patternKey(g.historyKey, g.autoKind, null);
    Object.assign(g, senderOf(g.historyKey));
    g.context = contexts.get(g.key) || null;
    Object.defineProperty(g, "decisions", { enumerable: false });
    g.describe = describePattern(g.historyKey);
    g.riskClass = riskOf(g.autoKind);
    const rule = rulesByKey.get(g.key);
    g.decision = rule ? { ruleId: rule.ruleId, status: rule.status, version: rule.version, at: rule.change?.at || rule.recordedAt } : null;
    return g;
  };
  const order = (a, b) => b.count - a.count || a.historyKey.localeCompare(b.historyKey);
  return { patterns: [...groups.values()].map(finish).sort(order), recognized: [...recognized.values()].map(finish).sort(order) };
}

// ── Integrity (also after a restore) ───────────────────────────────────────
// heads: RULE# items; versions: RULEV# items; keys: RULEKEY# items (plain
// objects); decisionIds: the journal's decision ids, when known. Problems
// are human-readable; none means every head matches its newest version,
// every version its hash and its predecessor, every authority a decision.
function verifyRules({ heads, versions, keys = [], decisionIds = null }) {
  const problems = [];
  const byRule = new Map();
  for (const v of versions) byRule.set(v.ruleId, [...(byRule.get(v.ruleId) || []), v]);
  for (const [ruleId, vs] of byRule) {
    vs.sort((a, b) => a.version - b.version);
    vs.forEach((v, i) => {
      if (v.version !== i + 1) problems.push(`${ruleId}: version ${i + 1} missing`);
      if (hashOf(v) !== v.hash) problems.push(`${ruleId} v${v.version}: hash mismatch`);
      if ((i ? vs[i - 1].hash : null) !== v.prevHash) problems.push(`${ruleId} v${v.version}: chain broken`);
      if ("expiresAt" in v) problems.push(`${ruleId} v${v.version}: carries expiresAt`);
      if (IN_FORCE.has(v.status) && !(v.authority?.level === "explicit" && v.authority.decisionId)) problems.push(`${ruleId} v${v.version}: ${v.status} without an owner decision`);
      if (v.status === "active" && !ACTIVATION_ENABLED) problems.push(`${ruleId} v${v.version}: active before activation exists`);
      const fam = v.scope?.family && families.BY_ID.get(v.scope.family);
      if (fam && families.MANDATORY.filter(x => x !== fam.floor).some(x => !(v.exclusions || []).includes(x))) problems.push(`${ruleId} v${v.version}: a mandatory exclusion is missing`);
      if (fam && v.attention && v.attention.retain !== true) problems.push(`${ruleId} v${v.version}: attention without retention`);
      if (fam && v.executes !== false && !ACTIVATION_ENABLED) problems.push(`${ruleId} v${v.version}: execution authority before Release D`);
      if (decisionIds && v.authority?.decisionId && !decisionIds.has(v.authority.decisionId)) problems.push(`${ruleId} v${v.version}: decision ${v.authority.decisionId} not in the journal`);
    });
  }
  const headIds = new Set();
  for (const h of heads) {
    headIds.add(h.ruleId);
    const vs = byRule.get(h.ruleId) || [];
    const last = vs[vs.length - 1];
    if ("expiresAt" in h) problems.push(`${h.ruleId}: head carries expiresAt`);
    if (!last) { problems.push(`${h.ruleId}: head without versions`); continue; }
    if (h.version !== last.version || h.hash !== last.hash || h.status !== last.status) problems.push(`${h.ruleId}: head doesn't match version ${last.version}`);
  }
  for (const ruleId of byRule.keys()) if (!headIds.has(ruleId)) problems.push(`${ruleId}: versions without a head`);
  for (const k of keys) {
    const vs = byRule.get(k.ruleId);
    if (!vs) problems.push(`key ${k.patternKey}: rule ${k.ruleId} missing`);
    else if (vs[vs.length - 1].patternKey !== k.patternKey) problems.push(`key ${k.patternKey}: points at a rule with another pattern`);
  }
  return { rules: byRule.size, versions: versions.length, problems };
}

module.exports = { SCHEMA, ACTIVATION_ENABLED, STATUSES, IN_FORCE, DEFAULTS, ACTIONS, CHANGES, RuleError, isProposer,
  normScope, normAction, riskOf, patternKey, patternKeyOf, scopeHash, hashOf, nextVersion, headOf, ruleAt, authorization,
  signatureOf, analyze, verifiedRefs, explain, describePattern, mine, senderOf, reviewContext, mergeContext, reauthPatterns, verifyRules };
