// Long-term backups (TripdeckBackupLambda): every week a native DynamoDB
// export of each table -- the main table, the Inbox and the decision journal
// -- to the backups bucket, and every day a check of each finished export:
// every data file's MD5 against the export's own manifest, its SHA-256
// recorded, its items counted, all written next to the export as
// verification.json (and a one-page latest.json at the top of the bucket).
// A failed check, or no verified backup of a table for STALE_DAYS, throws, so
// the Lambda's error alarm fires.
//
// Exports are gzipped DynamoDB JSON: readable without AWS, and importable
// into a new table (RUNBOOK.md -> Long-term backups). They outlive point-in-
// time recovery's 35 days. The bucket keeps every version, its objects can't
// be deleted except by the account root, and this Lambda can only add to it.
//
// The same daily check reads the mail-agent extraction archive's status
// (tools/archive-backup writes status/<host>.json to the archive bucket after
// every run): a failed run, or none in ARCHIVE_STALE_DAYS, is a problem too.
// It reads only the status files, never the archive.
const crypto = require("crypto");
const zlib = require("zlib");
const { DynamoDBClient, ExportTableToPointInTimeCommand, ListExportsCommand, DescribeExportCommand } = require("@aws-sdk/client-dynamodb");
const { S3Client, GetObjectCommand, PutObjectCommand, ListObjectsV2Command } = require("@aws-sdk/client-s3");

const BUCKET = process.env.BACKUP_BUCKET;
const TABLES = (process.env.BACKUP_TABLE_ARNS || "").split(",").filter(Boolean);
const STALE_DAYS = 8;
const ARCHIVE_BUCKET = process.env.ARCHIVE_BUCKET;
const ARCHIVE_STALE_DAYS = 2;

const ddb = new DynamoDBClient({});
const s3 = new S3Client({});

const nameOf = arn => arn.split("/").pop();
const day = d => d.toISOString().slice(0, 10);

async function bytes(Key, Bucket = BUCKET) {
  const r = await s3.send(new GetObjectCommand({ Bucket, Key }));
  return Buffer.from(await r.Body.transformToByteArray());
}
async function readJson(Key) {
  try { return JSON.parse((await bytes(Key)).toString("utf8")); }
  catch (err) { if (err.name === "NoSuchKey") return null; throw err; }
}
const putJson = (Key, v) => s3.send(new PutObjectCommand({ Bucket: BUCKET, Key, Body: JSON.stringify(v, null, 2), ContentType: "application/json", ServerSideEncryption: "AES256" }));

// One checkpoint: every table exported as of the same instant (the hour at
// least 15 minutes back, inside point-in-time recovery), so the main table,
// the Inbox, the journal and the graph restore to one coherent state. The
// client token makes a repeat the same export; checkpoints/<time>.json lists
// the exports that make it up.
const checkpointOf = now => { const t = new Date(now.getTime() - 15 * 60000); t.setUTCMinutes(0, 0, 0); return t; };
async function start(now = new Date()) {
  const at = checkpointOf(now);
  const started = [];
  for (const arn of TABLES) {
    const r = await ddb.send(new ExportTableToPointInTimeCommand({
      TableArn: arn, S3Bucket: BUCKET, S3Prefix: `exports/${nameOf(arn)}/${day(now)}`, ExportTime: at,
      ExportFormat: "DYNAMODB_JSON", S3SseAlgorithm: "AES256",
      ClientToken: crypto.createHash("sha256").update(`${arn}|${at.toISOString()}`).digest("hex").slice(0, 32),
    }));
    started.push({ table: nameOf(arn), exportArn: r.ExportDescription?.ExportArn, status: r.ExportDescription?.ExportStatus });
  }
  await putJson(`checkpoints/${at.toISOString()}.json`, { checkpoint: at.toISOString(), startedAt: now.toISOString(), exports: started });
  console.log("Backups started:", JSON.stringify(started));
  return { checkpoint: at.toISOString(), started };
}

// Checks one finished export against its manifest.
async function check(desc) {
  const base = desc.ExportManifest.replace(/manifest-summary\.json$/, "");
  const lines = (await bytes(`${base}manifest-files.json`)).toString("utf8").split("\n").filter(Boolean).map(l => JSON.parse(l));
  const files = [];
  let items = 0;
  for (const f of lines) {
    const body = await bytes(f.dataFileS3Key);
    const md5 = crypto.createHash("md5").update(body).digest("base64");
    let count = -1;                       // unreadable
    try { count = zlib.gunzipSync(body).toString("utf8").split("\n").filter(Boolean).length; } catch {}
    items += Math.max(count, 0);
    files.push({ key: f.dataFileS3Key, sha256: crypto.createHash("sha256").update(body).digest("hex"), bytes: body.length,
      items: count, md5Matches: md5 === f.md5Checksum, countMatches: count === f.itemCount });
  }
  const problems = [
    ...files.filter(f => !f.md5Matches).map(f => `MD5 mismatch: ${f.key}`),
    ...files.filter(f => f.items < 0).map(f => `unreadable: ${f.key}`),
    ...files.filter(f => f.items >= 0 && !f.countMatches).map(f => `item count mismatch: ${f.key}`),
    ...(items !== desc.ItemCount ? [`${items} items read, export says ${desc.ItemCount}`] : []),
  ];
  return { table: nameOf(desc.TableArn), exportArn: desc.ExportArn, exportTime: new Date(desc.ExportTime).toISOString(),
    itemCount: items, files, ok: problems.length === 0, problems, verifiedAt: new Date().toISOString() };
}

