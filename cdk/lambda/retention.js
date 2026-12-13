// Retention for routine model-shadow comparisons (LLMRUN# rows in the main
// table, written only by llm.js recordRun): 90 days from when each run was
// recorded, through the main table's TTL attribute expiresAt. Pure: the
// caller reads and writes.
//
// Nothing else in the main table carries expiresAt, and nothing else may:
// evaluation cases and datasets, rules and the journal live in the intel
// table; LLMCONFIG (model choices and their history), MODELMIGRATION and
// LLMTEST# (replay tests) are kept. A shadow run that supported a recorded
// model switch (same task and model, in the 30 days before it -- the window
// models.js evidence() reads) is kept too.
const SHADOW_RUN_DAYS = 90;
const SWITCH_WINDOW_DAYS = 30;
const DAY = 86400000;

const expiryFor = at => Math.floor((Date.parse(at) + SHADOW_RUN_DAYS * DAY) / 1000);

// Is this item a routine shadow comparison? Only the exact shape recordRun writes.
const isShadowRun = it => typeof it?.SK === "string" && it.SK.startsWith("LLMRUN#") && typeof it.task === "string"
  && Number.isFinite(Date.parse(it.at)) && it.SK.startsWith(`LLMRUN#${it.task}#${it.at}#`) && !!it.primary && !!it.shadow;

// The model switches a run could have supported (LLMCONFIG history).
const supports = (run, history) => (history || []).find(h => h.kind === "model" && h.task === run.task && h.to === run.shadow?.model
  && run.at <= h.at && Date.parse(h.at) - Date.parse(run.at) <= SWITCH_WINDOW_DAYS * DAY);

// What the backfill would do. items: main-table items read with SK, task,
// at, primary, shadow, expiresAt; history: LLMCONFIG history.
function planShadowExpiry(items, history, now = Date.now()) {
  const expire = [], keep = [], other = [];
  for (const it of items) {
    if (!String(it.SK || "").startsWith("LLMRUN#")) { other.push(it.SK); continue; }
    if (!isShadowRun(it)) { keep.push({ SK: it.SK, why: "not the shape of a shadow comparison" }); continue; }
    if (it.expiresAt != null) { keep.push({ SK: it.SK, why: "already has an expiry" }); continue; }
    const sw = supports(it, history);
    if (sw) { keep.push({ SK: it.SK, why: `supported the ${sw.task} switch to ${sw.to} on ${sw.at.slice(0, 10)}` }); continue; }
    expire.push({ SK: it.SK, task: it.task, at: it.at, expiresAt: expiryFor(it.at) });
  }
  const dates = expire.map(e => new Date(e.expiresAt * 1000).toISOString().slice(0, 10)).sort();
  const byTask = expire.reduce((m, e) => (m[e.task] = (m[e.task] || 0) + 1, m), {});
  return { expire, keep, report: { scanned: items.length, notShadowRuns: other.length, toExpire: expire.length, kept: keep.length, byTask,
    firstExpiry: dates[0] || null, lastExpiry: dates[dates.length - 1] || null,
    expiringWithin30Days: expire.filter(e => e.expiresAt * 1000 < now + 30 * DAY).length, days: SHADOW_RUN_DAYS } };
}

module.exports = { SHADOW_RUN_DAYS, expiryFor, isShadowRun, planShadowExpiry };
