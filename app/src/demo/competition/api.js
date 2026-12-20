// OpenClaw Challenge demo: stand-in for ../../api.js (swapped in by vite.config.js
// in --mode competition). A fork of ../api.js (the general demo, unchanged) that
// serves the recovered competition household instead of the sample data, under
// storage keys of its own. No network, no AWS, no AI. Two perspectives:
//   owner  the household's records, editable in this browser
//   guest  the recovered guest response, read-only, kept in memory only
// Switching is illustrative: this browser enforces no authorization.
import { DATASET_VERSION, OWNER, GUEST } from "./dataset";
import { addCompetitionBanner } from "./banner";
// The server's own masking (cdk/lambda/masking.js, unchanged and the same as the deployed
// build's), so the owner sees what the recorded owner saw: protected values masked in what
// is returned, the stored records never changed, a masked value never saved over an original.
import masking from "../../../../cdk/lambda/masking.js";

const STORE_KEY = "lifedeck_competition_v1";
const PERSPECTIVE_KEY = "lifedeck_competition_perspective";
const CACHE_KEYS = { owner: "lifedeck_competition_cache", guest: "lifedeck_competition_guest_cache" };
const clone = x => JSON.parse(JSON.stringify(x));
const seed = () => ({ ...clone(OWNER), datasetVersion: DATASET_VERSION });

let perspective = "owner";
try { if (localStorage.getItem(PERSPECTIVE_KEY) === "guest") perspective = "guest"; } catch { /* owner */ }
export const isGuestPerspective = () => perspective === "guest";
const CACHE_KEY = CACHE_KEYS[perspective];

let store, storedVersion = null;
try { store = JSON.parse(localStorage.getItem(STORE_KEY) || "null"); } catch { store = null; }
// A visitor's own edits from an earlier dataset version are kept, never overwritten;
// the banner offers a reset to load the new one.
if (store) storedVersion = store.datasetVersion || "unknown";
if (!store) store = seed();
export const datasetUpdateAvailable = () => storedVersion !== null && storedVersion !== DATASET_VERSION;
const persist = () => { if (perspective === "guest") return; try { localStorage.setItem(STORE_KEY, JSON.stringify(store)); } catch { /* private mode: session only */ } };

export function resetDemo() {
  try { for (const k of [STORE_KEY, PERSPECTIVE_KEY, ...Object.values(CACHE_KEYS)]) localStorage.removeItem(k); } catch { /* ignore */ }
}
export function setPerspective(p) {
  try { localStorage.setItem(PERSPECTIVE_KEY, p === "guest" ? "guest" : "owner"); } catch { /* ignore */ }
}

// The guest view: what the real server refused a guest is refused here too, so the
// app behaves as it did for the recorded guest. Illustration only, not a control.
const readOnly = () => Promise.reject(new Error("Read-only access"));
const guestGuard = fn => (...a) => perspective === "guest" ? readOnly() : fn(...a);

const later = (v, ms = 150) => new Promise(r => setTimeout(() => r(clone(v)), ms));
const unavailable = what => Promise.reject(new Error(`${what} isn't available in the demo`));
const upsert = (list, item) => { const i = list.findIndex(x => x.id === item.id); if (i >= 0) list[i] = item; else list.push(item); };

