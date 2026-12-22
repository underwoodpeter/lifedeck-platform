// Statistics for the public sites (docs/PUBLIC_SITES.md → Statistics), offline:
//   node --test tools/test_site_stats.mjs        (needs cdk/node_modules)
// The aggregator on synthetic CloudFront records: page views only for the site's known pages,
// downloads, countries, bot and device classes, errors; no browser string, request path outside
// the known pages and downloads, or 404 path in any output. Completeness: idempotent reruns, late
// records in the next day's folder, an interrupted run writes nothing, duplicate objects read once,
// day boundaries, raw records already expired never shrink a stored day, final days never rewritten.
// The stack synthesized and checked (only the reduced fields; raw records private and expiring;
// least privilege; nothing touching the site stacks), and the checker refusing weakened templates.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { check, FORBIDDEN_FIELDS, ALLOWED_FIELDS } from "./check-site-stats-template.mjs";

const REPO = path.resolve(new URL("..", import.meta.url).pathname);
const require = createRequire(import.meta.url);
const A = require(path.join(REPO, "cdk/lib/site-stats/aggregate.js"));
const WEBSITE = { site: "website", pages: ["/", "/faq/", "/security/"], hosts: ["example.org", "www.example.org"], downloads: ["/projects/x/downloads/x-1.0.0.zip"], distributionId: "EWEBSITE0001" };
const DEMO = { site: "competition-demo", pages: ["/", "/index.html"], hosts: ["demo.example.org"], downloads: [], distributionId: "EDEMO0000001" };
const CHROME = "Mozilla/5.0%20(Macintosh;%20Intel%20Mac%20OS%20X%2010_15_7)%20AppleWebKit/537.36%20Chrome/131.0%20Safari/537.36";
const IPHONE = "Mozilla/5.0%20(iPhone;%20CPU%20iPhone%20OS%2018_0%20like%20Mac%20OS%20X)%20Mobile/15E148%20Safari/604.1";
const rec = (o = {}) => ({ date: "2026-12-22", time: "10:00:00", "x-host-header": "example.org", "cs-method": "GET", "cs-uri-stem": "/", "sc-status": "200", "sc-bytes": "1000",
  "sc-content-type": "text/html", "sc-range-start": "-", "c-country": "US", "cs(User-Agent)": CHROME, ...o });

test("counts as defined; only known pages and listed downloads are ever named", () => {
  const rows = [
    rec(), rec({ "cs-uri-stem": "/faq/", "c-country": "GB", "cs(User-Agent)": IPHONE }), rec({ "cs-uri-stem": "/security/" }),
    rec({ "cs-uri-stem": "/faq/" }),
    rec({ "cs-uri-stem": "/style.css", "sc-content-type": "text/css" }),                                               // an asset: a request, not a page
    rec({ "cs-uri-stem": "/projects/x/downloads/x-1.0.0.zip", "sc-content-type": "application/zip" }),                // a download
    rec({ "cs-uri-stem": "/projects/x/downloads/x-1.0.0.zip", "sc-status": "206", "sc-range-start": "0" }),          // a download start
    rec({ "cs-uri-stem": "/projects/x/downloads/x-1.0.0.zip", "sc-status": "206", "sc-range-start": "65536" }),      // a resumed part: not counted again
    rec({ "cs-uri-stem": "/reset/jane.doe@example.invalid/token-8f3a9c/", "sc-status": "200" }),                       // a personal-looking path answered 200
    rec({ "cs-uri-stem": "/u/alice-smith-1984/invoice/", "sc-status": "404" }),                                         // a personal-looking 404
    rec({ "cs-uri-stem": "/wp-login.php", "sc-status": "404" }),                                                        // a probe
    rec({ "cs(User-Agent)": "Mozilla/5.0%20(compatible;%20GPTBot/1.2;%20+https://openai.com/gptbot)" }),
    rec({ "cs(User-Agent)": "Mozilla/5.0%20(compatible;%20OAI-SearchBot/1.0;%20+https://openai.com/searchbot)" }),
    rec({ "cs(User-Agent)": "Mozilla/5.0%20(compatible;%20Googlebot/2.1)" }),
    rec({ "cs(User-Agent)": "curl/8.4.0" }),
    rec({ "cs-method": "HEAD" }),
    rec({ date: "2026-12-21" }),                                                                                       // another day: ignored
  ];
  const s = A.aggregate(WEBSITE, "2026-12-22", rows);
  assert.equal(s.requests, 16); assert.equal(s.records, 16);
  assert.equal(s.pageViews, 4);
  assert.deepEqual(s.pages, { "/": 1, "/faq/": 2, "/security/": 1 });
  assert.deepEqual(s.downloads, { "/projects/x/downloads/x-1.0.0.zip": 2 });
  assert.equal(s.countries.GB, 1); assert.equal(s.devices.phone, 1);
  assert.equal(s.bots["ai-crawler"], 2); assert.equal(s.bots["search-crawler"], 1); assert.equal(s.bots.tool, 1); assert.equal(s.bots.probe, 1);
  assert.equal(s.status["404"], 2); assert.deepEqual(s.notFound, { probe: 1, other: 1 });
  const out = JSON.stringify(s);
  for (const leak of ["jane", "alice", "token-8f3a9c", "invoice", "wp-login", "style.css", "Mozilla", "Chrome", "GPTBot", "curl/8", "/reset/"])
    assert.ok(!out.includes(leak), `nothing per-request or personal in the totals: ${leak}`);
  for (const k of ["referrers", "referrerHosts", "edges"]) assert.equal(s[k], undefined, `${k} isn't collected`);
});

