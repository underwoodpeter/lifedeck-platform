// Builds the lifedeckai.org website into site/dist/:
//   node site/build.mjs                       (refuses if a historical record changed)
//   node site/build.mjs --lock <name>/<version>   (deliberately adds a new record to the lock)
// Pages are Markdown in site/pages/ (front matter: title, description, path); articles are
// Markdown in site/articles/ (title, date, summary, published: where it first appeared);
// showcases are site/showcases/<name>/index.md (title, description, kind, date, status,
// summary), each with frozen historical records in records/<version>.md (title,
// description, version, date, source), whose SHA-256 must match showcases/records.lock.json.
// The output is static HTML and one stylesheet: no scripts, no cookies, nothing from any
// other origin. build-info.json records the version, commit and every file's SHA-256.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execSync } from "node:child_process";
import { render } from "./md.mjs";
import { diagrams, renderSVG } from "./architecture/diagrams.mjs";
import { concepts, renderConcept, VARIANTS } from "./concepts/concepts.mjs";
import { flows, renderFlow } from "./architecture/flow-diagrams.mjs";

const HERE = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(HERE, "..");
const OUT = path.join(HERE, "dist");
const SITE = JSON.parse(fs.readFileSync(path.join(HERE, "site.json"), "utf8"));
// The interactive demo: "live" only once it is deployed and has passed live acceptance; until
// then every {{demo}}…{{coming-soon}}…{{/demo}} block shows its coming-soon text, and no page
// links to the demo.
if (!["live", "coming-soon"].includes(SITE.demo)) throw new Error('site.json: "demo" must be "live" or "coming-soon"');
const demoBlocks = md => md.replace(/\{\{demo\}\}([\s\S]*?)\{\{coming-soon\}\}([\s\S]*?)\{\{\/demo\}\}/g, (_, live, soon) => SITE.demo === "live" ? live : soon);
const esc = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function parse(file) {
  const src = fs.readFileSync(file, "utf8");
  const m = src.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!m) throw new Error(`${file}: front matter missing`);
  const meta = Object.fromEntries(m[1].split("\n").map(l => { const i = l.indexOf(":"); return [l.slice(0, i).trim(), l.slice(i + 1).trim()]; }));
  for (const k of ["title", "description"]) if (!meta[k]) throw new Error(`${file}: ${k} missing`);
  return { meta, body: m[2] };
}

const articles = fs.readdirSync(path.join(HERE, "articles")).filter(f => f.endsWith(".md") && f !== "README.md")
  .map(f => { const a = parse(path.join(HERE, "articles", f)); return { ...a, slug: f.replace(/\.md$/, ""), path: `/articles/${f.replace(/\.md$/, "")}/` }; })
  .sort((a, b) => String(b.meta.date).localeCompare(String(a.meta.date)));   // newest first

// An article's date is ISO in its front matter (it sorts) and written out on the page.
const longDate = d => { const t = new Date(`${d}T00:00:00Z`); if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || isNaN(t)) throw new Error(`article date "${d}" must be YYYY-MM-DD`);
  return t.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }); };

