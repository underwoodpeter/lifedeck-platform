// Protected hardware identifiers (FUTURE_ARCHITECTURE.md §18.2, §18.14):
// the household identifier keys that turn a serial, IMEI, VIN, MAC address
// or ICCID into a keyed hash for matching, with the last four for display.
// Development (Stage 3.3): nothing is hashed for real until these keys pass
// their recovery verification and you authorize the import.
//
// Each key version is one IDKEY#<version> record in the journal table, so it
// is in every coordinated checkpoint and restores with the graph. The key is
// never stored in the clear: it is wrapped by the account's KMS key (inside
// AWS) and, separately, to every active offline recovery key (outside AWS,
// keyring.js recoveryWrap). Each version carries a canary: a synthetic
// identifier's expected hash, so any restore proves its keys still match.
//
// Rotation adds a version; hashes record their keyVersion and every version
// is tried when matching, so nothing is lost. A version is never deleted:
// retiring one only stops new hashes under it. Key material never leaves
// this module: no method returns a key.
const crypto = require("crypto");
const kr = require("./keyring");

const KINDS = ["serial", "imei", "meid", "vin", "mac", "iccid"];
const UNIT = v => `identifier-key:${v}`;
const CANARY = v => `LIFEDECK-CANARY-${v}`;
// The form an identifier is matched in: case, spaces and separators don't count.
function normalize(kind, value) {
  if (!KINDS.includes(kind)) throw Object.assign(new Error(`no identifier kind ${kind}`), { status: 400 });
  const v = String(value ?? "").trim();
  const n = kind === "mac" ? v.toLowerCase().replace(/[^0-9a-f]/g, "") : ["imei", "meid", "iccid"].includes(kind) ? v.replace(/\D/g, "") : v.toUpperCase().replace(/[^0-9A-Z]/g, "");
  if (n.length < 4) throw Object.assign(new Error(`that ${kind} is too short to match on`), { status: 400 });
  return n;
}
const hmac = (key, kind, norm) => crypto.createHmac("sha256", key).update(`${kind}\u0000${norm}`).digest("base64url").slice(0, 32);

// store: { list() -> records, get(version), put(record, { isNew }) };
// kek: { wrap, unwrap } (KMS in production); recoveryKeys: async () -> [public key b64].
function identifierKeys({ store, kek, recoveryKeys, now = () => new Date().toISOString() }) {
  const cache = new Map();
  const keyOf = async rec => {
    if (cache.has(rec.version)) return cache.get(rec.version);
    const key = await kek.unwrap(rec.kekWrapped, { unit: UNIT(rec.version) });
    cache.set(rec.version, key);
    return key;
  };
  const versions = async () => (await store.list()).sort((a, b) => b.version - a.version);
  const newest = async () => (await versions()).find(r => r.status === "active") || null;

  async function create() {
    const all = await versions();
    const version = (all[0]?.version || 0) + 1;
    const key = crypto.randomBytes(32);
    try {
      const wraps = (await recoveryKeys()).map(pub => kr.recoveryWrap(pub, key, UNIT(version)));
      const rec = { version, status: "active", createdAt: now(), unit: UNIT(version), kekWrapped: await kek.wrap(key, { unit: UNIT(version) }), wraps,
        canary: { value: CANARY(version), hash: hmac(key, "serial", normalize("serial", CANARY(version))) } };
      await store.put(rec, { isNew: true });
      return { version, wraps: wraps.map(w => w.rkid) };
    } finally { key.fill(0); }
  }
  // The first key, only when there is none.
  async function init() { return (await versions()).length ? { created: false, versions: (await versions()).map(r => r.version) } : { created: true, ...(await create()) }; }
  // A new version for new hashes; the old ones keep matching.
  async function rotate() { if (!(await versions()).length) throw Object.assign(new Error("no identifier key yet: init first"), { status: 409 }); return create(); }
  async function retire(version) {
    const all = await versions(), rec = all.find(r => r.version === version);
    if (!rec) throw Object.assign(new Error(`no identifier key ${version}`), { status: 404 });
    if (all.find(r => r.status === "active")?.version === version) throw Object.assign(new Error("the newest active key can't be retired: rotate first"), { status: 409 });
    await store.put({ ...rec, status: "retired", retiredAt: now() }, { isNew: false });
    return { version, status: "retired" };
  }

  async function hash(kind, value) {
    const rec = await newest();
    if (!rec) throw Object.assign(new Error("no identifier key yet"), { status: 409 });
    const norm = normalize(kind, value);
    return { kind, hash: hmac(await keyOf(rec), kind, norm), keyVersion: rec.version, last4: norm.slice(-4) };
  }
  // Every hash it could have been stored under (all versions, retired too).
  async function candidates(kind, value) {
    const norm = normalize(kind, value), out = [];
    for (const rec of await versions()) out.push({ keyVersion: rec.version, hash: hmac(await keyOf(rec), kind, norm) });
    return out;
  }

  // Each version: its canary through KMS, and a wrap for every active recovery key.
  async function verify() {
    const active = new Set((await recoveryKeys()).map(kr.recoveryKeyId));
    const out = [];
    for (const rec of await versions()) {
      let canary;
      try { canary = hmac(await keyOf(rec), "serial", normalize("serial", rec.canary.value)) === rec.canary.hash ? "ok" : "mismatch"; } catch (e) { canary = `unreadable: ${e.message}`; }
      const has = new Set((rec.wraps || []).map(w => w.rkid));
      out.push({ version: rec.version, status: rec.status, canary, recoveryWraps: [...has], missingWraps: [...active].filter(id => !has.has(id)) });
    }
    return { versions: out, ok: out.length > 0 && out.every(v => v.canary === "ok" && !v.missingWraps.length) };
  }
  // After a recovery-key change: wraps for every active key, none for others.
  async function rewrap() {
    const pubs = await recoveryKeys(), active = new Map(pubs.map(p => [kr.recoveryKeyId(p), p]));
    let changed = 0;
    for (const rec of await versions()) {
      const have = new Map((rec.wraps || []).map(w => [w.rkid, w]));
      if ([...active.keys()].every(id => have.has(id)) && [...have.keys()].every(id => active.has(id))) continue;
      const key = Buffer.from(await keyOf(rec));
      try {
        const wraps = [...active].map(([id, pub]) => have.get(id) || kr.recoveryWrap(pub, key, rec.unit));
        await store.put({ ...rec, wraps }, { isNew: false });
        changed++;
      } finally { key.fill(0); }
    }
    return { changed };
  }
  const forget = () => { for (const k of cache.values()) k.fill(0); cache.clear(); };
  return { init, rotate, retire, hash, candidates, verify, rewrap, forget };
}

// Outside AWS: a version opened with ONE offline recovery private key (its
// own wrap), checked against its canary. Returns whether it matches; the key
// itself is zeroed and never returned.
function verifyOffline(rec, privateKey) {
  const id = kr.publicKeyIdOf(privateKey);
  const w = (rec.wraps || []).find(x => x.rkid === id);
  if (!w) return { version: rec.version, ok: false, why: "no wrap for this recovery key" };
  const key = kr.recoveryUnwrap(privateKey, w, rec.unit);
  try { return { version: rec.version, ok: hmac(key, "serial", normalize("serial", rec.canary.value)) === rec.canary.hash }; }
  finally { key.fill(0); }
}

module.exports = { KINDS, normalize, identifierKeys, verifyOffline, UNIT };
