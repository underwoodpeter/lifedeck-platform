// Record integrity (FUTURE_ARCHITECTURE.md §18.20): every write of a record
// in the main table (EVENT#, TRAVELER#, VISA#, CURRENCY#) goes through here,
// from the app, the mail pipeline, automatic processing and modules alike.
//
// Revisions. Every successful mutation stamps a new opaque revision (`rev`,
// random, never reused: two writes in the same millisecond still differ)
// with its updatedAt. A reader's version is both ("<rev>~<updatedAt>"), so a
// write by anything that stamps only updatedAt (an older deployment during a
// rollback, a hand edit) still counts as a change. A record written before
// revisions existed is identified by its updatedAt alone ("u.<time>"); its
// first write here gives it a rev, after which the old token no longer
// matches. An update names the revision it was based on and
// is written only if that is still the stored one; otherwise 409 (changed)
// or 410 (deleted, or erased).
//
// Creation is explicit and idempotent: a create names an idempotency key; the
// same create again (a lost response, an offline queue replay) returns the
// record it made, while any other create of an existing id is refused. A
// create of a deleted id is refused too: deletions are kept.
//
// Deletion writes a marker (SK DELETED#<KIND>#<id>) in the same transaction
// as the delete: when, by whom, through what, and the last revision; never
// the content (backups hold that, so a marker can't preserve something
// erased). Markers are permanent, are exported with the table, and survive
// recovery (reconcile()). Only restore() -- your explicit, journaled
// decision -- brings a deleted record back, and never an erased one: an
// erasure overrides every restoration path, including recovery from backups.
const crypto = require("crypto");
const { GetItemCommand, PutItemCommand, TransactWriteItemsCommand } = require("@aws-sdk/client-dynamodb");
const { toAttr, fromAttr } = require("./journal");

const KINDS = ["EVENT", "TRAVELER", "VISA", "CURRENCY"];
const MARKER = "DELETED#";
const META = ["_v", "_create", "_restore", "_masked"];
const RECORD_SK = new RegExp(`^(${KINDS.join("|")})#`);

const S = v => ({ S: String(v) });
const newRev = () => `r.${Date.now().toString(36)}.${crypto.randomBytes(8).toString("hex")}`;
// The revision token a reader holds for a stored item.
const attr = (item, k) => item?.[k]?.S ?? (typeof item?.[k] === "string" ? item[k] : undefined);
const tokenOf = item => attr(item, "rev") ? `${attr(item, "rev")}~${attr(item, "updatedAt") || "-"}` : `u.${attr(item, "updatedAt") || "-"}`;
const isToken = v => typeof v === "string" && /^(r\.[0-9a-z]+\.[0-9a-f]{16}~.+|u\..+)$/.test(v);
// What a record looks like stored: request-only fields never are.
const clean = data => Object.fromEntries(Object.entries(data || {}).filter(([k]) => !META.includes(k)));

const fail = (status, code, message, extra = {}) => Object.assign(new Error(message), { status, code, ...extra });
const changed = v => fail(409, "changed", "this record changed since it was read: reload and edit again", { current: v });
const exists = () => fail(409, "exists", "a record with this id already exists");
const gone = marker => fail(410, marker?.erasedAt ? "erased" : "deleted",
  marker?.erasedAt ? "this record was permanently erased" : "this record was deleted", { deletedAt: marker?.deletedAt || null });
const unversioned = () => fail(428, "unversioned", "a save must name the version it was based on, or say it creates a new record: reload and edit again");

// The condition that a stored item is still at `token`.
function expectCond(token, prefix = "e") {
  if (!isToken(token)) throw unversioned();
  if (token.startsWith("r.")) {
    const [r, at] = [token.slice(0, token.indexOf("~")), token.slice(token.indexOf("~") + 1)];
    return at === "-" ? { expr: `rev = :${prefix}r AND attribute_not_exists(updatedAt)`, vals: { [`:${prefix}r`]: S(r) } }
      : { expr: `rev = :${prefix}r AND updatedAt = :${prefix}u`, vals: { [`:${prefix}r`]: S(r), [`:${prefix}u`]: S(at) } };
  }
  const at = token.slice(2);
  return at === "-" ? { expr: "attribute_exists(SK) AND attribute_not_exists(rev) AND attribute_not_exists(updatedAt)", vals: {} }
    : { expr: `attribute_not_exists(rev) AND updatedAt = :${prefix}u`, vals: { [`:${prefix}u`]: S(at) } };
}

