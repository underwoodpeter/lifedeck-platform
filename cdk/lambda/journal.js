// The decision journal (persistent intelligence): every Inbox decision, the
// command that made it, and whether that command finished, in the intel
// table. One partition per owner (PK = USER#<owner>):
//
//   CMD#<commandId>       written before a command runs (no record, no
//                         decision). state: running -> done | failed |
//                         abandoned | needs_review. A command id runs at
//                         most once, whatever its state; trying again is a
//                         new command. Only done ones get expiresAt (30
//                         days); the rest never expire.
//   CMDDONE#<commandId>   permanent completion: the decision's key, status
//                         code and outcome. Ids and codes only -- no email
//                         content, vendors or amounts -- so a retry years
//                         later gets the original result instead of a rerun.
//                         Deleted with its decision under owner erasure.
//   DECISION#<startedAt>#<decisionId>
//                         the decision: what was decided, by whom (actor,
//                         trusted, authority), under which automatic kind or
//                         recognizer, the source's authenticity, and a minimal
//                         evidence snapshot copied from the Inbox item, so it
//                         outlives the item's 30 days. An undo names the
//                         decision it supersedes, and that one is marked
//                         supersededBy. Never expires.
//   GAP#<yyyy-mm>         decisions made while capture was off.
//   EVID#<gen>#<historyKey>
//                         the evidence index (evidence.js): derived, never
//                         evidence itself, rebuildable from the decisions.
//                         Updated in the transaction that records an eligible
//                         decision (or an undo of one).
//   EVIDGEN               { current, seq }: which generation is live, and a
//                         counter every index update bumps, so a rebuild can
//                         swap generations only if nothing landed meanwhile.
//   SHADOW#<itemId>       where the firewall's plan for an Inbox item differs
//                         from the legacy plan (shadow mode, pending.js).
//   RULE#, RULEV#, RULEKEY#, RULEMINE
//                         versioned rules and learned preferences
//                         (rules.js, rulestore.js); each change is written
//                         with its decision in one transaction.
//   INTELCONFIG           { capture, decide, independenceGapMinutes,
//                         halfLifeDays, ruleMinAgreeing }. captureOn reads only capture, so no
//                         learning setting can stop the record.
//
// Actor is set by the server from how the command arrived: "owner" (a
// Cognito-verified request from the owner, trusted), "automatic" (autoRun,
// never trusted: automatic decisions are not evidence for more automation),
// "system", or "legacy_unknown" (backfill). A request can't choose it.
const crypto = require("crypto");
const { PutItemCommand, GetItemCommand, UpdateItemCommand, QueryCommand, TransactWriteItemsCommand, DeleteItemCommand } = require("@aws-sdk/client-dynamodb");
const evidence = require("./evidence");

const INTEL_TABLE = process.env.INTEL_TABLE_NAME;
const DONE_TTL_DAYS = 30;
const OUTCOMES = { approve: "approved", "approve-to-utility": "approved", "approve-to-loyalty": "approved", "approve-to-ledger": "approved",
  "charge-to-event": "approved", reject: "rejected", undo: "undone", reviewed: "reviewed" };

const S = v => ({ S: String(v) });
const decisionIdOf = cmd => "d_" + crypto.createHash("sha256").update(cmd).digest("hex").slice(0, 20);
const pk = owner => S(`USER#${owner}`);
const month = iso => iso.slice(0, 7);

// AttributeValue <-> plain JSON for the nested evidence/result maps.
const toAttr = v => v == null ? { NULL: true } : typeof v === "number" ? { N: String(v) } : typeof v === "boolean" ? { BOOL: v }
  : Array.isArray(v) ? { L: v.map(toAttr) } : typeof v === "object" ? { M: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toAttr(x)])) } : S(v);

