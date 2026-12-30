// The website: the renderer is safe, every page is built and linked, the pages carry what
// they must say, and the output has nothing that runs, tracks or loads from elsewhere and
// nothing that discloses personal or infrastructure details.
//   node --test site/test_site.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import { render, inline } from "./md.mjs";

const HERE = path.dirname(new URL(import.meta.url).pathname);
const DIST = path.join(HERE, "dist");
execFileSync(process.execPath, [path.join(HERE, "build.mjs")], { stdio: "pipe" });
const files = []; (function walk(d) { for (const f of fs.readdirSync(d)) { const p = path.join(d, f); fs.statSync(p).isDirectory() ? walk(p) : files.push(p); } })(DIST);
const html = files.filter(f => f.endsWith(".html"));
const read = f => fs.readFileSync(f, "utf8");
const page = p => read(path.join(DIST, p));

test("renderer escapes HTML and renders only safe links", () => {
  assert.equal(inline("<script>alert(1)</script>"), "&lt;script&gt;alert(1)&lt;/script&gt;");
  for (const bad of ["[x](javascript:alert(1))", "[x](data:text/html,hi)", "[x](vbscript:y)"]) { const o = inline(bad); assert.ok(!/<a |javascript:|data:|vbscript:/.test(o), o); }
  assert.equal(inline("[x](https://example.org/)"), '<a href="https://example.org/" rel="noopener noreferrer">x</a>');
  assert.equal(inline("[x](/security/)"), '<a href="/security/">x</a>');
  assert.equal(inline("**b** and *i* and `<c>`"), "<strong>b</strong> and <em>i</em> and <code>&lt;c&gt;</code>");
  assert.match(render("# T\n\n- a\n- b\n\n| h |\n|---|\n| c |"), /<h1>T<\/h1>\n<ul><li>a<\/li><li>b<\/li><\/ul>\n<table>/);
});

test("the pages, the first showcase and the 404 page are built", () => {
  for (const p of ["index.html", "principles/index.html", "security/index.html", "articles/index.html", "showcases/index.html", "showcases/openclaw/index.html", "projects/index.html", "projects/lifedeck-admin/index.html", "404.html", "style.css", "favicon.svg", "build-info.json"])
    assert.ok(fs.existsSync(path.join(DIST, p)), p);
});