test("the demo counts only its page; foreign hosts and odd values are contained", () => {
  const s = A.aggregate(DEMO, "2026-12-22", [
    rec({ "x-host-header": "demo.example.org", "cs-uri-stem": "/" }), rec({ "x-host-header": "demo.example.org", "cs-uri-stem": "/assets/index-abc.js" }),
    rec({ "x-host-header": "DEMO.example.org", "cs-uri-stem": "/index.html" }), rec({ "x-host-header": "evil.example.invalid" }), rec({ "c-country": "<b>" }), rec({ "sc-status": "<x>" }),
  ]);
  assert.equal(s.pageViews, 4);
  assert.equal(s.hosts["(other)"], 3); assert.equal(s.hosts["demo.example.org"], 3);
  assert.equal(s.countries.unknown, 1); assert.equal(s.status.other, 1);
  assert.ok(!JSON.stringify(s).includes("evil") && !JSON.stringify(s).includes("<b>") && !JSON.stringify(s).includes("index-abc"));
});

test("log objects: gzip or plain JSON lines; a malformed line is skipped", () => {
  const text = `${JSON.stringify(rec())}\nnot json\n${JSON.stringify(rec({ "cs-uri-stem": "/faq/" }))}\n`;
  assert.equal(A.parseObject(zlib.gzipSync(text)).length, 2);
  assert.equal(A.parseObject(Buffer.from(text)).length, 2);
});

// ── The hourly handler against a stub S3 ──
function stubS3(raw, stored = {}) {
  const cmd = name => class { constructor(i) { this.input = i; this.name = name; } };
  const cmds = { ListObjectsV2Command: cmd("List"), GetObjectCommand: cmd("Get"), PutObjectCommand: cmd("Put") };
  const etag = buf => `"${require("crypto").createHash("md5").update(buf).digest("hex")}"`;
  const s3 = { failGet: null, puts: [], async send(c) {
    if (c.name === "List") return { Contents: Object.keys(raw).map(Key => ({ Key, ETag: etag(raw[Key]) })), IsTruncated: false };
    if (c.name === "Get" && c.input.Bucket === "raw") { if (this.failGet && c.input.Key.includes(this.failGet)) throw Object.assign(new Error("boom"), { name: "InternalError" });
      return { Body: { transformToByteArray: async () => raw[c.input.Key] } }; }
    if (c.name === "Get") { if (!(c.input.Key in stored)) throw Object.assign(new Error("no"), { name: "NoSuchKey" }); return { Body: { transformToString: async () => stored[c.input.Key] } }; }
    if (c.name === "Put") { stored[c.input.Key] = c.input.Body; this.puts.push(c.input.Key); return {}; }
  } };
  return { s3, cmds, stored };
}
const gz = rows => zlib.gzipSync(rows.map(r => JSON.stringify(r)).join("\n") + "\n");
process.env.SITES = JSON.stringify([WEBSITE, DEMO]); process.env.RAW_BUCKET = "raw"; process.env.STATS_BUCKET = "stats";
const day = k => (s, file) => JSON.parse(s.stored[`daily/${file}.json`]);
void day;

