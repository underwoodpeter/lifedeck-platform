// node --test cdk/lambda/test_backup.js -- long-term backups (backup.js):
// weekly exports, and the daily check of each export against its manifest.
// DynamoDB and S3 are in-memory stand-ins.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const zlib = require("node:zlib");
const Module = require("node:module");

let objects, exportsList, exportCalls;
const cmd = name => class { constructor(input) { this.input = input; this.name = name; } };
const fakes = {
  "@aws-sdk/client-dynamodb": {
    DynamoDBClient: class { async send(c) {
      if (c.name === "Export") { exportCalls.push(c.input); return { ExportDescription: { ExportArn: `${c.input.TableArn}/export/x`, ExportStatus: "IN_PROGRESS" } }; }
      if (c.name === "List") return { ExportSummaries: exportsList.filter(e => e.desc.TableArn === c.input.TableArn).map(e => ({ ExportArn: e.desc.ExportArn, ExportStatus: e.status })) };
      if (c.name === "Describe") return { ExportDescription: exportsList.find(e => e.desc.ExportArn === c.input.ExportArn).desc };
      return {};
    } },
    ExportTableToPointInTimeCommand: cmd("Export"), ListExportsCommand: cmd("List"), DescribeExportCommand: cmd("Describe"),
  },
  "@aws-sdk/client-s3": {
    S3Client: class { async send(c) {
      if (c.name === "Get") {
        if (!objects.has(c.input.Key)) throw Object.assign(new Error("no such key"), { name: "NoSuchKey" });
        const b = objects.get(c.input.Key);
        return { Body: { transformToByteArray: async () => new Uint8Array(b) } };
      }
      if (c.name === "Put") { objects.set(c.input.Key, Buffer.from(c.input.Body)); return {}; }
      if (c.name === "ListObjects") return { Contents: [...objects.keys()].filter(k => k.startsWith(c.input.Prefix)).map(Key => ({ Key })) };
      return {};
    } },
    GetObjectCommand: cmd("Get"), PutObjectCommand: cmd("Put"), ListObjectsV2Command: cmd("ListObjects"),
  },
};
const load = Module._load;
Module._load = function (request, ...rest) { return fakes[request] || load.call(this, request, ...rest); };
const ARN = "arn:aws:dynamodb:us-east-1:111122223333:table/tripdeck-intel";
process.env.BACKUP_BUCKET = "backups"; process.env.BACKUP_TABLE_ARNS = ARN;
const { start, verify, archiveStatus, escrow } = require("./backup")._test;

// A finished export of n items in one data file, as DynamoDB writes it.
function addExport(when, n, { tamper = false, status = "COMPLETED" } = {}) {
  const id = `e${exportsList.length}`;
  const base = `exports/tripdeck-intel/${when.slice(0, 10)}/AWSDynamoDB/${id}/`;
  const data = zlib.gzipSync(Array.from({ length: n }, (_, i) => JSON.stringify({ Item: { PK: { S: "USER#o" }, SK: { S: `DECISION#${i}` } } })).join("\n") + "\n");
  const key = `${base}data/part-0.json.gz`;
  objects.set(key, tamper ? Buffer.concat([data, Buffer.from("x")]) : data);
  objects.set(`${base}manifest-files.json`, Buffer.from(JSON.stringify({ itemCount: n, md5Checksum: crypto.createHash("md5").update(data).digest("base64"), dataFileS3Key: key }) + "\n"));
  objects.set(`${base}manifest-summary.json`, Buffer.from("{}"));
  exportsList.push({ status, desc: { ExportArn: `${ARN}/export/${id}`, TableArn: ARN, S3Bucket: "backups", ExportManifest: `${base}manifest-summary.json`, ExportTime: when, ItemCount: n } });
  return base;
}
const reset = () => { objects = new Map(); exportsList = []; exportCalls = []; };
const json = k => JSON.parse(objects.get(k).toString());

test("start exports each table, one per day (same client token on a repeat)", async () => {
  reset();
  const now = new Date("2026-12-13T06:00:00Z");
  await start(now); await start(now);
  assert.equal(exportCalls.length, 2);
  assert.equal(exportCalls[0].S3Prefix, "exports/tripdeck-intel/2026-12-13");
  assert.equal(exportCalls[0].ExportFormat, "DYNAMODB_JSON");
  assert.equal(exportCalls[0].ClientToken, exportCalls[1].ClientToken);
  assert.notEqual(exportCalls[0].ClientToken, (await (async () => { exportCalls = []; await start(new Date("2026-12-20T06:00:00Z")); return exportCalls[0].ClientToken; })()));
});