// ── Data CRUD ────────────────────────────────────────────────────────────────
// GET /data as the server answered: the owner's events masked (travelers are not), the
// guest's response as recovered.
export const loadData = () => later(perspective === "guest" ? GUEST : { ...store.data, events: masking.maskRecords(store.data.events) });
// A record sent back keeps the stored original of every masked value (masking.restore);
// one that can't be traced is refused, as the server refuses it.
const restored = e => { const st = store.data.events.find(x => x.id === e?.id); return st ? masking.restore(clone(e), st) : e; };
const refusedMasked = err => Promise.reject(err instanceof masking.MaskedWrite ? new Error("A masked value can't be saved: type the full value or leave it unchanged") : err);
export const saveAllData = guestGuard(data => { try { store.data = clone({ events: (data.events || []).map(restored), travelers: data.travelers, currencies: data.currencies || [] }); } catch (e) { return refusedMasked(e); } persist(); return later({ ok: true }); });
export const patchEvent = guestGuard((id, e) => { try { upsert(store.data.events, clone(restored(e))); } catch (err) { return refusedMasked(err); } persist(); return later({ ok: true }); });
export const patchTraveler = guestGuard((id, t) => { upsert(store.data.travelers, clone(t)); persist(); return later({ ok: true }); });
export const patchVisa = () => later({ ok: true });
// Record integrity (§18.20) has nothing to refuse in the demo's local data.
export const isStale = () => false;
export const restoreRecords = guestGuard(list => { for (const r of list || []) if (r.kind === "EVENT") upsert(store.data.events, clone(r.data)); persist(); return later({ restored: 0, created: (list || []).length, kept: 0, refused: [] }); });
export const patchCurrency = guestGuard((id, c) => { upsert(store.data.currencies, clone(c)); persist(); return later({ ok: true }); });
export const deleteEvent = guestGuard(id => { store.data.events = store.data.events.filter(e => e.id !== id); persist(); return later({ ok: true }); });
export const deleteTraveler = guestGuard(id => { store.data.travelers = store.data.travelers.filter(t => t.id !== id); persist(); return later({ ok: true }); });
export const deleteVisa = () => later({ ok: true });
export const deleteCurrency = guestGuard(id => { store.data.currencies = store.data.currencies.filter(c => c.id !== id); persist(); return later({ ok: true }); });

// ── Images: kept in memory for this visit only ────────────────────────────────
export async function uploadImage(itemId, field, file) {
  const url = URL.createObjectURL(file);
  return { s3Key: url, downloadUrl: url };
}
export const refreshImageUrl = async key => key;
export const hydrateImageUrls = async data => clone(data);
export const refreshSingleUrl = async key => key || null;

// ── AI (runs on Bedrock in the real app; never in this demo) ──────────────────
export const aiReview = () => unavailable("The AI review (this page makes no AI calls; the banner's recorded findings are from the video)");
export const fillFromImages = () => unavailable("Reading details from a photo");
export const importNotes = () => unavailable("Sorting a paste into notes");
export const findItinerary = () => unavailable("Itinerary lookup");
export const extractUtilityBill = () => unavailable("Reading a bill from a photo");
export const getTravelHelp = () => unavailable("Travel help");
export const getShowInfo = () => unavailable("Show lookup");
export const getTransferHelp = () => unavailable("Transfer help");
export const askLifeDeck = () => unavailable("Ask LifeDeck");
export const getHeat = async () => ({ zones: [] });
export const getHeatHistory = async () => ({ zones: {}, sensors: {}, power: {} });
export const getBoilerDays = async () => ({ days: [] });
export const setHeat = () => unavailable("Heat");
export const setHeatMode = () => unavailable("Heat");
export const setHeatFan = () => unavailable("Heat");
export const startAnalysis = () => unavailable("Analyze");
export const getAnalysis = () => unavailable("Analyze");
export const getDoors = async () => ({ doors: [] });
export const getHomeStatus = async () => ({ configured: false });
export const openDoor = () => unavailable("Doors");
export async function notifySignup() {}

