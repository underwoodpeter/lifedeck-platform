#!/usr/bin/env node
// Deletion markers through recovery (records.js reconcile, RUNBOOK.md →
// Long-term backups → Recovery): a main-table export restored into a
// restore-drill-* table comes back as it was at that checkpoint, so a record
// deleted or erased afterwards would reappear. This applies the markers the
// restored table already has and those of a newer source (the live table,
// or a later restored export): records deleted (not restored since) or erased
// are removed from the restored table, and every marker is copied into it.
//
//   node tools/records/reconcile_markers.js --target restore-drill-tripdeck --markers tripdeck          # dry run
//   node tools/records/reconcile_markers.js --target restore-drill-tripdeck --markers tripdeck --apply
//   node tools/records/reconcile_markers.js --audit tripdeck          # read-only: records present that a marker says are deleted
//
// --audit is the check after any period when code older than records.js may
// have written (RUNBOOK → Record integrity → Rollback): it lists, never fixes.
//
// Only ever writes the --target table, and only one named restore-drill-*.
// Prints counts and keys, never record content. Needs @aws-sdk/client-dynamodb
// (NODE_PATH) and AWS credentials.
const path = require("node:path");
const { DynamoDBClient, ScanCommand, DeleteItemCommand, PutItemCommand } = require("@aws-sdk/client-dynamodb");
const records = require(path.join(__dirname, "../../cdk/lambda/records"));

const arg = name => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : null; };
const target = arg("target"), source = arg("markers"), apply = process.argv.includes("--apply"), audit = arg("audit");
if (!audit && (!target || !/^restore-drill-/.test(target))) { console.error("--target must be a restore-drill-* table (or --audit <table>, read-only)"); process.exit(2); }
const dynamo = new DynamoDBClient({});

async function scan(TableName, filter) {
  const out = []; let ExclusiveStartKey;
  do {
    const r = await dynamo.send(new ScanCommand({ TableName, ExclusiveStartKey, ...(filter ? { FilterExpression: "begins_with(SK, :m)", ExpressionAttributeValues: { ":m": { S: records.MARKER } } } : {}) }));
    out.push(...(r.Items || [])); ExclusiveStartKey = r.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return out;
}

(async () => {
  if (audit) {
    const { dropped } = records.reconcile(await scan(audit, false));
    console.log(JSON.stringify({ table: audit, presentButMarkedDeleted: dropped }, null, 2));
    return;
  }
  const items = await scan(target, false);
  const later = source ? await scan(source, true) : [];
  const { items: keep, dropped } = records.reconcile(items, later);
  const have = new Set(items.map(i => `${i.PK.S}|${i.SK.S}`));
  const markersToAdd = keep.filter(i => i.SK.S.startsWith(records.MARKER) && !have.has(`${i.PK.S}|${i.SK.S}`));
  const markersToUpdate = keep.filter(i => i.SK.S.startsWith(records.MARKER) && have.has(`${i.PK.S}|${i.SK.S}`)
    && JSON.stringify(i) !== JSON.stringify(items.find(x => x.PK.S === i.PK.S && x.SK.S === i.SK.S)));
  console.log(JSON.stringify({ target, markersFrom: source || "(the target only)", scanned: items.length, laterMarkers: later.length,
    remove: dropped, addMarkers: markersToAdd.length, updateMarkers: markersToUpdate.length, apply }, null, 2));
  if (!apply) return;
  for (const d of dropped) {
    await dynamo.send(new DeleteItemCommand({ TableName: target, Key: { PK: { S: d.PK }, SK: { S: d.SK } } }));
  }
  for (const m of [...markersToAdd, ...markersToUpdate]) await dynamo.send(new PutItemCommand({ TableName: target, Item: m }));
  console.log(`removed ${dropped.length} record(s); wrote ${markersToAdd.length + markersToUpdate.length} marker(s) into ${target}`);
})().catch(e => { console.error(e.message); process.exit(1); });
