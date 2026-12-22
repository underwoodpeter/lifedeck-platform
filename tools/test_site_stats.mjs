// Statistics for the public sites (docs/PUBLIC_SITES.md → Statistics), offline:
//   node --test tools/test_site_stats.mjs        (needs cdk/node_modules)
// The aggregator on synthetic CloudFront records (page views, downloads, referrer sites, countries,
// bot classes, errors, both sites' page rules; no browser string, referring URL or other per-request
// value in any output); the hourly handler against a stub S3 (today and yesterday, per site, final
// flag); the stack synthesized from a synthetic configuration and checked: only the reduced fields,
// raw records private and expiring, least-privilege aggregator, nothing touching the site stacks;
// and the checker refusing weakened templates (an IP field, longer retention, versioning, wider IAM).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { check, FORBIDDEN_FIELDS } from "./check-site-stats-template.mjs";

const REPO = path.resolve(new URL("..", import.meta.url).pathname);
const require = createRequire(import.meta.url);
const A = require(path.join(REPO, "cdk/lib/site-stats/aggregate.js"));
const WEBSITE = { site: "website", kind: "website", hosts: ["example.org", "www.example.org"], downloads: ["/projects/x/downloads/x-1.0.0.zip"], distributionId: "EWEBSITE0001" };
const DEMO = { site: "competition-demo", kind: "spa", hosts: ["demo.example.org"], downloads: [], distributionId: "EDEMO0000001" };
const CHROME = "Mozilla/5.0%20(Macintosh;%20Intel%20Mac%20OS%20X%2010_15_7)%20AppleWebKit/537.36%20(KHTML,%20like%20Gecko)%20Chrome/131.0%20Safari/537.36";
const IPHONE = "Mozilla/5.0%20(iPhone;%20CPU%20iPhone%20OS%2018_0%20like%20Mac%20OS%20X)%20Mobile/15E148%20Safari/604.1";
const rec = (o = {}) => ({ date: "2026-12-22", time: "10:00:00", "x-host-header": "example.org", "cs-method": "GET", "cs-uri-stem": "/", "sc-status": "200", "sc-bytes": "1000",
  "sc-content-type": "text/html", "sc-range-start": "-", "x-edge-location": "IAD89-P1", "c-country": "US", asn: "7922", "cs(Referer)": "-", "cs(User-Agent)": CHROME, ...o });

test("page views, downloads, referrer sites, countries, devices, bots and errors are counted as defined", () => {
  const rows = [
    rec(), rec({ "cs-uri-stem": "/faq/", "cs(Referer)": "https://www.linkedin.com/feed/update/urn:li:activity:123?trk=abc", "c-country": "GB", "cs(User-Agent)": IPHONE }),
    rec({ "cs-uri-stem": "/security/", "cs(Referer)": "https://www.google.com/search?q=lifedeck+private" }),
    rec({ "cs-uri-stem": "/faq/", "cs(Referer)": "https://example.org/" }),                                         // internal navigation
    rec({ "cs-uri-stem": "/style.css", "sc-content-type": "text/css" }),                                               // an asset: a request, not a page
    rec({ "cs-uri-stem": "/projects/x/downloads/x-1.0.0.zip", "sc-content-type": "application/zip" }),                // a download
    rec({ "cs-uri-stem": "/projects/x/downloads/x-1.0.0.zip", "sc-status": "206", "sc-range-start": "0" }),          // a download start
    rec({ "cs-uri-stem": "/projects/x/downloads/x-1.0.0.zip", "sc-status": "206", "sc-range-start": "65536" }),      // a resumed part: not counted again
    rec({ "cs(User-Agent)": "Mozilla/5.0%20(compatible;%20GPTBot/1.2;%20+https://openai.com/gptbot)" }),
    rec({ "cs(User-Agent)": "Mozilla/5.0%20(compatible;%20Googlebot/2.1)" }),
    rec({ "cs(User-Agent)": "curl/8.4.0" }),
    rec({ "cs-uri-stem": "/wp-login.php", "sc-status": "404" }),                                                        // a probe
    rec({ "cs-uri-stem": "/nope/", "sc-status": "404" }),
    rec({ "cs(User-Agent)": CHROME, asn: "16509" }),                                                                   // a browser from a hosting network
    rec({ "cs-method": "HEAD" }),
    rec({ date: "2026-12-21" }),                                                                                       // another day: ignored
  ];
  const s = A.aggregate(WEBSITE, "2026-12-22", rows);
  assert.equal(s.requests, 15);
  assert.equal(s.pageViews, 5, "/, /faq/ x2, /security/, and the likely-automated browser");
  assert.deepEqual(s.pages, { "/": 2, "/faq/": 2, "/security/": 1 });
  assert.deepEqual(s.downloads, { "/projects/x/downloads/x-1.0.0.zip": 2 });
  assert.equal(s.referrers.social, 1); assert.equal(s.referrers.search, 1); assert.equal(s.referrers.internal, 1); assert.equal(s.referrers.direct, 2);
  assert.deepEqual(s.referrerHosts, { "www.linkedin.com": 1, "www.google.com": 1 });
  assert.equal(s.countries.GB, 1); assert.equal(s.devices.phone, 1);
  assert.equal(s.bots["ai-crawler"], 1); assert.equal(s.bots["search-crawler"], 1); assert.equal(s.bots.tool, 1); assert.equal(s.bots.probe, 1); assert.equal(s.bots["likely-automated"], 1);
  assert.equal(s.status["404"], 2); assert.deepEqual(s.notFound, { "(probe paths)": 1, "/nope/": 1 });
  const out = JSON.stringify(s);
  for (const leak of ["Mozilla", "Chrome", "GPTBot", "urn:li", "trk=", "q=lifedeck", "/search", "curl/8"]) assert.ok(!out.includes(leak), `no per-request value in the counts: ${leak}`);
});