test("idempotent: a rerun on the same input writes nothing new; more input rewrites today", async () => {
  const raw = { "EWEBSITE0001/2026/12/22/10/a.gz": gz([rec(), rec()]) };
  const t = stubS3(raw);
  await A.handler({ now: "2026-12-22T12:17:00Z" }, null, t);
  const first = JSON.parse(t.stored["daily/website/2026-12-22.json"]);
  assert.equal(first.pageViews, 2); assert.equal(first.final, false);
  t.s3.puts.length = 0;
  await A.handler({ now: "2026-12-22T13:17:00Z" }, null, t);
  assert.ok(!t.s3.puts.includes("daily/website/2026-12-22.json"), "unchanged input: no rewrite");
  raw["EWEBSITE0001/2026/12/22/13/b.gz"] = gz([rec({ "cs-uri-stem": "/faq/" })]);
  await A.handler({ now: "2026-12-22T14:17:00Z" }, null, t);
  assert.equal(JSON.parse(t.stored["daily/website/2026-12-22.json"]).pageViews, 3);
});

test("late records in the next day's folder count for their own day; day boundaries respected", async () => {
  const raw = { "EWEBSITE0001/2026/12/21/23/a.gz": gz([rec({ date: "2026-12-21", time: "23:59:59" })]),
    "EWEBSITE0001/2026/12/22/00/b.gz": gz([rec({ date: "2026-12-21", time: "23:59:58" }), rec({ date: "2026-12-22", time: "00:00:01" })]) };
  const t = stubS3(raw);
  await A.handler({ now: "2026-12-22T05:17:00Z" }, null, t);
  assert.equal(JSON.parse(t.stored["daily/website/2026-12-21.json"]).pageViews, 2, "the late record found in the 22nd's folder");
  assert.equal(JSON.parse(t.stored["daily/website/2026-12-22.json"]).pageViews, 1);
});

test("an interrupted run writes nothing for the day it failed on, and says so", async () => {
  const raw = { "EWEBSITE0001/2026/12/22/10/a.gz": gz([rec()]), "EWEBSITE0001/2026/12/22/11/broken.gz": gz([rec({ "cs-uri-stem": "/faq/" })]) };
  const t = stubS3(raw); t.s3.failGet = "broken";
  await assert.rejects(A.handler({ now: "2026-12-22T12:17:00Z" }, null, t), /nothing partial/);
  assert.equal(t.stored["daily/website/2026-12-22.json"], undefined, "no partial day");
  assert.ok(t.stored["daily/competition-demo/2026-12-22.json"], "other sites unaffected");
});

test("a refused read of a stored day (not a missing one) writes nothing: S3's AccessDenied is never taken as 'no file yet'", async () => {
  const t = stubS3({ "EWEBSITE0001/2026/12/22/10/a.gz": gz([rec()]) });
  const send = t.s3.send.bind(t.s3);
  t.s3.send = async c => { if (c.name === "Get" && c.input.Bucket === "stats") throw Object.assign(new Error("denied"), { name: "AccessDenied", $metadata: { httpStatusCode: 403 } }); return send(c); };
  await assert.rejects(A.handler({ now: "2026-12-22T12:17:00Z" }, null, t), /nothing partial/);
  assert.equal(t.s3.puts.length, 0);
});

test("duplicate objects (identical content) are read once", async () => {
  const body = gz([rec(), rec({ "cs-uri-stem": "/faq/" })]);
  const t = stubS3({ "EWEBSITE0001/2026/12/22/10/a.gz": body, "EWEBSITE0001/2026/12/22/10/a-copy.gz": body });
  await A.handler({ now: "2026-12-22T12:17:00Z" }, null, t);
  assert.equal(JSON.parse(t.stored["daily/website/2026-12-22.json"]).pageViews, 2);
});

