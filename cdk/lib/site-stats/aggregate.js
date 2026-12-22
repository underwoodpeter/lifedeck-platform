// Daily statistics for the public sites, from CloudFront's own request logs
// (standard logs v2, JSON, with a reduced field set: no network address, network
// operator, edge location, referring page, query string, cookie or request id is
// ever logged; docs/PUBLIC_SITES.md → Statistics).
//
// Runs hourly. For each site it reads the raw records of today and yesterday (UTC)
// and writes counts only, to daily/<site>/<YYYY-MM-DD>.json. Nothing per-request is
// stored: browsers become device and bot classes, and a path is stored only if it is
// one of the site's known pages or listed downloads (anything else is not stored at
// all; 404 paths are never stored). Raw records expire by the raw bucket's lifecycle rule.
//
// Completeness (a daily file is never replaced by one built from less):
//   - only today and yesterday are ever written; older days are never touched, because
//     their raw records may already be expiring;
//   - a day is read from its own delivery folders and the next day's (late records),
//     keeping only records dated that day;
//   - a file is rewritten only when the new input has at least as many objects and
//     records as the stored one, and differs from it; otherwise it is left as it is;
//   - yesterday becomes final at the first run at or after 22:00 UTC; a final file is
//     never rewritten;
//   - two objects with identical content (same ETag) are read once;
//   - any listing or read error stops that site and day before anything is written.
//
// Deployed as the inline code of one Lambda (the Node.js runtime's AWS SDK only);
// the pure functions are exported for tests.
const zlib = require("zlib");
const crypto = require("crypto");

const FORMAT = "lifedeck.site-stats.daily/2";
const FINALIZE_HOUR = 22;

// ── Classification ──────────────────────────────────────────────────────────
// The owner's own verification tools (site/acceptance.mjs, live checks) add this token to their
// browser identification, so their requests are never counted as visits. It identifies the tool,
// not a person: nothing about real visitors changes, and a token anyone can send can only lower
// counts, never raise them.
const VERIFICATION_MARK = /\bLifeDeckVerification\/\d/;
const BOTS = [
  ["verification", VERIFICATION_MARK],
  ["monitoring", /uptimerobot|pingdom|statuscake|site24x7|better ?uptime|uptime-kuma|hetrixtools|freshping/i],
  ["ai-crawler", /gptbot|openai\.com|oai-searchbot|claudebot|claude-user|claude-searchbot|anthropic-ai|ccbot|perplexitybot|perplexity-user|bytespider|amazonbot|google-extended|applebot-extended|meta-externalagent|meta-externalfetcher|cohere-ai|diffbot|youbot|timpibot|ai2bot|omgili/i],
  ["search-crawler", /googlebot|google-inspectiontool|bingbot|duckduckbot|yandex(bot|images)|baiduspider|applebot|sogou|seznambot|qwantbot|petalbot|mojeekbot/i],
  ["other-bot", /bot\b|bot\/|crawl|spider|slurp|scrap|facebookexternalhit|linkedinbot|twitterbot|slackbot|discordbot|telegrambot|whatsapp|embedly|preview|ahrefs|semrush|mj12|dotbot|dataforseo|bluesky|mastodon/i],
  ["tool", /^(curl|wget|python-requests|python-urllib|aiohttp|httpx|go-http-client|node-fetch|undici|axios|okhttp|java\/|libwww|lwp|ruby|php|guzzle|postman|insomnia|httpie|powershell|scrapy|headlesschrome)/i],
];
// Paths that can't exist on a static site: scanners probing for software.
const PROBE = /(\.php\d?$|\.asp(x)?$|\.env|\/\.git|wp-(admin|login|content|includes)|xmlrpc|cgi-bin|phpmyadmin|\/admin\b|\/vendor\/|\.sql$|\.bak$|\/actuator|\/boaform|\/HNAP1|\/owa\/|\/autodiscover)/i;

function botClass(ua, uri) {
  const u = String(ua || "");
  if (!u || u === "-") return "tool";
  for (const [k, re] of BOTS) if (re.test(u)) return k;
  if (PROBE.test(String(uri || ""))) return "probe";
  return "human";
}
const device = ua => /ipad|tablet/i.test(ua) ? "tablet" : /mobile|iphone|android/i.test(ua) ? "phone" : "computer";