// Showcases: demonstrations, research projects and competition submissions built on LifeDeck.
const KINDS = ["Demonstration", "Research project", "Competition submission"];
const SHOW = path.join(HERE, "showcases"), LOCK = path.join(SHOW, "records.lock.json");
const lock = JSON.parse(fs.readFileSync(LOCK, "utf8"));
const toLock = process.argv[2] === "--lock" ? process.argv[3] : null;
const showcases = fs.readdirSync(SHOW).filter(d => fs.statSync(path.join(SHOW, d)).isDirectory()).sort().map(name => {
  const s = parse(path.join(SHOW, name, "index.md"));
  if (!KINDS.includes(s.meta.kind)) throw new Error(`showcase ${name}: kind must be one of ${KINDS.join(", ")}`);
  const dir = path.join(SHOW, name, "records");
  const records = (fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => f.endsWith(".md")).sort().reverse() : []).map(f => {
    const key = `${name}/${f.replace(/\.md$/, "")}`, file = path.join(dir, f);
    const hash = crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
    if (key === toLock && !lock[key]) lock[key] = hash;
    if (!lock[key]) throw new Error(`record ${key} is not in records.lock.json; add it deliberately with --lock ${key}`);
    if (lock[key] !== hash) throw new Error(`record ${key} has changed since it was published: historical records are never edited`);
    const r = parse(file);
    for (const k of ["version", "date", "source"]) if (!r.meta[k]) throw new Error(`record ${key}: ${k} missing`);
    return { ...r, key, hash, path: `/showcases/${name}/records/${f.replace(/\.md$/, "")}/` };
  });
  return { ...s, name, path: `/showcases/${name}/`, records };
});
if (toLock) fs.writeFileSync(LOCK, JSON.stringify(lock, null, 1) + "\n");

// Projects: open-source companion applications to LifeDeck, each in its own repository:
// site/projects/<name>/index.md (title, description, version, status, repository, license, summary),
// with its own files (images, downloads) in site/projects/<name>/files/, published beside the page.
const PROJ = path.join(HERE, "projects");
const projects = (fs.existsSync(PROJ) ? fs.readdirSync(PROJ).filter(d => fs.statSync(path.join(PROJ, d)).isDirectory()).sort() : []).map(name => {
  const p = parse(path.join(PROJ, name, "index.md"));
  for (const k of ["version", "status", "repository", "license", "summary"]) if (!p.meta[k]) throw new Error(`project ${name}: ${k} missing`);
  if (!/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/.test(p.meta.repository)) throw new Error(`project ${name}: repository must be a GitHub repository URL`);
  return { ...p, name, path: `/projects/${name}/` };
});

// Resources (resources.json): every approved public URL, in one place. /resources/ is generated
// from it ({{resources}}), pages link through it ({{link:<id>}} or {{link:<id>|text}}), and
// test_site.mjs refuses a built page linking to an external URL it doesn't list. Only public,
// unauthenticated URLs: first-party hosts and the listed public repositories, over HTTPS.
const RES = JSON.parse(fs.readFileSync(path.join(HERE, "resources.json"), "utf8"));
const PRIVATE_URL = /amazonaws\.com|cloudfront\.net|execute-api|console\.aws|awsapps\.com|localhost|\b\d{1,3}(\.\d{1,3}){3}\b|[?&#](token|key|code|sig|signature|secret|pair)\w*=/i;
function approvedUrl(u, where) {
  if (u.startsWith("/")) { if (u.startsWith("//") || u.includes("..")) throw new Error(`${where}: ${u} is not a site path`); return; }
  const x = new URL(u);
  if (x.protocol !== "https:" || x.username || x.password || x.port) throw new Error(`${where}: ${u} must be plain HTTPS`);
  if (PRIVATE_URL.test(u)) throw new Error(`${where}: ${u} looks like a private endpoint or carries a secret`);
  if (["lifedeckai.org", "demo.lifedeckai.org"].includes(x.host)) return;
  const [owner, repo] = x.pathname.split("/").filter(Boolean);
  if (x.host === "github.com" && owner === RES.githubOwner && RES.publicRepositories.includes(repo)) return;
  throw new Error(`${where}: ${u} is not an approved public host or repository`);
}
{
  const cats = new Set(), ids = new Set();
  for (const c of RES.categories) { if (cats.has(c.id) || !c.title) throw new Error(`resources.json: category ${c.id} duplicated or untitled`); cats.add(c.id); }
  for (const r of RES.resources) {
    const where = `resources.json ${r.id}`;
    if (!r.id || ids.has(r.id)) throw new Error(`${where}: id missing or duplicated`); ids.add(r.id);
    if (!cats.has(r.category)) throw new Error(`${where}: unknown category ${r.category}`);
    if (!RES.statuses[r.status]) throw new Error(`${where}: unknown status ${r.status}`);
    for (const k of ["title", "url", "description"]) if (!r[k]) throw new Error(`${where}: ${k} missing`);
    if (r.sha256 && !/^[0-9a-f]{64}$/.test(r.sha256)) throw new Error(`${where}: sha256 is not a SHA-256`);
    approvedUrl(r.url, where);
  }
}
const resource = id => { const r = RES.resources.find(x => x.id === id); if (!r) throw new Error(`{{link:${id}}}: no such resource in resources.json`); return r; };
const STATUS_LABEL = { preview: "Preview", frozen: "Frozen", planning: "Planning" };
const resourceItem = r => `- **[${r.title}](${r.url})**${STATUS_LABEL[r.status] ? ` *(${STATUS_LABEL[r.status]})*` : ""}. ${r.description}${r.sha256 ? ` SHA-256 \`${r.sha256}\`.` : ""}`;
function resourcesDirectory() {
  const legend = Object.entries(RES.statuses).map(([, t]) => `- ${t}`).join("\n");
  return `Statuses:\n\n${legend}\n\n` + RES.categories.map(c => {
    const items = c.source === "articles"
      ? articles.map(a => `- **[${a.meta.title}](${a.path})** (${longDate(a.meta.date)}). ${a.meta.summary || ""}`)
      : RES.resources.filter(r => r.category === c.id).map(resourceItem);
    return `## ${c.title}\n\n${items.length ? items.join("\n") : c.empty || "None yet."}`;
  }).join("\n\n");
}

