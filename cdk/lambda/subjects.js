// Rule subjects by permanent graph identity (Phase 3 Stage 3.2), read-only.
// Pure apart from the lookup it is given: it never writes a rule, the
// instrument registry or the graph. The registry stays the one authoritative
// writer of instruments and accounts, rulestore.js of rules, and the identity
// import of the graph; this module only reads.
//
// A per-subject rule (P1 a card, R1 a credit account line, P3 a subscription
// line, R4 a loyalty member) names its subject as the registry does: a
// string. Its permanent identity is the graph entity that subject's import
// alias names (graphimport.js keys). Under the graph a rule covers an item
// when both subjects are the same entity -- with three guards:
//   - fail safe: a subject that doesn't resolve, resolves to the wrong kind
//     of entity, or to one that isn't active (a closed account, a replaced
//     card) covers nothing;
//   - never wider by itself: the graph covering what the registry doesn't
//     (the same entity under another name, e.g. a renamed account line)
//     counts only when that name's alias was established by your decision;
//   - a replacement card is a different entity, so instrument-specific
//     authorization never carries over to it.
//
// mode "registry" (today, authoritative): string equality, exactly as
// families.matchRules has always compared. mode "graph": the rules above.
// Nothing selects "graph" for decisions until you authorize the cut-over;
// the dual read compares both.
const families = require("./families");

const BY_FAMILY = {
  P1: { prefix: "ins", type: "payment_instrument", what: "card" },
  R1: { prefix: "credit", type: "credit_account", what: "credit account" },
  P3: { prefix: "subscription", type: "subscription", what: "subscription line" },
  R4: { prefix: "member", type: "loyalty_membership", what: "loyalty member" },
};
const MODES = ["registry", "graph"];
const keyOf = (family, subject) => BY_FAMILY[family] && subject ? `${BY_FAMILY[family].prefix}:${subject}` : null;

// lookup: { alias(key) -> { entityId, confirmed } | null, entity(id) -> { type, status } | null }
// (graph.resolve / getEntity, with the alias's provenance). Results are
// cached per resolver.
function resolver(lookup) {
  const cache = new Map();
  async function resolve(family, subject) {
    const k = `${family}|${subject}`;
    if (cache.has(k)) return cache.get(k);
    const out = await (async () => {
      const f = BY_FAMILY[family];
      if (!f) return { unresolved: `${family} isn't a per-subject family` };
      if (!subject) return { unresolved: "no subject" };
      const a = await lookup.alias(keyOf(family, subject));
      if (!a?.entityId) return { unresolved: `no permanent identity for this ${f.what}` };
      const e = await lookup.entity(a.entityId);
      if (!e || e.status === "erased") return { unresolved: `the ${f.what}'s identity is erased` };
      if (e.type !== f.type) return { unresolved: `conflicting identity: a ${e.type}, not a ${f.type}` };
      if (e.status !== "active") return { unresolved: `the ${f.what} is ${e.status}: its authorization isn't carried over` };
      return { entityId: a.entityId, confirmed: !!a.confirmed };
    })();
    cache.set(k, out);
    return out;
  }
  return { resolve };
}

// Does a rule's subject cover an item's subject? { covered, why, outcome }.
async function covers(family, ruleSubject, itemSubject, r, mode = "registry") {
  if (!MODES.includes(mode)) throw new Error(`subject mode is ${MODES.join(" or ")}`);
  const byName = !!ruleSubject && ruleSubject === itemSubject;
  if (mode === "registry") return { covered: byName, why: byName ? "same subject" : "a different subject" };
  const [a, b] = [await r.resolve(family, ruleSubject), await r.resolve(family, itemSubject)];
  if (a.unresolved) return { covered: false, outcome: "unresolved", why: `the rule's subject: ${a.unresolved}` };
  if (b.unresolved) return { covered: false, outcome: "unresolved", why: `this item's subject: ${b.unresolved}` };
  if (a.entityId !== b.entityId) return { covered: false, outcome: byName ? "conflict" : "different", why: byName ? "one name, two identities: yours to resolve" : "a different subject" };
  if (byName) return { covered: true, outcome: "same", why: "same subject" };
  // The same entity under another name: only if you established that name.
  return b.confirmed ? { covered: true, outcome: "same entity, confirmed name", why: "the same subject under a name you confirmed" }
    : { covered: false, outcome: "same entity, unconfirmed name", why: "the same subject under a name you haven't confirmed" };
}

// The subject comparisons one item's families need, worked out ahead
// (resolution is asynchronous, matching isn't): a predicate for
// families.matchRules.
async function predicate(fams, rules, r, mode) {
  const decided = new Map();
  for (const f of fams) {
    if (!BY_FAMILY[f.family]) continue;
    for (const rule of rules.filter(x => x.scope?.family === f.family && x.scope?.subject))
      decided.set(`${f.family}|${rule.scope.subject}|${f.subject}`, await covers(f.family, rule.scope.subject, f.subject, r, mode));
  }
  return (family, ruleSubject, itemSubject) => decided.get(`${family}|${ruleSubject}|${itemSubject}`)?.covered ?? ruleSubject === itemSubject;
}

// The dual read for one item: each per-subject family matched under both
// modes. outcome per family: same | graph-narrower (the graph leaves it to
// you) | graph-wider (the graph would cover what the registry doesn't) |
// different (both cover, by different rules).
async function dualRead(fams, rules, r, featuresOf = f => f) {
  const [reg, gr] = [await predicate(fams, rules, r, "registry"), await predicate(fams, rules, r, "graph")];
  const out = [];
  for (const f of fams.filter(x => BY_FAMILY[x.family])) {
    const feat = featuresOf(f);
    const a = families.matchRules(feat, rules, { sameSubject: reg }), b = families.matchRules(feat, rules, { sameSubject: gr });
    const outcome = a.result === b.result && (a.rule || null) === (b.rule || null) ? "same"
      : a.result === "manual" && b.result !== "manual" ? "graph-wider"
      : a.result !== "manual" && b.result === "manual" ? "graph-narrower" : "different";
    const why = outcome === "same" ? null : (await covers(f.family, rules.find(x => x.ruleId === (b.rule || a.rule))?.scope?.subject, f.subject, r, "graph")).why;
    out.push({ family: f.family, subject: f.subject || null, registry: { result: a.result, rule: a.rule || null }, graph: { result: b.result, rule: b.rule || null }, outcome, why });
  }
  return out;
}

// The cut-over gate's evidence: every rule subject resolves, and a replay
// shows no unexplained difference (wider is never acceptable; narrower only
// with its reason).
function gate({ rules, resolutions, replay }) {
  const per = rules.filter(x => x.scope?.subject && BY_FAMILY[x.scope.family]);
  const unresolved = per.filter(x => resolutions.get(x.ruleId)?.unresolved);
  const wider = replay.filter(x => x.outcome === "graph-wider" || x.outcome === "different");
  const narrower = replay.filter(x => x.outcome === "graph-narrower");
  const executing = rules.filter(x => x.executes === true);
  return { ready: !unresolved.length && !wider.length && !executing.length && replay.length > 0, rules: per.length, resolved: per.length - unresolved.length,
    unresolved: unresolved.map(x => ({ ruleId: x.ruleId, why: resolutions.get(x.ruleId).unresolved })), compared: replay.length,
    same: replay.filter(x => x.outcome === "same").length, wider: wider.length, narrower: narrower.length,
    narrowerWhy: [...new Set(narrower.map(x => x.why))], executing: executing.length };
}

module.exports = { BY_FAMILY, MODES, keyOf, resolver, covers, predicate, dualRead, gate };
