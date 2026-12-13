// Edits the server refused because the record changed, was deleted or was
// saved by an older app version (FUTURE_ARCHITECTURE.md §18.20): kept on this
// device only, so what you typed isn't lost. The edit itself is encrypted
// (AES-GCM) under a key generated here and stored non-extractable in
// IndexedDB: it can't be read out of the browser, and nothing is sent
// anywhere. The list the app shows holds no values -- which record, what
// happened, when -- so nothing protected reaches a banner, a log or the
// console. Where IndexedDB or WebCrypto isn't available (a private window),
// the edit isn't kept rather than kept in the clear.
const DB = "lifedeck-conflicts", EDITS = "edits", KEYS = "keys";
const LIST_KEY = "tripdeck_conflicts_v1";
const MAX = 50;
export const CONFLICT_EVENT = "lifedeck:conflict";

const idb = () => new Promise((resolve, reject) => {
  const r = indexedDB.open(DB, 1);
  r.onupgradeneeded = () => { r.result.createObjectStore(EDITS); r.result.createObjectStore(KEYS); };
  r.onsuccess = () => resolve(r.result);
  r.onerror = () => reject(r.error);
});
const tx = async (store, mode, fn) => {
  const db = await idb();
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode), req = fn(t.objectStore(store));
    t.oncomplete = () => { db.close(); resolve(req?.result); };
    t.onerror = () => { db.close(); reject(t.error); };
  });
};
async function deviceKey() {
  let key = await tx(KEYS, "readonly", s => s.get("k"));
  if (!key) {
    key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    await tx(KEYS, "readwrite", s => s.put(key, "k"));
  }
  return key;
}

const readList = () => { try { return JSON.parse(localStorage.getItem(LIST_KEY) || "[]"); } catch { return []; } };
const writeList = l => { try { localStorage.setItem(LIST_KEY, JSON.stringify(l.slice(-MAX))); } catch { /* full or private */ } };

// The refusals for this account, newest first: { id, recordId, kind, code, at, kept }.
export const listConflicts = sub => readList().filter(c => !sub || !c.sub || c.sub === sub).reverse();

// Keeps one refused edit. kind: "event" | "traveler" | …; code: changed,
// deleted, erased, exists, unversioned; payload: what the app tried to save.
export async function keepConflict({ sub, kind, recordId, code, payload, op = "save" }) {
  const id = (crypto.randomUUID && crypto.randomUUID()) || String(Date.now()) + Math.random().toString(16).slice(2);
  let kept = false;
  if (payload && globalThis.indexedDB && crypto?.subtle) {
    try {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await deviceKey(), new TextEncoder().encode(JSON.stringify(payload)));
      await tx(EDITS, "readwrite", s => s.put({ iv, data }, id));
      kept = true;
    } catch { kept = false; }
  }
  writeList([...readList(), { id, sub: sub || null, kind, recordId, code, op, at: new Date().toISOString(), kept }]);
  try { window.dispatchEvent(new CustomEvent(CONFLICT_EVENT)); } catch { /* no window */ }
  return id;
}

// Your own refused edit, decrypted on this device to show you.
export async function revealConflict(id) {
  const rec = await tx(EDITS, "readonly", s => s.get(id));
  if (!rec) return null;
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: rec.iv }, await deviceKey(), rec.data);
  return JSON.parse(new TextDecoder().decode(plain));
}

export async function discardConflict(id) {
  writeList(readList().filter(c => c.id !== id));
  try { await tx(EDITS, "readwrite", s => s.delete(id)); } catch { /* gone already */ }
  try { window.dispatchEvent(new CustomEvent(CONFLICT_EVENT)); } catch { /* no window */ }
}

// Sign-out: nothing of this account's edits stays on the device.
export async function clearConflicts() {
  writeList([]);
  try { await new Promise(r => { const d = indexedDB.deleteDatabase(DB); d.onsuccess = d.onerror = d.onblocked = () => r(); }); } catch { /* none */ }
}
