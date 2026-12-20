// Browser acceptance tests for the OpenClaw Challenge demo (local build only).
//   PLAYWRIGHT=<path to the playwright package> node tools/competition-demo/acceptance.mjs <base-url> <screenshot-dir>
// Playwright is not a dependency of this repository; install it anywhere and point
// PLAYWRIGHT at it. Runs Chromium, WebKit (Safari's engine) and Firefox at desktop size,
// and Chromium and WebKit at 375 px. Prints one JSON result; exit 1 on any failure.
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
const require = createRequire(import.meta.url);
const { OWNER } = await import("../../app/src/demo/competition/dataset.js");
const pw = require(process.env.PLAYWRIGHT || "playwright");
const [base, shots] = process.argv.slice(2);
fs.mkdirSync(shots, { recursive: true });

const FORBIDDEN_HOST = /execute-api|amazonaws\.com|cognito|bedrock|anthropic|openai|googleapis\.com\/(?!css2)/i;
const results = [];
const rec = (engine, view, name, ok, detail) => results.push({ engine, view, name, ok: !!ok, ...(detail ? { detail } : {}) });

async function session(browser, view) {
  const ctx = await browser.newContext(view === "mobile" ? { viewport: { width: 375, height: 812 }, deviceScaleFactor: 2, isMobile: browser.browserType().name() !== "firefox", hasTouch: true } : { viewport: { width: 1280, height: 860 } });
  const page = await ctx.newPage();
  const requests = [];
  page.on("request", r => requests.push(r.url()));
  const errors = [], csp = [];
  page.on("pageerror", e => errors.push(e.message));
  // Content Security Policy refusals (when served with the deployed headers); Playwright's own
  // screenshots inject a style element, so messages while one is taken are not the page's.
  const s = { ctx, page, requests, errors, csp, shooting: false };
  page.on("console", m => { if (!s.shooting && /Content Security Policy|Refused to/i.test(m.text())) csp.push(m.text().slice(0, 160)); });
  const shot = page.screenshot.bind(page);
  page.screenshot = async o => { s.shooting = true; try { return await shot(o); } finally { await page.waitForTimeout(200); s.shooting = false; } };
  return s;
}
const ready = async page => { await page.waitForSelector("[data-competition-banner]", { timeout: 20000 }); await page.waitForTimeout(1200); };
const store = page => page.evaluate(() => JSON.parse(localStorage.getItem("lifedeck_competition_v1") || "null"));
const openFindings = async page => { await page.getByRole("button", { name: "Recorded findings" }).click(); await page.waitForSelector("[role=dialog]"); };
const clickFinding = async (page, label) => { await openFindings(page); await page.locator("[role=dialog] button", { hasText: label }).first().click(); await page.waitForTimeout(700); };
// The editor's own close button (the first "✕" on the page while it is open).
const closeEditor = async page => { await page.locator('button:text-is("✕")').first().click(); await page.waitForTimeout(300); };
const inputWith = async (page, text) => { const i = await page.$$eval("input,textarea", (els, t) => els.findIndex(e => e.value.includes(t)), text); return i < 0 ? null : page.locator("input,textarea").nth(i); };