test("expired raw records never shrink a stored day; final days are never rewritten; older days never touched", async () => {
  const raw = { "EWEBSITE0001/2026/12/21/10/a.gz": gz([rec({ date: "2026-12-21" }), rec({ date: "2026-12-21" })]), "EWEBSITE0001/2026/12/21/11/b.gz": gz([rec({ date: "2026-12-21" })]) };
  const t = stubS3(raw);
  await A.handler({ now: "2026-12-22T06:17:00Z" }, null, t);
  assert.equal(JSON.parse(t.stored["daily/website/2026-12-21.json"]).pageViews, 3);
  delete raw["EWEBSITE0001/2026/12/21/11/b.gz"];                                    // part of yesterday's input expired or vanished
  await A.handler({ now: "2026-12-22T07:17:00Z" }, null, t);
  const kept = JSON.parse(t.stored["daily/website/2026-12-21.json"]);
  assert.equal(kept.pageViews, 3, "kept the stored counts"); assert.equal(kept.final, false);
  raw["EWEBSITE0001/2026/12/21/11/b.gz"] = gz([rec({ date: "2026-12-21" })]);
  await A.handler({ now: "2026-12-22T22:17:00Z" }, null, t);
  assert.equal(JSON.parse(t.stored["daily/website/2026-12-21.json"]).final, true, "final at 22:00 UTC the next day");
  raw["EWEBSITE0001/2026/12/22/02/late.gz"] = gz([rec({ date: "2026-12-21" })]);
  t.s3.puts.length = 0;
  await A.handler({ now: "2026-12-22T23:17:00Z" }, null, t);
  assert.ok(!t.s3.puts.includes("daily/website/2026-12-21.json"), "a final day is never rewritten");
  await A.handler({ now: "2026-12-24T01:17:00Z" }, null, t);
  assert.ok(!t.s3.puts.includes("daily/website/2026-12-21.json"), "days older than yesterday are never written");
  assert.deepEqual(A.shouldWrite({ final: false, records: 10, inputs: { objects: 3, digest: "a" } }, { records: 9, final: false, inputs: { objects: 3, digest: "b" } }).write, false);
});

// ── The stack ──
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "site-stats-")), cfg = path.join(tmp, "config"), out = path.join(tmp, "out");
fs.mkdirSync(path.join(cfg, "cdk"), { recursive: true });
const example = JSON.parse(fs.readFileSync(path.join(REPO, "cdk/config.example.json"), "utf8"));
fs.writeFileSync(path.join(cfg, "cdk/config.json"), JSON.stringify({ ...example, web: { domain: "example.org", hostedZoneId: "Z0000000000EXAMPLE",
  adminRoleArn: "arn:aws:iam::111122223333:role/Admin", budgetEmail: "owner@example.invalid", budgetLimitUsd: 5,
  siteStats: { distributionIds: { website: "EWEBSITE0001", "competition-demo": "EDEMO0000001" }, rawRetentionDays: 3 } } }));
execFileSync(path.join(REPO, "cdk/node_modules/.bin/ts-node"), ["--prefer-ts-exts", "bin/tripdeck.ts"], { cwd: path.join(REPO, "cdk"),
  env: { ...process.env, LIFEDECK_CONFIG_DIR: cfg, CDK_OUTDIR: out, TS_NODE_TRANSPILE_ONLY: "1" }, stdio: "ignore" });
const template = JSON.parse(fs.readFileSync(path.join(out, "LifeDeckSiteStatsStack.template.json"), "utf8"));

test("the synthesized stack is as documented: the reduced fields only, raw records private and expiring, least privilege", () => {
  assert.deepEqual(check(template), []);
  const deliveries = Object.values(template.Resources).filter(r => r.Type === "AWS::Logs::Delivery");
  assert.equal(deliveries.length, 2, "one delivery per site");
  for (const d of deliveries) {
    assert.deepEqual([...d.Properties.RecordFields].sort(), [...ALLOWED_FIELDS].sort());
    for (const f of ["c-ip", "asn", "x-edge-location", "cs(Referer)", "cs-uri-query", "cs(Cookie)"]) assert.ok(!d.Properties.RecordFields.includes(f), f);
  }
  const fn = Object.values(template.Resources).find(r => r.Type === "AWS::Lambda::Function");
  const sites = JSON.parse(fn.Properties.Environment.Variables.SITES);
  assert.deepEqual(sites.map(s => s.site), ["website", "competition-demo"]);
  assert.ok(sites[0].pages.includes("/") && sites[0].pages.includes("/faq/") && !sites[0].pages.some(p => /404/.test(p)), "the website's built pages");
  assert.deepEqual(sites[1].pages, ["/", "/index.html"]);
  assert.ok(sites[0].downloads.length >= 1 && sites[0].downloads.every(d => d.startsWith("/")), "downloads from site/resources.json");
  assert.ok(fn.Properties.Code.ZipFile.includes("lifedeck.site-stats.daily/2"), "the aggregator's own code, inline (no assets)");
  const access = JSON.parse(fs.readFileSync(path.join(out, "LifeDeckWebAccessStack.template.json"), "utf8"));
  assert.ok(JSON.stringify(Object.values(access.Resources).find(r => r.Type === "AWS::Budgets::Budget")).includes("user:lifedeck:site$site-stats"));
});

