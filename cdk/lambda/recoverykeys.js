// The owner's offline recovery keys for the graph's data keys (keyring.js):
// one per device, each made on that device; only public keys ever reach
// LifeDeck. A registry, versioned, every change the owner's journaled
// decision (pending.js stores it: RECOVERYKEYS#<domain> current,
// RECOVERYKEYSV#<domain>#<version> each version). Pure.
//
// A key's life:
//   pending    registered; nothing is wrapped to it yet. A possession check
//              (a secret wrapped to it exactly as data keys are; the device
//              answers with its fingerprint) makes it
//   active     every new data key is wrapped to it, and the re-wrap gives
//              every live key a wrap for it (never an erased one). A
//              recovery check against a live, re-wrapped key records that it
//              recovers real keys on its own.
//   revoked    nothing new is wrapped to it; the re-wrap removes its wraps
//              from the live key table. Copies made before then remain in
//              point-in-time recovery and the key escrow until they expire
//              (35 days); RUNBOOK.md says what that means for a lost or
//              compromised key.
// A replacement is registered naming the key it replaces; the old key is
// revoked once the new one is active and covers every live key.
const { recoveryKeyId } = require("./keyring");

const MAX_ACTIVE = 4;
const err = (status, message) => Object.assign(new Error(message), { status });

// The registry as it stands, with a configured key (the first, set in the
// stack's configuration) counted as active until the registry records it.
function effective(state, configuredKey) {
  const keys = { ...(state?.keys || {}) };
  if (configuredKey) {
    const id = recoveryKeyId(configuredKey);
    if (!keys[id]) keys[id] = { rkid: id, publicKey: configuredKey, label: "Configured recovery key", status: "active", source: "configuration",
      registeredAt: null, verifiedAt: null, recoveryVerifiedAt: null };
  }
  return { version: state?.version || 0, keys };
}
const list = st => Object.values(st.keys).sort((a, b) => String(a.registeredAt || "").localeCompare(String(b.registeredAt || "")));
const active = st => list(st).filter(k => k.status === "active");
const domain = st => list(st).map(k => k.rkid);

function register(st, { publicKey, label, replaces = null }, at, forbidden = []) {
  const id = recoveryKeyId(publicKey);
  if (forbidden.includes(id)) throw err(400, "that key is reserved for drills");
  if (st.keys[id]) throw err(409, `key ${id} is already registered (${st.keys[id].status}); a revoked key is never reused`);
  if (replaces && st.keys[replaces]?.status !== "active") throw err(409, "only an active key can be replaced");
  if (!String(label || "").trim()) throw err(400, "name the device the key lives on");
  return { ...st, keys: { ...st.keys, [id]: { rkid: id, publicKey, label: String(label).trim().slice(0, 60), status: "pending", registeredAt: at, replaces,
    verifiedAt: null, recoveryVerifiedAt: null, revokedAt: null, reason: null, challenge: null } } };
}
// kind: possession (pending -> active) or recovery (an active key, a live key's wrap).
// copy "backup": a recovery check you answer with the key's temporary backup
// copy (the gate exception below); otherwise the same check.
function issue(st, rkid, { kind, answerHash, unit, copy = null }, at) {
  const k = st.keys[rkid];
  if (!k || k.status === "revoked") throw err(404, "no such key");
  if (kind === "possession" && k.status !== "pending") throw err(409, "the key is already active: ask for a recovery check");
  if (kind === "recovery" && k.status !== "active") throw err(409, "a recovery check needs an active key");
  if (copy && kind !== "recovery") throw err(409, "a backup copy is checked with a recovery check, once the key is active");
  return { ...st, keys: { ...st.keys, [rkid]: { ...k, challenge: { kind, answerHash, unit, issuedAt: at, copy: copy ? "backup" : null } } } };
}
// matches: the answer's hash equals the challenge's.
function answer(st, rkid, matches, at) {
  const k = st.keys[rkid];
  if (!k?.challenge) throw err(409, "ask for a check first");
  if (!matches) throw err(422, "that answer doesn't match: the key, its passphrase or the copied check is wrong");
  const done = k.challenge.kind === "possession" ? { status: "active", verifiedAt: at }
    : k.challenge.copy === "backup" ? { backupVerifiedAt: at, backupVerifiedUnit: k.challenge.unit } : { recoveryVerifiedAt: at, recoveryVerifiedUnit: k.challenge.unit };
  if (k.challenge.kind === "possession" && active(st).length >= MAX_ACTIVE) throw err(409, `at most ${MAX_ACTIVE} active keys`);
  return { ...st, keys: { ...st.keys, [rkid]: { ...k, ...done, challenge: null } } };
}
// Never leaves no active key, nor none that has proved it recovers.
function revoke(st, rkid, reason, at) {
  const k = st.keys[rkid];
  if (!k || k.status === "revoked") throw err(404, "no such key");
  const rest = active(st).filter(x => x.rkid !== rkid);
  if (k.status === "active" && !rest.length) throw err(409, "the last active recovery key can't be revoked: register and verify its replacement first");
  if (k.status === "active" && !rest.some(x => x.recoveryVerifiedAt)) throw err(409, "no other key has passed a recovery check yet");
  return { ...st, keys: { ...st.keys, [rkid]: { ...k, status: "revoked", revokedAt: at, reason: String(reason || "revoked").slice(0, 200), challenge: null } } };
}
// Replacements whose new key is active and covers every live key.
const replacementsDue = (st, coverage, liveItems) => active(st).filter(k => k.replaces && st.keys[k.replaces]?.status === "active" && coverage[k.rkid] === liveItems)
  .map(k => ({ revoke: k.replaces, by: k.rkid }));

