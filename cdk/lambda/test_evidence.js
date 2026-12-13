// node --test cdk/lambda/test_evidence.js -- the Evidence Firewall and the
// evidence index (evidence.js, Phase 2 Release A): what may count as
// evidence, one vote per decision, undo, independence, decay, and the
// record's size bound. The index in a live table (incremental against
// rebuilt, rebuilds during decisions, shadow mode) is in test_decisions.js.
const test = require("node:test");
const assert = require("node:assert/strict");
const ev = require("./evidence");

const K = "billing@example.com|utility_bill|$";
let n = 0;
const at = (days, minutes = 0) => new Date(Date.UTC(2026, 0, 1) + days * 864e5 + minutes * 60000).toISOString();
const decision = (over = {}) => {
  const id = `d_${String(++n).padStart(6, "0")}`;
  const decidedAt = over.decidedAt || at(n);
  return { decisionId: id, itemId: `item-${n}`, action: "approve", outcome: "approved", actor: "owner", trusted: true,
    decidedAt, recordedAt: decidedAt, evidence: { historyKey: K, itemId: `item-${n}`, receivedAt: decidedAt }, result: {}, ...over };
};
const summary = ds => { const r = ev.fold(ds).get(K); return r ? ev.summarize(r) : null; };

test("only the owner's explicit approvals and rejections are evidence", () => {
  assert.equal(ev.eligible(decision()), true);
  assert.equal(ev.eligible(decision({ outcome: "rejected", action: "reject" })), true);
  for (const [why, d] of [
    ["automatic", decision({ actor: "automatic", trusted: false })],
    ["system", decision({ actor: "system", trusted: false })],
    ["legacy_unknown", decision({ actor: "legacy_unknown", trusted: false, legacy: true })],
    ["a legacy decision claiming the owner", decision({ legacy: true })],
    ["an agent", decision({ actor: "agent:mail-01", trusted: false })],
    ["an untrusted owner", decision({ trusted: false })],
    ["a reviewed acknowledgement", decision({ action: "reviewed", outcome: "reviewed" })],
    ["an undo", decision({ action: "undo", outcome: "undone" })],
    ["a recognizer", decision({ autoRecognizer: "duplicate" })],
    ["a settings change", decision({ action: "auto-settings", outcome: "changed" })],
  ]) assert.equal(ev.eligible(d), false, why);
});

test("authority can't be forged into eligibility, and authenticity never changes it", () => {
  assert.equal(ev.eligible(decision({ actor: "automatic", trusted: false, authority: { level: "explicit", by: "owner" } })), false);
  assert.equal(ev.eligible(decision({ authority: { level: "acknowledged", by: "owner" } })), false);
  for (const sourceAuthenticity of ["verified", "unverified", "unknown"]) {
    assert.equal(ev.eligible(decision({ sourceAuthenticity })), true);
    assert.equal(ev.eligible(decision({ actor: "automatic", trusted: false, sourceAuthenticity })), false);
  }
  assert.equal(ev.authenticityOf({ source_authentication: { dmarc: "pass" } }), "verified");
  assert.equal(ev.authenticityOf({ source_authentication: { verdict: "fail" } }), "unverified");
  assert.equal(ev.authenticityOf({}), "unknown");
});

test("decisions journaled before authority existed: derived from the server-set actor", () => {
  assert.equal(ev.authorityOf(decision()).level, "explicit");
  assert.equal(ev.authorityOf(decision({ action: "reviewed", outcome: "reviewed" })).level, "acknowledged");
  assert.equal(ev.authorityOf(decision({ actor: "automatic", trusted: false })).level, "delegated");
  assert.equal(ev.authorityOf(decision({ legacy: true, actor: "legacy_unknown" })).level, "unknown");
});

test("an automatic dismissal can't extend a rejection streak", () => {
  const ds = [decision({ outcome: "rejected" }), decision({ outcome: "rejected" }),
    ...Array.from({ length: 5 }, () => decision({ outcome: "rejected", actor: "automatic", trusted: false, autoKind: "dismiss" }))];
  const s = summary(ds);
  assert.equal(s.rejected, 2);
  assert.equal(s.rejectStreak, 2);
});

test("an automatic filing can't set the next filing", () => {
  const mine = { utilityAccountId: "acct-mine", accountNumber: "" };
  const s = summary([decision({ result: { choice: mine } }),
    decision({ actor: "automatic", trusted: false, result: { choice: { utilityAccountId: "acct-wrong" } } })]);
  assert.deepEqual(s.choice, mine);
  assert.equal(s.approved, 1);
});

