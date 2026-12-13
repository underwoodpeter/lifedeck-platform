// node --test cdk/lambda/test_records.js -- record integrity (records.js,
// FUTURE_ARCHITECTURE.md §18.20): a unique revision per write (identical
// timestamps included), conditional updates (409 changed, 410 deleted),
// explicit idempotent creation (a lost response retried), deletion markers
// written with the delete, no resurrection by stale clients, queues or
// creates, restore only by your journaled decision, erasure over every
// restore, recomputing read-modify-writes that never duplicate a bill, and
// markers through backup recovery. Synthetic records only, against an
// in-memory DynamoDB stand-in (fakedynamo.js); test_records_live.js runs
// the same guarantees against real DynamoDB.
const test = require("node:test");
const assert = require("node:assert/strict");
const { FakeDynamo, install } = require("./fakedynamo");
install();
const records = require("./records");
const { toAttr } = require("./journal");

const U = "owner";
const fixedNow = () => "2026-12-13T12:00:00.000Z";       // every write in the same millisecond
const setup = () => { const db = new FakeDynamo(); return { db, R: records.store({ dynamo: db, table: "main", now: fixedNow }) }; };
const legacy = (db, id, data, updatedAt = "2026-11-13T20:16:17.572Z") =>
  db.t("main").set(`USER#${U}|EVENT#${id}`, { PK: { S: `USER#${U}` }, SK: { S: `EVENT#${id}` }, data: toAttr({ id, ...data }), updatedAt: { S: updatedAt } });
const decision = id => ({ decisionId: id, put: { TableName: "intel", Item: { PK: { S: `USER#${U}` }, SK: { S: `DECISION#x#${id}` }, decisionId: { S: id } }, ConditionExpression: "attribute_not_exists(PK)" } });
const rejects = (p, code) => assert.rejects(p, e => e.code === code);

test("every write gets a new revision; an update based on an old one is refused, even in the same millisecond", async () => {
  const { R } = setup();
  const a = await R.create(U, "EVENT", "e_1", { type: "note", title: "Synthetic" }, { idem: "c1" });
  const b = await R.update(U, "EVENT", "e_1", { type: "note", title: "Synthetic 2" }, a.v);
  assert.notEqual(a.v, b.v);
  await rejects(R.update(U, "EVENT", "e_1", { type: "note", title: "stale" }, a.v), "changed");
  // Two devices from the same version at the same instant: exactly one wins.
  const out = await Promise.allSettled([R.update(U, "EVENT", "e_1", { title: "phone" }, b.v), R.update(U, "EVENT", "e_1", { title: "laptop" }, b.v)]);
  assert.deepEqual(out.map(o => o.status).sort(), ["fulfilled", "rejected"]);
  assert.equal(out.find(o => o.status === "rejected").reason.status, 409);
  await rejects(R.update(U, "EVENT", "e_1", { title: "no version" }, undefined), "unversioned");
});

test("a record from before revisions: its first write takes a revision; simultaneous legacy writes with one timestamp, one wins", async () => {
  const { db, R } = setup();
  legacy(db, "e_old", { type: "note", title: "Old" });
  const tok = records.tokenOf(db.t("main").get(`USER#${U}|EVENT#e_old`));
  assert.equal(tok, "u.2026-11-13T20:16:17.572Z");
  const out = await Promise.allSettled([R.update(U, "EVENT", "e_old", { type: "note", title: "A" }, tok), R.update(U, "EVENT", "e_old", { type: "note", title: "B" }, tok)]);
  assert.deepEqual(out.map(o => o.status).sort(), ["fulfilled", "rejected"]);
  assert.match((await R.read(U, "EVENT", "e_old")).v, /^r\./);
  await rejects(R.update(U, "EVENT", "e_old", { title: "again" }, tok), "changed");
});

test("a write that stamps only updatedAt (an older deployment during a rollback, a hand edit) still counts as a change", async () => {
  const { db, R } = setup();
  const { v } = await R.create(U, "EVENT", "e_rb", { type: "note", title: "x" }, { idem: "c" });
  const it = db.t("main").get(`USER#${U}|EVENT#e_rb`);
  db.t("main").set(`USER#${U}|EVENT#e_rb`, { ...it, data: toAttr({ id: "e_rb", type: "note", title: "edited by old code" }), updatedAt: { S: "2026-12-13T12:00:05.000Z" } });
  await rejects(R.update(U, "EVENT", "e_rb", { type: "note", title: "stale" }, v), "changed");
  await rejects(R.remove(U, "EVENT", "e_rb", v), "changed");
});