const NAV = [["/", "Home"], ["/principles/", "Principles"], ["/architecture/", "Architecture"], ["/ai-best-practices/", "AI Best Practices"], ["/showcases/", "Showcases"], ["/projects/", "Projects"], ["/security/", "Security"], ["/articles/", "Articles"], ["/faq/", "FAQ"]];
// Authorship: every page names its author (an article's own "author", otherwise the site's) and
// carries the site's copyright. Names only: no contact details are ever published.
if (!SITE.author?.name || !SITE.copyright?.year || !SITE.copyright?.holder) throw new Error('site.json: "author" and "copyright" are required');
const COPYRIGHT = `© ${SITE.copyright.year} ${SITE.copyright.holder}`;
// The public address. Canonical links, the sitemap and llms.txt are built from it and from the pages
// actually written below (PUBLISHED), so a new page is listed the moment it is built: no list to maintain.
if (!/^https:\/\/[a-z0-9.-]+$/.test(SITE.url || "")) throw new Error('site.json: "url" must be the https origin, e.g. "https://lifedeckai.org"');
const PUBLISHED = new Map();          // path -> { title, description }: every public page, for the sitemap and llms.txt
function page({ title, htmlTitle, description, path: p, author }, html) {
  const listed = p.endsWith("/");     // pages live at directory paths; /404.html is not a page to index
  if (listed) PUBLISHED.set(p, { title, description });
  const fullTitle = htmlTitle || (p === "/" ? `${SITE.name}: ${SITE.tagline}` : `${title} · ${SITE.name}`);
  const nav = NAV.map(([href, label]) => `<a href="${href}"${href === p || (href !== "/" && p.startsWith(href)) ? ' aria-current="page"' : ""}>${label}</a>`).join("");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(fullTitle)}</title>