test("the checker refuses weakened templates", () => {
  const mutate = f => { const t = structuredClone(template); f(t.Resources); return check(t); };
  const first = (R, type) => Object.values(R).find(r => r.Type === type);
  for (const f of ["c-ip", "asn", "x-edge-location", "cs(Referer)", "cs-uri-query"]) assert.ok(mutate(R => first(R, "AWS::Logs::Delivery").Properties.RecordFields.push(f)).some(p => p.includes(f)), f);
  assert.ok(mutate(R => { delete first(R, "AWS::Logs::Delivery").Properties.RecordFields; }).some(p => /no explicit field list/.test(p)));
  const raw = R => Object.entries(R).find(([k]) => /RawLogs/.test(k) && !/Policy/.test(k))[1];
  assert.ok(mutate(R => { raw(R).Properties.LifecycleConfiguration.Rules[0].ExpirationInDays = 30; }).some(p => /expire within 7 days/.test(p)));
  assert.ok(mutate(R => { raw(R).Properties.VersioningConfiguration = { Status: "Enabled" }; }).some(p => /versioned/.test(p)));
  assert.ok(mutate(R => first(R, "AWS::IAM::Policy").Properties.PolicyDocument.Statement.push({ Effect: "Allow", Action: "s3:DeleteObject", Resource: "*" })).length >= 2);
  assert.ok(mutate(R => { R.Extra = { Type: "AWS::CloudFront::Distribution", Properties: {} }; }).some(p => /not allowed/.test(p)));
  const list = R => first(R, "AWS::IAM::Policy").Properties.PolicyDocument.Statement.find(s => s.Sid === "ListDailyCounts");
  assert.ok(mutate(R => { delete list(R).Condition; }).some(p => /beyond daily/.test(p)), "listing the counts bucket is limited to daily/");
  assert.ok(FORBIDDEN_FIELDS.includes("cs(Referer)"));
});

test("the owner's marked verification traffic is never a visit; real browsers and lookalikes are unchanged", () => {
  const MARKED = `${CHROME}%20LifeDeckVerification/1`;
  assert.equal(A.botClass(decodeURIComponent(MARKED), "/"), "verification");
  assert.equal(A.botClass(decodeURIComponent(CHROME), "/"), "human");
  assert.equal(A.botClass(decodeURIComponent(`${CHROME}%20LifeDeckVerification`), "/"), "human", "the token needs its version");
  const s = A.aggregate(WEBSITE, "2026-12-22", [rec(), rec({ "cs(User-Agent)": MARKED }), rec({ "cs-uri-stem": "/faq/", "cs(User-Agent)": MARKED })]);
  assert.equal(s.pageViews, 1, "only the unmarked browser's page view counts");
  assert.equal(s.requests, 3, "marked requests are still requests");
  assert.equal(s.bots.verification, 2);
  assert.deepEqual(s.pages, { "/": 1 });
  assert.equal(JSON.stringify(s).includes("LifeDeckVerification"), false, "the browser identification itself is never stored");
});

test("verify reads every record's field names without an early-closing pipe", () => {
  const sh = fs.readFileSync(path.join(REPO, "tools/deploy-site-stats.sh"), "utf8");
  const line = sh.split("\n").find(l => l.includes("GOT=$("));
  assert.ok(line && !/\|\s*head\b/.test(line), "no head in the field check (pipefail broke it on large objects)");
  assert.match(line, /jq -c -s 'map\(keys\) \| unique/);
});