test("creation is explicit and idempotent: a lost response retried returns the same record; any other create of that id is refused", async () => {
  const { R } = setup();
  const first = await R.create(U, "EVENT", "e_n", { type: "task", title: "New" }, { idem: "k1" });
  const retry = await R.create(U, "EVENT", "e_n", { type: "task", title: "New" }, { idem: "k1" });   // the response was lost
  assert.deepEqual([retry.v, retry.repeated], [first.v, true]);
  await rejects(R.create(U, "EVENT", "e_n", { type: "task" }, { idem: "k2" }), "exists");
  await R.update(U, "EVENT", "e_n", { type: "task", title: "Edited elsewhere" }, first.v);
  await assert.rejects(R.create(U, "EVENT", "e_n", { type: "task" }, { idem: "k1" }), e => e.status === 409);   // a late replay never overwrites the edit
  await assert.rejects(R.create(U, "EVENT", "e_x", { type: "task" }, {}), e => e.code === "no-idem");
});

test("deletion writes its marker in the same transaction; stale saves, queues, creates and automation can't bring the record back", async () => {
  const { db, R } = setup();
  for (const [id, title] of [["n_lamp", "Synthetic lamp"], ["n_appl", "Synthetic appliance set"], ["n_dupups", "Duplicate UPS"]]) legacy(db, id, { type: "note", kind: "thing", title });
  const stale = {};
  for (const id of ["n_lamp", "n_appl", "n_dupups"]) stale[id] = (await R.read(U, "EVENT", id)).v;   // what an old tab holds
  for (const id of Object.keys(stale)) await R.remove(U, "EVENT", id, stale[id], { by: "owner", via: "app" });
  for (const id of Object.keys(stale)) {
    const m = await R.marker(U, "EVENT", id);
    assert.deepEqual([m.kind, m.type, m.deletedBy, m.via, m.lastRev], ["EVENT", "note", "owner", "app", stale[id]]);
    assert.equal(JSON.stringify(m).includes("Synthetic lamp") || JSON.stringify(m).includes("UPS"), false, "a marker holds no content");
    await rejects(R.update(U, "EVENT", id, { type: "note", title: "from a stale tab" }, stale[id]), "deleted");          // a stale edit
    await rejects(R.create(U, "EVENT", id, { type: "note", title: "from an offline queue" }, { idem: "q" + id }), "deleted"); // a replayed create
    await rejects(R.mutate(U, "EVENT", id, d => ({ ...d, title: "automatic" })), "deleted");                            // automation
    assert.equal(await R.read(U, "EVENT", id), null);
  }
  // The same delete again (a lost response) is fine; a delete of something else at that id is told it's gone.
  assert.deepEqual(await R.remove(U, "EVENT", "n_lamp", stale.n_lamp), { deleted: true, repeated: true });
  await rejects(R.remove(U, "EVENT", "n_lamp", "r.zz.0000000000000000"), "deleted");
});

test("a delete based on an old version is refused (the record was edited elsewhere); delete and edit racing: exactly one wins", async () => {
  const { R } = setup();
  const { v } = await R.create(U, "EVENT", "e_d", { type: "note", title: "x" }, { idem: "c" });
  const v2 = (await R.update(U, "EVENT", "e_d", { type: "note", title: "edited" }, v)).v;
  await rejects(R.remove(U, "EVENT", "e_d", v), "changed");
  assert.ok(await R.read(U, "EVENT", "e_d"));
  const out = await Promise.allSettled([R.remove(U, "EVENT", "e_d", v2), R.update(U, "EVENT", "e_d", { type: "note", title: "late edit" }, v2)]);
  assert.equal(out.filter(o => o.status === "fulfilled").length, 1);
  const cur = await R.read(U, "EVENT", "e_d"), m = await R.marker(U, "EVENT", "e_d");
  assert.ok(cur ? !m : m.lastRev === v2, "either edited and not deleted, or deleted with the version it saw");
});

