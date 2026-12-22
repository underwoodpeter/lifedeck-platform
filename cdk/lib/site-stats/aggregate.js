// Daily statistics for the public sites, from CloudFront's own request logs
// (standard logs v2, JSON, with a reduced field set: no IP address, query
// string, cookie or forwarded-for header is ever logged; docs/PUBLIC_SITES.md).
//
// Runs hourly. For each site it reads that site's raw records for today and
// yesterday (UTC) and writes counts only:
//   daily/<site>/<YYYY-MM-DD>.json
// No user-agent string, referring URL or other per-request value is stored:
// browsers become device and bot classes, referrers become a site name, paths
// become a page only when they look like one of the site's pages. Raw records
// expire on their own after a few days (the raw bucket's lifecycle rule).
//
// Deployed as the inline code of one Lambda (no dependencies beyond the AWS
// SDK in the Node.js runtime); the pure functions are exported for tests.
const zlib = require("zlib");

const FORMAT = "lifedeck.site-stats.daily/1";
const VERSION = "1";

// ── Classification ──────────────────────────────────────────────────────────
const BOTS = [
  ["monitoring", /uptimerobot|pingdom|statuscake|site24x7|better ?uptime|uptime-kuma|hetrixtools|freshping/i],
  ["ai-crawler", /gptbot|openai\.com|oai-searchbot|claudebot|claude-user|claude-searchbot|anthropic-ai|ccbot|perplexitybot|perplexity-user|bytespider|amazonbot|google-extended|applebot-extended|meta-externalagent|meta-externalfetcher|cohere-ai|diffbot|youbot|timpibot|ai2bot|omgili/i],
  ["search-crawler", /googlebot|google-inspectiontool|bingbot|duckduckbot|yandex(bot|images)|baiduspider|applebot|sogou|seznambot|qwantbot|petalbot|mojeekbot/i],
  ["other-bot", /bot\b|bot\/|crawl|spider|slurp|scrap|facebookexternalhit|linkedinbot|twitterbot|slackbot|discordbot|telegrambot|whatsapp|embedly|preview|ahrefs|semrush|mj12|dotbot|dataforseo|bluesky|mastodon/i],
  ["tool", /^(curl|wget|python-requests|python-urllib|aiohttp|httpx|go-http-client|node-fetch|undici|axios|okhttp|java\/|libwww|lwp|ruby|php|guzzle|postman|insomnia|httpie|powershell|scrapy|headlesschrome)/i],
];
// Paths that can't exist on a static site: scanners probing for software.
const PROBE = /(\.php\d?$|\.asp(x)?$|\.env|\/\.git|wp-(admin|login|content|includes)|xmlrpc|cgi-bin|phpmyadmin|\/admin\b|\/vendor\/|\.sql$|\.bak$|\/actuator|\/boaform|\/HNAP1|\/owa\/|\/autodiscover)/i;
// Networks of hosting providers: browser-like traffic from them is reported as
// "likely automated", never subtracted from humans (a heuristic).
const HOSTING_ASN = new Set(["16509", "14618", "15169", "396982", "8075", "14061", "24940", "16276", "63949", "20473", "45102", "132203", "136907", "31898", "51167", "9009", "212238"]);

function botClass(ua, uri, asn) {
  const u = String(ua || "");
  if (!u || u === "-") return "tool";
  for (const [k, re] of BOTS) if (re.test(u)) return k;
  if (PROBE.test(String(uri || ""))) return "probe";
  if (HOSTING_ASN.has(String(asn || ""))) return "likely-automated";
  return "human";
}
const device = ua => /ipad|tablet/i.test(ua) ? "tablet" : /mobile|iphone|android/i.test(ua) ? "phone" : "computer";