test("one checkpoint: every table exported as of the same instant, inside point-in-time recovery", async () => {
  reset();
  const out = await start(new Date("2026-12-13T06:07:00Z"));
  assert.equal(out.checkpoint, "2026-12-13T05:00:00.000Z", "the hour at least 15 minutes back");
  assert.equal(new Set(exportCalls.map(c => c.ExportTime.toISOString())).size, 1, "the same ExportTime for every table");
  assert.deepEqual(json("checkpoints/2026-12-13T05:00:00.000Z.json").exports.map(e => e.table), exportCalls.map(c => c.TableArn.split("/").pop()));
});

test("a good export is verified once: hashes and counts recorded, latest.json updated", async () => {
  reset();
  const base = addExport("2026-12-13T06:00:00.000Z", 977);
  const out = await verify(new Date("2026-12-14T07:00:00Z"));
  assert.equal(out.tables["tripdeck-intel"].itemCount, 977);
  const v = json(`${base}verification.json`);
  assert.equal(v.ok, true);
  assert.equal(v.files[0].sha256, crypto.createHash("sha256").update(objects.get(`${base}data/part-0.json.gz`)).digest("hex"));
  assert.equal(json("latest.json").tables["tripdeck-intel"].itemCount, 977);
  objects.set(`${base}data/part-0.json.gz`, Buffer.from("changed after verification"));
  await verify(new Date("2026-12-14T07:00:00Z"));               // not re-read
  assert.equal(json(`${base}verification.json`).verifiedAt, v.verifiedAt);
});

test("a corrupted file fails the check and raises", async () => {
  reset();
  addExport("2026-12-13T06:00:00.000Z", 10, { tamper: true });
  await assert.rejects(verify(new Date("2026-12-14T07:00:00Z")), /MD5 mismatch/);
});

test("no verified backup for more than 8 days raises", async () => {
  reset();
  addExport("2026-12-01T06:00:00.000Z", 10);
  await assert.rejects(verify(new Date("2026-12-14T07:00:00Z")), /no verified backup in 8 days/);
  reset();
  await assert.rejects(verify(new Date("2026-12-14T07:00:00Z")), /no verified backup/);
});

test("a failed export raises; one still running is left for tomorrow", async () => {
  reset();
  addExport("2026-12-13T06:00:00.000Z", 10);
  addExport("2026-12-14T06:00:00.000Z", 10, { status: "IN_PROGRESS" });
  await verify(new Date("2026-12-14T07:00:00Z"));
  addExport("2026-12-14T06:00:00.000Z", 10, { status: "FAILED" });
  await assert.rejects(verify(new Date("2026-12-14T07:00:00Z")), /export failed/);
});

test("the extraction archive: a failed run, or none in two days, is a problem; a good run is not", async () => {
  const now = new Date("2026-12-11T12:00:00Z");
  const put = (host, st) => objects.set(`status/${host}.json`, Buffer.from(JSON.stringify({ host, ...st })));
  objects = new Map();
  let problems = [];
  await archiveStatus(now, problems);
  assert.deepEqual(problems, ["archive: no backup has run yet"]);
  put("mac", { at: "2026-12-11T03:30:00Z", ok: true, bytes: 100 });
  problems = [];
  const out = await archiveStatus(now, problems);
  assert.deepEqual([problems, out[0].lastOkAt], [[], "2026-12-11T03:30:00Z"]);
  put("mac", { at: "2026-12-11T03:30:00Z", ok: false, lastOkAt: "2026-12-10T03:30:00Z", problems: ["upload refused"] });
  problems = [];
  await archiveStatus(now, problems);
  assert.deepEqual(problems, ["archive mac: last run failed (upload refused)"]);
  put("mac", { at: "2026-12-08T03:30:00Z", ok: true });
  problems = [];
  await archiveStatus(now, problems);
  assert.deepEqual(problems, ["archive mac: no verified backup in 2 days"]);
});

test("the key escrow: the key table alone, to its own bucket, as of a checkpoint", async () => {
  reset();
  assert.deepEqual(await escrow(new Date("2026-12-13T05:30:00Z")), { skipped: "no key table" });
  process.env.KEY_TABLE_ARN = "arn:aws:dynamodb:us-east-1:111122223333:table/tripdeck-graph-keys"; process.env.KEY_ESCROW_BUCKET = "escrow-bucket";
  const out = await escrow(new Date("2026-12-13T05:30:00Z"));
  assert.equal(exportCalls.length, 1);
  assert.deepEqual([exportCalls[0].TableArn.split("/").pop(), exportCalls[0].S3Bucket, exportCalls[0].S3Prefix, out.at], ["tripdeck-graph-keys", "escrow-bucket", "escrow/2026-12-13", "2026-12-13T05:00:00.000Z"]);
  delete process.env.KEY_TABLE_ARN; delete process.env.KEY_ESCROW_BUCKET;
});