test("restore: only your journaled decision, in one transaction with the journal entry; never over a record, never twice at once", async () => {
  const { db, R } = setup();
  const { v } = await R.create(U, "EVENT", "e_r", { type: "note", title: "Keep" }, { idem: "c" });
  await R.remove(U, "EVENT", "e_r", v, { by: "owner", via: "app" });
  await rejects(R.restore(U, "EVENT", "e_r", { type: "note", title: "Keep" }, {}), "not-authorized");
  await rejects(R.restore(U, "EVENT", "e_r", { type: "note" }, { decision: decision("d1"), by: "automatic" }), "not-authorized");
  const out = await Promise.allSettled([R.restore(U, "EVENT", "e_r", { type: "note", title: "Keep" }, { decision: decision("d2") }),
    R.restore(U, "EVENT", "e_r", { type: "note", title: "Keep" }, { decision: decision("d3") })]);
  assert.equal(out.filter(o => o.status === "fulfilled").length, 1, "two restores at once: one");
  const m = await R.marker(U, "EVENT", "e_r");
  assert.ok(m.restoredAt && !records.isDeleted(m));
  assert.equal(db.items("intel").length, 1, "the winning restore's decision, journaled with it; the loser wrote nothing");
  assert.equal(db.items("intel")[0].decisionId.S, (await R.read(U, "EVENT", "e_r")).item.restoreDecision.S, "the record names the decision that restored it");
  // Deleted again later: the history keeps the first deletion and its restore.
  await R.remove(U, "EVENT", "e_r", (await R.read(U, "EVENT", "e_r")).v, { by: "owner", via: "app" });
  const m2 = await R.marker(U, "EVENT", "e_r");
  assert.ok(records.isDeleted(m2)); assert.equal(m2.history.length, 1); assert.ok(m2.history[0].restoredAt);
});

test("erasure overrides every restore: racing a restore, after a restore, and through recovery", async () => {
  const { db, R } = setup();
  const { v } = await R.create(U, "EVENT", "e_e", { type: "note", title: "Erase me" }, { idem: "c" });
  await R.remove(U, "EVENT", "e_e", v, { by: "owner" });
  // Erasure and restore at the same moment: never restored-and-erased-and-present.
  await Promise.allSettled([R.erase(U, "EVENT", "e_e", { decision: decision("er1") }), R.restore(U, "EVENT", "e_e", { type: "note" }, { decision: decision("rs1") })]);
  if (await R.read(U, "EVENT", "e_e")) await R.erase(U, "EVENT", "e_e", { decision: decision("er2") });   // the restore won: erase now
  assert.equal(await R.read(U, "EVENT", "e_e"), null);
  assert.ok((await R.marker(U, "EVENT", "e_e")).erasedAt);
  await rejects(R.restore(U, "EVENT", "e_e", { type: "note" }, { decision: decision("rs2") }), "erased");
  await rejects(R.create(U, "EVENT", "e_e", { type: "note" }, { idem: "z" }), "erased");
  await rejects(R.update(U, "EVENT", "e_e", { type: "note" }, v), "erased");
  // Recovery from a backup taken before the erasure: the record doesn't come back.
  const before = [{ PK: { S: `USER#${U}` }, SK: { S: "EVENT#e_e" }, data: toAttr({ id: "e_e", title: "Erase me" }), rev: { S: v } }];
  const liveMarkers = db.items("main").filter(i => i.SK.S.startsWith(records.MARKER));
  const rec = records.reconcile(before, liveMarkers);
  assert.deepEqual(rec.dropped, [{ PK: `USER#${U}`, SK: "EVENT#e_e", why: "erased" }]);
  assert.ok(rec.items.some(i => i.SK.S === "DELETED#EVENT#e_e"), "the marker comes through recovery");
});

test("recovery keeps deletion markers and applies later ones; a record restored after its deletion stays", async () => {
  const { db, R } = setup();
  const a = await R.create(U, "EVENT", "e_a", { type: "note" }, { idem: "a" });
  const b = await R.create(U, "EVENT", "e_b", { type: "note" }, { idem: "b" });
  await R.remove(U, "EVENT", "e_a", a.v, { by: "owner" });
  const exportX = structuredClone(db.items("main"));                 // a backup now: e_b and e_a's marker
  await R.remove(U, "EVENT", "e_b", b.v, { by: "owner" });            // deleted after the backup
  await R.restore(U, "EVENT", "e_a", { type: "note" }, { decision: decision("r") });   // restored after the backup
  const rec = records.reconcile(exportX, db.items("main").filter(i => i.SK.S.startsWith(records.MARKER)));
  assert.deepEqual(rec.dropped.map(d => d.SK), ["EVENT#e_b"], "deleted later: not brought back by the older backup");
  assert.equal(rec.items.filter(i => i.SK.S.startsWith(records.MARKER)).length, 2);
  // The backup alone (no later markers): its own markers still apply.
  assert.deepEqual(records.reconcile(exportX).items.map(i => i.SK.S).sort(), ["DELETED#EVENT#e_a", "EVENT#e_b"]);
  // An export round trip (DynamoDB JSON) loses nothing a marker needs.
  const roundTrip = JSON.parse(JSON.stringify(exportX));
  assert.deepEqual(records.reconcile(roundTrip).items.map(i => i.SK.S).sort(), ["DELETED#EVENT#e_a", "EVENT#e_b"]);
});