test("the demo (a single-page app) counts only its page; odd and hostile values are contained", () => {
  const s = A.aggregate(DEMO, "2026-12-22", [
    rec({ "x-host-header": "demo.example.org", "cs-uri-stem": "/" }), rec({ "x-host-header": "demo.example.org", "cs-uri-stem": "/assets/index-abc.js" }),
    rec({ "x-host-header": "DEMO.example.org", "cs-uri-stem": "/index.html" }), rec({ "x-host-header": "evil.example.invalid" }),
    rec({ "cs(Referer)": "javascript:alert(1)" }), rec({ "cs(Referer)": "https://xn--80ak6aa92e.com/<script>" }), rec({ "c-country": "<b>" }),
  ]);
  assert.equal(s.pageViews, 6);
  assert.equal(s.hosts["(other)"], 4); assert.equal(s.hosts["demo.example.org"], 3);
  assert.equal(s.countries.unknown, 1);
  assert.ok(!JSON.stringify(s).includes("<script>") && !JSON.stringify(s).includes("javascript:"));
  assert.equal(A.isPage(DEMO, "/faq/", "200", "GET"), false);
});

test("log objects: gzip or plain JSON lines; a malformed line is skipped", () => {
  const text = `${JSON.stringify(rec())}\nnot json\n${JSON.stringify(rec({ "cs-uri-stem": "/faq/" }))}\n`;
  assert.equal(A.parseObject(zlib.gzipSync(text)).length, 2);
  assert.equal(A.parseObject(Buffer.from(text)).length, 2);
});

test("the hourly handler: today and yesterday for each site, from the delivery's paths, into daily/<site>/<day>.json", async () => {
  const day = "2026-12-22", objects = {
    [`EWEBSITE0001/2026/12/22/10/a.gz`]: zlib.gzipSync(`${JSON.stringify(rec())}\n`),
    [`AWSLogs/111122223333/CloudFront/EDEMO0000001/2026/12/22/09/b.gz`]: zlib.gzipSync(`${JSON.stringify(rec({ "x-host-header": "demo.example.org" }))}\n`),
    [`EWEBSITE0001/2026/12/21/23/c.gz`]: zlib.gzipSync(`${JSON.stringify(rec({ date: "2026-12-21" }))}\n`),
  };
  const written = {};
  const cmd = name => class { constructor(i) { this.input = i; this.name = name; } };
  const cmds = { ListObjectsV2Command: cmd("List"), GetObjectCommand: cmd("Get"), PutObjectCommand: cmd("Put") };
  const s3 = { async send(c) {
    if (c.name === "List") return { Contents: Object.keys(objects).filter(k => k.startsWith(c.input.Prefix)).map(Key => ({ Key })), IsTruncated: false };
    if (c.name === "Get") return { Body: { transformToByteArray: async () => objects[c.input.Key] } };
    if (c.name === "Put") { written[c.input.Key] = JSON.parse(c.input.Body); return {}; }
  } };
  process.env.SITES = JSON.stringify([WEBSITE, DEMO]); process.env.RAW_BUCKET = "raw"; process.env.STATS_BUCKET = "stats";
  await A.handler({ now: `${day}T12:17:00Z` }, null, { s3, cmds });
  assert.deepEqual(Object.keys(written).sort(), ["daily/competition-demo/2026-12-21.json", "daily/competition-demo/2026-12-22.json", "daily/website/2026-12-21.json", "daily/website/2026-12-22.json"]);
  assert.equal(written["daily/website/2026-12-22.json"].pageViews, 1); assert.equal(written["daily/website/2026-12-22.json"].final, false);
  assert.equal(written["daily/website/2026-12-21.json"].pageViews, 1); assert.equal(written["daily/website/2026-12-21.json"].final, true);
  assert.equal(written["daily/competition-demo/2026-12-22.json"].requests, 1, "found under CloudFront's own prefix too");
});

