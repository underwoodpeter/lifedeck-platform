// Browser acceptance tests for the website, served as it would be deployed (tools/static-serve.mjs
// with the synthesized stack's headers and request rules).
//   PLAYWRIGHT=<path to playwright> node site/acceptance.mjs <base-url> <screenshot-dir>
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT || "playwright");
const [base, shots] = process.argv.slice(2);
fs.mkdirSync(shots, { recursive: true });
const PAGES = [["/", "home"], ["/principles/", "principles"], ["/showcases/", "showcases"], ["/showcases/openclaw/", "showcase-openclaw"], ["/showcases/financial-reconciliation/", "showcase-financial-reconciliation"], ["/articles/why-accurate-personal-data-is-not-enough/", "article-accurate-data"], ["/articles/why-ai-should-not-be-the-first-reader-of-your-personal-data/", "article-first-reader"], ["/projects/", "projects"], ["/projects/lifedeck-admin/", "project-lifedeck-admin"], ["/security/", "security"], ["/articles/", "articles"], ["/faq/", "faq"], ["/resources/", "resources"],
  ["/architecture/", "architecture"], ["/architecture/instance/", "architecture-instance"], ["/architecture/input-processing/", "architecture-input-processing"], ["/architecture/data/", "architecture-data"],
  ["/architecture/intelligence/", "architecture-intelligence"], ["/architecture/delivery/", "architecture-delivery"], ["/architecture/evidence-firewall/", "architecture-evidence-firewall"], ["/architecture/data/model/", "architecture-data-model"], ["/architecture/data/storage/", "architecture-data-storage"], ["/ai-best-practices/", "ai-best-practices"], ["/ai-best-practices/human-authorization/", "ai-human-authorization"], ["/architecture/decisions/", "architecture-decisions"]];
const results = [];
const rec = (engine, view, name, ok, detail) => results.push({ engine, view, name, ok: !!ok, ...(detail ? { detail } : {}) });