test("read-modify-write recomputes from the current record on a conflict: concurrent bill filings all land, once each", async () => {
  const { R } = setup();
  await R.create(U, "EVENT", "e_acct", { type: "utility_account", provider: "Synthetic Power", billHistory: [] }, { idem: "a" });
  const file = bill => R.mutate(U, "EVENT", "e_acct", d => (d.billHistory || []).some(b => b.id === bill.id) ? null : { ...d, billHistory: [...(d.billHistory || []), bill] });
  const bills = Array.from({ length: 8 }, (_, i) => ({ id: `bill_${i}`, totalAmount: 10 + i, sourceItemId: `p${i}` }));
  await Promise.all([...bills.map(file), file(bills[0]), file(bills[3])]);           // two of them twice (a retried email)
  const hist = (await R.read(U, "EVENT", "e_acct")).data.billHistory;
  assert.deepEqual(hist.map(b => b.id).sort(), bills.map(b => b.id).sort(), "every bill once, none lost, none twice");
  // An app edit racing the mail pipeline: the edit is refused, the bill stays, and the app's retry sees both.
  const seen = await R.read(U, "EVENT", "e_acct");
  await file({ id: "bill_mail", totalAmount: 5 });
  await rejects(R.update(U, "EVENT", "e_acct", { ...seen.data, provider: "Renamed" }, seen.v), "changed");
  const fresh = await R.read(U, "EVENT", "e_acct");
  await R.update(U, "EVENT", "e_acct", { ...fresh.data, provider: "Renamed" }, fresh.v);
  const end = (await R.read(U, "EVENT", "e_acct")).data;
  assert.equal(end.provider, "Renamed"); assert.ok(end.billHistory.some(b => b.id === "bill_mail"));
});

test("request-only fields are never stored; ids must be plain", async () => {
  const { db, R } = setup();
  await R.create(U, "EVENT", "e_m", { type: "note", _v: "r.x.0000000000000000", _create: "k", _masked: [{ path: "x" }], _restore: true }, { idem: "k" });
  assert.deepEqual(Object.keys(JSON.parse(JSON.stringify(require("./journal").fromAttr(db.t("main").get(`USER#${U}|EVENT#e_m`).data)))).sort(), ["id", "type"]);
  await assert.rejects(R.create(U, "EVENT", "a#b", { type: "note" }, { idem: "k" }), e => e.code === "bad-id");
  await assert.rejects(R.create(U, "SETTINGS", "x", {}, { idem: "k" }), /not a record kind/);
});

test("audit: no writer of records bypasses records.js (app, mail pipeline, automation, modules, tools)", () => {
  const fs = require("node:fs"), path = require("node:path");
  const dir = __dirname;
  const WRITE = /new (?:Doc)?(?:Put|Update|Delete)(?:Item)?Command\(|TransactWriteItemsCommand\(|\b(?:putItem|delItem)\(/;
  const RECORD_KEY = /SK: *\{? *(?:S: *)?[`"'](?:EVENT|TRAVELER|VISA|CURRENCY|DELETED)#|sk\("(?:EVENT|TRAVELER|VISA|CURRENCY)"|`(?:EVENT|TRAVELER|VISA|CURRENCY)#\$\{/;
  const ALLOWED = /records\.versionedUpdate|\$\{w\.set\}|w\.ConditionExpression/;   // in-place updates stamped and checked by records.js
  const files = [...fs.readdirSync(dir).filter(f => f.endsWith(".js") && !/^test_|^fakedynamo|^records\.js$/.test(f)).map(f => path.join(dir, f)),
    ...fs.readdirSync(path.join(dir, "modules")).map(f => path.join(dir, "modules", f))];
  const bypass = [];
  for (const f of files) {
    const lines = fs.readFileSync(f, "utf8").split("\n");
    lines.forEach((l, i) => {
      if (!WRITE.test(l) || /^\s*\/\//.test(l)) return;
      const win = lines.slice(i, i + 8).join("\n");
      if (RECORD_KEY.test(win) && !ALLOWED.test(win)) bypass.push(`${path.basename(f)}:${i + 1}`);
    });
  }
  assert.deepEqual(bypass, [], "every record write goes through records.js");
  // The one writer outside the Lambdas (the card importer, where present: it
  // isn't part of the public release) stamps a revision and checks markers.
  const importer = path.join(dir, "../../tools/card-import/card_import.py");
  if (fs.existsSync(importer)) {
    const py = fs.readFileSync(importer, "utf8");
    assert.match(py, /rev = :r/); assert.match(py, /DELETED#EVENT#/);
    assert.doesNotMatch(py, /put-item[^\n]*EVENT#/);
  }
});