function journal(dynamo, owner) {
  const key = sk => ({ PK: pk(owner), SK: S(sk) });

  async function captureOn() {
    const r = await dynamo.send(new GetItemCommand({ TableName: INTEL_TABLE, Key: key("INTELCONFIG"), ConsistentRead: true }));
    return r.Item?.capture?.BOOL !== false; // on unless turned off
  }

  // CMDDONE for this command, or null.
  async function completed(cmd) {
    const r = await dynamo.send(new GetItemCommand({ TableName: INTEL_TABLE, Key: key(`CMDDONE#${cmd}`), ConsistentRead: true }));
    if (!r.Item) return null;
    return { decisionId: r.Item.decisionId?.S, decisionSK: r.Item.decisionSK?.S, outcome: r.Item.outcome?.S, statusCode: Number(r.Item.statusCode?.N || 200) };
  }

  async function config() {
    const r = await dynamo.send(new GetItemCommand({ TableName: INTEL_TABLE, Key: key("INTELCONFIG"), ConsistentRead: true }));
    const c = r.Item ? fromAttr({ M: r.Item }) : {};
    return { ...evidence.DEFAULTS, decide: "shadow", ...Object.fromEntries(Object.entries(c).filter(([k]) => !["PK", "SK"].includes(k))) };
  }

  const get = async sk => (await dynamo.send(new GetItemCommand({ TableName: INTEL_TABLE, Key: key(sk), ConsistentRead: true }))).Item || null;
  const plain = item => item && fromAttr({ M: item });

  // The decision an undo reverses: the latest approval or rejection among the
  // commands that ran on the item (done_cmds), unless already superseded.
  async function superseded(doneCmds) {
    let best = null;
    for (const c of doneCmds || []) {
      const d = await completed(c);
      if (d?.decisionSK && evidence.VOTES.has(d.outcome) && (!best || d.decisionSK > best.decisionSK)) best = d;
    }
    const dec = best && plain(await get(best.decisionSK));
    if (!dec || dec.supersededBy) return null;
    return { decisionId: dec.decisionId, decisionSK: best.decisionSK, historyKey: dec.evidence?.historyKey || null, outcome: dec.outcome, eligible: evidence.eligible(dec) };
  }

  // The write-ahead record. Throws if it can't be written (the caller then
  // refuses the decision); { ran: state } if this command id already exists.
  async function start({ cmd, itemId, action, actor, trusted, auto, lockOwner, evidence, sourceAuthenticity, supersedes }) {
    if (!INTEL_TABLE) throw new Error("INTEL_TABLE_NAME not set");
    const startedAt = new Date().toISOString();
    const rec = { cmd, itemId, action, actor, trusted, auto, startedAt, evidence, sourceAuthenticity: sourceAuthenticity || "unknown", supersedes: supersedes || null };
    try {
      await dynamo.send(new PutItemCommand({
        TableName: INTEL_TABLE,
        Item: { ...key(`CMD#${cmd}`), commandId: S(cmd), itemId: S(itemId), action: S(action), actor: S(actor), trusted: { BOOL: !!trusted },
          ...autoAttrs(auto), sourceAuthenticity: S(rec.sourceAuthenticity), ...(supersedes ? { supersedes: toAttr(supersedes) } : {}),
          state: S("running"), startedAt: S(startedAt), lockOwner: S(lockOwner), evidence: toAttr(evidence) },
        ConditionExpression: "attribute_not_exists(PK)",
        ReturnValuesOnConditionCheckFailure: "ALL_OLD",
      }));
    } catch (err) {
      if (err.name === "ConditionalCheckFailedException") return { ran: err.Item?.state?.S || "running" };
      throw err;
    }
    return rec;
  }

  // A command that changed the item: in one transaction, the command is done
  // (and may now expire), its permanent completion is written, and so is its
  // decision -- but only if the Inbox item records this command as having
  // run (pendingKey + done_cmds), and only once (every write is conditional).
  // An undo marks the decision it reverses, and an eligible decision (or the
  // undo of one) updates the evidence index in the same transaction, so the
  // index can't drift from the journal. Capture off: the decision is counted
  // in GAP# instead, and the index isn't touched.
  async function finish(rec, { statusCode = 200, outcome, result, pendingTable, pendingKey, recoveredBy }) {
    const decisionId = decisionIdOf(rec.cmd);
    const decisionSK = `DECISION#${rec.startedAt}#${decisionId}`;
    const now = new Date().toISOString();
    const capture = await captureOn();
    const authority = evidence.authorityOf({ decisionId, actor: rec.actor, trusted: !!rec.trusted, action: rec.action });
    const decision = { decisionId, itemId: rec.itemId, action: rec.action, outcome, actor: rec.actor, trusted: !!rec.trusted, authority,
      autoRecognizer: rec.auto?.recognizer || null, decidedAt: rec.startedAt, recordedAt: now, evidence: rec.evidence, result: result || {},
      supersedes: outcome === "undone" ? rec.supersedes || null : null };
    const effect = capture ? evidence.effectOf(decision) : null;
    const items = [
      { Update: { TableName: INTEL_TABLE, Key: key(`CMD#${rec.cmd}`),
        UpdateExpression: "SET #st = :done, finishedAt = :now, decisionId = :d, expiresAt = :exp" + (recoveredBy ? ", recoveredBy = :rb" : ""),
        ConditionExpression: "#st = :running", ExpressionAttributeNames: { "#st": "state" },
        ExpressionAttributeValues: { ":done": S("done"), ":running": S("running"), ":now": S(now), ":d": S(decisionId),
          ":exp": { N: String(Math.floor(Date.now() / 1000) + DONE_TTL_DAYS * 86400) }, ...(recoveredBy ? { ":rb": S(recoveredBy) } : {}) } } },
      { Put: { TableName: INTEL_TABLE, ConditionExpression: "attribute_not_exists(PK)",
        Item: { ...key(`CMDDONE#${rec.cmd}`), decisionId: S(decisionId), decisionSK: S(decisionSK), statusCode: { N: String(statusCode) },
          outcome: S(outcome), completedAt: S(now) } } },
      { ConditionCheck: { TableName: pendingTable, Key: pendingKey, ConditionExpression: "contains(done_cmds, :cmd)",
        ExpressionAttributeValues: { ":cmd": S(rec.cmd) } } },
      capture
        ? { Put: { TableName: INTEL_TABLE, ConditionExpression: "attribute_not_exists(PK)",
          Item: { ...key(decisionSK), decisionId: S(decisionId), commandId: S(rec.cmd), itemId: S(rec.itemId), action: S(rec.action),
            outcome: S(outcome), actor: S(rec.actor), trusted: { BOOL: !!rec.trusted }, authority: toAttr(authority),
            sourceAuthenticity: S(rec.sourceAuthenticity || "unknown"), ...autoAttrs(rec.auto),
            ...(decision.supersedes ? { supersedes: toAttr(decision.supersedes) } : {}),
            category: S(rec.evidence?.eventType || "unknown"), decidedAt: S(rec.startedAt), recordedAt: S(now),
            ...(recoveredBy ? { recoveredBy: S(recoveredBy) } : {}),
            evidence: toAttr(rec.evidence), result: toAttr(result || {}) } } }
        : { Update: { TableName: INTEL_TABLE, Key: key(`GAP#${month(now)}`), UpdateExpression: "ADD missed :one SET lastMissedAt = :now",
          ExpressionAttributeValues: { ":one": { N: "1" }, ":now": S(now) } } },
    ];
    if (capture && decision.supersedes) items.push({ Update: { TableName: INTEL_TABLE, Key: key(decision.supersedes.decisionSK),
      UpdateExpression: "SET supersededBy = :by", ConditionExpression: "attribute_exists(PK)", ExpressionAttributeValues: { ":by": S(decisionId) } } });
    // The index write reads first (the generation, the record), so a
    // concurrent decision or a rebuild's swap cancels the transaction; read
    // again and retry. Nothing else here can succeed on a retry that failed
    // the first time, so a real conflict still fails after the attempts.
    for (let attempt = 1; ; attempt++) {
      try {
        await dynamo.send(new TransactWriteItemsCommand({ TransactItems: effect ? [...items, ...await indexWrites(effect)] : items }));
        return { decisionId, decisionSK };
      } catch (err) {
        if (!effect || err.name !== "TransactionCanceledException" || attempt >= 4) throw err;
      }
    }
  }

  // The evidence index writes for one decision's effect: bump EVIDGEN.seq
  // (conditional on the generation being the one read) and, once an index
  // exists, the pattern's record (conditional on its revision).
  async function indexWrites(effect) {
    const gen = (await get("EVIDGEN"))?.current?.S || null;
    const out = [{ Update: { TableName: INTEL_TABLE, Key: key("EVIDGEN"), UpdateExpression: "ADD seq :one",
      ConditionExpression: gen ? "#cur = :g" : "attribute_not_exists(#cur)", ExpressionAttributeNames: { "#cur": "current" },
      ExpressionAttributeValues: { ":one": { N: "1" }, ...(gen ? { ":g": S(gen) } : {}) } } }];
    if (!gen) return out;   // no index yet: the first rebuild folds this decision in
    const sk = `EVID#${gen}#${effect.key}`;
    const cur = await get(sk);
    const next = evidence.apply(cur ? recordOf(cur) : evidence.emptyRecord(effect.key), effect);
    const rev = Number(cur?.rev?.N || 0);
    out.push({ Put: { TableName: INTEL_TABLE, Item: { ...key(sk), ...recordAttrs(next, gen), rev: { N: String(rev + 1) } },
      ConditionExpression: cur ? "rev = :rev" : "attribute_not_exists(PK)", ...(cur ? { ExpressionAttributeValues: { ":rev": { N: String(rev) } } } : {}) } });
    return out;
  }

  // A command that ended without completing: "failed" if it never touched
  // the Inbox item, "needs_review" if it touched it but didn't end cleanly.
  // Neither expires.
  async function fail(rec, state, why) {
    await dynamo.send(new UpdateItemCommand({
      TableName: INTEL_TABLE, Key: key(`CMD#${rec.cmd}`),
      UpdateExpression: "SET #st = :s, finishedAt = :now, why = :why",
      ConditionExpression: "#st = :running", ExpressionAttributeNames: { "#st": "state" },
      ExpressionAttributeValues: { ":s": S(state), ":running": S("running"), ":now": S(new Date().toISOString()), ":why": S(String(why || "").slice(0, 300)) },
    }));
  }

  // An owner action outside the Inbox lock (INBOXAUTO changes, validating or
  // erasing an evaluation case): one decision, written before the change is
  // made. Never a vote, so never evidence.
  async function record({ action, outcome, actor, trusted, details, category = "settings" }) {
    if (!INTEL_TABLE) throw new Error("INTEL_TABLE_NAME not set");
    const now = new Date().toISOString();
    const cmd = crypto.randomUUID();
    if (!await captureOn()) {
      await dynamo.send(new UpdateItemCommand({ TableName: INTEL_TABLE, Key: key(`GAP#${month(now)}`), UpdateExpression: "ADD missed :one SET lastMissedAt = :now",
        ExpressionAttributeValues: { ":one": { N: "1" }, ":now": S(now) } }));
      return null;
    }
    const decisionId = decisionIdOf(cmd);
    await dynamo.send(new PutItemCommand({ TableName: INTEL_TABLE, ConditionExpression: "attribute_not_exists(PK)",
      Item: { ...key(`DECISION#${now}#${decisionId}`), decisionId: S(decisionId), commandId: S(cmd), action: S(action), outcome: S(outcome),
        actor: S(actor), trusted: { BOOL: !!trusted }, category: S(category), decidedAt: S(now), recordedAt: S(now), result: toAttr(details || {}) } }));
    return decisionId;
  }

  // A change made in the caller's own transaction (rule versions,
  // rulestore.js): the DECISION item to put beside it, so the change and its
  // decision land together or not at all. The outcome is never a vote
  // (approved/rejected), so it is never evidence. Capture off: throws
  // CaptureOff -- such a change isn't made unrecorded.
  async function decisionPut({ action, outcome, actor, trusted, details, category }) {
    if (!INTEL_TABLE) throw new Error("INTEL_TABLE_NAME not set");
    if (evidence.VOTES.has(outcome)) throw new Error(`a ${category} decision can't have outcome ${outcome}`);
    if (!await captureOn()) { const e = new Error("Decision capture is off"); e.name = "CaptureOff"; throw e; }
    const now = new Date().toISOString();
    const cmd = crypto.randomUUID();
    const decisionId = decisionIdOf(cmd);
    const authority = actor === "owner" && trusted ? { level: "explicit", decisionId, by: "owner" } : { level: "none", by: actor };
    return { decisionId, decidedAt: now, put: { TableName: INTEL_TABLE, ConditionExpression: "attribute_not_exists(PK)",
      Item: { ...key(`DECISION#${now}#${decisionId}`), decisionId: S(decisionId), commandId: S(cmd), action: S(action), outcome: S(outcome),
        actor: S(actor), trusted: { BOOL: !!trusted }, authority: toAttr(authority), category: S(category), decidedAt: S(now), recordedAt: S(now),
        result: toAttr(details || {}) } } };
  }

  // Commands still "running" after the lease. Never reruns anything: it only
  // reads the Inbox item and settles the record. inspect(rec) says what the
  // item shows: "complete" (finish it, as recovered), "untouched" (abandon),
  // or anything else (needs_review).
  async function sweep(staleBefore, inspect) {
    const out = { done: 0, abandoned: 0, needs_review: 0 };
    let ExclusiveStartKey;
    do {
      const r = await dynamo.send(new QueryCommand({
        TableName: INTEL_TABLE, KeyConditionExpression: "PK = :pk AND begins_with(SK, :cmd)",
        FilterExpression: "#st = :running AND startedAt < :stale", ExpressionAttributeNames: { "#st": "state" },
        ExpressionAttributeValues: { ":pk": pk(owner), ":cmd": S("CMD#"), ":running": S("running"), ":stale": S(staleBefore) }, ExclusiveStartKey,
      }));
      for (const it of r.Items || []) {
        const rec = { cmd: it.commandId.S, itemId: it.itemId.S, action: it.action.S, actor: it.actor.S, trusted: it.trusted?.BOOL,
          auto: it.autoKind ? { kind: it.autoKind.S, summary: it.autoSummary?.S, recognizer: it.autoRecognizer?.S || null } : null,
          startedAt: it.startedAt.S, evidence: fromAttr(it.evidence), sourceAuthenticity: it.sourceAuthenticity?.S || "unknown",
          supersedes: fromAttr(it.supersedes) };
        try {
          const seen = await inspect(rec);
          if (seen.verdict === "complete") { await finish(rec, { ...seen, recoveredBy: "sweeper" }); out.done++; }
          else if (seen.verdict === "untouched") { await fail(rec, "abandoned", "stopped before changing anything"); out.abandoned++; }
          else { await fail(rec, "needs_review", seen.why || "interrupted part way"); out.needs_review++; }
        } catch (err) {
          // Settled meanwhile (the command finished itself): nothing to do.
          if (!/ConditionalCheckFailed|TransactionCanceled/.test(err.name)) console.error(`Sweep of ${rec.cmd} failed:`, err.message);
        }
      }
      ExclusiveStartKey = r.LastEvaluatedKey;
    } while (ExclusiveStartKey);
    return out;
  }

  // Inbox items the live journal already has a decision for (backfill leaves
  // them to it).
  async function journaledItems() {
    const ids = new Set();
    let ExclusiveStartKey;
    do {
      const r = await dynamo.send(new QueryCommand({
        TableName: INTEL_TABLE, KeyConditionExpression: "PK = :pk AND begins_with(SK, :d)", FilterExpression: "attribute_not_exists(legacy)",
        ProjectionExpression: "itemId", ExpressionAttributeValues: { ":pk": pk(owner), ":d": S("DECISION#") }, ExclusiveStartKey,
      }));
      for (const it of r.Items || []) if (it.itemId?.S) ids.add(it.itemId.S);
      ExclusiveStartKey = r.LastEvaluatedKey;
    } while (ExclusiveStartKey);
    return ids;
  }

  // One planned legacy decision (planBackfill). Written once: false if it's
  // already there.
  async function recordLegacy(d) {
    const decisionId = decisionIdOf(d.commandId);
    try {
      await dynamo.send(new PutItemCommand({ TableName: INTEL_TABLE, ConditionExpression: "attribute_not_exists(PK)",
        Item: { ...key(`DECISION#${d.decidedAt}#${decisionId}`), decisionId: S(decisionId), commandId: S(d.commandId), itemId: S(d.itemId),
          action: S(d.action), outcome: S(d.outcome), actor: S(d.actor), trusted: { BOOL: false }, legacy: { BOOL: true }, source: S("backfill"),
          ...(d.auto ? { autoKind: S(d.auto.kind || ""), autoSummary: S(d.auto.summary || "") } : {}),
          category: S(d.category), decidedAt: S(d.decidedAt), recordedAt: S(new Date().toISOString()),
          evidence: toAttr(d.evidence), result: toAttr(d.result || {}) } }));
      return true;
    } catch (err) {
      if (err.name === "ConditionalCheckFailedException") return false;
      throw err;
    }
  }

  async function queryAll(prefix, extra = {}) {
    const out = [];
    let ExclusiveStartKey;
    do {
      const r = await dynamo.send(new QueryCommand({ TableName: INTEL_TABLE, KeyConditionExpression: "PK = :pk AND begins_with(SK, :p)", ConsistentRead: true,
        ExpressionAttributeValues: { ":pk": pk(owner), ":p": S(prefix) }, ExclusiveStartKey, ...extra }));
      out.push(...(r.Items || []));
      ExclusiveStartKey = r.LastEvaluatedKey;
    } while (ExclusiveStartKey);
    return out;
  }

  // ── Evidence index ──────────────────────────────────────────────────────
  async function evidenceGeneration() {
    return (await get("EVIDGEN"))?.current?.S || null;
  }

  // The records for these patterns only (never the whole journal): Map key -> record.
  async function evidenceFor(gen, keys) {
    const out = new Map();
    for (const k of keys) { const it = await get(`EVID#${gen}#${k}`); if (it) out.set(k, recordOf(it)); }
    return out;
  }

  // Recomputes the whole index from the journal into a new generation, then
  // swaps EVIDGEN to it -- only if no index update landed since the count was
  // read (seq), so a decision made during a rebuild is in the new generation
  // exactly once: folded from the journal, or applied to it after the swap.
  // One rebuild at a time (a lease on EVIDGEN). Older generations but the
  // previous one are deleted; the index is derived, the journal stays.
  async function rebuildEvidence() {
    const me = crypto.randomUUID(), started = new Date();
    try {
      await dynamo.send(new UpdateItemCommand({ TableName: INTEL_TABLE, Key: key("EVIDGEN"), UpdateExpression: "SET rebuilding = :me, rebuildUntil = :until",
        ConditionExpression: "attribute_not_exists(rebuilding) OR rebuildUntil < :now",
        ExpressionAttributeValues: { ":me": S(me), ":until": S(new Date(started.getTime() + 10 * 60000).toISOString()), ":now": S(started.toISOString()) } }));
    } catch (err) {
      if (err.name === "ConditionalCheckFailedException") return { busy: true };
      throw err;
    }
    try {
      for (let attempt = 1; attempt <= 5; attempt++) {
        const g = await get("EVIDGEN");
        const cur = g?.current?.S || null, seq = g?.seq?.N ?? null;
        const next = `g${String(Number((cur || "g0").slice(1)) + 1).padStart(4, "0")}`;
        const decisions = (await queryAll("DECISION#")).map(plain);
        const index = evidence.fold(decisions);
        for (const rec of index.values())
          await dynamo.send(new PutItemCommand({ TableName: INTEL_TABLE, Item: { ...key(`EVID#${next}#${rec.historyKey}`), ...recordAttrs(rec, next), rev: { N: "1" } } }));
        const builtThrough = [...index.values()].reduce((m, r) => r.builtThrough > m ? r.builtThrough : m, "");
        try {
          await dynamo.send(new UpdateItemCommand({ TableName: INTEL_TABLE, Key: key("EVIDGEN"),
            UpdateExpression: "SET #cur = :next, builtThrough = :bt, rebuiltAt = :now, patterns = :n REMOVE rebuilding, rebuildUntil",
            ConditionExpression: `rebuilding = :me AND ${seq == null ? "attribute_not_exists(seq)" : "seq = :seq"} AND ${cur ? "#cur = :cur" : "attribute_not_exists(#cur)"}`,
            ExpressionAttributeNames: { "#cur": "current" },
            ExpressionAttributeValues: { ":next": S(next), ":bt": S(builtThrough), ":now": S(new Date().toISOString()), ":n": { N: String(index.size) }, ":me": S(me),
              ...(seq == null ? {} : { ":seq": { N: seq } }), ...(cur ? { ":cur": S(cur) } : {}) } }));
        } catch (err) {
          if (err.name === "ConditionalCheckFailedException") continue;   // a decision landed: fold again
          throw err;
        }
        const keep = new Set([next, cur]);
        let deleted = 0;
        for (const it of await queryAll("EVID#", { ProjectionExpression: "PK, SK, gen" }))
          if (!keep.has(it.gen?.S)) { await dynamo.send(new DeleteItemCommand({ TableName: INTEL_TABLE, Key: { PK: it.PK, SK: it.SK } })); deleted++; }
        const votes = [...index.values()].reduce((n, r) => n + r.approved + r.rejected, 0);
        console.log("Evidence rebuilt:", JSON.stringify({ generation: next, previous: cur, patterns: index.size, votes, decisionsRead: decisions.length, attempts: attempt, deleted }));
        return { generation: next, previous: cur, patterns: index.size, votes, decisionsRead: decisions.length, attempts: attempt, deleted };
      }
      throw new Error("Evidence rebuild kept losing to new decisions; try again");
    } finally {
      // Released here only if the swap didn't already (it removes the lease).
      await dynamo.send(new UpdateItemCommand({ TableName: INTEL_TABLE, Key: key("EVIDGEN"), UpdateExpression: "REMOVE rebuilding, rebuildUntil",
        ConditionExpression: "rebuilding = :me", ExpressionAttributeValues: { ":me": S(me) } })).catch(() => {});
    }
  }

  // The live generation against a fresh fold of the journal: mismatched patterns.
  async function compareEvidence() {
    const gen = await evidenceGeneration();
    const folded = evidence.fold((await queryAll("DECISION#")).map(plain));
    const live = new Map(gen ? (await queryAll(`EVID#${gen}#`)).map(it => { const r = recordOf(it); return [r.historyKey, r]; }) : []);
    const mismatched = [...new Set([...folded.keys(), ...live.keys()])]
      .filter(k => !folded.has(k) || !live.has(k) || evidence.comparable(folded.get(k)) !== evidence.comparable(live.get(k)));
    return { generation: gen, patterns: live.size, folded: folded.size, mismatched };
  }

  // ── Shadow mode ─────────────────────────────────────────────────────────
  // One entry per Inbox item, rewritten only when the comparison changes;
  // onlyIfSeen: only over an existing entry.
  async function shadow(entry, { onlyIfSeen = false } = {}) {
    try {
      await dynamo.send(new PutItemCommand({ TableName: INTEL_TABLE, Item: { ...key(`SHADOW#${entry.itemId}`), ...toAttr(entry).M },
        ConditionExpression: onlyIfSeen ? "attribute_exists(PK) AND #h <> :h" : "attribute_not_exists(PK) OR #h <> :h", ExpressionAttributeNames: { "#h": "hash" }, ExpressionAttributeValues: { ":h": S(entry.hash) } }));
      return true;
    } catch (err) {
      if (err.name === "ConditionalCheckFailedException") return false;
      throw err;
    }
  }
  const shadowEntries = async () => (await queryAll("SHADOW#")).map(plain);

  return { captureOn, completed, config, superseded, start, finish, fail, record, decisionPut, sweep, journaledItems, recordLegacy,
    evidenceGeneration, evidenceFor, rebuildEvidence, compareEvidence, shadow, shadowEntries };
}