const markerOf = it => it && { id: it.id?.S, kind: it.kind?.S, type: it.type?.S || null, deletedAt: it.deletedAt?.S || null, deletedBy: it.deletedBy?.S || null,
  via: it.via?.S || null, lastRev: it.lastRev?.S || null, restoredAt: it.restoredAt?.S || null, erasedAt: it.erasedAt?.S || null,
  erasureDecision: it.erasureDecision?.S || null, history: fromAttr(it.history) || [], rev: it.rev?.S || null };
// A marker for a record that is deleted now (not restored since).
const isDeleted = m => !!m && (!!m.erasedAt || !m.restoredAt || m.restoredAt < m.deletedAt);

function store({ dynamo, table, now = () => new Date().toISOString(), rev = newRev, log = () => {} }) {
  const key = (userId, kind, id) => {
    if (!KINDS.includes(kind)) throw new Error(`not a record kind: ${kind}`);
    if (!id || /[#\s]/.test(String(id))) throw fail(400, "bad-id", "a record needs a plain id");
    return { PK: S(`USER#${userId}`), SK: S(`${kind}#${id}`) };
  };
  const markerKey = (userId, kind, id) => ({ PK: S(`USER#${userId}`), SK: S(`${MARKER}${kind}#${id}`) });
  const cancelled = (err, i) => err.name === "TransactionCanceledException" && err.CancellationReasons?.[i]?.Code === "ConditionalCheckFailed";
  const condFailed = err => err.name === "ConditionalCheckFailedException";

  async function read(userId, kind, id) {
    const r = await dynamo.send(new GetItemCommand({ TableName: table, Key: key(userId, kind, id), ConsistentRead: true }));
    return r.Item ? { item: r.Item, data: fromAttr(r.Item.data) || {}, v: tokenOf(r.Item) } : null;
  }
  async function marker(userId, kind, id) {
    const r = await dynamo.send(new GetItemCommand({ TableName: table, Key: markerKey(userId, kind, id), ConsistentRead: true }));
    return markerOf(r.Item);
  }
  // Why a write found nothing at its version: changed, or gone.
  async function explain(userId, kind, id) {
    const cur = await read(userId, kind, id);
    if (cur) return changed(cur.v);
    return gone(await marker(userId, kind, id) || { deletedAt: null });
  }
  const itemOf = (userId, kind, id, data, r, at, extra = {}) =>
    ({ ...key(userId, kind, id), data: toAttr(clean(data)), updatedAt: S(at), rev: S(r), ...extra });

  // A new record. idem: the creator's key for this one create.
  async function create(userId, kind, id, data, { idem, by = "system", via = "unknown" } = {}) {
    if (!idem) throw fail(400, "no-idem", "a create needs an idempotency key");
    const r = rev(), at = now();
    try {
      await dynamo.send(new TransactWriteItemsCommand({ TransactItems: [
        { Put: { TableName: table, Item: itemOf(userId, kind, id, { ...data, id }, r, at, { createKey: S(idem), createRev: S(`${r}~${at}`), createdBy: S(by), createdVia: S(via) }),
          ConditionExpression: "attribute_not_exists(SK)" } },
        { ConditionCheck: { TableName: table, Key: markerKey(userId, kind, id), ConditionExpression: "attribute_not_exists(SK)" } },
      ] }));
      return { v: `${r}~${at}`, created: true };
    } catch (err) {
      if (cancelled(err, 0)) {
        const cur = await read(userId, kind, id);
        // The same create again: what it made, if nothing changed it since.
        if (cur?.item.createKey?.S === idem) { if (cur.item.createRev?.S === cur.v) return { v: cur.v, created: true, repeated: true }; throw changed(cur.v); }
        throw exists();
      }
      if (cancelled(err, 1)) throw gone(await marker(userId, kind, id));
      throw err;
    }
  }

  // A whole-record update from what was read at `expect`.
  async function update(userId, kind, id, data, expect, { by = "system", via = "unknown" } = {}) {
    const c = expectCond(expect), r = rev(), at = now();
    try {
      await dynamo.send(new PutItemCommand({ TableName: table, Item: itemOf(userId, kind, id, { ...data, id }, r, at, { updatedBy: S(by), updatedVia: S(via) }),
        ConditionExpression: c.expr, ...(Object.keys(c.vals).length ? { ExpressionAttributeValues: c.vals } : {}) }));
      return { v: `${r}~${at}` };
    } catch (err) {
      if (condFailed(err)) throw await explain(userId, kind, id);
      throw err;
    }
  }

  // Read, change, write; on a conflict read again and recompute (fn must
  // be a pure function of what it's given: a retry starts from the current
  // record, so nothing is applied twice). fn returns the new record, or
  // null for no change. A missing record: { missing } (or Gone if deleted).
  async function mutate(userId, kind, id, fn, { by = "system", via = "unknown", attempts = 10 } = {}) {
    for (let i = 0; i < attempts; i++) {
      const cur = await read(userId, kind, id);
      if (!cur) { const m = await marker(userId, kind, id); if (isDeleted(m)) throw gone(m); return { missing: true }; }
      const next = await fn(structuredClone(cur.data));
      if (next == null || JSON.stringify(clean(next)) === JSON.stringify(clean(cur.data))) return { changed: false, v: cur.v, data: cur.data };
      try { const out = await update(userId, kind, id, next, cur.v, { by, via }); return { changed: true, v: out.v, data: clean(next) }; }
      catch (err) {
        if (err.code !== "changed" || i === attempts - 1) throw err;
        log(`records: ${kind} ${id} changed meanwhile, recomputing (${i + 1})`);
        await new Promise(r => setTimeout(r, Math.random() * 20 * (i + 1)));
      }
    }
  }

  // A delete, with its marker in the same transaction. expect: the version
  // it was based on (null: whatever is stored, for server cleanups that
  // read it just now). marker: false only for a system record that the
  // system itself re-creates (it never hides an owner's deletion).
  async function remove(userId, kind, id, expect, { by = "system", via = "unknown", reason = null, marker: keep = true } = {}) {
    const cur = await read(userId, kind, id);
    const prev = await marker(userId, kind, id);
    if (!cur) {
      // Already gone: the same delete again succeeds; anything else is told.
      if (prev && isDeleted(prev) && (expect == null || prev.lastRev === expect)) return { deleted: true, repeated: true };
      throw gone(prev || { deletedAt: null });
    }
    if (expect != null && expect !== cur.v) throw changed(cur.v);
    const c = expectCond(cur.v), at = now();
    const items = [{ Delete: { TableName: table, Key: key(userId, kind, id), ConditionExpression: c.expr,
      ...(Object.keys(c.vals).length ? { ExpressionAttributeValues: c.vals } : {}) } }];
    if (keep) {
      const history = [...(prev?.history || []), ...(prev ? [{ deletedAt: prev.deletedAt, deletedBy: prev.deletedBy, via: prev.via, restoredAt: prev.restoredAt }] : [])];
      const m = { ...markerKey(userId, kind, id), id: S(id), kind: S(kind), type: S(cur.data.type || kind.toLowerCase()), deletedAt: S(at), deletedBy: S(by),
        via: S(via), lastRev: S(cur.v), rev: S(rev()), history: toAttr(history), ...(reason ? { reason: S(String(reason).slice(0, 200)) } : {}) };
      items.push({ Put: { TableName: table, Item: m, ...(prev ? { ConditionExpression: "rev = :mr AND attribute_not_exists(erasedAt)", ExpressionAttributeValues: { ":mr": S(prev.rev) } }
        : { ConditionExpression: "attribute_not_exists(SK)" }) } });
    }
    try { await dynamo.send(new TransactWriteItemsCommand({ TransactItems: items })); }
    catch (err) {
      if (cancelled(err, 0)) throw await explain(userId, kind, id);
      if (cancelled(err, 1)) throw changed(cur.v);
      throw err;
    }
    return { deleted: true, lastRev: cur.v };
  }

  // Your explicit restore of a deleted record. decision: the journal Put
  // (journal.decisionPut) written in the same transaction, or { decisionId }
  // of a decision already journaled (an Inbox undo's command). Never over
  // an existing record, never an erased one.
  async function restore(userId, kind, id, data, { decision, by = "owner" } = {}) {
    if (by !== "owner" || !decision?.decisionId) throw fail(403, "not-authorized", "only your explicit, journaled decision restores a record");
    const m = await marker(userId, kind, id);
    if (m?.erasedAt) throw gone(m);
    if (await read(userId, kind, id)) throw exists();
    const r = rev(), at = now();
    const items = [{ Put: { TableName: table, Item: itemOf(userId, kind, id, { ...data, id }, r, at, { restoredBy: S(by), restoreDecision: S(decision.decisionId) }),
      ConditionExpression: "attribute_not_exists(SK)" } }];
    if (m) items.push({ Put: { TableName: table, Item: { ...markerKey(userId, kind, id), id: S(id), kind: S(kind), type: S(m.type || ""), deletedAt: S(m.deletedAt),
      deletedBy: S(m.deletedBy || ""), via: S(m.via || ""), lastRev: S(m.lastRev || ""), rev: S(rev()), history: toAttr(m.history), restoredAt: S(at),
      restoredBy: S(by), restoreDecision: S(decision.decisionId) }, ConditionExpression: "rev = :mr AND attribute_not_exists(erasedAt)", ExpressionAttributeValues: { ":mr": S(m.rev) } } });
    if (decision.put) items.push({ Put: decision.put });
    try { await dynamo.send(new TransactWriteItemsCommand({ TransactItems: items })); }
    catch (err) {
      if (cancelled(err, 0)) throw exists();
      if (cancelled(err, 1)) { const now2 = await marker(userId, kind, id); if (now2?.erasedAt) throw gone(now2); throw fail(409, "changed", "the deletion changed meanwhile: try again"); }
      throw err;
    }
    return { v: `${r}~${at}`, restored: true, decisionId: decision.decisionId };
  }

  // Permanent erasure (your decision): the record goes, if it's there, and
  // the marker says erased, forever. Nothing restores it afterwards.
  async function erase(userId, kind, id, { decision, by = "owner" } = {}) {
    if (by !== "owner" || !decision?.decisionId) throw fail(403, "not-authorized", "only your explicit, journaled decision erases a record");
    const cur = await read(userId, kind, id), m = await marker(userId, kind, id), at = now();
    const items = [];
    if (cur) { const c = expectCond(cur.v); items.push({ Delete: { TableName: table, Key: key(userId, kind, id), ConditionExpression: c.expr,
      ...(Object.keys(c.vals).length ? { ExpressionAttributeValues: c.vals } : {}) } }); }
    items.push({ Put: { TableName: table, Item: { ...markerKey(userId, kind, id), id: S(id), kind: S(kind), type: S(cur?.data.type || m?.type || ""),
      deletedAt: S(m && isDeleted(m) ? m.deletedAt : at), deletedBy: S(m && isDeleted(m) ? m.deletedBy || by : by), via: S(m && isDeleted(m) ? m.via || "erasure" : "erasure"),
      lastRev: S(cur ? cur.v : m?.lastRev || ""), rev: S(rev()), history: toAttr(m?.history || []), erasedAt: S(at), erasureDecision: S(decision.decisionId) },
      ...(m ? { ConditionExpression: "rev = :mr", ExpressionAttributeValues: { ":mr": S(m.rev) } } : { ConditionExpression: "attribute_not_exists(SK)" }) } });
    if (decision.put) items.push({ Put: decision.put });
    try { await dynamo.send(new TransactWriteItemsCommand({ TransactItems: items })); }
    catch (err) { if (err.name === "TransactionCanceledException") throw fail(409, "changed", "the record changed meanwhile: try again"); throw err; }
    return { erased: true, decisionId: decision.decisionId };
  }

  return { read, marker, create, update, mutate, remove, restore, erase };
}

// For a transaction that changes a record's data in place beside a journal
// entry (pending.js writeBills, financialCorrection): the condition that the
// record is still at the version read, and a new revision stamped with it.
function versionedUpdate(item, at) {
  const c = expectCond(tokenOf(item), "w");
  return { ConditionExpression: c.expr, values: { ...c.vals, ":wrev": S(newRev()), ":wnow": S(at) }, set: "updatedAt = :wnow, rev = :wrev" };
}

// Recovery: an export (or a restored table's items, DynamoDB JSON) with the
// deletion markers of the same or a later point applied. A record with a
// marker that says it's deleted (not restored since) or erased never comes
// back; markers are always kept. laterMarkers: markers from a newer source
// (the live table, a later export), which win over older ones.
function reconcile(items, laterMarkers = []) {
  // Per record, the marker that wins: an erasure always; otherwise the one
  // whose last event (deletion or restore) is the newest.
  const last = m => [m.deletedAt, m.restoredAt].filter(Boolean).sort().at(-1) || "";
  const markers = new Map();
  for (const it of [...items, ...laterMarkers]) {
    if (!String(it.SK?.S || "").startsWith(MARKER)) continue;
    const k = `${it.PK.S}|${it.SK.S.slice(MARKER.length)}`, m = markerOf(it), prev = markers.get(k)?.m;
    if (!prev || (!prev.erasedAt && (m.erasedAt || last(m) >= last(prev)))) markers.set(k, { m, it });
  }
  const keep = [], dropped = [];
  for (const it of items) {
    if (String(it.SK?.S || "").startsWith(MARKER)) continue;
    const m = RECORD_SK.test(it.SK.S) && markers.get(`${it.PK.S}|${it.SK.S}`)?.m;
    if (m && isDeleted(m)) { dropped.push({ PK: it.PK.S, SK: it.SK.S, why: m.erasedAt ? "erased" : "deleted" }); continue; }
    keep.push(it);
  }
  for (const { it } of markers.values()) keep.push(it);
  return { items: keep, dropped };
}

module.exports = { store, reconcile, versionedUpdate, KINDS, MARKER, META, RECORD_SK, newRev, tokenOf, isToken, clean, expectCond, isDeleted, markerOf };