// A referrer reduced to a site name; the site's own names are "internal".
const SEARCH = /(^|\.)(google|bing|duckduckgo|yahoo|yandex|baidu|ecosia|qwant|startpage|kagi|brave)\./i;
const SOCIAL = /(^|\.)(linkedin\.com|lnkd\.in|t\.co|x\.com|twitter\.com|facebook\.com|fb\.me|reddit\.com|news\.ycombinator\.com|mastodon\.|bsky\.app|threads\.net|youtube\.com|dev\.to)$/i;
function referrer(ref, ownHosts) {
  const r = String(ref || "");
  if (!r || r === "-") return { group: "direct", host: null };
  let host;
  try { host = new URL(r).hostname.toLowerCase(); } catch { return { group: "other", host: null }; }
  if (!/^[a-z0-9.-]{1,253}$/.test(host)) return { group: "other", host: null };
  if (ownHosts.includes(host)) return { group: "internal", host: null };
  if (SEARCH.test(host)) return { group: "search", host };
  if (SOCIAL.test(host)) return { group: "social", host };
  if (/(^|\.)github\.com$/.test(host)) return { group: "github", host };
  return { group: "other", host };
}

// A page view: a human GET of a page, answered 200 or 304.
function isPage(site, uri, status, method) {
  if (method !== "GET" || !["200", "304"].includes(String(status))) return false;
  if (site.kind === "spa") return uri === "/" || uri === "/index.html";
  return uri.endsWith("/") || uri.endsWith(".html");
}
const pagePath = uri => (/^\/[\w\-./%~]{0,119}$/.test(uri) ? uri : "(other)");

// ── Aggregation ─────────────────────────────────────────────────────────────
const inc = (m, k, n = 1) => { if (k != null) m[k] = (m[k] || 0) + n; };
const top = (m, n) => Object.fromEntries(Object.entries(m).sort((a, b) => b[1] - a[1]).slice(0, n));

// site: { site, kind: "website" | "spa", hosts: [...], downloads: [...] }; records: parsed log lines of one UTC day.
function aggregate(site, day, records) {
  const s = { requests: 0, bytes: 0, pageViews: 0, downloads: {}, pages: {}, countries: {}, edges: {}, referrers: { direct: 0, internal: 0, search: 0, social: 0, github: 0, other: 0 },
    referrerHosts: {}, bots: {}, devices: {}, status: {}, statusClass: {}, notFound: {}, hosts: {} };
  for (const r of records) {
    if (r.date !== day) continue;
    const uri = String(r["cs-uri-stem"] || ""), status = String(r["sc-status"] || ""), method = String(r["cs-method"] || "");
    const ua = r["cs(User-Agent)"] || "", cls = botClass(decodeUA(ua), uri, r.asn);
    s.requests++;
    s.bytes += Number(r["sc-bytes"]) || 0;
    inc(s.status, status); inc(s.statusClass, `${status[0] || "?"}xx`);
    inc(s.bots, cls);
    inc(s.edges, String(r["x-edge-location"] || "").replace(/[^A-Z].*$/, "") || "?");
    inc(s.hosts, site.hosts.includes(String(r["x-host-header"] || "").toLowerCase()) ? r["x-host-header"].toLowerCase() : "(other)");
    if (status === "404") inc(s.notFound, PROBE.test(uri) ? "(probe paths)" : pagePath(uri));
    if (cls !== "human" && cls !== "likely-automated") continue;
    if (site.downloads.includes(uri) && method === "GET" && (status === "200" || (status === "206" && String(r["sc-range-start"] || "0") === "0"))) inc(s.downloads, uri);
    if (!isPage(site, uri, status, method)) continue;
    s.pageViews++;
    inc(s.pages, pagePath(uri));
    inc(s.countries, /^[A-Z]{2}$/.test(String(r["c-country"] || "")) ? r["c-country"] : "unknown");
    inc(s.devices, device(decodeUA(ua)));
    const ref = referrer(decodeURIComponentSafe(r["cs(Referer)"]), site.hosts);
    s.referrers[ref.group]++;
    if (ref.host) inc(s.referrerHosts, ref.host);
  }
  return { format: FORMAT, version: VERSION, site: site.site, day, ...s, pages: top(s.pages, 200), referrerHosts: top(s.referrerHosts, 50), notFound: top(s.notFound, 20),
    definitions: {
      requests: "every request CloudFront answered for this site, including assets, redirects, errors and automated traffic",
      pageViews: "GET requests for a page answered 200 or 304, from browsers not classified as bots (likely-automated included)",
      downloads: "GET requests for a listed download answered 200, or 206 starting at byte 0 (download starts, not completions)",
      countries: "page views by the country CloudFront derives from the network address (approximate); the address itself is not logged",
      bots: "requests by class, from the browser identification and path (and hosting network for likely-automated); estimates",
    } };
}
const decodeUA = ua => decodeURIComponentSafe(ua).replace(/\+/g, " ");
function decodeURIComponentSafe(s) { try { return decodeURIComponent(String(s || "")); } catch { return String(s || ""); } }

