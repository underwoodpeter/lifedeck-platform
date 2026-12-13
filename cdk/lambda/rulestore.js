// Rules and suggestions in the intel table (Phase 2 Release C, steps 2c and
// 2d). What a rule is, the miner and the review: rules.js. Records under
// USER#<owner>, none with expiresAt, ever:
//
//   RULEV#<ruleId>#<000000n>   one immutable version (rules.js nextVersion),
//                              hash-chained to the one before
//   RULE#<ruleId>              the head: which version is current
//   RULEKEY#<patternKey>       which rule a pattern and action belong to, so
//                              mining twice can't make a second rule
//   RULEMINE                   when the miner last ran, and what it found
//   REAUTHCTX#<patternKey>     for the re-authorization review: where a
//                              pattern's items were filed and a few examples,
//                              copied from Inbox rows before they expire.
//                              Derived context, never evidence; erasable.
//
// Every change is one transaction: the new version (if it doesn't exist),
// the head (if it still points at the version the caller read), the key and
// the change's journal decision (journal.js decisionPut). Two writers can't
// both write version n+1; the loser gets a conflict and nothing of its
// change lands. Owner changes are journaled as the owner's decisions,
// mining as the system's. None is ever a vote, so none is evidence.
//
// Release C is suggestion-only: nothing here is read by planApproval or
// autoRun, and rules.js refuses promotion to active.
const { QueryCommand, GetItemCommand, UpdateItemCommand, PutItemCommand: PutItem, TransactWriteItemsCommand } = require("@aws-sdk/client-dynamodb");
const rules = require("./rules");
const guard = require("./guard");
const evidence = require("./evidence");
const { newId, isId } = require("./ids");
const { toAttr, fromAttr } = require("./journal");
const families = require("./families");
const instruments = require("./instruments");
const reconcile = require("./reconcile");

const OUTCOME = { propose: "proposed", refresh: "refreshed", withdraw: "withdrawn", author: "authored", accept: "accepted", modify: "modified",
  defer: "deferred", reject: "declined", retire: "retired", promote: "promoted", suspend: "suspended" };
const OWNER_CHANGES = ["accept", "modify", "defer", "reject", "retire", "promote", "suspend"];
const MINE_EVERY_MS = 3600 * 1000;