async function verify(now = new Date()) {
  const latest = {}, problems = [];
  for (const arn of TABLES) {
    const table = nameOf(arn);
    const summaries = [];
    let NextToken;
    do {
      const r = await ddb.send(new ListExportsCommand({ TableArn: arn, NextToken }));
      summaries.push(...(r.ExportSummaries || []));
      NextToken = r.NextToken;
    } while (NextToken);
    for (const s of summaries) {
      if (s.ExportStatus === "FAILED") { problems.push(`${table}: export failed (${s.ExportArn})`); continue; }
      if (s.ExportStatus !== "COMPLETED") continue;
      const desc = (await ddb.send(new DescribeExportCommand({ ExportArn: s.ExportArn }))).ExportDescription;
      if (desc.S3Bucket !== BUCKET) continue;
      const key = desc.ExportManifest.replace(/manifest-summary\.json$/, "verification.json");
      let v = await readJson(key);
      if (!v) { v = await check(desc); await putJson(key, v); console.log(`Verified ${table} ${v.exportTime}: ${v.ok ? "ok" : v.problems.join("; ")}`); }
      if (!v.ok) problems.push(`${table} ${v.exportTime}: ${v.problems.join("; ")}`);
      else if (!latest[table] || v.exportTime > latest[table].exportTime) latest[table] = { exportTime: v.exportTime, itemCount: v.itemCount, verification: key };
    }
    const newest = latest[table];
    if (!newest || now - Date.parse(newest.exportTime) > STALE_DAYS * 86400000) problems.push(`${table}: no verified backup in ${STALE_DAYS} days`);
  }
  const archive = ARCHIVE_BUCKET ? await archiveStatus(now, problems) : null;
  await putJson("latest.json", { checkedAt: now.toISOString(), tables: latest, archive, problems });
  if (problems.length) throw new Error(`Backup check failed: ${problems.join(" | ")}`);
  return { tables: latest, archive };
}

// The extraction archive's last run on each Mac (status/<host>.json).
async function archiveStatus(now, problems) {
  const keys = ((await s3.send(new ListObjectsV2Command({ Bucket: ARCHIVE_BUCKET, Prefix: "status/" }))).Contents || []).map(o => o.Key).filter(k => k.endsWith(".json"));
  const out = [];
  for (const Key of keys) {
    let st;
    try { st = JSON.parse((await bytes(Key, ARCHIVE_BUCKET)).toString("utf8")); }
    catch (err) { problems.push(`archive ${Key}: unreadable (${err.message})`); continue; }
    const host = st.host || Key.slice(7, -5);
    const lastOk = st.ok ? st.at : st.lastOkAt;
    out.push({ host, at: st.at, ok: !!st.ok, lastOkAt: lastOk || null, files: st.files ?? null, generations: st.generations ?? null, bytes: st.bytes ?? null, problems: st.problems || [] });
    if (!st.ok) problems.push(`archive ${host}: last run failed (${(st.problems || []).join("; ") || "no reason given"})`);
    if (!lastOk || now - Date.parse(lastOk) > ARCHIVE_STALE_DAYS * 86400000) problems.push(`archive ${host}: no verified backup in ${ARCHIVE_STALE_DAYS} days`);
  }
  if (!out.length) problems.push("archive: no backup has run yet");
  return out;
}

// The key escrow (daily): the graph's key table -- wrapped keys only --
// exported to its own bucket, where it is kept 35 days and no longer, so
// recovery with the owner's offline key is always possible and an erased
// key stops existing anywhere once the window passes (keyring.js, erasure.js).
async function escrow(now = new Date()) {
  const arn = process.env.KEY_TABLE_ARN, bucket = process.env.KEY_ESCROW_BUCKET;
  if (!arn || !bucket) return { skipped: "no key table" };
  const at = checkpointOf(now);
  const r = await ddb.send(new ExportTableToPointInTimeCommand({ TableArn: arn, S3Bucket: bucket, S3Prefix: `escrow/${day(now)}`, ExportTime: at,
    ExportFormat: "DYNAMODB_JSON", S3SseAlgorithm: "AES256", ClientToken: crypto.createHash("sha256").update(`escrow|${arn}|${at.toISOString()}`).digest("hex").slice(0, 32) }));
  console.log("Key escrow started:", r.ExportDescription?.ExportArn);
  return { escrow: r.ExportDescription?.ExportArn, at: at.toISOString() };
}

exports.handler = async event => event?.action === "start" ? start() : event?.action === "escrow" ? escrow() : verify();
exports._test = { start, verify, check, archiveStatus, escrow };