// ── Sharing, watches, settings ────────────────────────────────────────────────
export const getShares = () => later({ shares: [] });
export const addShare = () => unavailable("Sharing");
export const removeShare = () => later({ ok: true });
export const getPending = () => later({ items: perspective === "guest" ? [] : store.pending });
export const getWatches = () => later({ watches: perspective === "guest" ? [] : store.watches });
export const createWatch = guestGuard(w => { const watch = { ...w, id: "w_" + Date.now(), active: true }; store.watches.push(watch); persist(); return later({ watch }); });
export const updateWatch = guestGuard((id, w) => { upsert(store.watches, { ...w, id }); persist(); return later({ watch: { ...w, id } }); });
export const deleteWatch = guestGuard(id => { store.watches = store.watches.filter(w => w.id !== id); persist(); return later({ ok: true }); });
export const runWatch = () => unavailable("Running a web-search watch");
export const getSettings = () => later({ settings: store.settings, icalToken: null });
export const updateSettings = guestGuard(s => { store.settings = { ...store.settings, ...s }; persist(); return later({ settings: store.settings }); });
export const regenerateIcalToken = () => unavailable("The calendar feed");
export const getTravelRules = () => later({ rules: null });
export const updateTravelRules = rules => later({ rules });
export const reevaluateTravelRules = () => later({ updated: 0 });
export const getModelMigration = () => later({ migration: null });
export const approveModelMigration = () => later({ ok: true });
export const dismissModelMigration = () => later({ ok: true });
export const getBackupInstanceStatus = () => unavailable("AWS controls");
export const startBackupInstance = () => unavailable("AWS controls");
export const stopBackupInstance = () => unavailable("AWS controls");
export const muteHeartbeatAlerts = () => unavailable("AWS controls");
export const unmuteHeartbeatAlerts = () => unavailable("AWS controls");
export const getResourceDashboard = () => unavailable("The AWS dashboard");
export const getWanderbooksStats = () => unavailable("Site stats");
export const getDemoStats = () => unavailable("Site stats");
export const getBackupStatus = () => unavailable("Backups");
export const getIdentityReview = () => unavailable("Identity review");
// Personal Items: nothing was recovered for this household.
export const getItems = () => unavailable("Personal Items (not part of the competition household)");
// "Show" on a masked value: the owner's stored original (masking.revealAt), as the server did.
export const revealProtected = guestGuard((eventId, path) => {
  const r = masking.revealAt(store.data.events.find(e => e.id === eventId), path);
  return r ? later({ value: r.value, kind: r.kind }) : Promise.reject(new Error("Nothing protected there"));
});
export const reviewItemGroup = () => unavailable("Personal Items review");
export const setItemCriticality = () => unavailable("Personal Items criticality");
export const answerItemQuestion = () => unavailable("Personal Items questions");
export const changeItemLinks = () => unavailable("Personal Items connections");
export const reviewIdentityGroup = () => unavailable("Identity review");
export const openRecoveryGate = () => unavailable("Identity review");
export const openRecoveryGateException = () => unavailable("Identity review");
export const withdrawRecoveryGate = () => unavailable("Identity review");
export const runIdentityImport = () => unavailable("Identity review");
export const getIdentityImport = () => unavailable("Identity review");
export const cleanupIdentityImport = () => unavailable("Identity review");
export const getRecoveryKeys = () => unavailable("Recovery keys");
export const registerRecoveryKey = () => unavailable("Recovery keys");
export const recoveryKeyCheck = () => unavailable("Recovery keys");
export const answerRecoveryKeyCheck = () => unavailable("Recovery keys");
export const revokeRecoveryKey = () => unavailable("Recovery keys");
export const getBedrockUsage = () => unavailable("Bedrock usage");
export const getLlmModels = () => unavailable("AI models");
export const saveLlmTask = () => unavailable("AI models");
export const getLlmRuns = () => unavailable("AI models");
export const startLlmTest = () => unavailable("AI models");
export const getLlmTest = () => unavailable("AI models");
export const sendLlmPrompt = () => unavailable("Bedrock");
export const getEval = () => unavailable("Evaluation");
export const getEvalCandidates = () => unavailable("Evaluation");
export const getEvalCases = () => unavailable("Evaluation");
export const validateEvalCase = () => unavailable("Evaluation");
export const eraseEvalCase = () => unavailable("Evaluation");
export const addHistoricalCases = () => unavailable("Evaluation");
export const publishEvalDataset = () => unavailable("Evaluation");
export const startEvalRun = () => unavailable("Evaluation");
export const getEvalRun = () => unavailable("Evaluation");
export const compareEvalRuns = () => unavailable("Evaluation");
export const getRules = () => unavailable("Suggestions");
export const getRule = () => unavailable("Suggestions");
export const changeRule = () => unavailable("Suggestions");
export const getRuleFamilies = () => unavailable("Suggestions");
export const previewRuleFamilies = () => unavailable("Suggestions");
export const authorRuleFamily = () => unavailable("Suggestions");
export const mineRules = () => unavailable("Suggestions");
export const getCardLedger = () => unavailable("Card purchases");

