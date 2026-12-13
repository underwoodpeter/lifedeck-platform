// Protected values in ordinary responses (FUTURE_ARCHITECTURE.md §18.17).
// Pure. Two classes, kept apart:
//   - hardware identifiers (serial numbers, IMEI, ICCID, VIN, MAC addresses):
//     sensitive, not secrets; shown as ••••1234 (the last four);
//   - authentication secrets (passwords, PINs, door and gate codes, Wi-Fi
//     passwords, recovery codes; anything in an access record but where it
//     is): shown as •••••• with nothing of the value.
// Stored records are never changed by masking: it applies to what the API
// returns (records, search, sharing, the calendar feed, Inbox previews) and
// to every prompt (llm.js). restore() is the other half: a record sent back
// with masked values keeps the stored originals, so a masked value can never
// overwrite one. Backups and migration exports read the tables directly and
// stay lossless.
const MARK = "••••";
const SECRET_TOKEN = "••••••";
const luhn = d => { let s = 0; for (let i = 0; i < d.length; i++) { let x = Number(d[d.length - 1 - i]); if (i % 2) { x *= 2; if (x > 9) x -= 9; } s += x; } return s % 10 === 0; };

// Identifiers in text: [kind, regex, which group is the value, accept].
const IDENTIFIERS = [
  ["mac", /\b(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}\b/gi, 0],
  ["iccid", /\b89\d{17,18}\b/g, 0],
  ["imei", /\b\d{15}\b/g, 0, v => luhn(v)],
  ["vin", /\b[A-HJ-NPR-Z0-9]{17}\b/g, 0, v => /\d/.test(v) && /[A-Z]/.test(v)],
  ["serial", /\b(?:s\/n|serial(?: no\.?| number)?)\s*[:#]?\s*([A-Z0-9][A-Z0-9-]{4,})/gi, 1],
];
// Secrets written inline ("door code: 4321", "Wi-Fi password is …").
const INLINE_SECRET = /\b(password|passcode|pass code|passphrase|pin|wi-?fi password|door code|gate code|alarm code|lock code|garage code|access code|recovery code)(\s*(?:is|[:=-])\s*)([^\s,;]+)/gi;
// Fields that are secrets whatever they hold.
const SECRET_FIELD = /^(password|passcode|passphrase|pin|wifi_?password|wifiPassword|door_?code|gate_?code|alarm_?code|lock_?code|garage_?code|access_?code|security_?code|recovery_?codes?)$/i;
// Fields never masked: ids, references, types, dates, media keys.
const SKIP_FIELD = /^(id|type|kind|_saved|_masked|_v|_create|_restore|createdAt|updatedAt|extracted_at|created_at|yearColor|images?|imageKeys?|sourceImageKey|sourceImageUrl|recordIds|travelerId|.*Id|.*Ids|.*Url|.*Key|url|href|date|.*Date|.*At)$/;
// In an access record, only these say where it is; everything else is a secret.
const ACCESS_PLAIN = new Set(["system", "where", "spot", "is"]);
const last4 = v => String(v).replace(/[^0-9a-z]/gi, "").slice(-4);

// One string: { text, found: [{ kind, original, token }] } in order of appearance.
function maskText(s) {
  if (typeof s !== "string" || !s) return { text: s, found: [] };
  const hits = [];
  for (const [kind, re, group, ok] of IDENTIFIERS) for (const m of s.matchAll(re)) {
    const value = m[group]; if (ok && !ok(value)) continue;
    const start = m.index + (group ? m[0].indexOf(value) : 0);
    hits.push({ kind, start, end: start + value.length, original: value, token: `${MARK}${last4(value)}` });
  }
  for (const m of s.matchAll(INLINE_SECRET)) { const start = m.index + m[1].length + m[2].length; hits.push({ kind: "secret", start, end: start + m[3].length, original: m[3], token: SECRET_TOKEN }); }
  // Earliest first; an overlap keeps the earlier, longer match.
  hits.sort((a, b) => a.start - b.start || b.end - a.end);
  const kept = [];
  for (const h of hits) if (!kept.length || h.start >= kept[kept.length - 1].end) kept.push(h);
  let out = "", at = 0;
  for (const h of kept) { out += s.slice(at, h.start) + h.token; at = h.end; }
  return { text: out + s.slice(at), found: kept.map(({ kind, original, token }) => ({ kind, original, token })) };
}

// How one value at one path of a record is shown. ctx: { access } (the
// record is an access note).
function maskValue(key, value, ctx, path) {
  if (typeof value !== "string" || !value) return { text: value, found: [] };
  if (SECRET_FIELD.test(key) || (ctx.access && path[0] === "fields" && !ACCESS_PLAIN.has(key)) || (ctx.access && key === "body"))
    return { text: SECRET_TOKEN, found: [{ kind: "secret", original: value, token: SECRET_TOKEN }] };
  if (key === "serial" && path[0] === "fields") return { text: `${MARK}${last4(value)}`, found: [{ kind: "serial", original: value, token: `${MARK}${last4(value)}` }] };
  if (SKIP_FIELD.test(key)) return { text: value, found: [] };
  return maskText(value);
}

// A record as an ordinary response shows it, with _masked listing what was
// masked ({ path, kind }) so the interface can offer a reveal.
function maskRecord(rec) {
  if (!rec || typeof rec !== "object") return rec;
  const ctx = { access: rec.type === "note" && rec.kind === "access" };
  const masked = [];
  const walk = (v, path) => {
    if (Array.isArray(v)) return v.map((x, i) => walk(x, [...path, i]));
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).filter(([k]) => k !== "_masked").map(([k, x]) => [k, walk(x, [...path, k])]));
    if (typeof v !== "string") return v;
    const key = String(path[path.length - 1] ?? "");
    const m = maskValue(key, v, ctx, path);
    if (m.found.length) masked.push({ path: path.join("."), kind: m.found[0].kind === "secret" || m.found.every(f => f.kind === "secret") ? "secret" : "identifier" });
    return m.text;
  };
  const out = walk(rec, []);
  return masked.length ? { ...out, _masked: masked } : out;
}
const maskRecords = list => (list || []).map(maskRecord);