<meta name="description" content="${esc(description)}">
${listed ? `<link rel="canonical" href="${esc(SITE.url + p)}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="${esc(SITE.name)}">
<meta property="og:title" content="${esc(fullTitle)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${esc(SITE.url + p)}">
<meta name="twitter:card" content="summary">` : `<meta name="robots" content="noindex">`}
<meta name="referrer" content="no-referrer">
<meta name="author" content="${esc(author || SITE.author.name)}">
<meta name="copyright" content="${esc(COPYRIGHT)}">
<link rel="stylesheet" href="/style.css">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
</head>
<body>
<header><div class="wrap"><a class="brand" href="/">${esc(SITE.name)}</a><nav aria-label="Site">${nav}</nav></div></header>
<main class="wrap">
${html}
</main>
<footer><div class="wrap"><p>${esc(COPYRIGHT)}. LifeDeck is open-source software (MIT), self-hosted by its owner. It is not a commercial product, subscription service or hosted service.</p>
<p><a href="https://github.com/underwoodpeter/lifedeck-platform" rel="noopener noreferrer">Source code</a> · <a href="/security/">Security and privacy</a> · <a href="/resources/">Resources</a> · This site sets no cookies and runs no scripts. · website v${esc(SITE.version)}</p></div></footer>
</body>
</html>
`;
}

function body(md) {
  return demoBlocks(md).replace(/\{\{include ([\w./-]+)\}\}/g, (_, f) => {
    const src = fs.readFileSync(path.join(ROOT, f), "utf8");
    return src.replace(/^# .*\n+/, "");                    // the page has its own title
  }).replace(/\{\{link:([\w-]+)(?:\|([^}]+))?\}\}/g, (_, id, text) => { const r = resource(id); return `[${text || r.title}](${r.url})`; })
  .replace(/\{\{resources\}\}/g, () => resourcesDirectory())
  .replace(/\{\{byline\}\}/g, () => `*${SITE.author.name} — ${SITE.author.role}*`)
  .replace(/\{\{articles\}\}/g, () => articles.length
    ? articles.map(a => `- **[${a.meta.title}](${a.path})** (${longDate(a.meta.date)}). ${a.meta.summary || ""}`).join("\n")
    : "No articles have been published here yet.")
  .replace(/\{\{projects\}\}/g, () => projects.length
    ? projects.map(p => `- **[${p.meta.title}](${p.path})**, version ${p.meta.version} (${p.meta.status}). ${p.meta.summary}`).join("\n")
    : "No projects yet.")
  .replace(/\{\{showcases\}\}/g, () => KINDS.map(k => {
    const list = showcases.filter(s => s.meta.kind === k);
    return `## ${k}s\n\n` + (list.length ? list.map(s => `- **[${s.meta.title}](${s.path})** (${s.meta.date}). ${s.meta.summary}`).join("\n") : "None yet.");
  }).join("\n\n"));
}

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
const write = (p, html) => { const f = p.endsWith(".html") ? path.join(OUT, p) : path.join(OUT, p, "index.html"); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, html); };
// Architecture diagrams (site/architecture/diagrams.mjs): a light and a dark SVG each. A page shows
// one as ![alt](/architecture/diagrams/<id>.svg); it becomes a <picture> that follows the reader's
// colour scheme, linked to the full-size image.
const DIAGRAM_IDS = new Set(diagrams.map(d => d.id));
fs.mkdirSync(path.join(OUT, "architecture/diagrams"), { recursive: true });
for (const d of diagrams) {
  fs.writeFileSync(path.join(OUT, "architecture/diagrams", `${d.id}.svg`), renderSVG(d, "light"));
  fs.writeFileSync(path.join(OUT, "architecture/diagrams", `${d.id}.dark.svg`), renderSVG(d, "dark"));
}
const pictures = html => html.replace(/<img src="\/architecture\/diagrams\/([a-z-]+)\.svg" alt="([^"]*)" loading="lazy">/g, (m, id, alt) => {
  if (!DIAGRAM_IDS.has(id)) throw new Error(`no architecture diagram "${id}"`);
  const src = `/architecture/diagrams/${id}.svg`;
  return `<a class="diagram" href="${src}"><picture><source media="(prefers-color-scheme: dark)" srcset="/architecture/diagrams/${id}.dark.svg"><img src="${src}" alt="${alt}" loading="lazy"></picture></a>`;
});
// Conceptual illustrations (site/concepts/concepts.mjs): wide and phone layouts, light and dark. A page
// or article shows one as ![title](/concepts/<id>.svg); its alt text is the illustration's description.
// The input-processing diagrams (site/architecture/flow-diagrams.mjs) work the same way, at
// /architecture/flows/<id>.svg.
const ILLUSTRATIONS = new Map();
for (const [dir, list, draw] of [["concepts", concepts, renderConcept], ["architecture/flows", flows, renderFlow]]) {
  fs.mkdirSync(path.join(OUT, dir), { recursive: true });
  for (const d of list) ILLUSTRATIONS.set(`/${dir}/${d.id}`, { d, size: Object.fromEntries(VARIANTS.map(([suffix, theme, phone]) => {
    const { svg, width, height } = draw(d, theme, phone);
    fs.writeFileSync(path.join(OUT, dir, `${d.id}${suffix}.svg`), svg);
    return [suffix, `width="${width}" height="${height}"`];
  })) });
}
const illustrations = html => html.replace(/<img src="(\/(?:concepts|architecture\/flows)\/[a-z-]+)\.svg" alt="[^"]*" loading="lazy">/g, (m, id) => {
  const c = ILLUSTRATIONS.get(id); if (!c) throw new Error(`no illustration "${id}"`);
  const source = (media, suffix) => `<source media="${media}" srcset="${id}${suffix}.svg" ${c.size[suffix]}>`;
  return `<picture class="concept">${source("(max-width: 640px) and (prefers-color-scheme: dark)", ".phone.dark")}${source("(max-width: 640px)", ".phone")}${source("(prefers-color-scheme: dark)", ".dark")}<img src="${id}.svg" ${c.size[""]} alt="${esc(`${c.d.title}${c.d.title.endsWith(".") ? "" : "."} ${c.d.desc}`)}"></picture>`;
});
for (const f of fs.readdirSync(path.join(HERE, "pages")).filter(f => f.endsWith(".md"))) {
  const { meta, body: md } = parse(path.join(HERE, "pages", f));
  if (!meta.path) throw new Error(`${f}: path missing`);
  write(meta.path, page(meta, illustrations(pictures(render(body(md))))));
}
for (const s of showcases) {
  const records = s.records.length
    ? s.records.map(r => `- **[${r.meta.title}](${r.path})**, version ${r.meta.version} (${r.meta.date}). Source: ${r.meta.source}.`).join("\n")
    : "No historical record has been preserved here yet.";
  const head = `<p class="meta">${esc(s.meta.kind)} · ${esc(s.meta.date)} · ${esc(s.meta.status || "")}</p>`;
  write(s.path, page({ ...s.meta, path: s.path }, pictures(render(body(s.body).replace(/\{\{records\}\}/g, records))).replace(/(<h1>.*?<\/h1>)/, `$1\n${head}`)));
  for (const r of s.records) {
    const note = `<p class="record">Historical record, preserved as it was on ${esc(r.meta.date)} (version ${esc(r.meta.version)}). It is never edited; later changes appear on <a href="${s.path}">the showcase page</a>. SHA-256 of the record: <code>${r.hash}</code></p>`;
    write(r.path, page({ ...r.meta, path: r.path }, render(r.body).replace(/(<h1>.*?<\/h1>)/, `$1\n${note}`)));
  }
}
for (const p of projects) {
  const head = `<p class="meta">Companion project · version ${esc(p.meta.version)} · ${esc(p.meta.status)} · ${esc(p.meta.license)} · <a href="${esc(p.meta.repository)}" rel="noopener noreferrer">source</a></p>`;
  write(p.path, page({ ...p.meta, path: p.path }, render(body(p.body)).replace(/(<h1>.*?<\/h1>)/, `$1\n${head}`)));
  const files = path.join(PROJ, p.name, "files");
  if (fs.existsSync(files)) fs.cpSync(files, path.join(OUT, "projects", p.name), { recursive: true, filter: f => !path.basename(f).startsWith(".") });
}
for (const a of articles) {
  const by = `${esc(a.meta.author || SITE.author.name)} · `;
  const where = a.meta.published ? `<p class="meta">${by}${esc(longDate(a.meta.date))} · First published at <a href="${esc(a.meta.published)}" rel="noopener noreferrer">${esc(new URL(a.meta.published).host)}</a></p>` : `<p class="meta">${by}${esc(longDate(a.meta.date))}</p>`;
  write(a.path, page({ ...a.meta, path: a.path }, illustrations(render(a.body)).replace(/(<h1>.*?<\/h1>)/, `$1\n${where}`)));
}
for (const f of ["style.css", "favicon.svg"]) fs.copyFileSync(path.join(HERE, "assets", f), path.join(OUT, f));
// Crawlers: everything is allowed (unchanged), with the sitemap's address.
fs.writeFileSync(path.join(OUT, "robots.txt"), `User-agent: *\nAllow: /\n\nSitemap: ${SITE.url}/sitemap.xml\n`);
// sitemap.xml: every page built above, at its canonical address (the trailing-slash form the site
// redirects to). No dates: a lastmod that isn't accurate is worse than none.
const xml = t => String(t).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const listed = [...PUBLISHED.keys()].sort((a, b) => (a === "/" ? -1 : b === "/" ? 1 : a.localeCompare(b)));
fs.writeFileSync(path.join(OUT, "sitemap.xml"), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
  listed.map(p => `<url><loc>${xml(SITE.url + p)}</loc></url>`).join("\n") + "\n</urlset>\n");
