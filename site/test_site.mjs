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
  assert.ok(!fs.existsSync(path.join(DIST, "architecture")), "architecture is deferred");
});

test("every internal link resolves to a built page", () => {
  for (const f of html) for (const [, href] of read(f).matchAll(/href="(\/[^"#]*)"/g)) {
    const target = href.endsWith("/") ? path.join(DIST, href, "index.html") : path.join(DIST, href);
    assert.ok(fs.existsSync(target), `${path.relative(DIST, f)} -> ${href}`);
  }
});

test("nothing runs, tracks, sets cookies or loads from another origin", () => {
  for (const f of html) {
    const s = read(f), name = path.relative(DIST, f);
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
  for (const f of html) assert.ok(!/\b(pricing|buy now|sign up now|subscribe now|free trial|plans? start|per month)\b/i.test(read(f)), path.relative(DIST, f));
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
  assert.match(s, /No cookies, no analytics, no tracking/);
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
  for (const f of files.filter(f => /\.(html|css|txt)$/.test(f)))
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
