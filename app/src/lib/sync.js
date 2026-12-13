// Record saves from the app (FUTURE_ARCHITECTURE.md §18.20): one record at a
// time, each from the version it was read at. The server refuses a save of
// a record that changed (409) or was deleted (410) since, and anything that
// doesn't say which version it's based on (428). Versions are kept beside
// the data (never in the records) and survive a reload of the page; a new
// record's idempotency key stays the same on every retry until it's saved.
// Pure: storage, the request and where refusals go are passed in (api.js).
const VERSIONS_KEY = "tripdeck_versions_v1";
const CREATE_KEYS = "tripdeck_create_keys_v1";

// Refused, whatever the reason (changed, deleted, erased, exists, unversioned,
// or a masked value that can't be traced): sending it again can't succeed,
// so it's kept as a conflict, never queued.
export const isStale = e => [409, 410, 428].includes(e?.status);
const cap = k => k[0].toUpperCase() + k.slice(1);

// storage: { getItem, setItem, removeItem }; request(path, method, body);
// onRefused({ kind, id, code, payload, op }); uuid(): a new key.
export function recordSync({ storage, request, onRefused = async () => {}, uuid = () => crypto.randomUUID() }) {
  const readJson = k => { try { return JSON.parse(storage.getItem(k) || "{}"); } catch { return {}; } };
  const writeJson = (k, v) => { try { storage.setItem(k, JSON.stringify(v)); } catch { /* full or private */ } };
  let versions = readJson(VERSIONS_KEY);
  const setVersion = (key, v) => { if (v) versions[key] = v; else delete versions[key]; writeJson(VERSIONS_KEY, versions); };
  const createKey = key => { const ks = readJson(CREATE_KEYS); if (!ks[key]) { ks[key] = uuid(); writeJson(CREATE_KEYS, ks); } return ks[key]; };
  const dropCreateKey = key => { const ks = readJson(CREATE_KEYS); if (key in ks) { delete ks[key]; writeJson(CREATE_KEYS, ks); } };
  // One save at a time per record, so the second starts from the version the first left.
  const chains = new Map();
  const serial = (key, fn) => {
    const p = (chains.get(key) || Promise.resolve()).catch(() => {}).then(fn);
    chains.set(key, p);
    p.finally(() => { if (chains.get(key) === p) chains.delete(key); }).catch(() => {});
    return p;
  };
  // What was refused just now (op:id), so the caller's catch doesn't queue it.
  const refused = new Set();
  const refuse = async (e, kind, id, payload, op) => { refused.add(`${op}:${id}`); await onRefused({ kind, id, code: e.code || String(e.status), payload, op }); };

  return {
    // A /data answer: versions taken out of the records and remembered.
    take(d) {
      if (!d?.events) return d;
      versions = {};
      const pick = (list, kind) => (list || []).map(({ _v, ...r }) => { if (_v) versions[`${kind}:${r.id}`] = _v; return r; });
      const out = { ...d, events: pick(d.events, "event"), travelers: pick(d.travelers, "traveler"), visas: pick(d.visas, "visa"), currencies: pick(d.currencies, "currency") };
      writeJson(VERSIONS_KEY, versions);
      return out;
    },
    save(kind, path, id, rec) {
      const key = `${kind}:${id}`;
      return serial(key, async () => {
        const v = versions[key];
        try {
          const r = await request(`${path}/${id}`, "PATCH", v ? { ...rec, _v: v } : { ...rec, _create: createKey(key) });
          setVersion(key, r?.v); dropCreateKey(key);
          return r;
        } catch (e) { if (isStale(e)) await refuse(e, kind, id, rec, `patch${cap(kind)}`); throw e; }
      });
    },
    remove(kind, path, id) {
      const key = `${kind}:${id}`;
      return serial(key, async () => {
        try { const r = await request(`${path}/${id}?v=${encodeURIComponent(versions[key] || "")}`, "DELETE"); setVersion(key, null); return r; }
        catch (e) { if (isStale(e)) await refuse(e, kind, id, null, `delete${cap(kind)}`); throw e; }
      });
    },
    // True (and forgotten) if this op on this record was just refused as out of date.
    wasRefused: (op, id) => refused.delete(`${op}:${id}`),
    version: (kind, id) => versions[`${kind}:${id}`] || null,
    clear() { versions = {}; storage.removeItem(VERSIONS_KEY); storage.removeItem(CREATE_KEYS); },
  };
}