const autoAttrs = auto => auto ? { autoKind: S(auto.kind || ""), autoSummary: S(auto.summary || ""), ...(auto.recognizer ? { autoRecognizer: S(auto.recognizer) } : {}) } : {};

// An index record as item attributes (derived: true, never evidence itself;
// no expiresAt, ever) and back.
const recordAttrs = (rec, gen) => ({ gen: S(gen), derived: { BOOL: true }, historyKey: S(rec.historyKey), approved: { N: String(rec.approved) },
  rejected: { N: String(rec.rejected) }, refs: toAttr(rec.refs), builtThrough: S(rec.builtThrough || "") });
const recordOf = it => ({ historyKey: it.historyKey.S, approved: Number(it.approved.N), rejected: Number(it.rejected.N),
  refs: fromAttr(it.refs) || [], builtThrough: it.builtThrough?.S || "" });

function fromAttr(a) {
  if (!a) return null;
  if ("S" in a) return a.S;
  if ("N" in a) return Number(a.N);
  if ("BOOL" in a) return a.BOOL;
  if ("NULL" in a) return null;
  if ("L" in a) return a.L.map(fromAttr);
  if ("M" in a) return Object.fromEntries(Object.entries(a.M).map(([k, v]) => [k, fromAttr(v)]));
  return null;
}

module.exports = { journal, OUTCOMES, decisionIdOf, fromAttr, toAttr };