// llms.txt (supplementary; the llmstxt.org proposal, not a standard): the same pages, titled and described, in
// Markdown, so a tool reading the site gets its structure in one request. Built from the same list as the sitemap.
const sections = [["Overview", p => !/^\/(architecture|ai-best-practices|showcases|projects|articles)\//.test(p)],
  ["Architecture", p => p.startsWith("/architecture/")], ["AI Best Practices", p => p.startsWith("/ai-best-practices/")],
  ["Projects and showcases", p => p.startsWith("/projects/") || p.startsWith("/showcases/")], ["Articles", p => p.startsWith("/articles/")]];
fs.writeFileSync(path.join(OUT, "llms.txt"), `# ${SITE.name}\n\n> ${PUBLISHED.get("/").description}\n\n` +
  `Open-source software (MIT), self-hosted by its owner; not a commercial product or service. Source: https://github.com/underwoodpeter/lifedeck-platform\n\n` +
  sections.map(([name, test]) => { const ps = listed.filter(test); return ps.length ? `## ${name}\n\n` + ps.map(p => `- [${PUBLISHED.get(p).title}](${SITE.url + p}): ${PUBLISHED.get(p).description}`).join("\n") + "\n" : ""; }).filter(Boolean).join("\n"));

const files = []; (function walk(d) { for (const f of fs.readdirSync(d).sort()) { const p = path.join(d, f);
  if (fs.statSync(p).isDirectory()) walk(p); else files.push([path.relative(OUT, p), crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex")]); } })(OUT);
let commit = "unknown"; try { commit = execSync("git rev-parse HEAD", { cwd: ROOT, encoding: "utf8" }).trim() + (execSync("git status --porcelain", { cwd: ROOT, encoding: "utf8" }).trim() ? "-dirty" : ""); } catch { /* not a checkout */ }
fs.writeFileSync(path.join(OUT, "build-info.json"), JSON.stringify({ site: SITE.name, version: SITE.version, commit, files: Object.fromEntries(files) }, null, 1) + "\n");
console.log(`${files.length} files -> site/dist (v${SITE.version}, ${commit.slice(0, 12)})`);