// ── Local cache + offline queue (nothing to sync in the demo) ─────────────────
export function readCache() { try { return JSON.parse(localStorage.getItem(CACHE_KEY) || "null"); } catch { return null; } }
export function writeCache(data) { try { localStorage.setItem(CACHE_KEY, JSON.stringify(data)); } catch { /* ignore */ } }
export function clearCache() { try { localStorage.removeItem(CACHE_KEY); } catch { /* ignore */ } }
export const readQueue = () => [];
export function queueWrite() {}
export async function flushQueue() { return { flushed: 0, remaining: 0 }; }

// ── Inbox routes (PendingApprovals calls fetch directly) ─────────────────────
function applyApproval(item) {
  const d = item._demo || {};
  if (d.event) upsert(store.data.events, { ...clone(d.event), _saved: true });
  if (d.bill) {
    const acct = store.data.events.find(e => e.id === d.bill.account);
    if (acct) acct.billHistory = [...(acct.billHistory || []), clone(d.bill.bill)];
  }
  if (d.balance) {
    const acct = store.data.events.find(e => e.id === d.balance.account);
    if (acct) acct.balanceHistory = [...(acct.balanceHistory || []), clone(d.balance.entry)];
  }
}

function inboxRoute(path, method, body) {
  if (path === "/pending" && method === "GET") return { items: store.pending };
  if (path === "/pending/log" && method === "GET") return { items: store.log, mine: [] };
  if (path === "/pending/auto-settings") {
    if (method === "PUT" && body?.kinds) store.autoKinds = body.kinds;
    if (method === "PUT" && body?.master != null) store.autoMaster = body.master;
    if (method === "PUT" && body?.execution?.mode) store.autoMode = body.execution.mode;
    persist();
    return { kinds: store.autoKinds, master: store.autoMaster !== false, execution: { mode: store.autoMode || "shadow", families: {}, live: false } };
  }
  const m = path.match(/^\/pending\/([^/]+)\/([a-z-]+)$/);
  if (!m) return null;
  const [, id, action] = m;
  if (action === "undo" || action === "reviewed") {
    const l = store.log.find(x => x.id === id);
    if (l && action === "reviewed") l.reviewed_at = new Date().toISOString();
    if (action === "undo") store.log = store.log.filter(x => x.id !== id);
    persist();
    return { ok: true };
  }
  const item = store.pending.find(p => p.id === id);
  if (!item) return { ok: true };
  if (action.startsWith("approve")) applyApproval(item);
  store.pending = store.pending.filter(p => p.id !== id);
  persist();
  return { ok: true };
}

const realFetch = window.fetch.bind(window);
window.fetch = async (input, init = {}) => {
  const url = typeof input === "string" ? input : input.url;
  if (!url.startsWith("/demo-api/")) return realFetch(input, init);
  const path = url.slice("/demo-api".length).split("?")[0];
  let body = null;
  try { body = init.body ? JSON.parse(init.body) : null; } catch { /* not JSON */ }
  const out = inboxRoute(path, (init.method || "GET").toUpperCase(), body);
  await new Promise(r => setTimeout(r, 250));
  return new Response(JSON.stringify(out ?? { error: "not in demo" }), { status: out ? 200 : 404, headers: { "Content-Type": "application/json" } });
};

// ── The competition banner, findings and perspective switch ───────────────────
const showBanner = () => addCompetitionBanner({ perspective, setPerspective, resetDemo, datasetUpdateAvailable: datasetUpdateAvailable(), storedVersion });
if (document.body) showBanner(); else document.addEventListener("DOMContentLoaded", showBanner);
