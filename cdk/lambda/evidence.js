// The Evidence Firewall and the evidence index (Phase 2, steps 2a and 2b).
// Pure: no AWS calls. journal.js reads and writes the records; pending.js
// plans from them.
//
// What may teach LifeDeck: a journal decision counts only if the owner made
// it, explicitly, about that item, it expresses a preference (approved or
// rejected), and it hasn't been undone. Automatic, system, legacy and agent
// decisions, "reviewed" acknowledgements and anything a deterministic
// recognizer did (duplicates, auto-pay subscriptions, card-ledger matches)
// stay in the journal for explainability and never count. The source's
// authenticity (DKIM/SPF/DMARC, when the agent sends it) is recorded beside a
// decision and never changes whether it counts.
//
// The index: one EVID#<generation>#<historyKey> record per pattern, derived
// from the journal and rebuildable from it at any time:
//   approved, rejected   eligible votes still standing
//   refs                 the newest REF_LIMIT votes, newest first, each
//                        { decisionId, at, outcome, itemId, eventAt, choice,
//                        superseded } -- an undone vote stays, marked
//   builtThrough         the latest recordedAt folded in
// Every operation on a record is order-independent for the orders the journal
// can produce (an undo always comes after its vote), so the record a run of
// incremental updates leaves equals the one a rebuild folds from the journal.
// History (counts, refs, the journal) never decays; confidence is computed
// from it when read, and authorization (later releases) lives elsewhere.

const REF_LIMIT = 20;
const VOTES = new Set(["approved", "rejected"]);
const DEFAULTS = { independenceGapMinutes: 60, halfLifeDays: 180 };

// Who stands behind a decision. Recorded on every new decision; derived for
// ones journaled before authority was (the actor has been server-set since
// Phase 1, so an owner decision then was as explicit as one now).
function authorityOf(d) {
  if (d.authority?.level) return d.authority;
  if (d.legacy) return { level: "unknown", by: d.actor || "unknown", decisionId: null };
  if (d.actor === "owner" && d.trusted === true)
    return { level: d.action === "reviewed" ? "acknowledged" : "explicit", by: "owner", decisionId: d.decisionId || null };
  if (d.actor === "automatic") return { level: "delegated", by: "automatic", decisionId: null };
  return { level: "none", by: d.actor || "unknown", decisionId: null };
}

// The firewall. Reads only fields the server sets; sourceAuthenticity is
// deliberately not consulted.
function eligible(d) {
  if (!d || d.legacy) return false;
  if (d.actor !== "owner" || d.trusted !== true) return false;
  if (d.recognizer || d.autoRecognizer) return false;
  if (!VOTES.has(d.outcome)) return false;
  return authorityOf(d).level === "explicit";
}

// The agent's verdict on where an email came from: a claim, not authority.
function authenticityOf(raw) {
  const a = raw?.source_authentication;
  if (!a || typeof a !== "object") return "unknown";
  const verdict = String(a.verdict || a.dmarc || "").toLowerCase();
  if (verdict === "pass") return "verified";
  if (["fail", "softfail", "none", "permerror"].includes(verdict)) return "unverified";
  return "unknown";
}

const emptyRecord = historyKey => ({ historyKey, approved: 0, rejected: 0, refs: [], builtThrough: "" });
const newer = (a, b) => b.at.localeCompare(a.at) || b.decisionId.localeCompare(a.decisionId);
const later = (a, b) => (a || "") > (b || "") ? a : (b || "");

// A vote: { decisionId, decidedAt, recordedAt, outcome, itemId, eventAt, choice }.
// One per decision id, so a retried transaction can't count twice.
function applyVote(rec, v) {
  if (rec.refs.some(r => r.decisionId === v.decisionId)) return rec;
  const ref = { decisionId: v.decisionId, at: v.decidedAt, outcome: v.outcome, itemId: v.itemId || null, eventAt: v.eventAt || null,
    choice: v.choice || null, superseded: false };
  return { ...rec, [v.outcome]: rec[v.outcome] + 1, refs: [...rec.refs, ref].sort(newer).slice(0, REF_LIMIT),
    builtThrough: later(rec.builtThrough, v.recordedAt) };
}

