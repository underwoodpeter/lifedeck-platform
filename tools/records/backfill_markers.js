#!/usr/bin/env node
// Deletion markers for records deleted before records.js existed (deleted by
// hand, outside the app), so no stale device can re-create them. Each one is
// your named decision: a spec lists them; nothing is inferred from what's
// missing (a record absent from the table isn't assumed to be an intentional
// deletion). Idempotent: a marker that exists is left as it is; a record that
// still exists is refused. Dry run unless --apply. Prints ids, never content.
//
//   node tools/records/backfill_markers.js --table tripdeck --owner <sub> --spec markers.json [--apply]
//
// spec: [{ "id": "n_…", "kind": "EVENT", "type": "note", "deletedOn": "2026-12-12", "reason": "…", "lastRev": "u.<updatedAt>" }]
const fs = require("node:fs");
const path = require("node:path");
const { DynamoDBClient, GetItemCommand, PutItemCommand } = require("@aws-sdk/client-dynamodb");
const records = require(path.join(__dirname, "../../cdk/lambda/records"));
const { toAttr } = require(path.join(__dirname, "../../cdk/lambda/journal"));

const arg = name => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : null; };
const table = arg("table"), owner = arg("owner"), spec = arg("spec"), apply = process.argv.includes("--apply");
if (!table || !owner || !spec) { console.error("--table, --owner and --spec are required"); process.exit(2); }
const dynamo = new DynamoDBClient({});
const S = v => ({ S: String(v) });

(async () => {
  const list = JSON.parse(fs.readFileSync(spec, "utf8"));
  const out = [];
  for (const m of list) {
    const kind = m.kind || "EVENT";
    if (!records.KINDS.includes(kind) || !m.id || !m.reason || !/^\d{4}-\d{2}-\d{2}$/.test(m.deletedOn || "")) { out.push({ id: m.id, result: "refused: needs kind, id, deletedOn and reason" }); continue; }
    const PK = S(`USER#${owner}`);
    const rec = (await dynamo.send(new GetItemCommand({ TableName: table, Key: { PK, SK: S(`${kind}#${m.id}`) }, ConsistentRead: true }))).Item;
    if (rec) { out.push({ id: m.id, result: "refused: the record exists" }); continue; }
    const at = new Date().toISOString();
    const item = { PK, SK: S(`${records.MARKER}${kind}#${m.id}`), id: S(m.id), kind: S(kind), type: S(m.type || kind.toLowerCase()), deletedAt: S(at),
      deletedOn: S(m.deletedOn), deletedBy: S("owner"), via: S("manual"), reason: S(String(m.reason).slice(0, 200)), lastRev: S(m.lastRev || ""),
      rev: S(records.newRev()), history: toAttr([]), backfilled: { BOOL: true } };
    if (!apply) { out.push({ id: m.id, result: "would mark" }); continue; }
    try { await dynamo.send(new PutItemCommand({ TableName: table, Item: item, ConditionExpression: "attribute_not_exists(SK)" })); out.push({ id: m.id, result: "marked" }); }
    catch (e) { if (e.name === "ConditionalCheckFailedException") out.push({ id: m.id, result: "already marked (unchanged)" }); else throw e; }
  }
  console.log(JSON.stringify({ table, apply, markers: out }, null, 2));
})().catch(e => { console.error(e.message); process.exit(1); });