async function run(engine, view) {
  const browser = await pw[engine].launch();
  const baseUA = await (async () => { const c = await browser.newContext(), pg = await c.newPage(), ua = await pg.evaluate(() => navigator.userAgent); await c.close(); return ua; })();
  try {
    for (const scheme of view === "desktop" ? ["light", "dark"] : ["light"]) {
      // Marked as verification traffic, so the site's statistics never count these runs as visits.
      const ctx = await browser.newContext({ userAgent: `${baseUA} LifeDeckVerification/1`, colorScheme: scheme, ...(view === "mobile" ? { viewport: { width: 375, height: 812 }, deviceScaleFactor: 2, isMobile: engine !== "firefox", hasTouch: true } : { viewport: { width: 1280, height: 900 } }) });
      const page = await ctx.newPage();
      const requests = [], problems = [];
      page.on("request", r => requests.push(r.url()));
      // Console errors other than the deliberate 404 below; failed responses are checked by URL.
      let shooting = false;   // Playwright's screenshots inject a style element of their own; WebKit reports it under the CSP
      page.on("console", m => { if (!shooting && (/Content Security Policy|Refused to/i.test(m.text()) || (m.type() === "error" && !/status of 404/.test(m.text())))) problems.push(m.text()); });
      page.on("response", r => { if (r.status() >= 400 && !r.url().endsWith("/no-such-page/")) problems.push(`${r.status()} ${new URL(r.url()).pathname}`); });
      page.on("pageerror", e => problems.push(e.message));
      for (const [p, name] of PAGES) {
        const url = base.replace(/\/$/, "") + p;
        const resp = await ctx.request.get(url, { headers: { "x-expect-hsts": "1" } }); const h = resp.headers();
        rec(engine, `${view}/${scheme}`, `${name}: 200 with the security headers`, resp.status() === 200 && /default-src 'none'/.test(h["content-security-policy"] || "") && h["x-frame-options"] === "DENY" && h["referrer-policy"] === "no-referrer" && /max-age=/.test(h["strict-transport-security"] || ""));
        await page.goto(url, { waitUntil: "load" }).catch(() => page.waitForLoadState("load"));
        const fits = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
        rec(engine, `${view}/${scheme}`, `${name}: no horizontal scrolling`, fits);
        const nav = await page.locator("nav a").count();
        rec(engine, `${view}/${scheme}`, `${name}: navigation present`, nav === 9);
        // Images are lazy: each is scrolled into view, then waited on until it has loaded or
        // failed (its own load/error event, at most 15 s), and must have real dimensions. No
        // timing guess: a slow network only waits longer; a broken image still fails.
        const broken = [];
        for (const img of await page.locator("img").all()) {
          await img.scrollIntoViewIfNeeded().catch(() => {});
          const ok = await img.evaluate(i => new Promise(done => {
            const settle = () => done(i.naturalWidth > 0);
            if (i.complete) return settle();
            i.addEventListener("load", settle, { once: true }); i.addEventListener("error", settle, { once: true });
            setTimeout(() => done(false), 15000);
          })).catch(() => false);
          if (!ok) broken.push(await img.getAttribute("src"));
        }
        await page.evaluate(() => window.scrollTo(0, 0));
        rec(engine, `${view}/${scheme}`, `${name}: every image loads`, broken.length === 0, broken.length ? { broken } : null);
        await page.waitForTimeout(200);                       // the page's own console output first
        shooting = true; await page.screenshot({ path: path.join(shots, `${engine}-${view}-${scheme}-${name}.png`), fullPage: scheme === "light" }); await page.waitForTimeout(200); shooting = false;
      }
      // Navigation by clicking, a bare path redirects to its directory, unknown pages are a real 404.
      await page.goto(base, { waitUntil: "load" }).catch(() => page.waitForLoadState("load"));
      await Promise.all([page.waitForURL(/\/security\/$/), page.getByRole("link", { name: "Security", exact: true }).first().click()]);
      rec(engine, `${view}/${scheme}`, "clicking Security opens /security/", new URL(page.url()).pathname === "/security/");
      // The redirect target: production's own Location header; the local server follows redirects to the
      // primary name on itself and keeps the function's real Location in X-Function-Location.
      const live = !/^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(base), target = r => live ? r.headers()["location"] : r.headers()["x-function-location"];
      const bare = await ctx.request.get(base.replace(/\/$/, "") + "/principles", { maxRedirects: 0 });
      await page.goto(base.replace(/\/$/, "") + "/principles", { waitUntil: "load" }).catch(() => page.waitForLoadState("load"));
      rec(engine, `${view}/${scheme}`, "/principles redirects to /principles/", bare.status() === 301 && target(bare) === "https://lifedeckai.org/principles/" && new URL(page.url()).pathname === "/principles/");
      // Live, the www name itself is requested; locally the server is told which name was asked for.
      const www = live ? await ctx.request.get("https://www.lifedeckai.org/security/", { maxRedirects: 0 })
        : await ctx.request.get(base.replace(/\/$/, "") + "/security/", { maxRedirects: 0, headers: { "x-test-host": "www.lifedeckai.org" } });
      const away = await ctx.request.get(base.replace(/\/$/, "") + "//evil", { maxRedirects: 0 });
      rec(engine, `${view}/${scheme}`, "www redirects to the primary name; no path redirects off-site", www.status() === 301 && target(www) === "https://lifedeckai.org/security/"
        && away.status() === 301 && target(away) === "https://lifedeckai.org//evil/");
      const missing = await ctx.request.get(base.replace(/\/$/, "") + "/no-such-page/");
      await page.goto(base.replace(/\/$/, "") + "/no-such-page/", { waitUntil: "load" }).catch(() => page.waitForLoadState("load"));
      rec(engine, `${view}/${scheme}`, "an unknown page (/no-such-page/) is a 404 page", missing.status() === 404 && /Page not found/.test(await page.locator("h1").innerText()));
      // Privacy: nothing stored, no cookies, no request to any other origin, no CSP violation.
      const stored = await page.evaluate(() => ({ local: localStorage.length, session: sessionStorage.length, cookie: document.cookie }));
      rec(engine, `${view}/${scheme}`, "no cookies and nothing stored", (await ctx.cookies()).length === 0 && stored.local === 0 && stored.session === 0 && stored.cookie === "");
      const external = [...new Set(requests.map(u => new URL(u).host))].filter(h => h !== new URL(base).host);
      rec(engine, `${view}/${scheme}`, "only same-origin requests", external.length === 0, { external });
      const kinds = [...new Set(requests.map(u => path.extname(new URL(u).pathname) || "/"))].sort();
      rec(engine, `${view}/${scheme}`, "only pages, the stylesheet, the icon and same-origin images are loaded", kinds.every(k => ["/", ".css", ".html", ".svg", ".png"].includes(k)), { kinds });
      rec(engine, `${view}/${scheme}`, "no console errors or CSP violations", problems.length === 0, problems.length ? { problems: problems.slice(0, 3) } : null);
      await ctx.close();
    }
  } catch (e) {
    rec(engine, view, "run completed", false, { error: e.message.split("\n")[0] });
  } finally { await browser.close(); }
}
for (const [engine, view] of [["chromium", "desktop"], ["webkit", "desktop"], ["firefox", "desktop"], ["chromium", "mobile"], ["webkit", "mobile"]]) await run(engine, view);
const failed = results.filter(r => !r.ok);
console.log(JSON.stringify({ passed: results.length - failed.length, of: results.length, failed, results }, null, 1));
process.exit(failed.length ? 1 : 0);