// An undo of an eligible vote: { decisionId, outcome } of the vote it undid.
function applyUnvote(rec, sup, recordedAt) {
  return { ...rec, [sup.outcome]: Math.max(0, rec[sup.outcome] - 1),
    refs: rec.refs.map(r => r.decisionId === sup.decisionId ? { ...r, superseded: true } : r),
    builtThrough: later(rec.builtThrough, recordedAt) };
}

// What a decision does to the index: { key, vote } | { key, unvote } | null.
function effectOf(d) {
  if (eligible(d) && d.evidence?.historyKey)
    return { key: d.evidence.historyKey, vote: { decisionId: d.decisionId, decidedAt: d.decidedAt, recordedAt: d.recordedAt, outcome: d.outcome,
      itemId: d.itemId || d.evidence.itemId || null, eventAt: d.evidence.receivedAt || null, choice: d.result?.choice || null } };
  if (d.outcome === "undone" && d.supersedes?.eligible && d.supersedes.historyKey)
    return { key: d.supersedes.historyKey, unvote: { decisionId: d.supersedes.decisionId, outcome: d.supersedes.outcome }, recordedAt: d.recordedAt };
  return null;
}
const apply = (rec, e) => e.vote ? applyVote(rec, e.vote) : applyUnvote(rec, e.unvote, e.recordedAt);

// The whole index from journal decisions (plain objects), in decision order.
function fold(decisions) {
  const index = new Map();
  const ordered = [...decisions].sort((a, b) => (a.decidedAt || "").localeCompare(b.decidedAt || "") || (a.decisionId || "").localeCompare(b.decisionId || ""));
  for (const d of ordered) {
    const e = effectOf(d);
    if (e) index.set(e.key, apply(index.get(e.key) || emptyRecord(e.key), e));
  }
  return index;
}

// The shape planApproval reads (the same as the legacy Inbox-table history).
function summarize(rec) {
  const live = rec.refs.filter(r => !r.superseded);
  let rejectStreak = 0;
  for (const r of live) { if (r.outcome !== "rejected") break; rejectStreak++; }
  return { approved: rec.approved, rejected: rec.rejected, last: live[0]?.outcome || null, lastAt: live[0]?.at || "",
    choice: live.find(r => r.outcome === "approved" && r.choice)?.choice || null, rejectStreak };
}

// Distinct real-world events behind the standing votes with this outcome:
// votes less than gapMinutes apart (by when the email arrived) are one event.
function independent(rec, outcome, gapMinutes = DEFAULTS.independenceGapMinutes) {
  const times = [...new Map(rec.refs.filter(r => !r.superseded && r.outcome === outcome).map(r => [r.itemId || r.decisionId, Date.parse(r.eventAt || r.at)])).values()]
    .filter(Number.isFinite).sort((a, b) => a - b);
  let events = 0, prev = -Infinity;
  for (const t of times) { if (t - prev >= gapMinutes * 60000) events++; prev = t; }
  return events;
}

// Confidence decays; history doesn't. Weighted standing votes, half-life in days.
function confidence(rec, now = Date.now(), halfLifeDays = DEFAULTS.halfLifeDays) {
  const out = { approved: 0, rejected: 0 };
  for (const r of rec.refs) {
    if (r.superseded) continue;
    const ageDays = Math.max(0, (now - Date.parse(r.at)) / 864e5);
    out[r.outcome] += Math.pow(0.5, ageDays / halfLifeDays);
  }
  return { approved: Math.round(out.approved * 1000) / 1000, rejected: Math.round(out.rejected * 1000) / 1000 };
}

// The fields that make a record (for comparing incremental with rebuilt;
// DynamoDB doesn't keep a map's key order).
const sorted = v => v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map(k => [k, sorted(v[k])])) : v;
const comparable = rec => JSON.stringify({ historyKey: rec.historyKey, approved: rec.approved, rejected: rec.rejected,
  refs: rec.refs.map(r => ({ decisionId: r.decisionId, at: r.at, outcome: r.outcome, itemId: r.itemId ?? null, eventAt: r.eventAt ?? null,
    choice: sorted(r.choice ?? null), superseded: !!r.superseded })), builtThrough: rec.builtThrough || "" });

module.exports = { REF_LIMIT, DEFAULTS, VOTES, authorityOf, eligible, authenticityOf, emptyRecord, applyVote, applyUnvote, effectOf, apply, fold,
  summarize, independent, confidence, comparable };
