// api.js — all network calls for Tripdeck
import { getIdToken, currentSub } from "./auth";
import { splitDuplicates, joinDuplicates } from "./lib/duplicates";
import { keepConflict, clearConflicts } from "./lib/conflicts";
import { recordSync, isStale } from "./lib/sync";

const API_URL   = import.meta.env.VITE_API_URL?.replace(/\/$/, "");
const CACHE_KEY = "tripdeck_data_v2";

// ── Core fetch ────────────────────────────────────────────────────────────────
async function apiFetch(path, method = "GET", body = null) {
  const token = await getIdToken();
  const res = await fetch(`${API_URL}${path}`, {
    method,
    headers: {
      "Content-Type":  "application/json",
      "Authorization": `Bearer ${token}`,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const err = await res.text().catch(() => res.statusText);
    let code = null;
    try { code = JSON.parse(err).code || null; } catch { /* not JSON */ }
    throw Object.assign(new Error(`API ${res.status}: ${err}`), { status: res.status, code });
  }
  return res.json();
}

// The house's live readings (Home tab, Home strip): each good answer is kept
// on the phone, and when the network can't be reached (offline, or the
// offline session has no token) the last one comes back instead, marked
// offlineAt (ms) so the page can say how old it is. A server error still
// throws -- that's not "offline".
const LIVE_KEY = "tripdeck_live_";
async function liveGet(path) {
  try {
    const r = await apiFetch(path, "GET");
    try { localStorage.setItem(LIVE_KEY + path.split("?")[0], JSON.stringify({ at: Date.now(), r })); } catch { /* full or private */ }
    return r;
  } catch (e) {
    if (/^API \d/.test(e.message || "")) throw e;
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(LIVE_KEY + path.split("?")[0]) || "null"); } catch { /* none */ }
    if (!saved?.r) throw e;
    return { ...saved.r, offlineAt: saved.at };
  }
}

// ── Data CRUD ─────────────────────────────────────────────────────────────────
// Records are saved one at a time, each from the version it was read at
// (lib/sync.js, FUTURE_ARCHITECTURE §18.20); a save refused as out of date
// is kept on this device (lib/conflicts.js), never queued to try again.
export { isStale };
const records = recordSync({ storage: localStorage, request: apiFetch,
  onRefused: ({ kind, id, code, payload, op }) => keepConflict({ sub: currentSub(), kind, recordId: id, code, payload, op }) });
// Confirmed duplicates are kept in the record but never counted (lib/duplicates.js).
export const loadData = async () => { const d = records.take(await apiFetch("/data")); return d?.events ? { ...d, events: d.events.map(splitDuplicates) } : d; };
export const patchEvent   = (id, e)  => records.save("event", "/events", id, joinDuplicates(e));
export const patchTraveler= (id, t)  => records.save("traveler", "/travelers", id, t);
export const patchVisa    = (id, v)  => records.save("visa", "/visas", id, v);
export const patchCurrency= (id, c)  => records.save("currency", "/currencies", id, c);
export const deleteEvent    = (id)   => records.remove("event", "/events", id);
export const deleteTraveler = (id)   => records.remove("traveler", "/travelers", id);
export const deleteVisa     = (id)   => records.remove("visa", "/visas", id);
export const deleteCurrency = (id)   => records.remove("currency", "/currencies", id);
// Your restore of a backup file: records ({ kind: "EVENT"|"TRAVELER", data }),
// one journaled decision on the server; deleted records come back, ones
// already there are kept, erased ones never do.
export const restoreRecords = (list) => apiFetch("/pending/records/restore", "POST", { confirm: true, records: list });

// ── Image upload → S3 ────────────────────────────────────────────────────────
// Returns { s3Key, downloadUrl } after upload completes
export async function uploadImage(itemId, field, file) {
  // 1. Get a presigned upload URL from our Lambda
  const { uploadUrl, downloadUrl, s3Key } = await apiFetch("/images/upload-url", "POST", {
    itemId,
    field,
    contentType: file.type || "image/jpeg",
  });

  // 2. PUT directly to S3 — bypasses our Lambda entirely
  const uploadRes = await fetch(uploadUrl, {
    method:  "PUT",
    headers: { "Content-Type": file.type || "image/jpeg" },
    body:    file,
  });
  if (!uploadRes.ok) throw new Error(`S3 upload failed: ${uploadRes.status}`);

  return { s3Key, downloadUrl };
}

