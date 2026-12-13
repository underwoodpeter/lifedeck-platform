// Demo stand-in for ../api.js (swapped in by vite.config.js in --mode demo).
// Same exports, but everything lives in this browser's localStorage, seeded
// from ./data.js. No network, no AWS. Also answers the Inbox's own fetch()
// calls to /demo-api/pending/* and adds the "sample data" banner.
import { seed } from "./data";

const STORE_KEY = "lifedeck_demo_v1";
const CACHE_KEY = "lifedeck_demo_cache";
const clone = x => JSON.parse(JSON.stringify(x));

let store;
try { store = JSON.parse(localStorage.getItem(STORE_KEY) || "null"); } catch { store = null; }
if (!store) store = seed();
const persist = () => { try { localStorage.setItem(STORE_KEY, JSON.stringify(store)); } catch { /* private mode: session only */ } };

export function resetDemo() {
  try { localStorage.removeItem(STORE_KEY); localStorage.removeItem(CACHE_KEY); } catch { /* ignore */ }
}

const later = (v, ms = 150) => new Promise(r => setTimeout(() => r(clone(v)), ms));
const unavailable = what => Promise.reject(new Error(`${what} isn't available in the demo`));
const upsert = (list, item) => { const i = list.findIndex(x => x.id === item.id); if (i >= 0) list[i] = item; else list.push(item); };

// ── Data CRUD ────────────────────────────────────────────────────────────────
export const loadData = () => later(store.data);
export const saveAllData = data => { store.data = clone({ events: data.events, travelers: data.travelers, currencies: data.currencies || [] }); persist(); return later({ ok: true }); };
export const patchEvent = (id, e) => { upsert(store.data.events, clone(e)); persist(); return later({ ok: true }); };
export const patchTraveler = (id, t) => { upsert(store.data.travelers, clone(t)); persist(); return later({ ok: true }); };
export const patchVisa = () => later({ ok: true });
// Record integrity (§18.20) has nothing to refuse in the demo's local data.
export const isStale = () => false;
export const restoreRecords = list => { for (const r of list || []) if (r.kind === "EVENT") upsert(store.data.events, clone(r.data)); persist(); return later({ restored: 0, created: (list || []).length, kept: 0, refused: [] }); };
export const patchCurrency = (id, c) => { upsert(store.data.currencies, clone(c)); persist(); return later({ ok: true }); };
export const deleteEvent = id => { store.data.events = store.data.events.filter(e => e.id !== id); persist(); return later({ ok: true }); };
export const deleteTraveler = id => { store.data.travelers = store.data.travelers.filter(t => t.id !== id); persist(); return later({ ok: true }); };
export const deleteVisa = () => later({ ok: true });
export const deleteCurrency = id => { store.data.currencies = store.data.currencies.filter(c => c.id !== id); persist(); return later({ ok: true }); };

// ── Images: kept in memory for this visit only ────────────────────────────────
export async function uploadImage(itemId, field, file) {
  const url = URL.createObjectURL(file);
  return { s3Key: url, downloadUrl: url };
}
export const refreshImageUrl = async key => key;
export const hydrateImageUrls = async data => clone(data);
export const refreshSingleUrl = async key => key || null;