// A page view: a human GET of one of the site's known pages, answered 200 or 304.
// site.pages: the site's known page paths (the website's built pages; the demo's "/").
const isPage = (site, uri, status, method) => method === "GET" && ["200", "304"].includes(String(status)) && site.pages.includes(uri);

// ── Aggregation ─────────────────────────────────────────────────────────────
const inc = (m, k, n = 1) => { m[k] = (m[k] || 0) + n; };

// site: { site, pages: [...], hosts: [...], downloads: [...] }; records: parsed log lines.
function aggregate(site, day, records) {
  const s = { requests: 0, bytes: 0, pageViews: 0, pages: {}, downloads: {}, countries: {}, bots: {}, devices: {}, status: {}, statusClass: {}, notFound: { probe: 0, other: 0 }, hosts: {} };
  let n = 0;
  for (const r of records) {
    if (r.date !== day) continue;
    n++;
    const uri = String(r["cs-uri-stem"] || ""), status = String(r["sc-status"] || ""), method = String(r["cs-method"] || "");
    const ua = decodeUA(r["cs(User-Agent)"]), cls = botClass(ua, uri), host = String(r["x-host-header"] || "").toLowerCase();
    s.requests++;
    s.bytes += Number(r["sc-bytes"]) || 0;
    inc(s.status, /^\d{3}$/.test(status) ? status : "other"); inc(s.statusClass, /^[1-5]/.test(status) ? `${status[0]}xx` : "other");
    inc(s.bots, cls);
    inc(s.hosts, site.hosts.includes(host) ? host : "(other)");
    if (status === "404") s.notFound[PROBE.test(uri) ? "probe" : "other"]++;      // counted, never stored by path
    if (cls !== "human") continue;
    if (site.downloads.includes(uri) && method === "GET" && (status === "200" || (status === "206" && String(r["sc-range-start"] || "0") === "0"))) inc(s.downloads, uri);
    if (!isPage(site, uri, status, method)) continue;
    s.pageViews++;
    inc(s.pages, uri);
    inc(s.countries, /^[A-Z]{2}$/.test(String(r["c-country"] || "")) ? r["c-country"] : "unknown");
    inc(s.devices, device(ua));
  }
  return { format: FORMAT, site: site.site, day, records: n, ...s,
    definitions: {
      requests: "every request CloudFront answered for this site, including assets, redirects, errors and automated traffic",
      pageViews: "GET requests for one of the site's pages answered 200 or 304, from browsers not classified as bots",
      downloads: "GET requests for a listed download answered 200, or 206 starting at byte 0 (download starts, not completions)",
      countries: "page views by the country CloudFront derives from the connection (approximate); the network address itself is not logged",
      bots: "requests by class, from the browser identification and the path; estimates. \"verification\" is the site owner's own marked test traffic, never counted as page views",
      notFound: "requests answered 404, as scanner probes or other; no path is stored",
    } };
}
function decodeUA(ua) { const s = String(ua || ""); try { return decodeURIComponent(s).replace(/\+/g, " "); } catch { return s; } }

// One log object (gzip or plain), JSON lines → records.
function parseObject(buf) {
  const text = buf[0] === 0x1f && buf[1] === 0x8b ? zlib.gunzipSync(buf).toString("utf8") : buf.toString("utf8");
  const out = [];
  for (const line of text.split("\n")) { if (!line.trim()) continue; try { out.push(JSON.parse(line)); } catch { /* a malformed line is skipped */ } }
  return out;
}

const ymd = d => d.toISOString().slice(0, 10);
const nextDay = day => ymd(new Date(Date.parse(`${day}T00:00:00Z`) + 86400000));

// Whether a stored daily file may be replaced by a new one (pure; see the header).
function shouldWrite(existing, next) {
  if (!existing) return { write: true, why: "new" };
  if (existing.final) return { write: false, why: "final" };
  if (next.inputs.objects < (existing.inputs?.objects ?? 0) || next.records < (existing.records ?? 0)) return { write: false, why: "input shrank (late, missing or expiring raw records): kept the stored counts" };
  if (next.inputs.digest === existing.inputs?.digest && next.final === existing.final) return { write: false, why: "unchanged" };
  return { write: true, why: next.inputs.digest === existing.inputs?.digest ? "finalized" : "more input" };
}