// Refresh a download URL that has expired (URLs last 60 min)
export async function refreshImageUrl(s3Key) {
  const { downloadUrl } = await apiFetch("/images/refresh-url", "POST", { s3Key });
  return downloadUrl;
}

// Refresh all image URLs in a full data object — always called after loading from API.
// Presigned URLs expire after 60 min so we always get fresh ones on load.
export async function hydrateImageUrls(rawData) {
  // Deep clone so we don't mutate the original
  const data = JSON.parse(JSON.stringify(rawData));

  const refresh = async (obj, keyField, urlField) => {
    if (!obj[keyField]) return;  // no key = no image
    try {
      obj[urlField] = await refreshImageUrl(obj[keyField]);
    } catch(e) {
      console.warn(`Failed to refresh URL for key ${obj[keyField]}:`, e);
      // Leave existing URL in place — may still work if not fully expired
    }
  };

  // Run all refreshes in parallel for speed
  const tasks = [];

  for (const t of (data.travelers || [])) {
    tasks.push(refresh(t, "photoKey", "photoUrl"));
    for (const pp of (t.passports || [])) {
      tasks.push(refresh(pp, "imageKey", "imageUrl"));
    }
  }
  for (const e of (data.events || [])) {
    // New images array
    for (const img of (e.images || [])) {
      tasks.push(refresh(img, "s3Key", "downloadUrl"));
    }
    // Legacy single image fields (backwards compat)
    tasks.push(refresh(e, "ticketImageKey",        "ticketImageUrl"));
    tasks.push(refresh(e, "confirmationImageKey",   "confirmationImageUrl"));
    // Utility bill source images — same 60-min presigned URL, never
    // refreshed before, so "view bill" broke on anything older than an hour.
    for (const bill of (e.billHistory || [])) {
      tasks.push(refresh(bill, "sourceImageKey", "sourceImageUrl"));
    }
  }

  await Promise.allSettled(tasks);
  return data;
}

export async function refreshSingleUrl(s3Key) {
  if(!s3Key) return null;
  try {
    const { downloadUrl } = await apiFetch("/images/refresh-url", "POST", { s3Key });
    return downloadUrl;
  } catch { return null; }
}


// Notes paste import: text -> proposed notes (nothing saved server-side).
export async function importNotes(text, context) {
  return apiFetch("/ai/notes-import", "POST", { text, ...context });
}

// Images and PDFs can't be masked yet (FUTURE_ARCHITECTURE §18.19): the
// server answers 428 with a one-time consent for these exact attachments;
// only your yes sends them, once. Asked each time; never remembered.
async function withAttachmentConsent(path, body) {
  try { return await apiFetch(path, "POST", body); }
  catch (e) {
    if (!/^API 428/.test(e.message)) throw e;
    let msg = "These attachments would go to the AI model unredacted (they aren't masked).", consentId = null;
    try { const j = JSON.parse(e.message.replace(/^API 428:\s*/, "")); msg = j.error || msg; consentId = j.consentId || null; } catch { /* keep the default */ }
    if (!consentId) throw e;
    if (!window.confirm(`${msg}\n\nThey may show serial numbers, account details or other private information. Send them unredacted?`)) throw new Error("Not sent: you chose not to send the attachments unredacted.");
    return apiFetch(path, "POST", { ...body, attachmentConsent: consentId });
  }
}

// Attachments go by S3 key; the server reads them from the bucket itself.
export async function fillFromImages(eventType, imageKeys, extra={}) {
  return withAttachmentConsent("/ai/fill-from-images", { eventType, imageKeys, ...extra });
}

// Web-searches for a cruise's day-by-day itinerary by ship name + sail dates —
// manual fallback for when there's no itinerary image to scan.
export async function findItinerary(params) {
  return apiFetch("/ai/find-itinerary", "POST", params);
}

export async function aiReview() {
  return apiFetch("/ai/review", "POST");
}

export async function notifySignup(email) {
  try { await apiFetch("/notify/signup", "POST", { email }); } catch(_) {}
}

export async function getShares() {
  return apiFetch("/shares");
}

export async function getPending() {
  return apiFetch("/pending");
}

export async function addShare(email, name) {
  return apiFetch("/shares", "POST", { email, name });
}

export async function removeShare(guestId) {
  return apiFetch(`/shares/${guestId}`, "DELETE");
}