// ── AI (runs on Bedrock in the real app) ──────────────────────────────────────
export const aiReview = () => later({
  generatedAt: new Date().toISOString(),
  review: [
    "Sample review (in the real app this comes from Claude on Amazon Bedrock, inside your own AWS account):",
    "",
    "• Casey's passport expires in about 5 months — renew it before the Alaska cruise (it calls at Victoria, Canada); many countries want 6 months' validity.",
    "• Tokyo → Kyoto: the train arrives 12:45 and the townhouse check-in is 16:00, so there's time for lunch near Kyoto Station.",
    "• The Japan travel policy covers both flights; the cruise has no travel insurance yet.",
    "• Electric usage is running about 8% above the same months last year.",
  ].join("\n"),
}, 1200);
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
export const getPending = () => later({ items: store.pending });
export const getWatches = () => later({ watches: store.watches });
export const createWatch = w => { const watch = { ...w, id: "w_" + Date.now(), active: true }; store.watches.push(watch); persist(); return later({ watch }); };
export const updateWatch = (id, w) => { upsert(store.watches, { ...w, id }); persist(); return later({ watch: { ...w, id } }); };
export const deleteWatch = id => { store.watches = store.watches.filter(w => w.id !== id); persist(); return later({ ok: true }); };
export const runWatch = () => unavailable("Running a web-search watch");
export const getSettings = () => later({ settings: store.settings, icalToken: null });
export const updateSettings = s => { store.settings = { ...store.settings, ...s }; persist(); return later({ settings: store.settings }); };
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
// Personal Items on synthetic data (the demo has no Inventory of its own).
export const getItems = async () => demoItems();
export const revealProtected = () => unavailable("Revealing protected values");
export const reviewItemGroup = () => unavailable("Personal Items review");
export const setItemCriticality = () => unavailable("Personal Items criticality");
export const answerItemQuestion = () => unavailable("Personal Items questions");
export const changeItemLinks = () => unavailable("Personal Items connections");
function demoItems() {
  const item = (key, label, category, place, extra = {}) => ({ key, type: "item", label, category, status: "active", attributes: { brand: null, model: null, partOfBuilding: false }, provenance: "proposed", protected: { serial: false, identifiersInText: [], photos: 0 }, place, ...extra });
  const items = [item("thing:demo-laptop", "Laptop", "computer", "Office", { protected: { serial: true, identifiersInText: [], photos: 1 } }), item("thing:demo-phone", "Phone", "mobile", "Kitchen"),
    item("thing:demo-watch", "Watch", "wearable", null), item("thing:demo-router", "Router", "network", "Office"), item("thing:demo-ups", "UPS", "network", "Office"), item("thing:demo-modem", "Fiber modem", "network", "Office"), item("thing:demo-mesh", "Mesh point", "network", "Garage"),
    item("thing:demo-boiler", "Boiler", "home_equipment", "Basement", { attributes: { partOfBuilding: true } }), item("thing:demo-mower", "Mower", "machinery", "Garage")];
  const rels = items.filter(i => i.place).map(i => ({ type: "locatedAt", from: i.key, to: `place:${i.place}`, why: "Inventory location" }));
  const group = (id, title, ents) => ({ id, title, entities: ents.length, relationships: rels.filter(r => ents.some(e => e.key === r.from)).length, conflicts: [], hash: id, review: null,
    body: { entities: ents, relationships: rels.filter(r => ents.some(e => e.key === r.from)).concat(id === "network-power" ? [{ type: "dependsOn", from: "thing:demo-router", to: "thing:demo-ups", why: "Inventory: the UPS feeds the router" }] : []) } });
  const places = ["Office", "Kitchen", "Basement", "Garage"].map(p => ({ key: `place:${p}`, type: "room", label: p, attributes: { kind: "room" }, provenance: "proposed" }));
  return { inventoryAuthoritative: true, imported: false, demo: true,
    counts: { entities: items.length + places.length, items: items.length, relationships: rels.length + 1, conflicts: 2, byCategory: {}, protected: { withSerial: 1, identifiersInText: 0 } },
    groups: [group("computers-mobile", "Computers and mobile devices", items.slice(0, 2)), group("wearables", "Wearables", items.slice(2, 3)), group("network-power", "Network, smart home and power", items.slice(3, 5).concat(items.slice(7, 9))),
      group("building", "Part of the building", items.slice(5, 6)), group("vehicles-machinery", "Vehicles, machinery and tools", items.slice(6, 7)), group("places", "Rooms, buildings and properties", places)],
    criticality: { "thing:demo-router": { level: "critical", note: "everything online goes through it" } }, gate: null,
    links: [{ id: "l_demo1", type: "network", via: "ethernet", from: "thing:demo-router", to: "thing:demo-laptop", fromLabel: "Router", toLabel: "Laptop" },
      { id: "l_demo2", type: "power", via: "ups", from: "thing:demo-ups", to: "thing:demo-router", fromLabel: "UPS", toLabel: "Router" },
      { id: "l_demo3", type: "power", via: "ups", from: "thing:demo-ups", to: "thing:demo-modem", fromLabel: "UPS", toLabel: "Fiber modem" },
      { id: "l_demo4", type: "network", via: "ethernet", from: "thing:demo-modem", to: "thing:demo-router", fromLabel: "Fiber modem", toLabel: "Router" },
      { id: "l_demo5", type: "network", via: "wifi", from: "thing:demo-router", to: "thing:demo-mesh", fromLabel: "Router", toLabel: "Mesh point" },
      { id: "l_demo6", type: "network", via: "ethernet", from: "thing:demo-mesh", to: "thing:demo-router", fromLabel: "Mesh point", toLabel: "Router", redundant: true }],
    questions: [
      { id: "q_demo1", group: "wearables", groupTitle: "Wearables", kind: "location not a recorded place", why: "where it is doesn't name a room or building: yours to add", about: [{ key: "thing:demo-watch", label: "Watch" }], answer: null },
      { id: "q_demo2", group: "network-power", groupTitle: "Network, smart home and power", kind: "feeds something not in Inventory", why: "what it feeds (1) isn't an Inventory thing by that exact name: yours to link", about: [{ key: "thing:demo-ups", label: "UPS" }], answer: { status: "later", note: null, at: "2026-12-01T00:00:00Z" } },
    ] };
}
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

// ── "Sample data" banner ──────────────────────────────────────────────────────
function addBanner() {
  const bar = document.createElement("div");
  bar.style.cssText = "position:sticky;top:0;z-index:1000;background:#0f2744;color:#fff;font:12px/1.4 -apple-system,system-ui,sans-serif;padding:8px 16px;display:flex;gap:10px;align-items:center;justify-content:center;flex-wrap:wrap;text-align:center";
  bar.innerHTML = '<span><strong>LifeDeck demo</strong> · all sample data · your changes stay in this browser only</span>';
  const btn = document.createElement("button");
  btn.textContent = "Reset demo";
  btn.style.cssText = "background:#fff;color:#0f2744;border:0;border-radius:6px;padding:3px 10px;font:600 11px -apple-system,system-ui,sans-serif;cursor:pointer";
  btn.onclick = () => { resetDemo(); location.reload(); };
  bar.appendChild(btn);
  document.body.prepend(bar);
}
if (document.body) addBanner(); else document.addEventListener("DOMContentLoaded", addBanner);