// Architecture and design (owner request, 22 Dec 2026): pages, diagrams in light and dark, statuses, and
// for every diagram its source and review date and a text description. Nothing planned is a protection.
test("architecture: every page and diagram, both colour schemes, captions with source and review date, text descriptions", async () => {
  const { diagrams } = await import("./architecture/diagrams.mjs");
  assert.equal(diagrams.length, 21, "nine architecture diagrams, ten data architecture diagrams and two pattern diagrams");
  for (const p of ["architecture", "architecture/instance", "architecture/input-processing", "architecture/data", "architecture/data/model", "architecture/data/storage", "architecture/intelligence", "architecture/delivery", "architecture/evidence-firewall", "architecture/decisions"])
    assert.ok(fs.existsSync(path.join(DIST, p, "index.html")), p);
  const pages = ["architecture", "architecture/instance", "architecture/data", "architecture/data/model", "architecture/data/storage", "architecture/intelligence", "architecture/delivery", "architecture/evidence-firewall", "ai-best-practices/human-authorization", "showcases/financial-reconciliation"].map(p => page(`${p}/index.html`)).join("\n");
  for (const d of diagrams) {
    for (const v of [`${d.id}.svg`, `${d.id}.dark.svg`]) {
      const svg = read(path.join(DIST, "architecture/diagrams", v));
      assert.ok(!/<script|<style|style=|on\w+=|<foreignObject|href="http/i.test(svg), `${v} is inert`);
      assert.match(svg, /<title id="t">[^<]+<\/title>/); assert.match(svg, /<desc id="d">[^<]{200,}<\/desc>/, `${v} has a long description`);
      assert.match(svg, /role="img"/);
    }
    // Shown once, as a <picture> with the dark variant, alt text, then a caption and a text description.
    const at = pages.indexOf(`<source media="(prefers-color-scheme: dark)" srcset="/architecture/diagrams/${d.id}.dark.svg">`);
    assert.ok(at > 0, `${d.id} is shown with its dark variant`);
    const after = pages.slice(at, at + 6000);
    assert.match(after, /<img src="\/architecture\/diagrams\/[a-z-]+\.svg" alt="[^"]{60,}"/, `${d.id} has alt text`);
    assert.match(after, /Source: .*`?<code>[0-9a-f]{7}<\/code>`?.*Checked against source: \d{1,2} \w+ 2026/, `${d.id} names its source commit and review date`);
    assert.match(after, /<strong>Text description\.<\/strong>/, `${d.id} has a text description`);
    assert.match(after, new RegExp(`Full size: <a href="/architecture/diagrams/${d.id}\\.svg">light</a> · <a href="/architecture/diagrams/${d.id}\\.dark\\.svg">dark</a>`), `${d.id} offers both standalone SVGs`);
    // Every box says its status in words (implemented included); the legend explains context.
    const svg = read(path.join(DIST, "architecture/diagrams", `${d.id}.svg`));
    const boxes = d.boxes.filter(b => b.status !== "context").length, words = (svg.match(/font-weight="700" fill="#[0-9a-f]{6}">(IMPLEMENTED|DEPLOYED, SOURCE NOT YET PUBLIC|EXPERIMENTAL|DISABLED|PLANNED)</g) || []).length;
    assert.equal(words, boxes, `${d.id}: every non-context box states its status in words`);
    assert.match(svg, /Context: for orientation/);
  }
  // Statuses are explained, and pages say what they don't claim.
  const overview = page("architecture/index.html");
  for (const w of ["Implemented", "Deployed, source not yet public", "Tested, not deployed", "Experimental", "Disabled", "Planned"]) assert.ok(overview.includes(`<strong>${w}:</strong>`), w);
  // The landing page: principles first, the founder and architect, the context diagram before the status legend, the vocabulary, downloads.
  for (const h of ["Owner sovereignty", "Intelligence separate from authority", "Evidence-based learning", "Model independence", "Data integrity and recovery"]) assert.ok(overview.includes(`>${h}</h3>`), h);
  assert.match(overview, /Peter Underwood — Founder and Architect of LifeDeck/);
  assert.ok(overview.indexOf("Personal intelligence should belong to the individual.") > 0 && overview.indexOf("Personal intelligence should belong to the individual.") < overview.indexOf("Founder and Architect"), "the quote comes before the founder's name");
  assert.ok(overview.indexOf("context.dark.svg") < overview.indexOf("How to read the status"), "the context diagram comes before the status legend");
  for (const c of ["Owner Sovereignty", "Evidence Firewall", "Authority Boundary", "Governed Execution", "Model Independence", "Erasure Integrity", "Contextual Reconciliation", "Owner-Controlled Publication"]) assert.ok(overview.includes(`<strong>${c}</strong>`), c);
  assert.match(overview, /isn't a commercial product or service, it holds no formal certification, and no provider whose services it uses has reviewed or endorsed it/);
  assert.ok(pages.includes("<strong>What this does not claim:</strong>"));
  assert.match(page("architecture/decisions/index.html"), /DD-13/);
  assert.match(page("index.html"), /href="\/architecture\/"/, "in the navigation");
  // No private infrastructure, ingestion design or exploit-relevant detail.
  for (const f of files.filter(f => f.includes(`${path.sep}architecture${path.sep}`)))
    assert.doesNotMatch(read(f), /\bE[A-Z0-9]{12,14}\b|lifedeck-site-|tripdeck|sudo|sudoers|\/Library\/|PersonalAdministrator|Mac mini|WireGuard|192\.168|\.local\b|envelope|ADR-0|THREAT_MODEL|PHASE1/i, path.relative(DIST, f));
});

test("every internal link resolves to a built page", () => {
  for (const f of html) for (const [, href] of read(f).matchAll(/href="(\/[^"#]*)"/g)) {
    const target = href.endsWith("/") ? path.join(DIST, href, "index.html") : path.join(DIST, href);
    assert.ok(fs.existsSync(target), `${path.relative(DIST, f)} -> ${href}`);
  }
});

// A page's own canonical link (its own address on this site) is a statement about the page, not a
// resource it loads or a link elsewhere: only that exact link is set aside by the two checks below.
const ownCanonical = (f, s) => s.replace(`<link rel="canonical" href="https://lifedeckai.org/${path.relative(DIST, f).replace(/index\.html$/, "").split(path.sep).join("/")}">`, "");
test("nothing runs, tracks, sets cookies or loads from another origin", () => {
  for (const f of html) {
    const s = ownCanonical(f, read(f)), name = path.relative(DIST, f);
    assert.ok(!/<script|<iframe|<object|<embed|<form|\son\w+="/i.test(s), `${name}: script or active content`);
    assert.ok(!/<(link|img|source|video|audio)[^>]+(href|src)="https?:/i.test(s), `${name}: external resource`);
    assert.ok(!/document\.cookie|localStorage|sessionStorage|gtag\(|googletagmanager|google-analytics|plausible\.io|matomo\.|segment\.io|hotjar/i.test(s), `${name}: tracking`);
    assert.match(s, /<meta name="referrer" content="no-referrer">/);
  }
  const css = read(path.join(DIST, "style.css"));
  assert.ok(!/@import|url\(|@font-face/i.test(css), "the stylesheet loads nothing");
});

test("the positioning is stated: ownership, privacy, sovereignty, model independence; not a product or service", () => {
  const home = page("index.html");
  for (const w of ["personal intelligence architecture", "Individual ownership", "Privacy", "Data sovereignty", "Model independence"]) assert.ok(home.includes(w), w);
  assert.match(home, /not<\/strong> a commercial product, a subscription service or a hosted SaaS offering/);
  for (const f of html) assert.match(read(f), /not a commercial product, subscription service or hosted service/);
  for (const f of html) assert.ok(!/\b(our pricing|pricing plans?|buy now|sign up now|subscribe now|free trial|plans? start|per month)\b/i.test(read(f)), path.relative(DIST, f));   // commercial phrases; 'pricing' alone can describe a provider (AI Best Practices §3)
});

test("the principles page is the repository's own document", () => {
  const src = fs.readFileSync(path.join(HERE, "..", "LIFEDECK_PRINCIPLES.md"), "utf8");
  const titles = [...src.matchAll(/^\*\*(\d+\. [^*]+)\*\*$/gm)].map(m => m[1]);
  assert.equal(titles.length, 17);
  const p = page("principles/index.html");
  for (const t of titles) assert.ok(p.includes(`<strong>${t}</strong>`), t);
});

test("the security page states the release it describes and its known limitations", () => {
  const s = page("security/index.html");
  assert.match(s, /v0\.1\.0/);
  assert.match(s, /Guests in v0\.1\.0 can read everything/);
  assert.match(s, /known limitation/);
  assert.match(s, /calendar subscription URL/);
  assert.match(s, /No cookies, no tracking scripts, no third parties/);
  // The visit statistics are described as collected (docs/PUBLIC_SITES.md → Statistics): what is and isn't recorded, and for how long.
  assert.match(s, /network address, your network operator, the page you came from, query strings and cookies are never recorded/);
  assert.match(s, /lifecycle rule removes these records three days after they are written/);
  assert.doesNotMatch(s, /deleted after three days|deleted within|immediately deleted/, "no promise of an exact deletion time");
  assert.doesNotMatch(s, /keeps no access logs/);
  // Private vulnerability reporting is enabled on the repository (2026-12-20); the page sends reports there, never to a public issue.
  assert.match(s, /github\.com\/underwoodpeter\/lifedeck-platform\/security\/advisories\/new/);
  assert.ok(!/asking for a private contact/.test(s), "no public-issue route for vulnerability details");
});

test("the demo is linked only when site.json says it is live", () => {
  const site = JSON.parse(fs.readFileSync(new URL("./site.json", import.meta.url), "utf8"));
  for (const p of ["index.html", "security/index.html", "showcases/openclaw/index.html"]) {
    const s = page(p);
    assert.ok(!/\{\{(demo|coming-soon|\/demo)\}\}/.test(s), `${p}: an unexpanded demo block`);
    if (site.demo === "live") assert.match(s, /href="https:\/\/demo\.lifedeckai\.org\/"/, p);
    else { assert.ok(!/demo\.lifedeckai\.org/.test(s), `${p} names or links the demo before it is live`); assert.match(s, /Interactive demo — coming soon/, p); }
  }
});

test("no personal or infrastructure details are disclosed", () => {
  const banned = [
    [/\b\d{12}\b/, "an AWS account id"], [/arn:aws:/, "an ARN"], [/\bZ[0-9A-Z]{12,}\b/, "a hosted zone id"],
    [/\b(?:AKIA|ASIA)[0-9A-Z]{12,}/, "an access key"], [/eyJ[A-Za-z0-9_-]{10,}/, "a token"],
    [/execute-api|cloudfront\.net|amazonaws\.com/, "an AWS endpoint"], [/\b\d{1,3}(?:\.\d{1,3}){3}\b/, "an IP address"],
    [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[a-z]{2,}/, "an email address"], [/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/, "a UUID"],
    [/\b(i|sg|vpc|subnet)-[0-9a-f]{8,}\b/, "an EC2 identifier"], [/tripdeck/i, "an internal stack or table name"],
  ];
  for (const f of files.filter(f => /\.(html|css|txt|svg|xml)$/.test(f)))
    for (const [re, what] of banned) assert.ok(!re.test(read(f)), `${path.relative(DIST, f)}: ${what}`);
});

test("authorship and copyright: every page names its author and carries the copyright; names only, licences kept", () => {
  for (const f of html) {
    const s = read(f), rel = path.relative(DIST, f);
    assert.match(s, /<meta name="author" content="Peter Underwood">/, rel);
    assert.match(s, /<meta name="copyright" content="© 2026 Peter Underwood">/, rel);
    assert.match(s, /<footer>[\s\S]*© 2026 Peter Underwood\.[\s\S]*open-source software \(MIT\)/, rel);
    assert.ok(!/\btel:|mailto:|\+?\d[\d ()-]{8,}\d\b/.test(s.replace(/<code>[^<]*<\/code>/g, "")), `${rel}: contact details`);
  }
  assert.match(page("index.html"), /<em>Peter Underwood — Founder and Architect of LifeDeck<\/em>/);
});

test("showcases: LifeDeck is the architecture, OpenClaw one demonstration of it", () => {
  const idx = page("showcases/index.html");
  assert.match(idx, /LifeDeck is the architecture/);
  assert.match(idx, /None of them defines the platform/);
  for (const k of ["Demonstrations", "Research projects", "Competition submissions"]) assert.ok(idx.includes(`>${k}<`), k);
  assert.match(idx, /href="\/showcases\/openclaw\/"/);
  const oc = page("showcases/openclaw/index.html");
  assert.match(oc, /one demonstration of the architecture, not its purpose/);
  assert.match(oc, /Limitations/);
  assert.match(oc, /not yet in a public release/);
  assert.match(oc, /aria-current="page">Showcases/);
});

test("historical records are frozen: a changed or unlocked record stops the build", () => {
  const tmp = fs.mkdtempSync(path.join(HERE, "..", ".tmp-site-"));      // beside site/, so includes resolve
  try {
    fs.cpSync(HERE, tmp, { recursive: true, filter: s => !s.startsWith(path.join(HERE, "dist")) });
    const rec = path.join(tmp, "showcases", "openclaw", "records"); fs.mkdirSync(rec, { recursive: true });
    fs.writeFileSync(path.join(rec, "v1.md"), "---\ntitle: T\ndescription: D\nversion: 1\ndate: 2026-12-21\nsource: test\n---\n# T\n\nOriginal.\n");
    const build = (...a) => { try { execFileSync(process.execPath, [path.join(tmp, "build.mjs"), ...a], { stdio: "pipe" }); return "ok"; } catch (e) { return e.stderr.toString(); } };
    assert.match(build(), /not in records\.lock\.json/);
    assert.equal(build("--lock", "openclaw/v1"), "ok");
    assert.equal(build(), "ok");
    assert.match(fs.readFileSync(path.join(tmp, "dist", "showcases", "openclaw", "records", "v1", "index.html"), "utf8"), /Historical record, preserved as it was on 2026-12-21/);
    fs.appendFileSync(path.join(rec, "v1.md"), "Edited.\n");
    assert.match(build(), /has changed since it was published/);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test("projects: a section for companion projects; LifeDeck Admin with its screenshots, diagram, security limits, source and versioned download", () => {
  const idx = page("projects/index.html");
  assert.match(idx, /aria-current="page">Projects/);
  assert.match(idx, /href="\/projects\/lifedeck-admin\/"/);
  for (const f of html) assert.match(read(f), /<a href="\/projects\/"/, path.relative(DIST, f));       // in every page's navigation
  const p = page("projects/lifedeck-admin/index.html");
  for (const img of ["/projects/lifedeck-admin/screenshots/dashboard.png", "/projects/lifedeck-admin/screenshots/sign-in.png", "/projects/lifedeck-admin/architecture.svg"]) {
    assert.ok(p.includes(`<img src="${img}" alt="`), img); assert.ok(fs.existsSync(path.join(DIST, img)), img);
  }
  assert.match(p, /synthetic accounts and sessions/);
  assert.match(p, /Processes running as your macOS user are inside the trust boundary/);
  assert.match(p, /Apple Passwords/); assert.match(p, /one-time-code field/);
  assert.match(p, /href="https:\/\/github\.com\/underwoodpeter\/lifedeck-admin"/);
  assert.match(p, /MIT/); assert.match(p, /Peter Underwood — Founder and Architect of LifeDeck/);
  // The download is the file the page names, byte for byte.
  const zip = path.join(DIST, "projects/lifedeck-admin/downloads/lifedeck-admin-1.0.0.zip");
  const sha = require_sha(zip);
  assert.ok(p.includes(sha), "the page states the download's SHA-256");
  // The diagram is an image with nothing that runs or styles from inside (the site's CSP has no inline styles).
  const svg = read(path.join(DIST, "projects/lifedeck-admin/architecture.svg"));
  assert.ok(!/<script|<style|style=|on\w+=|<foreignObject|href="http/i.test(svg), "the diagram is inert");
});

test("images are same-origin files only", () => {
  assert.equal(inline("![a](/x/y.png)"), '<img src="/x/y.png" alt="a" loading="lazy">');
  for (const bad of ["![a](https://example.org/x.png)", "![a](/x/../y.png)", "![a](javascript:x.png)", "![a](/x/y.html)", "![a](//example.org/x.png)"])
    assert.ok(!/<img/.test(inline(bad)), bad);
});

function require_sha(f) { return crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex"); }

// Resources (resources.json): one list of approved public URLs, the directory generated from
// it, pages linking through it, nothing private, and no page linking elsewhere.
const RES = JSON.parse(read(path.join(HERE, "resources.json")));
test("resources: every external link on every page is an approved resource; every site path in the list is built", () => {
  const approved = new Set(RES.resources.map(r => r.url));
  for (const f of html) for (const [, href] of ownCanonical(f, read(f)).matchAll(/href="(https?:[^"]+)"/g))
    assert.ok(approved.has(href) || approved.has(href.replace(/#.*$/, "")), `${path.relative(DIST, f)} links to ${href}, which isn't in resources.json`);
  for (const r of RES.resources.filter(r => r.url.startsWith("/"))) {
    const target = r.url.endsWith("/") ? path.join(DIST, r.url, "index.html") : path.join(DIST, r.url);
    assert.ok(fs.existsSync(target), `${r.id}: ${r.url} isn't built`);
    if (r.sha256) assert.equal(crypto.createHash("sha256").update(fs.readFileSync(target)).digest("hex"), r.sha256, `${r.id}: the built file doesn't match its SHA-256`);
  }
  // Every page of the site (but the 404 page and historical records) is in the directory.
  for (const f of html.map(f => "/" + path.relative(DIST, f).replace(/index\.html$/, "")).filter(p => p !== "/404.html" && !p.includes("/records/")))
    assert.ok(approved.has(f) || f.startsWith("/articles/") && f !== "/articles/", `${f} isn't in resources.json`);
});

test("resources: the directory has every category, generated from the list, with statuses and checksums", () => {
  const dir = page("resources/index.html");
  for (const c of RES.categories) assert.ok(dir.includes(`>${c.title}</h2>`), c.title);
  for (const c of ["Website pages", "Architecture and principles", "Public GitHub repositories", "Companion projects", "Demonstrations", "Published articles", "Videos", "Release downloads", "Security reporting"])
    assert.ok(RES.categories.some(x => x.title === c), `category ${c}`);
  for (const r of RES.resources) assert.ok(dir.includes(`href="${r.url.replace(/&/g, "&amp;")}"`), `${r.id} listed`);
  assert.match(dir, /lifedeck-admin-1\.0\.0\.zip[\s\S]*58988bb0bd884f2ebec5873f6862571810cccc551109810d80cafa0ec147cde0/);
  assert.match(dir, /<em>\(Frozen\)<\/em>/); assert.match(dir, /<em>\(Planning\)<\/em>/);
  assert.match(page("index.html"), /href="\/resources\/">Resources</, "the footer links the directory");
});

test("resources: only public HTTPS URLs on approved hosts and public repositories; private endpoints refused", () => {
  const tmp = fs.mkdtempSync(path.join(HERE, "..", ".tmp-site-"));
  try {
    fs.cpSync(HERE, tmp, { recursive: true, filter: s => !s.startsWith(path.join(HERE, "dist")) });
    const build = res => { fs.writeFileSync(path.join(tmp, "resources.json"), JSON.stringify(res));
      try { execFileSync(process.execPath, [path.join(tmp, "build.mjs")], { stdio: "pipe" }); return "ok"; } catch (e) { return e.stderr.toString(); } };
    const withUrl = url => ({ ...RES, resources: [...RES.resources, { id: "x", category: "website", title: "X", url, status: "published", description: "x" }] });
    assert.equal(build(RES), "ok");
    for (const [url, why] of [
      ["http://lifedeckai.org/", /plain HTTPS/], ["https://lifedeckai.org:8443/", /plain HTTPS/], ["https://user:pw@LIFEDECKAI.ORG/", /plain HTTPS/],
      ["https://abc.execute-api.us-east-1.amazonaws.com/prod/", /private endpoint/], ["https://d1.cloudfront.net/", /private endpoint/],
      ["https://us-east-1.console.aws.amazon.com/dynamodbv2/", /private endpoint/], ["https://192.168.1.10/", /private endpoint/], ["https://localhost/", /private endpoint/],
      ["https://lifedeckai.org/?token=abc", /private endpoint|secret/], ["https://lifedeckai.org/#pair=abc", /private endpoint|secret/],
      ["https://github.com/underwoodpeter/some-private-repo", /not an approved public host or repository/], ["https://github.com/someone-else/lifedeck-platform", /not an approved/],
      ["https://example.org/", /not an approved/], ["//evil.example/", /not a site path/], ["/../etc/passwd", /not a site path/],
    ]) assert.match(build(withUrl(url)), why, url);
    assert.match(build({ ...RES, resources: [...RES.resources, RES.resources[0]] }), /duplicated/);
    assert.match(build({ ...RES, resources: [...RES.resources, { ...RES.resources[0], id: "y", status: "secret" }] }), /unknown status/);
    // A page linking an unknown resource stops the build.
    fs.appendFileSync(path.join(tmp, "pages", "faq.md"), "\n{{link:no-such-thing}}\n");
    assert.match(build(RES), /no such resource/);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test("FAQ: every question answered, with what is published told apart from designs and plans; linked from the navigation", () => {
  const faq = page("faq/index.html");
  for (const q of ["What is LifeDeck?", "Who is developing LifeDeck?", "Is LifeDeck a commercial product or SaaS?", "What is personal intelligence?",
    "How does LifeDeck protect personal information?", "Can AI agents make changes without authorization?", "Is LifeDeck tied to a particular AI model?",
    "Why isn't storing documents and using a large language model enough?", "Can LifeDeck distinguish a payment from personal spending?",
    "What happens when a receipt and card charge describe the same purchase?", "What if only I know why a payment was made?", "Are the financial showcase and interactive demo the same thing?",
    "What is LifeDeck Admin?", "What is LifeDeck OpenClaw?", "What is LifeDeck Ingestion?", "Which components are open source?",
    "Where can I see the architecture, source code, articles and demonstrations?", "How can I report a security vulnerability?"])
    assert.ok(faq.includes(`>${q}</h3>`), q);
  for (const s of [/<strong>Status:<\/strong> preview/, /<strong>Status:<\/strong> published, version 1\.0\.0/, /<strong>Status:<\/strong> frozen/, /<strong>Implemented and published today:<\/strong>/, /<strong>Architectural objectives \(experimental, not released\):<\/strong>/, /none of it is implemented in a public release, and its detailed design is not published/])
    assert.match(faq, s);
  assert.match(faq, /A known limitation of v0\.1\.0/);
  // Ingestion: objectives only; no design documents, diagrams or schemas are published or linked.
  assert.doesNotMatch(faq, /INGESTION_ARCHITECTURE|ADR-00|envelope|schema|THREAT_MODEL|ingestion-architecture\.svg|PHASE1/i);
  for (const f of files) assert.ok(!/ingestion/i.test(path.relative(DIST, f)), `no ingestion file is published: ${path.relative(DIST, f)}`);
  assert.match(faq, /href="https:\/\/github\.com\/underwoodpeter\/lifedeck-platform\/security\/advisories\/new"/);
  for (const f of html) assert.match(read(f), /<nav[^>]*>.*<a href="\/faq\/"[^>]*>FAQ<\/a>/s, path.relative(DIST, f));
});

test("data architecture: no storage internals in the public data pages and diagrams", async () => {
  const files = ["architecture/data/model/index.html", "architecture/data/storage/index.html",
    ...fs.readdirSync(path.join(DIST, "architecture/diagrams")).filter(f => f.startsWith("data-")).map(f => `architecture/diagrams/${f}`)];
  // Key formats, table, index and attribute names, and field-level schema stay private.
  const banned = [/\b[A-Z][A-Z_]{2,}#/, /\bGSI\d/, /\bg\dpk\b/, /\bexpiresAt\b/, /\bPK\b|\bSK\b/, /tripdeck/i, /PendingEvents|IntelTable|GraphKeys/, /status-index/,
    /\btravelerIds?\b|\bparentEventId\b|\breservationId\b|\braw_json\b/, /LIFEDECK_SCHEMA|records\.js|graph\.js|pending\.js/];
  for (const f of files) { const s = read(path.join(DIST, f)); for (const re of banned) assert.doesNotMatch(s, re, `${f}: ${re}`); }
});

test("AI Best Practices: a top-level page, independent of the implementation, with its title, quote, thirteen principles and attribution", () => {
  const html = page("ai-best-practices/index.html");
  assert.match(html, /<title>AI Best Practices — LifeDeck<\/title>/);
  assert.match(html, /<a href="\/ai-best-practices\/" aria-current="page">AI Best Practices<\/a>/, "in the navigation, current");
  assert.match(page("index.html"), /<a href="\/ai-best-practices\/">AI Best Practices<\/a>/, "in every page's navigation");
  assert.match(html, /<blockquote><p>Artificial intelligence may be provided by others\. Personal intelligence should belong to the individual\.<\/p><\/blockquote>/);
  const heads = [...html.matchAll(/<h2[^>]*>(\d+)\. ([^<]+)<\/h2>/g)].map(m => Number(m[1]));
  assert.deepEqual(heads, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
  assert.match(html, /They do not require the adoption of LifeDeck or any particular AI platform\./);
  assert.match(html, /Living document/i);
  assert.match(html, /Peter Underwood — Founder and Architect of LifeDeck/);
  assert.match(page("architecture/index.html"), /<title>Architecture and design · LifeDeck<\/title>/, "other pages keep the site's title format");
});

test("Human Authorization of AI Agents: under AI Best Practices, its title, statement, four responsibilities, honest status and attribution", () => {
  const html = page("ai-best-practices/human-authorization/index.html");
  assert.match(html, /<title>Human Authorization of AI Agents — LifeDeck<\/title>/);
  assert.match(html, /<a href="\/ai-best-practices\/" aria-current="page">AI Best Practices<\/a>/, "its section is current in the navigation");
  assert.match(html, /<blockquote><p>An AI agent may determine what needs to be done\. The authority to permit it remains with the rightful decision-maker\.<\/p><\/blockquote>/);
  for (const r of ["Intelligence:", "Authorization:", "Execution:", "Accountability:"]) assert.ok(html.includes(`<strong>${r}</strong>`), r);
  assert.match(html, /human approval provides workflow consent and visibility rather than an independently enforced security boundary/, "the implementation's limit is stated");
  assert.match(html, /Remote Operations module \(in development; source not yet public\)/);
  assert.match(html, /srcset="\/architecture\/diagrams\/pattern-human-authorization\.dark\.svg"/);
  assert.match(html, /Peter Underwood — Founder and Architect of LifeDeck/);
  assert.match(page("ai-best-practices/index.html"), /<a href="\/ai-best-practices\/human-authorization\/">Human Authorization of AI Agents<\/a>/, "linked from principle 2");
});

test("discoverability: the sitemap lists every page and only pages, at the canonical address each page declares", () => {
  const SITE = JSON.parse(fs.readFileSync(path.join(HERE, "site.json"), "utf8"));
  const built = [];
  (function walk(d) { for (const f of fs.readdirSync(d)) { const p = path.join(d, f); if (fs.statSync(p).isDirectory()) walk(p); else if (f === "index.html") built.push("/" + path.relative(DIST, d).split(path.sep).join("/") + (d === DIST ? "" : "/")); } })(DIST);
  const want = built.map(p => SITE.url + p.replace(/^\/\/$/, "/")).sort();
  const sitemap = read(path.join(DIST, "sitemap.xml"));
  assert.match(sitemap, /^<\?xml version="1\.0" encoding="UTF-8"\?>\n<urlset xmlns="http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9">/);
  const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1]).sort();
  assert.deepEqual(locs, want, "every built page, nothing else (a new page is listed by being built)");
  assert.ok(locs.length >= 21);
  for (const loc of locs) {
    assert.match(loc, /^https:\/\/lifedeckai\.org\/([a-z0-9-]+\/)*$/, `${loc}: the trailing-slash form the site redirects to`);
    const html = page(loc.replace(SITE.url + "/", "") + "index.html");
    assert.ok(html.includes(`<link rel="canonical" href="${loc}">`), `${loc}: canonical`);
    assert.ok(html.includes(`<meta property="og:url" content="${loc}">`), `${loc}: og:url`);
    assert.doesNotMatch(html, /noindex|nofollow/i, `${loc}: no robots directive`);
  }
  assert.ok(!sitemap.includes("404") && !sitemap.includes(".html"), "no error page, no file addresses");
});

test("discoverability: robots.txt allows everything and names the sitemap; only the error page is noindex; no X-Robots-Tag", () => {
  const robots = read(path.join(DIST, "robots.txt"));
  assert.equal(robots, "User-agent: *\nAllow: /\n\nSitemap: https://lifedeckai.org/sitemap.xml\n");
  assert.match(read(path.join(DIST, "404.html")), /<meta name="robots" content="noindex">/);
  assert.doesNotMatch(read(path.join(DIST, "404.html")), /rel="canonical"/);
  const cdk = fs.readdirSync(path.join(HERE, "..", "cdk", "lib")).filter(f => f.endsWith(".ts") || f.endsWith(".js"))
    .map(f => fs.readFileSync(path.join(HERE, "..", "cdk", "lib", f), "utf8")).join("\n");
  assert.doesNotMatch(cdk, /x-robots-tag/i, "no stack adds a robots header");
});

test("discoverability: navigation, titles and descriptions", () => {
  const sitemap = read(path.join(DIST, "sitemap.xml"));
  const nav = [...page("index.html").matchAll(/<nav aria-label="Site">(.*?)<\/nav>/gs)][0][1];
  for (const [, href] of nav.matchAll(/href="([^"]+)"/g)) {
    assert.match(href, /\/$/, `${href}: navigation uses the canonical form`);
    assert.ok(sitemap.includes(`<loc>https://lifedeckai.org${href}</loc>`), `${href} is in the sitemap`);
  }
  const titles = new Map();
  for (const loc of [...sitemap.matchAll(/<loc>https:\/\/lifedeckai\.org\/([^<]*)<\/loc>/g)].map(m => m[1])) {
    const html = page(loc + "index.html");
    const title = html.match(/<title>([^<]+)<\/title>/)[1], desc = html.match(/<meta name="description" content="([^"]+)"/)[1];
    assert.ok(!titles.has(title), `duplicate title ${title}`); titles.set(title, loc);
    assert.ok(desc.length >= 60 && desc.length <= 300, `/${loc}: description of ${desc.length} characters`);
    assert.ok(html.includes(`<meta property="og:title" content="${title}">`), `/${loc}: og:title`);
  }
});

test("discoverability: llms.txt (supplementary) lists the same pages, from the same manifest, and nothing private", () => {
  const llms = read(path.join(DIST, "llms.txt")), sitemap = read(path.join(DIST, "sitemap.xml"));
  assert.match(llms, /^# LifeDeck\n\n> /);
  const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1]);
  const listed = [...llms.matchAll(/\]\((https:\/\/lifedeckai\.org\/[^)]*)\)/g)].map(m => m[1]);
  assert.deepEqual([...listed].sort(), [...locs].sort());
  assert.ok(llms.includes("## AI Best Practices") && llms.includes("/ai-best-practices/human-authorization/"));
  assert.doesNotMatch(llms, /amazonaws|cloudfront\.net|localhost|\b\d{1,3}(\.\d{1,3}){3}\b|@/);
});

test("financial reconciliation: the showcase and the article say what is invented, what is deployed and what isn't", () => {
  const s = page("showcases/financial-reconciliation/index.html");
  assert.match(s, /invented amounts and generic parties/);
  for (const w of ["Implemented, in the public preview v0.1.0", "Deployed, source not yet public", "supported layouts only", "Coverage is incomplete"]) assert.ok(s.includes(w), w);
  assert.match(page("showcases/index.html"), /href="\/showcases\/financial-reconciliation\/"/);
  const a = page("articles/why-accurate-personal-data-is-not-enough/index.html");
  assert.match(a, /figures invented/); assert.match(a, /<p class="meta">Peter Underwood · 28 December 2026<\/p>/);
  assert.match(page("articles/index.html"), /href="\/articles\/why-accurate-personal-data-is-not-enough\/"/);
  assert.match(page("index.html"), /Beyond personal information/);
});

test("claims stay qualified: scans, isolation and model controls aren't presented as proof or blanket coverage", () => {
  for (const f of files.filter(f => /\.(html|svg)$/.test(f))) assert.doesNotMatch(read(f), /holds? no personal data|carries no personal data|holds synthetic data only, keeps/i, path.relative(DIST, f));
  const s = page("security/index.html");
  assert.match(s, /What these controls don't cover/); assert.match(s, /contents of images, such as screenshots, aren't checked/); assert.match(s, /can still reach a model/); assert.match(s, /passing a scan isn't proof/); assert.match(s, /doesn't by itself prove/);
});

// Conceptual illustrations (owner request, 28 Dec 2026): the idea, for a reader with no technical knowledge.
test("conceptual illustrations: placed where they belong, four variants each, inert, described, and free of implementation detail", async () => {
  const { concepts, VARIANTS } = await import("./concepts/concepts.mjs");
  assert.deepEqual(concepts.map(c => c.id), ["intelligence-endures", "information-to-intelligence", "who-reads-first"]);
  for (const c of concepts) for (const [suffix, , phone] of VARIANTS) {
    const name = `${c.id}${suffix}.svg`, svg = read(path.join(DIST, "concepts", name));
    assert.ok(!/<script|<style|style=|\bon\w+=|<foreignObject|href=/i.test(svg), `${name} is inert`);
    assert.match(svg, /role="img"/); assert.match(svg, /<title id="t">[^<]+<\/title>/); assert.match(svg, /<desc id="d">[^<]{200,}<\/desc>/);
    assert.match(svg, phone ? /viewBox="0 0 360 / : /viewBox="0 0 720 /);
    assert.ok(Math.min(...[...svg.matchAll(/font-size="([\d.]+)"/g)].map(m => +m[1])) >= (phone ? 13 : 16), `${name}: readable text`);
    assert.doesNotMatch(svg.replace(/<[^>]+>/g, " "), /AWS|Amazon|Bedrock|Lambda|DynamoDB|database|\bS3\b|Claude|GPT|v?\d+\.\d+\.\d+|\bundefined\b|\bNaN\b/i, `${name} shows the idea, not the implementation`);
  }
  const home = page("index.html"), article = page("articles/why-accurate-personal-data-is-not-enough/index.html");
  const at = (h, s) => { const i = h.indexOf(s); assert.ok(i >= 0, s); return i; };
  const one = at(home, 'src="/concepts/intelligence-endures.svg"'), two = at(home, 'src="/concepts/information-to-intelligence.svg"');
  assert.ok(at(home, "without their authority") < one && one < at(home, "It is built on four commitments"), "the first follows the introduction");
  assert.ok(at(home, "<strong>Model independence.</strong>") < two && two < at(home, 'id="beyond-personal-information"'), "the second follows the four commitments");
  at(article, 'src="/concepts/information-to-intelligence.svg"');
  for (const h of [home, article]) for (const p of h.match(/<picture class="concept">.*?<\/picture>/g)) {
    assert.equal((p.match(/<source /g) || []).length, 3); assert.match(p, /alt="[^"]{200,}"/);
    for (const [, f] of p.matchAll(/(?:srcset|src)="([^"]+)"/g)) assert.ok(fs.existsSync(path.join(DIST, f)), f);
  }
});

// Input processing (owner request, 30 Dec 2026): what is deployed told apart from what is only tested, and
// the mail driver never shown as operational. Change these only when its installation has been accepted.
test("input processing: linked, both diagrams in four variants, statuses honest, the driver not deployed", async () => {
  const { flows, VARIANTS } = await import("./architecture/flow-diagrams.mjs");
  const p = page("architecture/input-processing/index.html"), sec = page("security/index.html"), a = page("articles/why-ai-should-not-be-the-first-reader-of-your-personal-data/index.html");
  for (const d of flows) for (const [suffix, , phone] of VARIANTS) {
    const name = `${d.id}${suffix}.svg`, svg = read(path.join(DIST, "architecture/flows", name));
    assert.ok(!/<script|<style|style=|\bon\w+=|<foreignObject|href=/i.test(svg), `${name} is inert`);
    assert.match(svg, /role="img"/); assert.match(svg, /<title id="t">[^<]+<\/title>/); assert.match(svg, /<desc id="d">[^<]{200,}<\/desc>/);
    assert.match(svg, phone ? /viewBox="0 0 360 / : /viewBox="0 0 720 /);
    assert.ok(Math.min(...[...svg.matchAll(/font-size="([\d.]+)"/g)].map(m => +m[1])) >= (phone ? 13 : 14.5), `${name}: readable text`);
    assert.doesNotMatch(svg, /undefined|NaN/);
    assert.ok(p.includes(`/architecture/flows/${name}`), `${name} is on the page`);
    if (d.id === "stable-driver") assert.ok(svg.includes(">TESTED, NOT DEPLOYED<"), `${name} says its status`);
  }
  assert.equal((p.match(/<strong>Text description\.<\/strong>/g) || []).length, 2);
  assert.match(p, /External information is evidence, not authority\./); assert.match(p, /A proposal changes nothing\./);
  assert.match(p, /It is built and tested, and passed an independent review, but it isn't installed\./);
  assert.match(p, /<td>Mail driver<\/td><td>[^<]*<\/td><td>Tested, not deployed<\/td>/);
  assert.match(sec, /<strong>Tested, not deployed\.<\/strong>[^]*?none of the following is a protection/);
  for (const w of ["A privacy check before any model", "Attachments are decoded, then classified", "What can't be read is held back", "Read-only access to the source", "Protection against duplicates", "prompt injection"]) assert.ok(sec.includes(w), w);
  for (const [from, to] of [["architecture/index.html", "/architecture/input-processing/"], ["index.html", "/architecture/input-processing/"], ["articles/index.html", "/articles/why-ai-should-not-be-the-first-reader-of-your-personal-data/"], ["security/index.html", "/architecture/input-processing/"]]) assert.ok(page(from).includes(`href="${to}"`), `${from} links ${to}`);
  for (const to of ["/architecture/input-processing/", "/security/", "/architecture/evidence-firewall/", "/showcases/financial-reconciliation/"]) assert.ok(a.includes(`href="${to}"`), `the article links ${to}`);
  for (const f of ["who-reads-first", "external-to-trusted"]) assert.ok(a.includes(`${f}.phone.svg`), `the article shows ${f}`);
  const central = "It governs how external information becomes trusted personal knowledge while preserving the owner's authority";
  for (const h of [p, a, page("index.html")]) assert.ok(h.includes(central));
});

test("every link to a place within a page finds it", () => {
  for (const f of html) for (const [, to, id] of read(f).matchAll(/href="(\/[^"#]*)?#([^"]+)"/g)) {
    const target = to ? page(path.join(to, "index.html")) : read(f);
    assert.ok(target.includes(`id="${id}"`), `${path.relative(DIST, f)} -> ${to || ""}#${id}`);
  }
});