export async function getWatches() {
  return apiFetch("/watches");
}
export async function createWatch(watch) {
  return apiFetch("/watches", "POST", watch);
}
export async function updateWatch(id, watch) {
  return apiFetch(`/watches/${id}`, "PATCH", watch);
}
export async function deleteWatch(id) {
  return apiFetch(`/watches/${id}`, "DELETE");
}
export async function runWatch(id) {
  return apiFetch(`/watches/${id}/run`, "POST");
}

export async function getSettings() {
  return apiFetch("/settings");
}
export async function updateSettings(settings) {
  return apiFetch("/settings", "PUT", settings);
}
export async function regenerateIcalToken() {
  return apiFetch("/settings/ical-token/regenerate", "POST");
}

// Single source of truth for the ETIAS/UK-ETA auto-reminder facts -- same
// record the server reads at approval time (see pending.js). getTravelRules
// is also what lets a rule CHANGE retroactively patch trips already booked,
// via reevaluateTravelRules below.
export async function getTravelRules() {
  return apiFetch("/settings/travel-rules");
}
export async function updateTravelRules(rules) {
  return apiFetch("/settings/travel-rules", "PUT", rules);
}
export async function reevaluateTravelRules() {
  return apiFetch("/settings/reevaluate-travel-rules", "POST");
}

// Staged, reviewable Bedrock model-migration suggestion (see index.js's
// checkBedrockModelLifecycle) -- approve/dismiss only record the decision,
// they don't themselves switch the model or deploy anything.
export async function getModelMigration() {
  return apiFetch("/settings/model-migration");
}
export async function approveModelMigration() {
  return apiFetch("/settings/model-migration/approve", "POST");
}
export async function dismissModelMigration() {
  return apiFetch("/settings/model-migration/dismiss", "POST");
}

// Settings > AWS tab — standing Start/Stop control for the EC2 backup-workstation
// failover instance (as opposed to the offline-alert email's short-lived signed link).
export async function getBackupInstanceStatus() {
  return apiFetch("/settings/aws/backup-instance-status");
}
export async function startBackupInstance() {
  return apiFetch("/settings/aws/start-backup-instance", "POST");
}
export async function stopBackupInstance() {
  return apiFetch("/settings/aws/stop-backup-instance", "POST");
}
export async function muteHeartbeatAlerts(body) {
  return apiFetch("/settings/aws/mute-heartbeat-alerts", "POST", body);
}
export async function unmuteHeartbeatAlerts() {
  return apiFetch("/settings/aws/unmute-heartbeat-alerts", "POST");
}
export async function getResourceDashboard() {
  return apiFetch("/settings/aws/resource-dashboard");
}

export async function getWanderbooksStats(days=30) {
  return apiFetch(`/settings/aws/wanderbooks-stats?days=${days}`);
}

// Bedrock spend, month to date (refreshed Sundays).
export async function getBedrockUsage() {
  return apiFetch("/settings/aws/bedrock-usage");
}

