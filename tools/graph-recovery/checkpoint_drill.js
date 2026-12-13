#!/usr/bin/env node
// The checkpoint restore drill (RUNBOOK.md -> Knowledge graph, restore drill
// step 4): the graph and the journal imported from one coordinated
// checkpoint's exports into restore-drill-* tables (the graph with its
// GSIs), verified inside the pending Lambda (graphRestoreDrill: sealed
// content opened with the live key table, hash chains, pointers, aliases,
// journal references, erasures, and item by item against live), then those
// tables deleted. Never touches a live table. Prints counts only.
//
//   node tools/graph-recovery/checkpoint_drill.js [CHECKPOINT]   (default: the latest)
//   env: BACKUP_BUCKET (default tripdeck-backups-<account>), PENDING_FUNCTION
const { execFileSync } = require("child_process");
const aws = (...a) => JSON.parse(execFileSync("aws", [...a, "--output", "json"], { stdio: ["ignore", "pipe", "pipe"] }).toString() || "null");
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function main() {
  const account = aws("sts", "get-caller-identity").Account;
  const bucket = process.env.BACKUP_BUCKET || `tripdeck-backups-${account}`;
  const fn = process.env.PENDING_FUNCTION || aws("lambda", "list-functions", "--query", "Functions[?contains(FunctionName,'TripdeckPendingLambda')].FunctionName")[0];
  const name = process.argv[2] || aws("s3api", "list-objects-v2", "--bucket", bucket, "--prefix", "checkpoints/", "--query", "Contents[].Key").filter(k => k.endsWith(".json")).sort().pop().slice(12, -5);
  const ckpt = JSON.parse(execFileSync("aws", ["s3", "cp", `s3://${bucket}/checkpoints/${name}.json`, "-"]).toString());
  const stamp = name.replace(/[^0-9]/g, "").slice(0, 12);
  const live = aws("dynamodb", "describe-table", "--table-name", "tripdeck-graph").Table;
  const gsis = (live.GlobalSecondaryIndexes || []).map(g => ({ IndexName: g.IndexName, KeySchema: g.KeySchema, Projection: g.Projection }));
  const attrs = live.AttributeDefinitions;
  const tables = {};
  for (const [source, role] of [["tripdeck-graph", "graph"], ["tripdeck-intel", "intel"]]) {
    const exp = ckpt.exports.find(e => e.table === source);
    if (!exp) throw new Error(`checkpoint ${name} has no ${source} export`);
    const d = aws("dynamodb", "describe-export", "--export-arn", exp.exportArn).ExportDescription;
    if (d.ExportStatus !== "COMPLETED") throw new Error(`${source} export isn't complete`);
    const target = `restore-drill-ckpt-${role}-${stamp}`;
    const params = { TableName: target, BillingMode: "PAY_PER_REQUEST", KeySchema: [{ AttributeName: "PK", KeyType: "HASH" }, { AttributeName: "SK", KeyType: "RANGE" }],
      AttributeDefinitions: role === "graph" ? attrs : [{ AttributeName: "PK", AttributeType: "S" }, { AttributeName: "SK", AttributeType: "S" }],
      ...(role === "graph" && gsis.length ? { GlobalSecondaryIndexes: gsis } : {}) };
    const prefix = `${d.S3Prefix ? d.S3Prefix + "/" : ""}AWSDynamoDB/${d.ExportArn.split("/").pop()}/data/`;
    const imp = aws("dynamodb", "import-table", "--table-creation-parameters", JSON.stringify(params), "--input-format", "DYNAMODB_JSON", "--input-compression-type", "GZIP",
      "--s3-bucket-source", JSON.stringify({ S3Bucket: bucket, S3KeyPrefix: prefix })).ImportTableDescription;
    tables[role] = { target, importArn: imp.ImportArn, exported: d.ItemCount };
    console.log(`importing ${source} (${d.ItemCount} items, ${name}) into ${target}`);
  }
  for (const t of Object.values(tables)) {
    for (;;) {
      const s = aws("dynamodb", "describe-import", "--import-arn", t.importArn).ImportTableDescription;
      if (s.ImportStatus === "COMPLETED") { t.imported = s.ImportedItemCount; t.errors = s.ErrorCount; break; }
      if (["FAILED", "CANCELLED"].includes(s.ImportStatus)) throw new Error(`${t.target}: import ${s.ImportStatus} ${s.FailureMessage || ""}`);
      await sleep(20000);
    }
    console.log(`${t.target}: ${t.imported} of ${t.exported} items imported, ${t.errors} errors`);
  }
  let result;
  try {
    const fs = require("fs"), path = require("path"), dir = fs.mkdtempSync(path.join(require("os").tmpdir(), "ckpt-drill-")), file = path.join(dir, "out.json");
    const payload = JSON.stringify({ graphRestoreDrill: { graphTable: tables.graph.target, journalTable: tables.intel.target } });
    try {
      execFileSync("aws", ["lambda", "invoke", "--function-name", fn, "--payload", payload, "--cli-binary-format", "raw-in-base64-out", "--cli-read-timeout", "300", file], { stdio: ["ignore", "pipe", "pipe"] });
      result = JSON.parse(fs.readFileSync(file, "utf8"));
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  } finally {
    for (const t of Object.values(tables)) if (/^restore-drill-/.test(t.target)) { aws("dynamodb", "delete-table", "--table-name", t.target); console.log(`deleted ${t.target}`); }
  }
  console.log(JSON.stringify({ checkpoint: name, imported: Object.fromEntries(Object.entries(tables).map(([k, t]) => [k, { exported: t.exported, imported: t.imported, errors: t.errors }])), drill: result }, null, 2));
  const bad = !result || result.error || Object.values(result.households || {}).some(h => h.problems);
  process.exit(bad ? 1 : 0);
}
main().catch(e => { console.error(e.message); process.exit(1); });
