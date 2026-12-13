// Release D records in the intel table (shadow only; execution.js decides).
// Only the pending Lambda writes them. None is evidence, none carries
// expiresAt, and none is read by planning, the evidence index or the miner.
//
//   GRANT#<grantId>             an execution authorization in shadow mode: the
//                               owner's journaled decision, bound to one rule
//                               version (ruleId, version, hash), with its
//                               ceiling, usage limits and expiry
//   USE#<grantId>#D|M#<period>  usage counters (n, amount) per day and month,
//                               simulated grants included; reserved atomically
//   RES#<grantId>#<planId>      one reservation per planned execution: the
//                               same plan is never counted twice
//   EXEC#<itemId>               what the rules would do with an Inbox item
//                               (rewritten only when the plan changes)
//   SUSP#<ruleId>#<at>#<decisionId>
//                               a suspension, from the owner's undo or
//                               contradiction, dated at that decision
//   RESUME#<ruleId>#<at>        the owner lifted the suspensions recorded before <at>
//   EXECCONF#<ruleId>           the owner's latest explicit confirmation of
//                               what the rule proposed (resets decay)
//   EXECCURSOR                  how far owner decisions have been checked
//   EXECOBS                     when the observation period began (the owner's decision)
const { QueryCommand, GetItemCommand, PutItemCommand, TransactWriteItemsCommand } = require("@aws-sdk/client-dynamodb");
const { toAttr, fromAttr } = require("./journal");
const { newId, isId } = require("./ids");
const execution = require("./execution");
const families = require("./families");
const evidence = require("./evidence");

class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
const fail = (status, message) => { throw new HttpError(status, message); };