// For the recovery gate: each active key verified, recovery-checked and
// covering every live key.
function readiness(st, coverage = {}, liveItems = 0) {
  const keys = active(st).map(k => ({ rkid: k.rkid, label: k.label, possession: !!k.verifiedAt || k.source === "configuration", recovery: !!k.recoveryVerifiedAt,
    covers: coverage[k.rkid] ?? null, complete: coverage[k.rkid] === liveItems }));
  const ready = keys.filter(k => k.possession && k.recovery && k.complete);
  return { liveItems, keys, independentKeys: ready.length, ok: ready.length >= 2 };
}

// The gate (GRAPHGATE#<household>). Permanent: your statement that at least
// two offline copies are made and verified. A temporary exception (while
// those copies can't be made): two ready keys, at least one of whose backup
// copies passed a recovery check within BACKUP_FRESH_MS (the owner's choice,
// 12 Dec 2026: the other key's own device is its copy for the duration), for
// at most EXCEPTION_MAX_DAYS; it
// never counts as offline copies, which stay outstanding, and it stops
// letting imports through at its expiry.
const EXCEPTION_MAX_DAYS = 14, BACKUP_FRESH_MS = 24 * 3600e3;
const isException = g => g?.mode === "temporary-exception";
const gateOpen = (g, now = Date.now()) => !!g?.open && (!isException(g) || now < Date.parse(g.expiresAt));
function exceptionReady(st, readinessOut, now = Date.now()) {
  const ready = readinessOut.keys.filter(k => k.possession && k.recovery && k.complete);
  const missing = ready.filter(k => !(now - Date.parse(st.keys[k.rkid]?.backupVerifiedAt || 0) <= BACKUP_FRESH_MS));
  return { ok: readinessOut.ok && missing.length < ready.length, keys: ready.map(k => ({ rkid: k.rkid, label: k.label, backupVerifiedAt: st.keys[k.rkid]?.backupVerifiedAt || null })),
    missing: missing.map(k => k.rkid) };
}
// Reminders due for an open exception: 3 days and 1 day before, and at expiry
// (each once; `sent` lists those already sent).
function remindersDue(g, now = Date.now(), sent = g?.reminders || []) {
  if (!isException(g) || !g.open) return [];
  const left = Date.parse(g.expiresAt) - now;
  return [["3-days", left <= 3 * 86400e3], ["1-day", left <= 86400e3], ["expired", left <= 0]].filter(([id, due]) => due && !sent.includes(id)).map(([id]) => id);
}

module.exports = { MAX_ACTIVE, effective, list, active, domain, register, issue, answer, revoke, replacementsDue, readiness,
  EXCEPTION_MAX_DAYS, BACKUP_FRESH_MS, isException, gateOpen, exceptionReady, remindersDue };