test("with no owner decisions there is no history at all", () => {
  assert.equal(summary([decision({ actor: "automatic", trusted: false }), decision({ legacy: true, actor: "legacy_unknown", trusted: false })]), null);
});

test("an undo removes exactly one vote; the decision stays, marked", () => {
  const a = decision(), b = decision(), r = decision({ outcome: "rejected" });
  const undo = decision({ action: "undo", outcome: "undone", supersedes: { decisionId: r.decisionId, outcome: "rejected", historyKey: K, eligible: true } });
  const rec = ev.fold([a, b, r, undo]).get(K);
  assert.equal(rec.approved, 2);
  assert.equal(rec.rejected, 0);
  assert.equal(rec.refs.find(x => x.decisionId === r.decisionId).superseded, true);
  assert.equal(ev.summarize(rec).last, "approved", "the undone rejection no longer leads");
});

test("undoing an automatic decision changes no evidence", () => {
  const auto = decision({ actor: "automatic", trusted: false });
  const undo = decision({ action: "undo", outcome: "undone", supersedes: { decisionId: auto.decisionId, outcome: "approved", historyKey: K, eligible: false } });
  const own = decision();
  assert.equal(ev.fold([own, auto, undo]).get(K).approved, 1);
});

test("one vote per decision: a retried write counts once", () => {
  const d = decision();
  const v = ev.effectOf(d);
  const once = ev.apply(ev.emptyRecord(K), v);
  assert.equal(ev.apply(once, v).approved, 1);
});

test("the fold is order-independent for the orders the journal produces", () => {
  const ds = Array.from({ length: 30 }, (_, i) => decision({ outcome: i % 3 ? "approved" : "rejected" }));
  ds.push(decision({ action: "undo", outcome: "undone", supersedes: { decisionId: ds[29].decisionId, outcome: ds[29].outcome, historyKey: K, eligible: true } }));
  // Incremental, in commit order, with neighbours swapped (concurrent commits).
  let rec = ev.emptyRecord(K);
  const commits = [...ds.slice(0, 29)];
  for (let i = 0; i + 1 < commits.length; i += 2) [commits[i], commits[i + 1]] = [commits[i + 1], commits[i]];
  for (const d of [...commits, ds[29], ds[30]]) rec = ev.apply(rec, ev.effectOf(d));
  assert.equal(ev.comparable(rec), ev.comparable(ev.fold(ds).get(K)));
});

test("a pattern with 10,000 decisions stays small", () => {
  const ds = Array.from({ length: 10000 }, (_, i) => decision({ decidedAt: at(0, i) }));
  const rec = ev.fold(ds).get(K);
  assert.equal(rec.approved, 10000);
  assert.equal(rec.refs.length, ev.REF_LIMIT);
  assert.ok(JSON.stringify(rec).length < 8000, "far under DynamoDB's 400 KB item limit");
  assert.equal(rec.refs[0].decisionId, ds[9999].decisionId, "newest first");
});

test("independent evidence: distinct real-world events, with a configurable gap", () => {
  const close = [0, 10, 20].map(m => decision({ decidedAt: at(400, m) }));
  const apart = [0, 180, 360].map(m => decision({ decidedAt: at(500, m) }));
  assert.equal(ev.independent(ev.fold(close).get(K), "approved"), 1, "three emails within the hour are one event");
  assert.equal(ev.independent(ev.fold(close).get(K), "approved", 5), 3, "the gap is configurable");
  assert.equal(ev.independent(ev.fold(apart).get(K), "approved"), 3);
  const sameItem = [decision({ decidedAt: at(600) }), decision({ decidedAt: at(601) })].map(d => ({ ...d, itemId: "one-item", evidence: { ...d.evidence, itemId: "one-item" } }));
  assert.equal(ev.independent(ev.fold(sameItem).get(K), "approved"), 1, "one item counts once");
});

test("confidence decays; history doesn't", () => {
  const rec = ev.fold([decision({ decidedAt: at(0) }), decision({ decidedAt: at(1) })]).get(K);
  const before = ev.comparable(rec);
  const now = ev.confidence(rec, Date.parse(at(1)));
  const later = ev.confidence(rec, Date.parse(at(1 + 365)));
  assert.ok(later.approved < now.approved / 3, "a year on, under a 180-day half-life");
  assert.equal(ev.comparable(rec), before, "computing confidence changed nothing");
  assert.equal(ev.summarize(rec).approved, 2, "the count is history and stays");
  assert.ok(ev.confidence(rec, Date.parse(at(366)), 365).approved > later.approved, "the half-life is configurable");
});