class HttpError extends Error { constructor(status, message, extra) { super(message); this.status = status; this.extra = extra; } }
const fail = (status, message, extra) => { throw new HttpError(status, message, extra); };
const pad = n => String(n).padStart(7, "0");
const iso = s => { if (s == null || s === "") return undefined; const t = Date.parse(s); if (!Number.isFinite(t)) fail(400, `not a date: ${s}`); return new Date(t).toISOString(); };
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const dayOf = s => { const d = new Date(s); return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`; };

function rulestore({ dynamo, table, owner, intel, accountLabels = async () => ({}), inboxRows = async () => new Map(), accounts = async () => [], cardsSeen = async () => [],
  instrumentList = async () => ({ list: [], version: 0 }) }) {
  const PK = { S: `USER#${owner}` };
  const item = (sk, obj) => ({ PK, SK: { S: sk }, ...toAttr(obj).M });
  const plain = it => { const { PK: _p, SK: _s, ...rest } = fromAttr({ M: it }); return rest; };
  const get = async sk => { const r = await dynamo.send(new GetItemCommand({ TableName: table, Key: { PK, SK: { S: sk } }, ConsistentRead: true })); return r.Item ? plain(r.Item) : null; };

  async function queryAll(prefix, { filter, values = {}, names } = {}) {
    const out = [];
    let ExclusiveStartKey;
    do {
      const r = await dynamo.send(new QueryCommand({ TableName: table, KeyConditionExpression: "PK = :pk AND begins_with(SK, :p)", ConsistentRead: true,
        ...(filter ? { FilterExpression: filter } : {}), ...(names ? { ExpressionAttributeNames: names } : {}),
        ExpressionAttributeValues: { ":pk": PK, ":p": { S: prefix }, ...values }, ExclusiveStartKey }));
      out.push(...(r.Items || []));
      ExclusiveStartKey = r.LastEvaluatedKey;
    } while (ExclusiveStartKey);
    return out;
  }

  // Every rule record: { heads, versions, keys, mine }.
  async function load() {
    const out = { heads: [], versions: [], keys: [], mine: null };
    for (const it of await queryAll("RULE")) {
      const sk = it.SK.S;
      if (sk.startsWith("RULEV#")) out.versions.push(plain(it));
      else if (sk.startsWith("RULEKEY#")) out.keys.push(plain(it));
      else if (sk.startsWith("RULE#")) out.heads.push(plain(it));
      else if (sk === "RULEMINE") out.mine = plain(it);
    }
    return out;
  }
  const latestByRule = versions => {
    const m = new Map();
    for (const v of versions) if (!m.has(v.ruleId) || m.get(v.ruleId).version < v.version) m.set(v.ruleId, v);
    return m;
  };
  const versionsOf = async ruleId => (await queryAll(`RULEV#${ruleId}#`)).map(plain).sort((a, b) => a.version - b.version);

  // The evidence index's live records, by pattern (derived, never evidence itself).
  async function evidenceRecords() {
    const gen = await intel.evidenceGeneration();
    if (!gen) return { gen: null, records: new Map() };
    const records = new Map((await queryAll(`EVID#${gen}#`)).map(plain).map(r => [r.historyKey, { historyKey: r.historyKey, approved: r.approved, rejected: r.rejected,
      refs: r.refs || [], builtThrough: r.builtThrough || "" }]));
    return { gen, records };
  }

  // The journal decisions behind these references, read one by one (a
  // decision's key is its decidedAt and id), for the firewall check.
  async function decisionsFor(refs) {
    const out = new Map();
    for (const r of refs) {
      if (out.has(r.decisionId)) continue;
      const d = await get(`DECISION#${r.at}#${r.decisionId}`);
      if (d) out.set(r.decisionId, d);
    }
    return out;
  }

  // ── One change ──────────────────────────────────────────────────────────
  async function change(ruleId, name, input, { actor, expectedVersion } = {}) {
    let prev = null;
    if (ruleId) {
      if (!isId(ruleId, "rul")) fail(400, "Not a rule id.");
      const vs = await versionsOf(ruleId);
      prev = vs[vs.length - 1] || null;
      if (!prev) fail(404, "No such rule.");
      if (expectedVersion == null && OWNER_CHANGES.includes(name)) fail(400, "expectedVersion is required.");
      if (expectedVersion != null && Number(expectedVersion) !== prev.version) fail(409, "This rule changed since you loaded it. Reload and try again.");
    }
    const id = ruleId || newId("rul");
    const now = new Date().toISOString();
    // Checked before anything is written, so a refused change records no decision.
    const trial = rules.nextVersion(prev, name, input, { ruleId: id, actor, decisionId: "d_check", now });
    if (!prev) {
      const taken = await get(`RULEKEY#${trial.patternKey}`);
      if (taken) fail(409, "There's already a rule for this pattern and action.", { ruleId: taken.ruleId });
    }
    let dec;
    try {
      dec = await intel.decisionPut({ action: `rule-${name}`, outcome: OUTCOME[name], actor, trusted: actor === "owner", category: "rules",
        details: { ruleId: id, version: trial.version, from: prev?.status || null, to: trial.status, origin: trial.origin, patternKey: trial.patternKey,
          scopeHash: trial.scopeHash, historyKey: trial.scope.historyKey, actionKind: trial.action.kind, note: trial.change.note } });
    } catch (err) {
      if (err.name === "CaptureOff") fail(409, "Decision capture is off, so rule changes can't be recorded. Turn capture back on first.");
      console.error("Journal unavailable, rule unchanged:", err.message);
      fail(503, "Couldn't record this change, so it wasn't made. Try again in a moment.");
    }
    const v = rules.nextVersion(prev, name, input, { ruleId: id, actor, decisionId: dec.decisionId, now: dec.decidedAt });
    const items = [
      { Put: { TableName: table, Item: item(`RULEV#${id}#${pad(v.version)}`, v), ConditionExpression: "attribute_not_exists(PK)" } },
      { Put: { TableName: table, Item: item(`RULE#${id}`, rules.headOf(v)),
        ...(prev ? { ConditionExpression: "#v = :n", ExpressionAttributeNames: { "#v": "version" }, ExpressionAttributeValues: { ":n": { N: String(prev.version) } } }
          : { ConditionExpression: "attribute_not_exists(PK)" }) } },
      { Put: dec.put },
    ];
    if (!prev || prev.patternKey !== v.patternKey) {
      items.push({ Put: { TableName: table, Item: item(`RULEKEY#${v.patternKey}`, { patternKey: v.patternKey, ruleId: id, createdAt: v.recordedAt }),
        ConditionExpression: "attribute_not_exists(PK)" } });
      if (prev) items.push({ Delete: { TableName: table, Key: { PK, SK: { S: `RULEKEY#${prev.patternKey}` } }, ConditionExpression: "ruleId = :r",
        ExpressionAttributeValues: { ":r": { S: id } } } });
    }
    try {
      await dynamo.send(new TransactWriteItemsCommand({ TransactItems: items }));
    } catch (err) {
      if (err.name === "TransactionCanceledException") fail(409, prev ? "This rule changed meanwhile. Reload and try again." : "Another rule for this pattern was just written. Reload.");
      throw err;
    }
    return v;
  }

  // ── Mining ──────────────────────────────────────────────────────────────
  // From the 5-minute scheduled run at most hourly (scheduled: true), or now
  // when you ask. Writes candidates, refreshes and withdrawals only.
  async function mine({ scheduled = false } = {}) {
    const startedAt = new Date().toISOString();
    if (scheduled) {
      try {
        await dynamo.send(new UpdateItemCommand({ TableName: table, Key: { PK, SK: { S: "RULEMINE" } }, UpdateExpression: "SET lastStartedAt = :now",
          ConditionExpression: "attribute_not_exists(lastStartedAt) OR lastStartedAt < :since",
          ExpressionAttributeValues: { ":now": { S: startedAt }, ":since": { S: new Date(Date.now() - MINE_EVERY_MS).toISOString() } } }));
      } catch (err) {
        if (err.name === "ConditionalCheckFailedException") return { skipped: "ran within the hour" };
        throw err;
      }
    }
    const { gen, records } = await evidenceRecords();
    if (!gen) return { skipped: "no evidence index yet" };
    const cfg = await intel.config();
    const decisions = await decisionsFor([...records.values()].flatMap(r => r.refs));
    const { versions } = await load();
    const byKey = new Map([...latestByRule(versions).values()].map(v => [v.patternKey, v]));
    const { ops, report } = rules.mine({ records: [...records.values()], decisions, rules: byKey, labels: await accountLabels().catch(() => ({})),
      config: { minAgreeing: cfg.ruleMinAgreeing, independenceGapMinutes: cfg.independenceGapMinutes }, generation: gen });
    const wrote = { propose: 0, refresh: 0, withdraw: 0 }, errors = [];
    for (const op of ops) {
      try {
        await change(op.ruleId || null, op.op, { scope: op.scope, action: op.action, evidence: op.evidence, explanation: op.explanation, note: op.note },
          { actor: "system:miner", expectedVersion: op.expectedVersion });
        wrote[op.op]++;
      } catch (err) { errors.push(`${op.op} ${op.ruleId || op.scope?.historyKey}: ${err.message}`); }
    }
    const result = { generation: gen, ...report, wrote, errors: errors.slice(0, 10), startedAt, finishedAt: new Date().toISOString() };
    await dynamo.send(new UpdateItemCommand({ TableName: table, Key: { PK, SK: { S: "RULEMINE" } }, UpdateExpression: "SET lastRun = :r",
      ExpressionAttributeValues: { ":r": toAttr(result) } }));
    if (ops.length || errors.length) console.log("Rules mined:", JSON.stringify(result));
    return result;
  }

  // ── Reads ───────────────────────────────────────────────────────────────
  // What the evidence says about a rule now (read time; not part of history).
  function evidenceNow(v, records, decisions, cfg) {
    const rec = records.get(v.scope.historyKey);
    if (!rec) return { standing: 0, supported: false, independent: 0, agreeing: 0, lastContradiction: null, confidence: { approved: 0, rejected: 0 } };
    const { votes, undone } = decisions ? rules.verifiedRefs(rec, decisions) : { votes: rec.refs.filter(r => !r.superseded), undone: rec.refs.filter(r => r.superseded) };
    const key = `${v.action.kind}|${v.action.target?.id || ""}`;
    const a = rules.analyze(votes, undone, { minAgreeing: cfg.ruleMinAgreeing, independenceGapMinutes: cfg.independenceGapMinutes }).find(x => x.key === key);
    return { standing: votes.length, undone: undone.length, supported: !!a?.supported, independent: a?.independent.length || 0, agreeing: a?.agreeing || 0,
      lastContradiction: a?.lastContradiction || null, confidence: evidence.confidence(rec, Date.now(), cfg.halfLifeDays) };
  }

  const summaryOf = (v, first, count, ev) => ({ ruleId: v.ruleId, version: v.version, versions: count, status: v.status, origin: v.origin, scope: v.scope, action: v.action,
    riskClass: v.riskClass, validFrom: v.validFrom, validTo: v.validTo, recordedAt: v.recordedAt, createdAt: first, explanation: v.explanation, evidence: v.evidence,
    change: v.change, reauth: v.reauth, authorization: rules.authorization(v), evidenceNow: ev });

  async function overview() {
    const [{ versions, mine: mined }, { records }, cfg] = await Promise.all([load(), evidenceRecords(), intel.config()]);
    const latest = latestByRule(versions);
    const first = new Map(), count = new Map();
    for (const v of versions) {
      if (v.version === 1) first.set(v.ruleId, v.recordedAt);
      count.set(v.ruleId, (count.get(v.ruleId) || 0) + 1);
    }
    const all = [...latest.values()].map(v => summaryOf(v, first.get(v.ruleId), count.get(v.ruleId), evidenceNow(v, records, null, cfg)))
      .sort((a, b) => b.recordedAt.localeCompare(a.recordedAt));
    return { suggestions: all.filter(r => r.status === "candidate"), deferred: all.filter(r => r.status === "deferred"),
      rules: all.filter(r => !["candidate", "deferred"].includes(r.status)),
      review: await review(latest, records),
      config: { minAgreeing: Math.max(rules.DEFAULTS.minAgreeing, cfg.ruleMinAgreeing || 0), independenceGapMinutes: cfg.independenceGapMinutes, halfLifeDays: cfg.halfLifeDays },
      activation: rules.ACTIVATION_ENABLED, actions: rules.ACTIONS, mined: mined?.lastRun || null };
  }

  // The one-time re-authorization review, with each pattern's trusted
  // evidence beside it (which is usually none: legacy decisions never count).
  async function review(latest, records) {
    latest ||= latestByRule((await load()).versions);
    records ||= (await evidenceRecords()).records;
    const auto = await automaticDecisions();
    const byKey = new Map([...latest.values()].map(v => [v.patternKey, v]));
    const contexts = new Map((await queryAll("REAUTHCTX#")).map(plain).map(c => [c.patternKey, c]));
    const out = rules.reauthPatterns(auto, byKey, contexts);
    for (const g of [...out.patterns, ...out.recognized]) {
      const rec = records.get(g.historyKey);
      g.trusted = rec ? { approved: rec.approved, rejected: rec.rejected } : { approved: 0, rejected: 0 };
    }
    const decided = out.patterns.filter(g => g.decision).length;
    return { ...out, summary: { patterns: out.patterns.length, decided, waiting: out.patterns.length - decided, automaticDecisions: auto.length } };
  }

  const automaticDecisions = async () =>
    (await queryAll("DECISION#", { filter: "#a = :a", names: { "#a": "actor" }, values: { ":a": { S: "automatic" } } })).map(plain);

  // Snapshot each pattern's destinations and examples from the Inbox rows
  // still there (hourly with mining, and on request), so the review keeps
  // them after the rows expire. Writes only REAUTHCTX# records.
  async function prepareReview() {
    const [auto, rows, labels] = await Promise.all([automaticDecisions(), inboxRows(), accountLabels().catch(() => ({}))]);
    const { patterns } = rules.reauthPatterns(auto);
    const old = new Map((await queryAll("REAUTHCTX#")).map(plain).map(c => [c.patternKey, c]));
    let written = 0, found = 0;
    for (const g of patterns) {
      const ctx = rules.reviewContext(g.decisions, rows, labels);
      found += ctx.found;
      const prev = old.get(g.key);
      const next = rules.mergeContext(prev, ctx);
      const same = (a, b) => JSON.stringify([a.found, a.destinations, a.examples, a.assigned]) === JSON.stringify([b.found, b.destinations, b.examples, b.assigned]);
      if (prev && same(prev, next)) continue;
      if (!prev && !ctx.found) continue;
      await dynamo.send(new PutItem({ TableName: table, Item: item(`REAUTHCTX#${g.key}`, { ...next, historyKey: g.historyKey, autoKind: g.autoKind, patternKey: g.key,
        derived: true, preparedAt: new Date().toISOString() }) }));
      written++;
    }
    return { patterns: patterns.length, itemsFound: found, written };
  }

  // ── Consolidated review (Release C.1, families.js) ──────────────────────
  // One card per family: the historical patterns it covers (each decision's
  // family snapshotted while its Inbox row said what automation did), with
  // counts, destinations, examples and how many earlier dismissals were
  // automatic; the patterns that span families (conflicts); your decision.
  async function familyReview() {
    const [all, { versions }, accts, cards] = await Promise.all([queryAll("DECISION#").then(xs => xs.map(plain)), load(), accounts().catch(() => []), cardsSeen().catch(() => [])]);
    const auto = all.filter(d => d.actor === "automatic" && d.evidence?.historyKey);
    const contexts = new Map((await queryAll("REAUTHCTX#")).map(plain).map(c => [c.patternKey, c]));
    const manualRejections = new Map(), autoRejections = new Map();
    for (const d of all) if (d.outcome === "rejected" && d.evidence?.historyKey) {
      const m = d.actor === "automatic" ? autoRejections : manualRejections;
      m.set(d.evidence.historyKey, (m.get(d.evidence.historyKey) || 0) + 1);
    }
    const { patterns } = rules.reauthPatterns(auto, new Map(), contexts);
    const cards_ = new Map(families.FAMILIES.map(f => [f.id, { ...f, patterns: [], decisions: 0, conflicts: [], automaticDismissals: 0, ownDismissals: 0 }]));
    for (const g of patterns) {
      const by = {};
      for (const d of g.decisions) { const fam = g.context?.assigned?.[d.decisionId] || families.familyOf(d, null); by[fam] = (by[fam] || 0) + 1; }
      for (const [fam, n] of Object.entries(by)) {
        const c = cards_.get(fam);
        const ids = new Set(g.decisions.filter(d => (g.context?.assigned?.[d.decisionId] || families.familyOf(d, null)) === fam).map(d => d.decisionId));
        c.patterns.push({ historyKey: g.historyKey, autoKind: g.autoKind, count: n, of: g.count, first: g.first, last: g.last, domain: g.domain, sender: g.sender, merchant: g.merchant,
          vendor: g.vendor, institution: families.institutionOf(g.historyKey), destinations: g.context?.destinations || [],
          examples: (g.context?.examples || []).filter(x => ids.has(x.decisionId)), alsoIn: Object.keys(by).filter(x => x !== fam) });
        c.decisions += n;
        if (Object.keys(by).length > 1) c.conflicts.push({ historyKey: g.historyKey, autoKind: g.autoKind, families: by });
        if (g.autoKind === "dismiss") { c.automaticDismissals += autoRejections.get(g.historyKey) || 0; c.ownDismissals += manualRejections.get(g.historyKey) || 0; }
      }
    }
    // Same key, different actions (a pattern seen with two automatic kinds).
    const kinds = new Map();
    for (const g of patterns) kinds.set(g.historyKey, [...(kinds.get(g.historyKey) || []), g.autoKind]);
    const latest = latestByRule(versions);
    // A family-wide rule, and every per-subject rule (a card, a credit
    // account, a subscription line, a loyalty member account).
    const ruleOf = id => [...latest.values()].find(v => v.scope?.family === id && !v.scope.subject) || null;
    const rulesOf = id => [...latest.values()].filter(v => v.scope?.family === id && v.scope.subject);
    return { families: [...cards_.values()].map(c => ({ ...c, patterns: c.patterns.sort((a, b) => b.count - a.count),
      conflicts: [...c.conflicts, ...c.patterns.filter(p => (kinds.get(p.historyKey) || []).length > 1).map(p => ({ historyKey: p.historyKey, autoKind: p.autoKind, actions: kinds.get(p.historyKey) }))],
      rule: ruleOf(c.id), rules: rulesOf(c.id) })),
      totals: { patterns: patterns.length, decisions: auto.length }, accounts: accts, cards, layers: families.LAYERS, mandatory: families.MANDATORY };
  }

  // What a per-subject family's decision is for, checked against LifeDeck's
  // own records: a card and a credit account in the instrument registry
  // (instruments.js), a subscription line on its account (and whether its
  // provider has a reconciliation adapter), a loyalty member account.
  async function verifySubject(f, body) {
    const subject = String(body.subject || "").trim();
    if (!f.scopeBy || !subject) return null;
    const at = new Date().toISOString();
    if (f.scopeBy === "instrument" || f.scopeBy === "creditAccount") {
      const { list, version } = await instrumentList();
      if (f.scopeBy === "instrument") {
        const i = list.find(x => x.id === subject && x.type === "credit_card") || fail(400, "No registered credit card with that id.");
        return { type: "instrument", id: i.id, institution: i.institution, product: i.product, last4: i.last4, holder: i.holder, form: i.form || "physical",
          postsAs: instruments.postsAs(list, i), creditAccount: i.creditAccount, purpose: i.purpose || null, label: instruments.cardLabel(i),
          verified: { at, how: `instrument registry v${version}: ${instruments.cardLabel(i)}, ${i.holder}, posts as ··${instruments.postsAs(list, i)}` } };
      }
      const [accountId, ...rest] = subject.split("|");
      const line = rest.join("|");
      const all = instruments.creditAccounts(list);
      const ca = all.find(a => a.accountId === accountId && a.line === line) || fail(400, "No registered credit account with that account and line.");
      // Two lines on one card-payment account are two liabilities: no card on both.
      if (all.some(a => a !== ca && a.instruments.some(id => ca.instruments.includes(id)))) fail(409, "A card in this credit account is on another one too; fix the registry first.");
      const acct = (await accounts()).find(a => a.id === accountId && a.cardPayments) || fail(400, "That credit account's card-payment account doesn't exist.");
      return { type: "credit-account", id: subject, accountId, line, instruments: ca.instruments, label: `${acct.label} ${line}`,
        destination: { accountId, line }, verified: { at, how: `instrument registry v${version}: ${line} on ${acct.label}, ${ca.instruments.length} instrument(s), one liability` } };
    }
    if (f.scopeBy === "subscription") {
      const [accountId, ...rest] = subject.split("|");
      const line = rest.join("|");
      // Money in (an income account, Apple App Revenue) is never a subscription.
      const acct = (await accounts()).find(a => a.id === accountId && a.type === "utility_account" && !a.cardPayments && a.direction !== "income") || fail(400, "No subscription account with that id.");
      if (!(acct.billLines || []).includes(line)) fail(400, `No line "${line}" on ${acct.label}.`);
      const adapter = reconcile.adapterFor(acct);
      return { type: "subscription", id: subject, accountId, line, adapter: adapter?.id || null, label: `${acct.label} · ${line}`,
        verified: { at, how: `${line} is a line on ${acct.label}; ${adapter ? `reconciled by the ${adapter.id} adapter` : "no reconciliation adapter for this provider"}` } };
    }
    const acct = (await accounts()).find(a => a.id === subject && (a.type === "loyalty_account" || a.type === "document")) || fail(400, "No loyalty member account with that id.");
    return { type: "account", id: acct.id, label: acct.label, verified: { at, how: `member account ${acct.label} exists` } };
  }

  // A routing family's other identities (R2, R3), checked against
  // LifeDeck's own records: a card by its last four in your card ledger, an
  // account by its id.
  async function verifyIdentities(body) {
    const out = {};
    const accts = await accounts();
    const cards = await cardsSeen();
    const at = new Date().toISOString();
    for (const [need, x] of Object.entries(body.identities || {})) {
      if (!x || !["source", "destination"].includes(need)) continue;
      if (x.type === "card") {
        // Issuer + card account + product + last four, each checked; never
        // the last four alone.
        const last4 = String(x.last4 || "").replace(/\D/g, "");
        const card = cards.find(c => c.last4 === last4);
        if (!card) fail(400, `No card ending ${last4 || "?"} in your card ledger.`);
        const institution = String(x.institution || body.conditions?.institution || "").trim().toLowerCase();
        if (!institution) fail(400, "Name the card's issuer.");
        const acct = accts.find(a => a.id === x.accountId);
        if (!acct?.cardPayments) fail(400, "Choose the card's account (the one its payments are filed to).");
        const product = String(x.product || "").trim();
        if (!product || !(acct.lines || []).includes(product)) fail(400, `Choose the card's product as it appears on ${acct.label} (${(acct.lines || []).join(", ") || "no lines yet"}).`);
        out[need] = { type: "card", institution, accountId: acct.id, id: acct.id, product, last4, holders: card.holders, label: `${acct.label} ${product} ··${last4}`,
          verified: { at, how: `${card.rows} card-ledger rows end ${last4}; ${product} is a line on ${acct.label}; issuer ${institution}` } };
      } else {
        const acct = accts.find(a => a.id === x.id);
        if (!acct) fail(400, "That account doesn't exist.");
        out[need] = { type: "account", id: acct.id, label: acct.label, verified: { at, how: `account ${acct.label} exists (${acct.type})` } };
      }
    }
    return out;
  }

  // Your decision on one family: authorize (suggestion-only until Release
  // D), suggestion only (never promotable), or reject. A new version and its
  // journal decision, as for every rule.
  async function authorFamily(id, body) {
    const f = families.BY_ID.get(id) || fail(404, "No such proposed rule.");
    const identities = body.mode === "authorize" || body.identities ? await verifyIdentities(body) : {};
    const subject = await verifySubject(f, body);
    if (subject) identities.subject = subject;
    const chk = families.checkAuthoring(f, { ...body, identities });
    if (chk.errors.length) fail(400, chk.errors.join("; "));
    const clip = (v, n = 80) => v == null || v === "" ? null : String(v).slice(0, n);
    const cond = body.conditions || {};
    // A per-subject rule is bound by its subject; conditions only narrow the rest.
    const conditions = { institution: identities.source?.institution || clip(cond.institution), last4: identities.source?.last4 || clip(cond.last4, 4),
      product: identities.source?.product || null, merchant: clip(cond.merchant), payee: clip(cond.payee),
      messageClass: clip(cond.messageClass, 40) };
    const exceptions = (Array.isArray(body.exceptions) ? body.exceptions : []).slice(0, 20).map(e => ({ note: clip(e.note, 200), merchant: clip(e.merchant), last4: clip(e.last4, 4),
      handling: ["manual", "suggest", "exclude"].includes(e.handling) ? e.handling : "manual" }));
    const review = await familyReview();
    const card = review.families.find(x => x.id === id);
    const day = dayOf(new Date().toISOString());
    const what = subject ? ` for ${subject.label}` : "";
    const verb = body.mode === "reject" ? "rejected" : body.mode === "suggestion" ? "kept as a suggestion only" : "authorized as a suggestion (no authority to act: that needs a Release D promotion)";
    const input = { scope: { family: id, subject: subject?.id || null }, action: { kind: f.action }, conditions, exclusions: chk.exclusions, exceptions, attention: chk.attention, limits: chk.limits,
      identities, promotable: body.mode === "authorize", note: body.note,
      reauth: { family: id, patterns: card.patterns.length, automaticDecisions: card.decisions, evidence: "context only: automatic and legacy decisions are never evidence" },
      explanation: { text: `You ${verb} this rule${what} on ${day}. It covers ${card.patterns.length} earlier patterns (${card.decisions} automatic decisions), shown as context and never counted as evidence.`, refs: [], generatedBy: "owner" } };
    const cur = subject ? card.rules.find(r => r.scope.subject === subject.id) || null : card.rule;
    if (!cur) return change(null, body.mode === "reject" ? "reject" : "author", input, { actor: "owner" });
    if (body.mode === "reject" && cur.status === "rejected") fail(409, "Already rejected.");
    if (body.mode === "reject" && cur.status === "suggested") return change(cur.ruleId, "retire", { note: body.note }, { actor: "owner", expectedVersion: body.expectedVersion });
    return change(cur.ruleId, body.mode === "reject" ? "reject" : "modify", input, { actor: "owner", expectedVersion: body.expectedVersion });
  }

  // What the authorized family rules would do with the Inbox rows still
  // there (suggestion only): by family, how many would be suggested, left
  // to you (no rule, a floor, a conflict, over a limit) or excluded.
  async function familyPreview() {
    const [rows, { versions }, { list }] = await Promise.all([inboxRows(), load(), instrumentList()]);
    const live = [...latestByRule(versions).values()].filter(v => v.scope?.family);
    const auto = (await automaticDecisions());
    const out = {};
    for (const d of auto) {
      const r = rows.get(d.itemId);
      const family = families.familyOf(d, r);
      const c = r ? guard.classify({ title: r.title, source_email_subject: r.subject }, { title: r.title }) : { floor: null, uncertain: false };
      const institution = families.institutionOf(d.evidence.historyKey), last4 = families.last4Of(r);
      const m = families.matchRules({ family, floor: c.floor, uncertain: c.uncertain, institution, last4, subject: families.subjectOf(family, { last4, institution }, list),
        amount: r?.amount ?? null }, live);
      const o = out[family] ||= { suggest: 0, "suggest-only": 0, manual: 0, conflict: 0 };
      o[m.conflict ? "conflict" : m.result]++;
    }
    return { rules: live.length, byFamily: out };
  }

  // One rule: every version, the version in force at a point in time (as
  // known then), and history, confidence and authorization kept apart.
  async function detail(ruleId, qs = {}) {
    if (!isId(ruleId, "rul")) fail(400, "Not a rule id.");
    const versions = await versionsOf(ruleId);
    if (!versions.length) fail(404, "No such rule.");
    const cur = versions[versions.length - 1];
    const [{ records }, cfg] = await Promise.all([evidenceRecords(), intel.config()]);
    const rec = records.get(cur.scope.historyKey);
    const decisions = rec ? await decisionsFor(rec.refs) : new Map();
    const asOf = rules.ruleAt(versions, { validAt: iso(qs.validAt), knownAt: iso(qs.knownAt) });
    return { ruleId, current: summaryOf(cur, versions[0].recordedAt, versions.length, evidenceNow(cur, records, decisions, cfg)), versions,
      asOf: { validAt: iso(qs.validAt) || null, knownAt: iso(qs.knownAt) || null, version: asOf.version, status: asOf.status, inForce: asOf.inForce },
      history: { versions: versions.length, firstRecordedAt: versions[0].recordedAt, evidence: cur.evidence },
      confidence: evidenceNow(cur, records, decisions, cfg).confidence, authorization: rules.authorization(cur) };
  }

  // Integrity of every rule record (also run against a restored table).
  async function verify() {
    const { heads, versions, keys } = await load();
    const decisionIds = new Set((await queryAll("DECISION#", { filter: "#c = :c", names: { "#c": "category" }, values: { ":c": { S: "rules" } } })).map(it => it.decisionId?.S));
    return rules.verifyRules({ heads, versions, keys, decisionIds });
  }

  // ── Owner requests ──────────────────────────────────────────────────────
  // The scope and action a request asks for, merged over the current ones.
  const merged = (prev, body) => ({ scope: { ...prev.scope, ...(body.scope || {}), historyKey: body.scope?.historyKey || prev.scope.historyKey },
    action: body.action ? { kind: body.action.kind || prev.action.kind, target: body.action.target === undefined ? prev.action.target : body.action.target } : prev.action });

  async function handle(method, path, body, qs) {
    try {
      const rest = path.replace(/^.*\/pending\/rules\/?/, "");
      const [first, second] = rest.split("/").filter(Boolean).map(decodeURIComponent);
      if (method === "GET" && !first) return { status: 200, body: await overview() };
      if (method === "GET" && first === "verify") return { status: 200, body: await verify() };
      if (method === "GET" && first && first !== "families" && !second) return { status: 200, body: await detail(first, qs) };
      if (method === "POST" && first === "mine") return { status: 200, body: await mine() };
      if (method === "GET" && first === "families" && !second) return { status: 200, body: await familyReview() };
      if (method === "GET" && first === "families" && second === "preview") return { status: 200, body: await familyPreview() };
      if (method === "POST" && first === "families" && second) return { status: 200, body: await authorFamily(second, body) };
      if (method === "POST" && first === "prepare-review") return { status: 200, body: await prepareReview() };
      if (method === "POST" && !first) {
        const explanation = { text: `You wrote this rule on ${dayOf(new Date().toISOString())}.`, refs: [], generatedBy: "owner" };
        return { status: 201, body: await change(null, "author", { scope: body.scope, action: body.action, note: body.note, validFrom: iso(body.validFrom), explanation },
          { actor: "owner" }) };
      }
      if (method === "POST" && first && OWNER_CHANGES.includes(second)) {
        const versions = isId(first, "rul") ? await versionsOf(first) : [];
        const prev = versions[versions.length - 1] || fail(404, "No such rule.");
        const input = { note: body.note, validFrom: iso(body.validFrom), validTo: iso(body.validTo),
          ...(second === "modify" ? merged(prev, body) : {}) };
        return { status: 200, body: await change(first, second, input, { actor: "owner", expectedVersion: body.expectedVersion }) };
      }
      return { status: 404, body: { error: "Not found" } };
    } catch (err) {
      if (err instanceof HttpError || err instanceof rules.RuleError) return { status: err.status, body: { error: err.message, ...(err.extra || {}) } };
      console.error("Rules error:", err);
      return { status: 500, body: { error: err.message } };
    }
  }

  return { handle, change, mine, prepareReview, overview, review, familyReview, authorFamily, familyPreview, detail, verify, load };
}

module.exports = { rulestore, HttpError, OUTCOME };