// One log object (gzip or plain), JSON lines → records.
function parseObject(buf) {
  const text = buf[0] === 0x1f && buf[1] === 0x8b ? zlib.gunzipSync(buf).toString("utf8") : buf.toString("utf8");
  const out = [];
  for (const line of text.split("\n")) { if (!line.trim()) continue; try { out.push(JSON.parse(line)); } catch { /* a malformed line is skipped */ } }
  return out;
}

// ── Lambda ──────────────────────────────────────────────────────────────────
// SITES: [{ site, kind, hosts, downloads, distributionId }]; RAW_BUCKET; STATS_BUCKET.
async function handler(event = {}, ctx, deps) {
  const s3 = deps?.s3 || new (require("@aws-sdk/client-s3").S3Client)({});
  const { ListObjectsV2Command, GetObjectCommand, PutObjectCommand } = deps?.cmds || require("@aws-sdk/client-s3");
  const sites = JSON.parse(process.env.SITES || "[]"), raw = process.env.RAW_BUCKET, stats = process.env.STATS_BUCKET;
  const now = event.now ? new Date(event.now) : new Date();
  const days = [0, 1].map(d => new Date(now.getTime() - d * 86400000).toISOString().slice(0, 10));
  const written = [];
  for (const site of sites) {
    for (const day of days) {
      const [y, m, d] = day.split("-");
      const records = [];
      // The delivery's suffix path is <DistributionId>/<yyyy>/<MM>/<dd>/<HH>; CloudFront may add its own prefix before it.
      for (const prefix of [`${site.distributionId}/${y}/${m}/${d}/`, `AWSLogs/`]) {
        let token;
        do {
          const page = await s3.send(new ListObjectsV2Command({ Bucket: raw, Prefix: prefix, ContinuationToken: token }));
          for (const o of page.Contents || []) {
            if (prefix === "AWSLogs/" && !o.Key.includes(`/${site.distributionId}/${y}/${m}/${d}/`)) continue;
            const body = await s3.send(new GetObjectCommand({ Bucket: raw, Key: o.Key }));
            records.push(...parseObject(Buffer.from(await body.Body.transformToByteArray())));
          }
          token = page.IsTruncated ? page.NextContinuationToken : undefined;
        } while (token);
      }
      const out = { ...aggregate(site, day, records), generatedAt: now.toISOString(), final: day !== days[0] };
      await s3.send(new PutObjectCommand({ Bucket: stats, Key: `daily/${site.site}/${day}.json`, Body: JSON.stringify(out), ContentType: "application/json" }));
      written.push({ site: site.site, day, requests: out.requests, pageViews: out.pageViews });
    }
  }
  console.log(JSON.stringify({ siteStats: written }));   // counts only
  return { written };
}

module.exports = { handler, aggregate, botClass, referrer, isPage, parseObject, device, FORMAT, RECORD_FIELDS: null };