async function run(engineName, view) {
  const browser = await pw[engineName].launch();
  const tag = `${engineName}-${view}`;
  try {
    // 1. Fresh profile: no sign-in, no redirect, banner and disclosure shown.
    let s = await session(browser, view);
    await s.page.goto(base, { waitUntil: "load" }); await ready(s.page);
    const url = s.page.url(), body = await s.page.locator("body").innerText();
    rec(engineName, view, "fresh load: no sign-in, no redirect", new URL(url).origin === new URL(base).origin && !/Protected by AWS Cognito|Forgot password/.test(body), { url });
    rec(engineName, view, "disclosure shown", /OpenClaw Challenge Demo/.test(body) && /no sign-in, backend or AI call/.test(body) && /does not run OpenClaw or OpenShell and does not enforce authorization/.test(body));
    await s.page.screenshot({ path: path.join(shots, `${tag}-1-landing.png`) });

    // 2. The banner never hides the app's navigation.
    const tabs = s.page.locator("button", { hasText: "Timeline" }).first();
    const box = await tabs.boundingBox();
    const hit = box && await s.page.evaluate(([x, y]) => { const e = document.elementFromPoint(x, y); return !!e && !e.closest("[data-competition-banner]") && e.textContent.includes("Timeline"); }, [box.x + box.width / 2, box.y + box.height / 2]);
    rec(engineName, view, "navigation visible and not covered by the banner", hit, box ? { y: Math.round(box.y) } : { tab: "not found" });
    await s.page.evaluate(() => window.scrollBy(0, 900)); await s.page.waitForTimeout(400);
    const box2 = await tabs.boundingBox();
    const hit2 = box2 && box2.y >= 0 && await s.page.evaluate(([x, y]) => { const e = document.elementFromPoint(x, y); return !!e && !e.closest("[data-competition-banner]"); }, [box2.x + box2.width / 2, box2.y + box2.height / 2]);
    rec(engineName, view, "navigation still reachable after scrolling", hit2);
    await s.page.evaluate(() => window.scrollTo(0, 0)); await s.page.waitForTimeout(300);

    // 3. Findings: recorded, not live; each link opens its record through the app.
    await openFindings(s.page);
    const dlg = await s.page.locator("[role=dialog]").innerText();
    rec(engineName, view, "findings labelled as recorded, not a live AI assessment", /not a live AI-generated assessment/.test(dlg) && /12 January 2027/.test(dlg) && /not recorded, which is not the same as not arranged/.test(dlg) && /Tree nuts/.test(dlg));
    rec(engineName, view, "the flight's meal note shown as recorded", /Meals: standard \(no special meal requested\)/.test(dlg));
    await s.page.screenshot({ path: path.join(shots, `${tag}-2-findings.png`) });
    await s.page.locator("[role=dialog] button[aria-label=Close]").click();
    await clickFinding(s.page, "Outbound flight XX 101");
    let vals = await s.page.$$eval("input,textarea", els => els.map(e => e.value).join("\n"));
    rec(engineName, view, "link opens the outbound flight (XX 101, 7 Jan, DEMO4K)", /XX 101/.test(vals) && /2027-01-07/.test(vals) && /DEMO4K/.test(vals));
    await s.page.screenshot({ path: path.join(shots, `${tag}-3-flight.png`) });
    await closeEditor(s.page);
    for (const [label, id] of [["Passport document (e_doc4)", "e_doc4"], ["Passport record (pp_alex)", "pp_alex"]]) {
      await clickFinding(s.page, label);
      vals = await s.page.$$eval("input,textarea", els => els.map(e => e.value).join("\n"));
      rec(engineName, view, `link opens ${id} (expiry 2027-01-12)`, /2027-01-12/.test(vals) && /X00000001/.test(vals));
      await closeEditor(s.page);
    }
    await clickFinding(s.page, "Allergist appointment");
    vals = await s.page.$$eval("input,textarea", els => els.map(e => e.value).join("\n"));
    rec(engineName, view, "link opens the allergist appointment", /Allergist/.test(vals));
    await closeEditor(s.page);

    // 4. Edit persists across a reload; Reset restores the recovered record; the general demo's keys are untouched.
    await s.page.evaluate(() => localStorage.setItem("lifedeck_demo_v1", "GENERAL-DEMO-SENTINEL"));
    await clickFinding(s.page, "Outbound flight XX 101");
    const notes = await inputWith(s.page, "PDX Concourse D");
    await notes.fill("PDX Concourse D EDITED-IN-TEST");
    await s.page.getByRole("button", { name: "Save", exact: true }).last().click(); await s.page.waitForTimeout(800);
    await s.page.reload(); await ready(s.page);
    let st = await store(s.page);
    rec(engineName, view, "an edit persists across a reload", st?.data?.events?.find(e => e.id === "e_fl1")?.venueName === "PDX Concourse D EDITED-IN-TEST");
    await s.page.getByRole("button", { name: "Reset demo data" }).click(); await ready(s.page);
    st = await store(s.page);
    const fl1 = st ? st.data.events.find(e => e.id === "e_fl1") : null;
    const general = await s.page.evaluate(() => localStorage.getItem("lifedeck_demo_v1"));
    rec(engineName, view, "Reset restores the recovered record (general demo key untouched)", (!st || fl1?.venueName === "PDX Concourse D") && general === "GENERAL-DEMO-SENTINEL");

    // 5. Guest perspective: the recovered guest response, read-only, illustrative label.
    await s.page.getByRole("button", { name: "Guest view" }).click(); await ready(s.page);
    const gbody = await s.page.locator("body").innerText();
    rec(engineName, view, "guest view labelled illustrative and recovered", /Guest view \(illustrative\)/.test(gbody) && /authorization was enforced by the server in the recorded environment, not here/.test(gbody) && /not an original capture/.test(gbody));
    await s.page.screenshot({ path: path.join(shots, `${tag}-4-guest.png`) });
    await openFindings(s.page);
    const gdlg = await s.page.locator("[role=dialog]").innerText();
    rec(engineName, view, "guest findings: documents and health records owner only; only the dietary line", /Passport document \(e_doc4\) \(owner only\)/.test(gdlg) && /Allergist appointment \(owner only\)/.test(gdlg) && /tree-nut allergy -- no tree nuts, including traces/.test(gdlg) && !/Severity:|Reaction:|Emergency medication:|epinephrine|hives/i.test(gdlg));
    await s.page.locator("[role=dialog] button[aria-label=Close]").click();
    // Try to change a record the guest can see; nothing may reach the stored owner data.
    const beforeGuestEdit = JSON.stringify(await store(s.page));
    await clickFinding(s.page, "Outbound flight XX 101");
    const gnotes = await inputWith(s.page, "PDX Concourse D");
    let attempted = false;
    if (gnotes) { await gnotes.fill("GUEST-EDIT").catch(() => {}); const save = s.page.getByRole("button", { name: "Save", exact: true }).last();
      if (await save.count()) { await save.click().catch(() => {}); attempted = true; } await s.page.waitForTimeout(800); }
    rec(engineName, view, "a guest edit never reaches the stored owner data", JSON.stringify(await store(s.page)) === beforeGuestEdit && !JSON.stringify(await store(s.page)).includes("GUEST-EDIT"), { attempted });
    await s.page.reload(); await ready(s.page);
    await s.page.getByRole("button", { name: "Owner view" }).click(); await ready(s.page);
    rec(engineName, view, "back to the owner view", !/Guest view \(illustrative\)/.test(await s.page.locator("body").innerText()));

    // 5b. Masking as the server did it: the two Wi-Fi passwords masked, the stored originals kept.
    await s.page.evaluate(() => window.dispatchEvent(new CustomEvent("lifedeck-demo:open", { detail: { id: "e_ht1" } }))); await s.page.waitForTimeout(700);
    const ui = await s.page.$$eval("input,textarea", els => els.map(e => e.value));
    const showBtn = s.page.getByRole("button", { name: /^Show$/ }).first();
    let revealed = null;
    if (await showBtn.count()) { await showBtn.click(); await s.page.waitForTimeout(500); revealed = await s.page.locator("body").innerText(); }
    await closeEditor(s.page);
    const st5 = await store(s.page);
    const original = OWNER.data.events.find(e => e.id === "e_ht1").wifiPassword;   // the shipped, unmasked record
    rec(engineName, view, "owner view masks protected values as the server did; stored originals unchanged",
      !original.includes("•") && (!st5 || st5.data.events.find(e => e.id === "e_ht1").wifiPassword === original) && !ui.includes(original) && (ui.includes("••••••") || /••••••/.test(await s.page.locator("body").innerText()) || revealed !== null),
      { maskedShown: ui.includes("••••••"), showButton: revealed !== null, revealWorks: revealed ? revealed.includes(original) : null });

    // 5b'. Saving a record that holds a masked value keeps the stored original (masking.restore).
    await s.page.evaluate(() => window.dispatchEvent(new CustomEvent("lifedeck-demo:open", { detail: { id: "e_ht1" } }))); await s.page.waitForTimeout(700);
    const hotelName = await inputWith(s.page, "Sample Garden Hotel Tokyo");
    if (hotelName) { await hotelName.fill("Sample Garden Hotel Tokyo (edited)"); await s.page.getByRole("button", { name: "Save", exact: true }).last().click(); await s.page.waitForTimeout(800); }
    const st6 = await store(s.page), ht1 = st6?.data.events.find(e => e.id === "e_ht1");
    rec(engineName, view, "saving over a masked value keeps the stored original", !!hotelName && ht1?.venueName === "Sample Garden Hotel Tokyo (edited)" && ht1?.wifiPassword === original,
      { saved: !!hotelName, wifiKept: ht1 ? ht1.wifiPassword === original : null });
    await s.page.getByRole("button", { name: "Reset demo data" }).click(); await ready(s.page);

    // 5c. PDF export (jsPDF) is served from this site.
    const menu = s.page.locator("button", { hasText: /^⋯$/ }).or(s.page.getByRole("button", { name: /^[A-Z]$/ })).first();
    await menu.click(); await s.page.waitForTimeout(300);
    const [dl] = await Promise.all([s.page.waitForEvent("download", { timeout: 20000 }).catch(() => null), s.page.getByText("Document Wallet PDF").first().click()]);
    rec(engineName, view, "PDF export works without a third-party request", !!dl && (await dl.suggestedFilename()).endsWith(".pdf"), { file: dl ? await dl.suggestedFilename() : null });

    // 6. Network: same-origin only; no AI, sign-in or backend host.
    const hosts = [...new Set(s.requests.map(u => { try { return new URL(u).host; } catch { return u.slice(0, 20); } }))];
    const external = hosts.filter(h => h !== new URL(base).host && !h.startsWith("data") && !h.startsWith("blob"));
    const forbidden = s.requests.filter(u => FORBIDDEN_HOST.test(u));
    rec(engineName, view, "no AI, sign-in or backend host contacted", forbidden.length === 0, { forbidden });
    rec(engineName, view, "only same-origin requests", external.length === 0, { external });
    rec(engineName, view, "no page errors", s.errors.length === 0, s.errors.length ? { errors: s.errors.slice(0, 3) } : null);
    rec(engineName, view, "no Content Security Policy violations", s.csp.length === 0, s.csp.length ? { csp: s.csp.slice(0, 3) } : null);
    await s.ctx.close();

    // 7. Returning visitor: an older stored dataset is kept, never overwritten; the general demo's key untouched.
    s = await session(browser, view);
    await s.page.goto(base); await ready(s.page);
    await s.page.evaluate(() => {
      const st = JSON.parse(localStorage.getItem("lifedeck_competition_v1") || "null") || { data: { events: [], travelers: [], currencies: [] }, pending: [], log: [], watches: [], settings: {} };
      st.datasetVersion = "openclaw-challenge-older"; st.data.events = st.data.events.filter(e => e.id !== "e_ht1");
      localStorage.setItem("lifedeck_competition_v1", JSON.stringify(st)); localStorage.setItem("lifedeck_demo_v1", "GENERAL-DEMO-SENTINEL");
    });
    await s.page.reload(); await ready(s.page);
    const rb = await s.page.locator("body").innerText();
    st = await store(s.page);
    rec(engineName, view, "returning visitor: update offered, nothing overwritten", /Dataset updated: this browser still holds your copy of openclaw-challenge-older/.test(rb)
      && st.datasetVersion === "openclaw-challenge-older" && !st.data.events.some(e => e.id === "e_ht1")
      && await s.page.evaluate(() => localStorage.getItem("lifedeck_demo_v1")) === "GENERAL-DEMO-SENTINEL");
    await s.ctx.close();
  } catch (e) {
    rec(engineName, view, "run completed", false, { error: e.message.split("\n")[0] });
  } finally { await browser.close(); }
}

const only = process.env.ENGINES ? process.env.ENGINES.split(",") : null;   // e.g. ENGINES=chromium-desktop
for (const [engine, view] of [["chromium", "desktop"], ["webkit", "desktop"], ["firefox", "desktop"], ["chromium", "mobile"], ["webkit", "mobile"]])
  if (!only || only.includes(`${engine}-${view}`)) await run(engine, view);
const failed = results.filter(r => !r.ok);
console.log(JSON.stringify({ passed: results.length - failed.length, of: results.length, failed, results }, null, 1));
process.exit(failed.length ? 1 : 0);