class MaskedWrite extends Error { constructor(path) { super(`a protected value at ${path} can't be saved masked: reveal it first, or type the new value`); this.status = 409; this.path = path; } }
// What to store when a record comes back: every masked value the client
// didn't change becomes the stored original again; masked tokens inside an
// edited text are put back in order; a token that can't be traced to the
// stored value is refused. Anything else is the client's explicit change.
function restore(incoming, stored) {
  if (!incoming || typeof incoming !== "object") return incoming;
  const ctx = { access: (stored || incoming).type === "note" && (stored || incoming).kind === "access" };
  const walk = (inc, st, path) => {
    if (Array.isArray(inc)) return inc.map((x, i) => walk(x, Array.isArray(st) ? st[i] : undefined, [...path, i]));
    if (inc && typeof inc === "object") return Object.fromEntries(Object.entries(inc).filter(([k]) => k !== "_masked").map(([k, x]) => [k, walk(x, st && typeof st === "object" ? st[k] : undefined, [...path, k])]));
    if (typeof inc !== "string" || !inc.includes(MARK)) return inc;
    if (typeof st !== "string") throw new MaskedWrite(path.join("."));
    const m = maskValue(String(path[path.length - 1] ?? ""), st, ctx, path);
    if (inc === m.text) return st;                         // unchanged
    let out = inc;
    for (const f of m.found) { const i = out.indexOf(f.token); if (i >= 0) out = out.slice(0, i) + f.original + out.slice(i + f.token.length); }
    if (out.includes(MARK)) throw new MaskedWrite(path.join("."));
    return out;
  };
  return walk(incoming, stored, []);
}

// Tokens in a text put back from what was masked (in order of appearance);
// tokens with no original stay masked. For a model's answer that becomes
// your record: the model saw only the tokens, the record keeps your values.
function restoreTokens(text, found) {
  if (typeof text !== "string" || !found?.length) return text;
  let out = text;
  const used = new Set();
  for (let i = 0; i < found.length; i++) {
    const at = out.indexOf(found[i].token);
    if (at < 0 || used.has(i)) continue;
    out = out.slice(0, at) + found[i].original + out.slice(at + found[i].token.length);
    used.add(i);
  }
  return out;
}

// Whether restore() put any original back (only then must the write be
// conditional on the record being unchanged since it was read).
function restoredAny(incoming, out) { return JSON.stringify(incoming).includes(MARK) && !JSON.stringify(out).includes(MARK); }

// Values masked in one source record (an Inbox email), put back into a
// request made from it: each token only from that source, each original
// used once, in order; anything untraceable refused. Never another record's.
function restoreFromSource(obj, source) {
  const pool = [];
  const collect = v => { if (typeof v === "string") pool.push(...maskText(v).found); else if (v && typeof v === "object") for (const x of Object.values(v)) collect(x); };
  collect(source || {});
  const used = new Set();
  const fix = v => {
    if (Array.isArray(v)) return v.map(fix);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fix(x)]));
    if (typeof v !== "string" || !v.includes(MARK)) return v;
    let out = v;
    for (let i = 0; i < pool.length; i++) { if (used.has(i)) continue; const at = out.indexOf(pool[i].token); if (at >= 0) { out = out.slice(0, at) + pool[i].original + out.slice(at + pool[i].token.length); used.add(i); } }
    return out;
  };
  const fixed = fix(obj);
  if (JSON.stringify(fixed).includes(MARK)) throw new MaskedWrite("a value from this email");
  return fixed;
}

// The original at a path (for the owner's reveal), and what kind it is;
// null when nothing there is protected.
function revealAt(rec, path) {
  const parts = String(path || "").split(".").filter(Boolean).map(p => /^\d+$/.test(p) ? Number(p) : p);
  let v = rec; for (const p of parts) v = v?.[p];
  if (typeof v !== "string") return null;
  const m = maskValue(String(parts[parts.length - 1] ?? ""), v, { access: rec?.type === "note" && rec?.kind === "access" }, parts);
  return m.found.length ? { value: v, kind: m.found.every(f => f.kind === "secret") ? "secret" : "identifier" } : null;
}

// Identifier kinds and counts in a text (never values): the exposure
// assessment and the item plan use the same detector.
function identifiersIn(text) {
  const out = {};
  for (const f of maskText(String(text || "")).found) { const k = f.kind === "serial" ? "serialLabel" : f.kind; if (k !== "secret") out[k] = (out[k] || 0) + 1; }
  return out;
}

module.exports = { MARK, SECRET_TOKEN, maskText, maskRecord, maskRecords, restore, restoreTokens, restoredAny, restoreFromSource, revealAt, identifiersIn, MaskedWrite };