// Settings > AI models (cdk/lambda/models.js): each task's model and shadow,
// replay tests. A switch without evidence answers 409 -- that comes back as
// { needsConfirm, reason } so the app can ask, then resend with confirm.
export async function getLlmModels() {
  return apiFetch("/settings/llm");
}
export async function saveLlmTask(body) {
  try { return await apiFetch("/settings/llm", "PUT", body); }
  catch (e) {
    const m = /^API 409: (.*)$/s.exec(e.message || "");
    if (m) { try { return JSON.parse(m[1]); } catch { /* not ours */ } }
    throw e;
  }
}
export async function getLlmRuns(task) {
  return apiFetch(`/settings/llm/runs?task=${encodeURIComponent(task)}`);
}
export async function startLlmTest(body) {
  return apiFetch("/settings/llm/test", "POST", body);
}
export async function getLlmTest(id) {
  return apiFetch(`/settings/llm/test/${id}`);
}
// Evaluation (cdk/lambda/evalset.js, in the pending Lambda): frozen datasets
// of ground-truth, historical and synthetic cases, field-by-field validation
// of approved Inbox items, and model runs scored against them.
export async function getEval() {
  return apiFetch("/pending/eval");
}
export async function getEvalCandidates() {
  return apiFetch("/pending/eval/candidates");
}
export async function getEvalCases(cls) {
  return apiFetch(`/pending/eval/cases${cls ? `?class=${encodeURIComponent(cls)}` : ""}`);
}
export async function validateEvalCase(body) {
  return apiFetch("/pending/eval/cases", "POST", body);
}
export async function eraseEvalCase(caseId) {
  return apiFetch(`/pending/eval/cases/${encodeURIComponent(caseId)}/erase`, "POST", {});
}
export async function addHistoricalCases(n) {
  return apiFetch("/pending/eval/historical", "POST", { n });
}
export async function publishEvalDataset(datasetId, note) {
  return apiFetch("/pending/eval/publish", "POST", { datasetId, note });
}
export async function startEvalRun(body) {
  return apiFetch("/pending/eval/runs", "POST", body);
}
export async function getEvalRun(runId) {
  return apiFetch(`/pending/eval/runs/${encodeURIComponent(runId)}`);
}
export async function compareEvalRuns(a, b) {
  return apiFetch(`/pending/eval/compare?a=${encodeURIComponent(a)}&b=${encodeURIComponent(b)}`);
}
// Rules and suggestions (cdk/lambda/rulestore.js, in the pending Lambda):
// versioned rules, the miner's candidates and the one-time re-authorization
// review. Every change is your journaled decision; nothing here runs by itself.
export async function getRules() {
  return apiFetch("/pending/rules");
}
export async function getRule(ruleId, asOf = {}) {
  const q = new URLSearchParams(Object.entries(asOf).filter(([, v]) => v)).toString();
  return apiFetch(`/pending/rules/${encodeURIComponent(ruleId)}${q ? `?${q}` : ""}`);
}
export async function changeRule(ruleId, change, body) {
  return apiFetch(`/pending/rules/${encodeURIComponent(ruleId)}/${change}`, "POST", body);
}
// The consolidated review (Release C.1): one card per proposed rule.
export async function getRuleFamilies() {
  return apiFetch("/pending/rules/families");
}
export async function previewRuleFamilies() {
  return apiFetch("/pending/rules/families/preview");
}
export async function authorRuleFamily(id, body) {
  return apiFetch(`/pending/rules/families/${encodeURIComponent(id)}`, "POST", body);
}
export async function mineRules() {
  return apiFetch("/pending/rules/mine", "POST", {});
}
// The Bedrock button: text as-is to the "Bedrock prompt" task's model.
export async function sendLlmPrompt(text) {
  return apiFetch("/settings/llm/prompt", "POST", { text });
}

// The daily backup check: tables' newest verified exports, the mail-agent archive, problems.
export async function getBackupStatus() {
  return apiFetch("/settings/aws/backups");
}

// The identity review and import (Phase 3 Stage 3.1, graphimport.js).
// Personal Items (Stage 3.3): the read-only plan from Inventory, your
// review of its groups and the criticality you set. Nothing is imported.
// Your reveal of one protected value (masked in every ordinary response):
// owner only, journaled without the value, never cached.
export async function revealProtected(eventId, path) {
  return apiFetch("/pending/graph/reveal", "POST", { eventId, path });
}
export async function getItems() {
  return apiFetch("/pending/graph/items/plan");
}
export async function reviewItemGroup(group, action, hash, note) {
  return apiFetch(`/pending/graph/items/review/${group}`, "POST", { action, hash, note });
}
// Your answer to one open question of the Personal Items plan (answered, with
// what you decided; later; or open again). Journaled; nothing is imported.
export async function answerItemQuestion(id, status, note) {
  return apiFetch(`/pending/graph/items/question/${id}`, "POST", { status, note });
}
// Your connections between Personal Items (network and power): { add: [{ type:
// network|power|poe, via, from, to }], remove: [linkId] }. One journaled decision.
export async function changeItemLinks(body) {
  return apiFetch("/pending/graph/items/links", "POST", body);
}
export async function setItemCriticality(key, level, note) {
  return apiFetch("/pending/graph/items/criticality", "POST", { key, level, note });
}
export async function getIdentityReview() {
  return apiFetch("/pending/graph/review");
}
export async function reviewIdentityGroup(group, action, hash, note) {
  return apiFetch(`/pending/graph/review/${encodeURIComponent(group)}`, "POST", { action, hash, note });
}
export async function openRecoveryGate(offlineCopies, verified, note) {
  return apiFetch("/pending/graph/gate", "POST", { offlineCopies, verified, note });
}
// Withdraw a gate decision recorded in error (it stays in the journal).
export async function withdrawRecoveryGate(reason) {
  return apiFetch("/pending/graph/gate", "POST", { withdraw: true, reason });
}
// A temporary exception: backup copies checked, offline copies still outstanding.
export async function openRecoveryGateException(storage, days, acknowledged) {
  return apiFetch("/pending/graph/gate", "POST", { exception: true, storage, days, acknowledged });
}
export async function runIdentityImport() {
  return apiFetch("/pending/graph/import", "POST", {});
}
// The background import's state and any leftovers of overlapping imports.
export async function getIdentityImport() {
  return apiFetch("/pending/graph/import", "GET");
}
export async function cleanupIdentityImport() {
  return apiFetch("/pending/graph/import/cleanup", "POST", { dryRun: false });
}
// Your offline recovery keys (one per device; public keys only).
export async function getRecoveryKeys() {
  return apiFetch("/pending/graph/recovery-keys");
}
export async function registerRecoveryKey(publicKey, label, replaces) {
  return apiFetch("/pending/graph/recovery-keys", "POST", { publicKey, label, replaces });
}
export async function recoveryKeyCheck(rkid, copy) {
  return apiFetch(`/pending/graph/recovery-keys/${rkid}/challenge`, "POST", copy ? { copy } : {});
}
export async function answerRecoveryKeyCheck(rkid, answer, via) {
  return apiFetch(`/pending/graph/recovery-keys/${rkid}/answer`, "POST", { answer, via });
}
export async function revokeRecoveryKey(rkid, reason) {
  return apiFetch(`/pending/graph/recovery-keys/${rkid}/revoke`, "POST", { reason });
}