// ── The stack ──
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "site-stats-")), cfg = path.join(tmp, "config"), out = path.join(tmp, "out");
fs.mkdirSync(path.join(cfg, "cdk"), { recursive: true });
const example = JSON.parse(fs.readFileSync(path.join(REPO, "cdk/config.example.json"), "utf8"));
fs.writeFileSync(path.join(cfg, "cdk/config.json"), JSON.stringify({ ...example, web: { domain: "example.org", hostedZoneId: "Z0000000000EXAMPLE",
  adminRoleArn: "arn:aws:iam::111122223333:role/Admin", budgetEmail: "owner@example.invalid", budgetLimitUsd: 5,
  siteStats: { distributionIds: { website: "EWEBSITE0001", "competition-demo": "EDEMO0000001" }, rawRetentionDays: 3 } } }));
execFileSync(path.join(REPO, "cdk/node_modules/.bin/ts-node"), ["--prefer-ts-exts", "bin/tripdeck.ts"], { cwd: path.join(REPO, "cdk"),
  env: { ...process.env, LIFEDECK_CONFIG_DIR: cfg, CDK_OUTDIR: out, CDK_DEFAULT_ACCOUNT: "111122223333", CDK_DEFAULT_REGION: "us-east-1", TS_NODE_TRANSPILE_ONLY: "1" }, stdio: "ignore" });
const template = JSON.parse(fs.readFileSync(path.join(out, "LifeDeckSiteStatsStack.template.json"), "utf8"));

test("the synthesized stack is as documented: reduced fields only, raw records private and expiring, least privilege", () => {
  assert.deepEqual(check(template), []);
  const deliveries = Object.values(template.Resources).filter(r => r.Type === "AWS::Logs::Delivery");
  assert.equal(deliveries.length, 2, "one delivery per site");
  for (const d of deliveries) for (const f of FORBIDDEN_FIELDS) assert.ok(!d.Properties.RecordFields.includes(f));
  const fn = Object.values(template.Resources).find(r => r.Type === "AWS::Lambda::Function");
  const sites = JSON.parse(fn.Properties.Environment.Variables.SITES);
  assert.deepEqual(sites.map(s => [s.site, s.kind]), [["website", "website"], ["competition-demo", "spa"]]);
  assert.ok(sites[0].downloads.length >= 1 && sites[0].downloads.every(d => d.startsWith("/")), "downloads from site/resources.json");
  assert.ok(fn.Properties.Code.ZipFile.includes("lifedeck.site-stats.daily/1"), "the aggregator's own code, inline (no assets)");
  assert.ok(!fs.existsSync(path.join(out, "LifeDeckSiteStatsStack.assets.json")) || !JSON.parse(fs.readFileSync(path.join(out, "LifeDeckSiteStatsStack.assets.json"))).files?.length > 1);
  // The site stacks aren't touched by it, and the budget covers its tag.
  const access = JSON.parse(fs.readFileSync(path.join(out, "LifeDeckWebAccessStack.template.json"), "utf8"));
  const budget = Object.values(access.Resources).find(r => r.Type === "AWS::Budgets::Budget");
  assert.ok(JSON.stringify(budget).includes("user:lifedeck:site$site-stats"));
});

test("the checker refuses weakened templates", () => {
  const mutate = f => { const t = structuredClone(template); f(t.Resources); return check(t); };
  const first = (R, type) => Object.values(R).find(r => r.Type === type);
  assert.ok(mutate(R => first(R, "AWS::Logs::Delivery").Properties.RecordFields.push("c-ip")).some(p => /forbidden field c-ip/.test(p)));
  assert.ok(mutate(R => { delete first(R, "AWS::Logs::Delivery").Properties.RecordFields; }).some(p => /no explicit field list/.test(p)));
  const raw = R => Object.entries(R).find(([k]) => /RawLogs/.test(k) && !/Policy/.test(k))[1];
  assert.ok(mutate(R => { raw(R).Properties.LifecycleConfiguration.Rules[0].ExpirationInDays = 30; }).some(p => /expire within 7 days/.test(p)));
  assert.ok(mutate(R => { raw(R).Properties.VersioningConfiguration = { Status: "Enabled" }; }).some(p => /versioned/.test(p)));
  assert.ok(mutate(R => first(R, "AWS::IAM::Policy").Properties.PolicyDocument.Statement.push({ Effect: "Allow", Action: "s3:DeleteObject", Resource: "*" })).length >= 2);
  assert.ok(mutate(R => { R.Extra = { Type: "AWS::CloudFront::Distribution", Properties: {} }; }).some(p => /not allowed/.test(p)));
});