// ── Lambda ──────────────────────────────────────────────────────────────────
// SITES: [{ site, distributionId, pages, hosts, downloads }]; RAW_BUCKET; STATS_BUCKET.
async function handler(event = {}, ctx, deps) {
  const s3 = deps?.s3 || new (require("@aws-sdk/client-s3").S3Client)({});
  const { ListObjectsV2Command, GetObjectCommand, PutObjectCommand } = deps?.cmds || require("@aws-sdk/client-s3");
  const sites = JSON.parse(process.env.SITES || "[]"), raw = process.env.RAW_BUCKET, stats = process.env.STATS_BUCKET;
  const now = event.now ? new Date(event.now) : new Date();
  const today = ymd(now), yesterday = ymd(new Date(now.getTime() - 86400000));
  const readStored = async key => {
    try { return JSON.parse(await (await s3.send(new GetObjectCommand({ Bucket: stats, Key: key }))).Body.transformToString()); }
    catch (e) { if (e.name === "NoSuchKey" || e.$metadata?.httpStatusCode === 404) return null; throw e; }
  };
  const results = [];
  let all = null;
  try {
    all = [];
    let token;
    do {                                                // the raw bucket holds a few days only
      const page = await s3.send(new ListObjectsV2Command({ Bucket: raw, ContinuationToken: token }));
      all.push(...(page.Contents || []));
      token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);
  } catch (err) {
    console.log(JSON.stringify({ siteStats: [{ wrote: false, why: `error listing raw records, nothing written: ${err.name || "Error"}` }] }));
    throw err;
  }
  // CloudFront writes under the delivery's suffix path, possibly below its own AWSLogs/<account>/ prefix.
  const folder = (site, day) => { const [y, m, d] = day.split("-"); return `${site.distributionId}/${y}/${m}/${d}/`; };
  for (const site of sites) {
    for (const day of [today, yesterday]) {
      const key = `daily/${site.site}/${day}.json`;
      try {
        const wanted = [folder(site, day), folder(site, nextDay(day))];
        const objects = all.filter(o => wanted.some(f => o.Key.startsWith(f) || o.Key.includes(`/${f}`))).sort((a, b) => a.Key.localeCompare(b.Key));
        const seen = new Set(), records = [], used = [];
        for (const o of objects) {
          if (o.ETag && seen.has(o.ETag)) continue;       // the same content delivered twice
          if (o.ETag) seen.add(o.ETag);
          const body = await s3.send(new GetObjectCommand({ Bucket: raw, Key: o.Key }));
          records.push(...parseObject(Buffer.from(await body.Body.transformToByteArray())));
          used.push(o.ETag || o.Key);
        }
        const final = day === yesterday && now.getUTCHours() >= FINALIZE_HOUR;
        const next = { ...aggregate(site, day, records), final, generatedAt: now.toISOString(),
          inputs: { objects: used.length, digest: crypto.createHash("sha256").update(used.join("\n")).digest("hex") } };
        const decision = shouldWrite(await readStored(key), next);
        if (decision.write) await s3.send(new PutObjectCommand({ Bucket: stats, Key: key, Body: JSON.stringify(next), ContentType: "application/json" }));
        results.push({ site: site.site, day, wrote: decision.write, why: decision.why, objects: used.length, records: next.records, pageViews: next.pageViews, final });
      } catch (err) {
        results.push({ site: site.site, day, wrote: false, why: `error, nothing written: ${err.name || "Error"}` });
      }
    }
  }
  console.log(JSON.stringify({ siteStats: results }));   // counts only
  if (results.some(r => r.why.startsWith("error"))) throw new Error("some site-days failed; nothing partial was written");
  return { results };
}

module.exports = { handler, aggregate, botClass, isPage, parseObject, shouldWrite, device, FORMAT, FINALIZE_HOUR };