// Visits to the public demo site (LifeDeckDemoStack).
export async function getDemoStats(days=30) {
  return apiFetch(`/settings/aws/demo-stats?days=${days}`);
}

// Every card purchase with its home/travel and category (Cash Flow).
export async function getCardLedger() {
  return apiFetch("/card-ledger");
}

export async function extractUtilityBill(fileKeys, utilityType) {
  return withAttachmentConsent("/ai/extract-utility-bill", { fileKeys, utilityType });
}

export async function getTravelHelp(params) {
  return withAttachmentConsent("/ai/travel-help", params);
}

export async function getShowInfo(params) {
  return apiFetch("/ai/show-info", "POST", params);
}

export async function askLifeDeck(params) {
  return apiFetch("/ai/ask", "POST", params);
}

// Heat zones (ESP32 thermostats on AWS IoT): state and the last 24 h (or
// `hours`, up to 48), and a new setpoint for one zone (°F, clamped by the API).
export async function getHeat(hours) {
  return liveGet(hours > 24 ? `/home/heat?hours=${Math.ceil(hours)}` : "/home/heat");
}
// Older readings for the heat charts' scroll-back: the `days` (up to 14)
// before `before`, in 15-minute steps -- {zones, sensors, power} by id.
export async function getHeatHistory(before, days = 7) {
  return apiFetch(`/home/heat?before=${encodeURIComponent(before)}&days=${days}`, "GET");
}
// The boiler's minutes and which thermostat called, day by day (UTC) from
// `from` (YYYY-MM-DD) to today -- for the oil cost (lib/heatsystem oilCost).
export async function getBoilerDays(from) {
  return apiFetch(`/home/heat?boiler=${from}`, "GET");
}
export async function setHeat(device, setpointF) {
  return apiFetch("/home/heat", "POST", { device, setpointF });
}
// Analyze an alert (components/Analyze.jsx, cdk/lambda/analyze.js): start a
// job ({topic, pendingId, eventType} or {topic: "mac", alert}, model), then
// check it until it's done.
export async function startAnalysis(request) {
  return apiFetch("/ai/analyze", "POST", request);
}
export async function getAnalysis(id) {
  return apiFetch(`/ai/analyze/${encodeURIComponent(id)}`, "GET");
}

// Set a mini-split's mode (off · heat · cool …) -- like its remote.
export async function setHeatMode(device, mode) {
  return apiFetch("/home/heat", "POST", { device, mode });
}

// A mini-split's fan: auto · low · medium · high.
export async function setHeatFan(device, fan) {
  return apiFetch("/home/heat", "POST", { device, fan });
}