function execstore({ dynamo, table, owner, intel, rules, controls = async () => ({}), halfLifeDays = async () => evidence.DEFAULTS.halfLifeDays }) {
  const PK = { S: `USER#${owner}` };
  const item = (sk, obj) => ({ PK, SK: { S: sk }, ...toAttr(obj).M });
  const plain = it => { const { PK: _p, SK: _s, ...rest } = fromAttr({ M: it }); return rest; };
  const get = async sk => { const r = await dynamo.send(new GetItemCommand({ TableName: table, Key: { PK, SK: { S: sk } }, ConsistentRead: true })); return r.Item ? plain(r.Item) : null; };
  async function queryAll(prefix) {
    const out = [];
    let ExclusiveStartKey;
    do {
      const r = await dynamo.send(new QueryCommand({ TableName: table, KeyConditionExpression: "PK = :pk AND begins_with(SK, :p)", ConsistentRead: true,
        ExpressionAttributeValues: { ":pk": PK, ":p": { S: prefix } }, ExclusiveStartKey }));
      out.push(...(r.Items || []));
      ExclusiveStartKey = r.LastEvaluatedKey;
    } while (ExclusiveStartKey);
    return out.map(plain);
  }

  // The family rules as they stand: the latest version of each, by rule.
  async function ruleState() {
    const { heads, versions } = await rules.load();
    const latest = new Map();
    for (const v of versions) if (!latest.has(v.ruleId) || latest.get(v.ruleId).version < v.version) latest.set(v.ruleId, v);
    const fam = [...latest.values()].filter(v => v.scope?.family);
    return { heads: new Map(fam.map(v => [v.ruleId, v])), rules: fam, headCount: heads.length };
  }

  // ── Grants (the owner's decisions) ───────────────────────────────────────
  async function journaled(action, outcome, details, extra) {
    let dec;
    try { dec = await intel.decisionPut({ action, outcome, actor: "owner", trusted: true, category: "execution", details }); }
    catch (err) {
      if (err.name === "CaptureOff") fail(409, "Decision capture is off, so this can't be recorded. Turn capture back on first.");
      fail(503, "Couldn't record this decision, so nothing changed. Try again in a moment.");
    }
    try { await dynamo.send(new TransactWriteItemsCommand({ TransactItems: [{ Put: dec.put }, ...extra(dec)] })); }
    catch (err) { if (err.name === "TransactionCanceledException") fail(409, "This changed meanwhile. Reload and try again."); throw err; }
    return dec;
  }

  async function grant(ruleId, body = {}) {
    if (!isId(ruleId, "rul")) fail(400, "Not a rule id.");
    const { heads } = await ruleState();
    const head = heads.get(ruleId);
    const errors = execution.checkGrant(body, head);
    if (errors.length) fail(body.mode === "live" ? 403 : 400, errors.join("; "));
    const l = body.limits;
    const g = { grantId: newId("grt"), mode: "shadow", status: "shadow", ruleId, version: head.version, hash: head.hash, family: head.scope.family, subject: head.scope.subject || null,
      limits: { amountMax: l.amountMax != null ? Number(l.amountMax) : null, perDay: l.perDay, perMonth: l.perMonth, amountPerMonth: l.amountPerMonth != null ? Number(l.amountPerMonth) : null },
      authorizationExpiresAt: new Date(Date.parse(body.authorizationExpiresAt)).toISOString(), note: body.note ? String(body.note).slice(0, 400) : null,
      basis: head.identities?.subject ? { subject: head.identities.subject.id, label: head.identities.subject.label } : null };
    const dec = await journaled("execution-grant", "granted", { grantId: g.grantId, ruleId, version: g.version, mode: "shadow", limits: g.limits, authorizationExpiresAt: g.authorizationExpiresAt },
      d => [{ Put: { TableName: table, Item: item(`GRANT#${g.grantId}`, { ...g, grantedAt: d.decidedAt, confirmedAt: d.decidedAt, decisionId: d.decisionId, live: false }),
        ConditionExpression: "attribute_not_exists(PK)" } }]);
    return { ...g, grantedAt: dec.decidedAt, decisionId: dec.decisionId, live: false };
  }

  async function revoke(grantId, body = {}) {
    const g = await get(`GRANT#${grantId}`) || fail(404, "No such grant.");
    if (g.status === "revoked") fail(409, "Already revoked.");
    await journaled("execution-revoke", "revoked", { grantId, ruleId: g.ruleId, note: body.note || null },
      d => [{ Put: { TableName: table, Item: item(`GRANT#${grantId}`, { ...g, status: "revoked", revokedAt: d.decidedAt, revokedBy: d.decisionId }),
        ConditionExpression: "#s <> :r", ExpressionAttributeNames: { "#s": "status" }, ExpressionAttributeValues: { ":r": { S: "revoked" } } } }]);
    return { grantId, status: "revoked" };
  }

  // Lifting a rule's suspensions is the owner's own decision; nothing else does it.
  async function resume(ruleId, body = {}) {
    if (!isId(ruleId, "rul")) fail(400, "Not a rule id.");
    const active = (await suspensions()).get(ruleId) || fail(409, "That rule isn't suspended.");
    const dec = await journaled("execution-resume", "resumed", { ruleId, suspendedAt: active.at, note: body.note || null },
      d => [{ Put: { TableName: table, Item: item(`RESUME#${ruleId}#${d.decidedAt}`, { ruleId, at: d.decidedAt, decisionId: d.decisionId }) } }]);
    return { ruleId, resumedAt: dec.decidedAt };
  }

  // ── Suspensions and confirmations ────────────────────────────────────────
  // The earliest suspension after the latest resume, by rule.
  async function suspensions() {
    const [s, r] = await Promise.all([queryAll("SUSP#"), queryAll("RESUME#")]);
    const resumed = new Map();
    for (const x of r) if (!resumed.has(x.ruleId) || resumed.get(x.ruleId) < x.at) resumed.set(x.ruleId, x.at);
    const out = new Map();
    for (const x of s.sort((a, b) => a.at.localeCompare(b.at))) {
      // A resume lifts every suspension recorded before it.
      if (resumed.has(x.ruleId) && (x.recordedAt || x.at) <= resumed.get(x.ruleId)) continue;
      if (!out.has(x.ruleId)) out.set(x.ruleId, x);
    }
    return out;
  }

  // New explicit owner decisions on items the rules would have handled: an
  // undo or a different decision suspends the rule from that decision's own
  // time; agreeing confirms it (resets its decay). Automatic and legacy
  // decisions are skipped: they never count either way.
  async function noteDecisions() {
    const cursor = (await get("EXECCURSOR"))?.through || "";
    const decisions = (await queryAll("DECISION#")).filter(d => d.decidedAt > cursor && d.actor === "owner" && d.authority?.level === "explicit" && d.itemId);
    if (!decisions.length) return { checked: 0, suspended: 0, confirmed: 0 };
    const records = await queryAll("EXEC#");
    const susp = execution.suspensionsFrom(records, decisions);
    for (const s of susp) {
      try { await dynamo.send(new PutItemCommand({ TableName: table, Item: item(`SUSP#${s.ruleId}#${s.at}#${s.decisionId}`, { ...s, recordedAt: new Date().toISOString() }), ConditionExpression: "attribute_not_exists(PK)" })); }
      catch (err) { if (err.name !== "ConditionalCheckFailedException") throw err; }
    }
    let confirmed = 0;
    const byItem = new Map(records.map(r => [r.itemId, r]));
    for (const d of decisions) {
      const rec = byItem.get(d.itemId);
      if (!rec || execution.judge(rec, d) !== "confirms") continue;
      for (const l of rec.layers || []) if (l.ruleId) {
        const cur = await get(`EXECCONF#${l.ruleId}`);
        if (cur?.at >= d.decidedAt) continue;
        await dynamo.send(new PutItemCommand({ TableName: table, Item: item(`EXECCONF#${l.ruleId}`, { ruleId: l.ruleId, at: d.decidedAt, decisionId: d.decisionId }) }));
        confirmed++;
      }
    }
    const through = decisions.map(d => d.decidedAt).sort().pop();
    await dynamo.send(new PutItemCommand({ TableName: table, Item: item("EXECCURSOR", { through }) }));
    return { checked: decisions.length, suspended: susp.length, confirmed };
  }

  // ── Usage, reserved atomically ───────────────────────────────────────────
  // One reservation per (grant, plan): the reservation record and both
  // counters in one transaction, each counter conditional on its limit, so
  // concurrent items can never together pass a limit and the same plan is
  // never counted twice.
  async function reserve(r, planId, at) {
    const { day, month } = execution.periodsOf(at);
    const amt = Math.abs(Number(r.amount) || 0);
    const l = r.limits;
    const counter = (sk, max, amountMax) => ({ Update: { TableName: table, Key: { PK, SK: { S: sk } },
      UpdateExpression: "SET grantId = :g ADD n :one, amount :a",
      ConditionExpression: amountMax != null ? "(attribute_not_exists(n) OR n < :max) AND (attribute_not_exists(amount) OR amount <= :room)" : "attribute_not_exists(n) OR n < :max",
      ExpressionAttributeValues: { ":g": { S: r.grantId }, ":one": { N: "1" }, ":a": { N: String(amt) }, ":max": { N: String(max) },
        ...(amountMax != null ? { ":room": { N: String(amountMax - amt) } } : {}) } } });
    if (l.amountPerMonth != null && amt > l.amountPerMonth) return { ok: false, why: `over ${l.amountPerMonth} a month` };
    try {
      await dynamo.send(new TransactWriteItemsCommand({ TransactItems: [
        { Put: { TableName: table, Item: item(`RES#${r.grantId}#${planId}`, { grantId: r.grantId, ruleId: r.ruleId, planId, amount: amt, at }), ConditionExpression: "attribute_not_exists(PK)" } },
        counter(`USE#${r.grantId}#D#${day}`, l.perDay, null),
        counter(`USE#${r.grantId}#M#${month}`, l.perMonth, l.amountPerMonth)] }));
      return { ok: true };
    } catch (err) {
      if (err.name !== "TransactionCanceledException") throw err;
      if (await get(`RES#${r.grantId}#${planId}`)) return { ok: true, duplicate: true };
      return { ok: false, why: `${r.ruleId}: a usage limit (${l.perDay} a day, ${l.perMonth} a month${l.amountPerMonth != null ? `, ${l.amountPerMonth} a month in amount` : ""})` };
    }
  }

  // ── The shadow run ───────────────────────────────────────────────────────
  // items: [{ item, plan, raw, cls, fams }] from pending.js. Never touches
  // the Inbox, the main table or notifications.
  async function run(items, { now = new Date().toISOString(), changedFor = () => null } = {}) {
    const ctl = execution.controlsOf(await controls());
    const [{ heads, rules: fam }, grants, susp, confs, hl] = await Promise.all([ruleState(), queryAll("GRANT#"), suspensions(), queryAll("EXECCONF#"), halfLifeDays()]);
    const byRule = new Map();
    for (const g of grants) byRule.set(g.ruleId, [...(byRule.get(g.ruleId) || []), g]);
    const confirmedAt = new Map(confs.map(c => [c.ruleId, c.at]));
    // A confirmation resets decay for recorded and simulated grants alike.
    const withConf = g => confirmedAt.get(g.ruleId) > (g.confirmedAt || "") ? { ...g, confirmedAt: confirmedAt.get(g.ruleId) } : g;
    const out = { items: items.length, recorded: 0, unchanged: 0, byResult: {} };
    for (const x of items) {
      let rec = execution.decide({ item: x.item, plan: x.plan, raw: x.raw, cls: x.cls, fams: x.fams, rules: fam, heads, grants: byRule,
        suspensions: susp, controls: ctl, now, halfLifeDays: hl, changedFor, adjust: withConf });
      if (rec.result === "would-execute") {
        let dupes = 0;
        for (const r of rec.reserve || []) {
          const res = await reserve(r, rec.planId, now);
          if (res.duplicate) dupes++;
          if (!res.ok) { rec = { ...rec, result: "manual", why: res.why, usageRefused: true }; break; }
        }
        rec.duplicatesPrevented = dupes;
      }
      delete rec.reserve;
      out.byResult[rec.result] = (out.byResult[rec.result] || 0) + 1;
      const prev = await get(`EXEC#${x.item.id}`);
      if (prev?.planId === rec.planId && prev?.result === rec.result) { out.unchanged++; continue; }
      const entry = { ...rec, firstAt: prev?.planId === rec.planId ? prev.firstAt : now, seenAt: now, previous: prev ? { planId: prev.planId, result: prev.result, at: prev.seenAt } : null };
      await dynamo.send(new PutItemCommand({ TableName: table, Item: item(`EXEC#${x.item.id}`, entry) }));
      out.recorded++;
    }
    return out;
  }

  // What the Inbox shows on each card: the latest shadow record per item.
  async function forItems(ids) {
    const out = {};
    const recs = await Promise.all([...new Set(ids)].map(id => get(`EXEC#${id}`)));
    for (const r of recs) if (r) out[r.itemId] = { result: r.result, why: r.why, at: r.seenAt,
      layers: (r.layers || []).map(l => ({ family: l.family, result: l.result, why: l.why || null, notify: l.notify || null, simulated: !!l.simulated })) };
    return out;
  }

  // The observation period (Release E needs at least 14 days of it): when it
  // began, as the owner decided, and the earliest review it allows.
  async function setObservation({ startedAt, note } = {}) {
    const t = Date.parse(startedAt);
    if (!Number.isFinite(t)) fail(400, "startedAt is a date");
    const cur = await get("EXECOBS");
    if (cur) fail(409, `the observation period already began at ${cur.startedAt}`);
    const obs = { startedAt: new Date(t).toISOString(), earliestReviewAt: new Date(t + 14 * 864e5).toISOString(), note: note ? String(note).slice(0, 400) : null };
    const d = await journaled("execution-observation", "recorded", obs, dec => [{ Put: { TableName: table, Item: item("EXECOBS", { ...obs, decisionId: dec.decisionId, recordedAt: dec.decidedAt }),
      ConditionExpression: "attribute_not_exists(PK)" } }]);
    return { ...obs, decisionId: d.decisionId };
  }

  // ── The evaluation report ────────────────────────────────────────────────
  async function report() {
    const [records, decisions, susp] = await Promise.all([queryAll("EXEC#"), queryAll("DECISION#"), queryAll("SUSP#")]);
    const gen = await intel.evidenceGeneration();
    const evid = gen ? await queryAll(`EVID#${gen}#`) : [];
    const refs = evid.flatMap(r => r.refs || []);
    const byId = new Map(decisions.map(d => [d.decisionId, d]));
    const firstAt = records.map(r => r.firstAt || r.seenAt).sort()[0] || null;
    const ev = execution.evaluate({ records, decisions, suspensions: susp, evidenceRefs: refs, eligible: ref => { const d = byId.get(ref.decisionId); return !!d && evidence.eligible(d); } });
    const obs = await get("EXECOBS");
    const start = obs?.startedAt || firstAt;
    return { release: "D", live: execution.LIVE_EXECUTION, mode: execution.controlsOf(await controls()).mode, since: firstAt,
      observation: obs ? { startedAt: obs.startedAt, earliestReviewAt: obs.earliestReviewAt, decisionId: obs.decisionId } : null,
      shadowDays: start ? Math.floor((Date.now() - Date.parse(start)) / 864e5) : 0,
      groundTruth: "the owner's explicit decisions only; legacy and automatic decisions are never ground truth", ...ev };
  }

  return { grant, revoke, resume, suspensions, noteDecisions, reserve, run, forItems, report, ruleState, setObservation };
}

module.exports = { execstore, HttpError };