// The home's power, network and computers (router, UPS, the always-on Mac).
export async function getHomeStatus() {
  return liveGet("/home/status");
}

// Door controllers (ESP32 relay on a door strike): state and recent
// activity, and open one door.
export async function getDoors() {
  return liveGet("/home/doors");
}
export async function openDoor(device) {
  return apiFetch("/home/doors", "POST", { device });
}

export async function getTransferHelp(params) {
  return apiFetch("/ai/transfer-help", "POST", params);
}

// ── Local cache ───────────────────────────────────────────────────────────────
export function readCache() {
  try { return JSON.parse(localStorage.getItem(CACHE_KEY) || "null"); } catch { return null; }
}
export function writeCache(data) {
  try {
    // Never cache image blobs — store only s3Keys; downloadUrls are ephemeral
    localStorage.setItem(CACHE_KEY, JSON.stringify({ ...data, _cachedAt: Date.now() }));
  } catch (e) {
    // localStorage quota exceeded (rare but possible with many images)
    console.warn("Cache write failed:", e);
  }
}
// On sign-out: the data, live snapshots and any unsent edits all go, so
// the next account on this browser never sees or replays them.
export function clearCache() {
  localStorage.removeItem(CACHE_KEY);
  localStorage.removeItem(QUEUE_KEY);
  records.clear();
  clearConflicts();
  try { Object.keys(localStorage).filter(k => k.startsWith(LIVE_KEY)).forEach(k => localStorage.removeItem(k)); } catch { /* private */ }
}

// ── Offline write queue ─────────────────────────────────────────────────────
// Every edit already applies optimistically to the local cache, so the queue
// only needs to remember which server calls still need to happen — not full
// history. Deduped by op+id: a later edit to the same item replaces the
// earlier queued one (only the final state matters), and delete supersedes
// any pending patch for that id (and vice versa). Each entry carries the
// account (Cognito sub) that made it, and only that account replays it.
const QUEUE_KEY = "tripdeck_pending_writes";

const WRITE_OPS = { patchEvent, deleteEvent, patchTraveler, deleteTraveler };
const OPPOSITE_OP = {
  patchEvent: "deleteEvent", deleteEvent: "patchEvent",
  patchTraveler: "deleteTraveler", deleteTraveler: "patchTraveler",
};

export function readQueue() {
  try { return JSON.parse(localStorage.getItem(QUEUE_KEY) || "[]"); } catch { return []; }
}

function writeQueue(queue) {
  try { localStorage.setItem(QUEUE_KEY, JSON.stringify(queue)); } catch (e) { console.warn("Queue write failed:", e); }
}

export function queueWrite(op, id, payload) {
  // Refused as out of date just now: it's kept as a conflict, not retried.
  if (records.wasRefused(op, id)) return;
  const queue = readQueue().filter(q => !(q.id === id && (q.op === op || q.op === OPPOSITE_OP[op])));
  queue.push({ op, id, payload, ts: Date.now(), sub: currentSub() });
  writeQueue(queue);
}

// Replays queued writes in order against the real API. Stops at the first
// failure (still offline, or a real server error) so remaining items keep
// their order for the next attempt rather than being retried out of turn.
export async function flushQueue() {
  // Another account's edits never replay as this one (untagged ones predate
  // the tag, so they're this browser's own).
  const me = currentSub();
  if (me && readQueue().some(q => q.sub && q.sub !== me)) writeQueue(readQueue().filter(q => !q.sub || q.sub === me));
  const queue = readQueue();
  const succeeded = [];
  for (const item of queue) {
    const fn = WRITE_OPS[item.op];
    try {
      if (item.op.startsWith("delete")) await fn(item.id);
      else await fn(item.id, item.payload);
      succeeded.push(item);
    } catch (e) {
      // Out of date (changed or deleted elsewhere): kept as a conflict, and
      // the rest of the queue goes on; anything else stops the replay.
      if (isStale(e)) { records.wasRefused(item.op, item.id); succeeded.push(item); continue; }
      break;
    }
  }
  if (succeeded.length) {
    // Re-read rather than reuse `queue` — a new edit may have been queued
    // concurrently while these awaits were in flight, and it must survive.
    const remaining = readQueue().filter(q => !succeeded.some(s => s.ts === q.ts && s.op === q.op && s.id === q.id));
    writeQueue(remaining);
  }
  return { flushed: succeeded.length, remaining: readQueue().length };
}
