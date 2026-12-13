// Envelope encryption for the graph's protected content (Phase 3 Stage
// 3.0b). One key-encryption key (KEK: one KMS key, never one per entity)
// wraps a data-encryption key (DEK) per erasure unit (an entity or a
// relationship) and a versioned lookup key for blind indexes. Each key is
// also wrapped, separately, to every active offline recovery key of the
// owner (X25519; one per device, each made on that device), so a
// replacement AWS account can recover with any one of them, without this
// account's KMS.
//
// Key table (tripdeck-graph-keys; point-in-time recovery only, never in the
// long-term exports; a daily escrow export kept 35 days):
//   DEK#<unit>      { unit, kek: wrapped, recovery: [wrapped per recovery key], createdAt }
//   LOOKUP#<scope>#<v> { version, kek, recovery, createdAt, retiredAt? }: one lookup
//                   key line per household (scope)
//
// Erasure deletes a unit's DEK here at once (access denied); the key is
// gone for good only when no copy of it can remain (erasure.js decides
// that). The loader refuses any unit or lookup version the erasure ledger
// names, whatever a restored table holds.
const crypto = require("crypto");

const b64 = b => Buffer.from(b).toString("base64");
const unb64 = s => Buffer.from(s, "base64");

// AES-256-GCM with associated data binding the ciphertext to its unit.
function seal(key, plain, aad) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", key, iv);
  c.setAAD(Buffer.from(aad));
  const ct = Buffer.concat([c.update(plain), c.final()]);
  return { iv: b64(iv), ct: b64(ct), tag: b64(c.getAuthTag()) };
}
function open(key, s, aad) {
  const d = crypto.createDecipheriv("aes-256-gcm", key, unb64(s.iv));
  d.setAAD(Buffer.from(aad));
  d.setAuthTag(unb64(s.tag));
  return Buffer.concat([d.update(unb64(s.ct)), d.final()]);
}

// To the recovery key: ephemeral X25519, HKDF-SHA256, AES-256-GCM.
const recoveryKeyId = publicKeyB64 => crypto.createHash("sha256").update(publicKeyB64).digest("hex").slice(0, 16);
// A public key as LifeDeck stores it (base64 SPKI DER), from that or a PEM;
// only X25519 keys are accepted.
function normalizePublicKey(text) {
  const b = String(text || "").replace(/-----(BEGIN|END) PUBLIC KEY-----/g, "").replace(/\s+/g, "");
  let k;
  try { k = crypto.createPublicKey({ key: unb64(b), format: "der", type: "spki" }); } catch { throw Object.assign(new Error("not a public key"), { status: 400 }); }
  if (k.asymmetricKeyType !== "x25519") throw Object.assign(new Error("not an X25519 public key"), { status: 400 });
  return b64(k.export({ format: "der", type: "spki" }));
}
const publicKeyIdOf = privateKey => recoveryKeyId(b64(crypto.createPublicKey(privateKey).export({ format: "der", type: "spki" })));
// The wraps on a key item: one per recovery key (an older item has one, not in a list).
const wrapsOf = it => it?.recovery?.S ? [].concat(JSON.parse(it.recovery.S)) : [];
function recoveryWrap(publicKeyB64, secret, aad) {
  const pub = crypto.createPublicKey({ key: unb64(publicKeyB64), format: "der", type: "spki" });
  const eph = crypto.generateKeyPairSync("x25519");
  const shared = crypto.diffieHellman({ privateKey: eph.privateKey, publicKey: pub });
  const k = Buffer.from(crypto.hkdfSync("sha256", shared, Buffer.alloc(0), Buffer.from(`lifedeck-recovery|${aad}`), 32));
  return { epk: b64(eph.publicKey.export({ format: "der", type: "spki" })), rkid: recoveryKeyId(publicKeyB64), ...seal(k, secret, aad) };
}
function recoveryUnwrap(privateKey, w, aad) {
  const shared = crypto.diffieHellman({ privateKey, publicKey: crypto.createPublicKey({ key: unb64(w.epk), format: "der", type: "spki" }) });
  const k = Buffer.from(crypto.hkdfSync("sha256", shared, Buffer.alloc(0), Buffer.from(`lifedeck-recovery|${aad}`), 32));
  return open(k, w, aad);
}

// kek: { id, wrap(buf, context) -> string, unwrap(string, context) -> buf }
// (KMS Encrypt/Decrypt with an encryption context in production).
// erased: async () => Set of unit ids and "lookup:<scope>:<v>" the ledger names.
// recoveryPublicKey: one key, a list, or an async function giving the active list.
function keyring({ dynamo, table, kek, recoveryPublicKey, erased, scope = "default", cmds, now = () => new Date().toISOString(), ttlMs = 5 * 60000 }) {
  const { GetItemCommand, PutItemCommand, DeleteItemCommand, QueryCommand, ScanCommand } = cmds || require("@aws-sdk/client-dynamodb");
  const cache = new Map();
  const get = async k => (await dynamo.send(new GetItemCommand({ TableName: table, Key: { K: { S: k } }, ConsistentRead: true }))).Item || null;
  const refused = async id => (await erased()).has(id);
  const recoveryKeys = async () => [].concat(typeof recoveryPublicKey === "function" ? await recoveryPublicKey() : recoveryPublicKey || []).filter(Boolean);

  async function wrapAndStore(k, id, secret, extra) {
    const pubs = await recoveryKeys();
    if (!pubs.length) throw Object.assign(new Error("no recovery key configured: keys can't be created without their offline escrow"), { status: 409 });
    const item = { K: { S: k }, id: { S: id }, kek: { S: await kek.wrap(secret, { unit: id }) }, kekId: { S: kek.id },
      recovery: { S: JSON.stringify(pubs.map(p => recoveryWrap(p, secret, id))) }, createdAt: { S: now() }, ...extra };
    await dynamo.send(new PutItemCommand({ TableName: table, Item: item, ConditionExpression: "attribute_not_exists(K)" }));
  }

  // The unit's data key, made on first use; refused once the ledger names it.
  async function dataKey(unit, { create = false } = {}) {
    if (await refused(unit)) throw Object.assign(new Error(`${unit} is erased`), { status: 410, erased: true });
    const c = cache.get(unit);
    if (c && c.at > Date.now() - ttlMs) return c.key;
    let it = await get(`DEK#${unit}`);
    if (!it && create) {
      try { await wrapAndStore(`DEK#${unit}`, unit, crypto.randomBytes(32), {}); }
      catch (err) { if (err.name !== "ConditionalCheckFailedException") throw err; }
      it = await get(`DEK#${unit}`);
    }
    if (!it) throw Object.assign(new Error(`no key for ${unit}`), { status: 410, erased: true });
    const key = await kek.unwrap(it.kek.S, { unit });
    cache.set(unit, { key, at: Date.now() });
    return key;
  }
  const sealFor = async (unit, obj) => ({ unit, ...seal(await dataKey(unit, { create: true }), Buffer.from(JSON.stringify(obj)), unit) });
  // Content whose key is gone reads as null: that is what erasure means.
  async function openFor(sealed) {
    try { return JSON.parse(open(await dataKey(sealed.unit), sealed, sealed.unit).toString()); }
    catch (err) { if (err.erased) return null; throw err; }
  }

  // Lookup keys: versioned; the newest active one indexes new values, every
  // active one is tried when resolving, so a rotation loses no match.
  async function lookupVersions() {
    const out = [];
    let ExclusiveStartKey;
    do {
      const r = await dynamo.send(new ScanCommand({ TableName: table, ExclusiveStartKey, ConsistentRead: true }));
      out.push(...(r.Items || []).filter(it => it.K.S.startsWith(`LOOKUP#${scope}#`)));
      ExclusiveStartKey = r.LastEvaluatedKey;
    } while (ExclusiveStartKey);
    const bad = await erased();
    return out.filter(it => !it.retiredAt && !bad.has(`lookup:${scope}:${it.version.N}`)).map(it => Number(it.version.N)).sort((a, b) => b - a);
  }
  async function lookupKey(version) {
    const id = `lookup:${scope}:${version}`;
    if (await refused(id)) throw Object.assign(new Error(`lookup key ${version} is destroyed`), { status: 410 });
    const c = cache.get(id);
    if (c && c.at > Date.now() - ttlMs) return c.key;
    const it = await get(`LOOKUP#${scope}#${version}`);
    if (!it) throw Object.assign(new Error(`no lookup key ${version}`), { status: 410 });
    const key = await kek.unwrap(it.kek.S, { unit: id });
    cache.set(id, { key, at: Date.now() });
    return key;
  }
  async function newLookupVersion() {
    const v = ((await lookupVersions())[0] || 0) + 1;
    await wrapAndStore(`LOOKUP#${scope}#${v}`, `lookup:${scope}:${v}`, crypto.randomBytes(32), { version: { N: String(v) } });
    return v;
  }
  const blindIndex = async (version, ns, value) => crypto.createHmac("sha256", await lookupKey(version)).update(`${ns}\u0000${value}`).digest("base64url").slice(0, 32);
  async function retireLookup(version) {
    const it = await get(`LOOKUP#${scope}#${version}`);
    if (it) await dynamo.send(new PutItemCommand({ TableName: table, Item: { ...it, retiredAt: { S: now() } } }));
  }

  // Access denial: the key is deleted here at once. Copies in point-in-time
  // recovery and the escrow remain until the window passes (erasure.js).
  async function deny(ids) {
    for (const id of ids) {
      cache.delete(id);
      const k = id.startsWith("lookup:") ? `LOOKUP#${id.slice(7).replace(":", "#")}` : `DEK#${id}`;
      await dynamo.send(new DeleteItemCommand({ TableName: table, Key: { K: { S: k } } }));
    }
  }
  const forget = () => cache.clear();

  const lookupUnit = v => `lookup:${scope}:${v}`;
  return { dataKey, sealFor, openFor, lookupVersions, lookupKey, newLookupVersion, blindIndex, retireLookup, deny, forget, lookupUnit };
}

// A KMS-backed KEK (production).
function kmsKek({ kms, keyId, cmds }) {
  const { EncryptCommand, DecryptCommand } = cmds || require("@aws-sdk/client-kms");
  return { id: keyId,
    wrap: async (buf, context) => b64((await kms.send(new EncryptCommand({ KeyId: keyId, Plaintext: buf, EncryptionContext: context }))).CiphertextBlob),
    unwrap: async (s, context) => Buffer.from((await kms.send(new DecryptCommand({ KeyId: keyId, CiphertextBlob: unb64(s), EncryptionContext: context }))).Plaintext) };
}
// A local KEK (tests, and a replacement account's recovery before its KMS key exists).
function localKek(key = crypto.randomBytes(32), id = "local") {
  return { id, wrap: async (buf, ctx) => JSON.stringify(seal(key, buf, JSON.stringify(ctx))), unwrap: async (s, ctx) => open(key, JSON.parse(s), JSON.stringify(ctx)) };
}

// Recovery into a replacement account (or from the escrow, offline): the
// escrowed key items, unwrapped with ONE of the owner's offline private keys
// (its own wrap, chosen by key id), re-wrapped under the new account's KEK
// and recovery keys. Every unit and lookup version the erasure ledger names
// is refused, whatever the escrow still holds, so recovery can never bring an
// erased key back. An item with no wrap for this key is reported missing.
// items: key-table items as exported (DynamoDB JSON); refused: Set.
async function recoverFromEscrow({ items, privateKey, refused, newKek, newRecoveryPublicKey = null }) {
  const recovered = [], refusedIds = [], failed = [], missing = [];
  const rkid = publicKeyIdOf(privateKey);
  const newPubs = [].concat(newRecoveryPublicKey || []);
  for (const it of items) {
    const id = it.id.S;
    if (refused.has(id)) { refusedIds.push(id); continue; }
    const w = wrapsOf(it).find(x => x.rkid === rkid);
    if (!w) { missing.push(id); continue; }
    try {
      const secret = recoveryUnwrap(privateKey, w, id);
      recovered.push({ ...it, kek: { S: await newKek.wrap(secret, { unit: id }) }, kekId: { S: newKek.id },
        ...(newPubs.length ? { recovery: { S: JSON.stringify(newPubs.map(p => recoveryWrap(p, secret, id))) } } : {}) });
      secret.fill(0);
    } catch (err) { failed.push({ id, why: err.message }); }
  }
  return { recoveryKeyId: rkid, recovered, refused: refusedIds, failed, missing };
}

// The re-wrap (inside AWS, in the Lambda): every live key item in the
// owner's recovery domain (it has a wrap for one of `domain`'s key ids) is
// given a wrap for each active recovery key it lacks, and loses the wraps of
// revoked keys. The data key is unwrapped by the KEK in memory only, never
// logged or returned, and zeroed after. Never for an erased unit: the ledger
// is consulted, and a write only replaces an item that still exists exactly
// as it was read, so a key deleted meanwhile is never written back. An item
// is never left without a wrap. dryRun: coverage only.
// -> counts, and per active key the items it covers.
async function rewrapRecovery({ dynamo, table, kek, cmds, active = [], revoked = [], domain, refused, dryRun = false }) {
  const { ScanCommand, UpdateItemCommand } = cmds || require("@aws-sdk/client-dynamodb");
  const activeIds = active.map(recoveryKeyId), gone = new Set(revoked), inDomain = new Set([...(domain || []), ...activeIds]);
  const out = { scanned: 0, inDomain: 0, otherDomain: 0, erasedSkipped: 0, complete: 0, rewrapped: 0, stripped: 0, wouldChange: 0, failed: [],
    coverage: Object.fromEntries(activeIds.map(k => [k, 0])) };
  let ExclusiveStartKey;
  do {
    const r = await dynamo.send(new ScanCommand({ TableName: table, ExclusiveStartKey, ConsistentRead: true }));
    for (const it of r.Items || []) {
      out.scanned++;
      const id = it.id?.S, ws = wrapsOf(it);
      if (!id || !ws.some(w => inDomain.has(w.rkid))) { out.otherDomain++; continue; }
      if (refused.has(id)) { out.erasedSkipped++; continue; }
      out.inDomain++;
      const kept = ws.filter(w => !gone.has(w.rkid));
      const need = active.filter((p, i) => !kept.some(w => w.rkid === activeIds[i]));
      const strip = kept.length < ws.length;
      if (!need.length && !strip) { out.complete++; for (const w of ws) if (w.rkid in out.coverage) out.coverage[w.rkid]++; continue; }
      if (dryRun) { out.wouldChange++; for (const w of kept) if (w.rkid in out.coverage) out.coverage[w.rkid]++; continue; }
      try {
        let added = [];
        if (need.length) {
          const secret = await kek.unwrap(it.kek.S, { unit: id });
          added = need.map(p => recoveryWrap(p, secret, id));
          secret.fill(0);
        }
        const next = [...kept, ...added];
        if (!next.length) { out.failed.push({ id, why: "would leave no recovery wrap" }); continue; }
        await dynamo.send(new UpdateItemCommand({ TableName: table, Key: { K: it.K }, UpdateExpression: "SET recovery = :n",
          ConditionExpression: "attribute_exists(K) AND recovery = :o", ExpressionAttributeValues: { ":n": { S: JSON.stringify(next) }, ":o": it.recovery } }));
        if (added.length) out.rewrapped++;
        if (strip) out.stripped++;
        for (const w of next) if (w.rkid in out.coverage) out.coverage[w.rkid]++;
      } catch (err) { out.failed.push({ id, why: err.name === "ConditionalCheckFailedException" ? "changed or deleted meanwhile; next run" : err.message }); }
    }
    ExclusiveStartKey = r.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return out;
}

// A check that a recovery key works: a secret wrapped to it exactly as data
// keys are, and the fingerprint of that secret, which only someone who can
// open the wrap can compute (lifedeck_verify.py, on the device).
const checkFingerprint = secret => crypto.createHash("sha256").update(Buffer.concat([Buffer.from("lifedeck-recovery-check|"), secret])).digest("hex").slice(0, 16);
const fingerprintHash = fp => crypto.createHash("sha256").update(`lifedeck-recovery-answer|${String(fp).trim().toLowerCase()}`).digest("hex");
// From an existing wrap (a live key item's) or a fresh one.
function challengeOf(wrap, unit, secret) {
  const pem = `-----BEGIN PUBLIC KEY-----\n${wrap.epk.match(/.{1,64}/g).join("\n")}\n-----END PUBLIC KEY-----\n`;
  return { challenge: { format: "lifedeck-recovery-check/1", rkid: wrap.rkid, unit, epkPem: pem, wrap: { epk: wrap.epk, iv: wrap.iv, ct: wrap.ct, tag: wrap.tag } },
    answerHash: fingerprintHash(checkFingerprint(secret)) };
}
function challengeFor(publicKeyB64, unit, secret = crypto.randomBytes(32)) {
  const c = challengeOf(recoveryWrap(publicKeyB64, secret, unit), unit, secret);
  secret.fill(0);
  return c;
}

module.exports = { seal, open, recoveryWrap, recoveryUnwrap, recoveryKeyId, normalizePublicKey, publicKeyIdOf, wrapsOf, keyring, kmsKek, localKek, recoverFromEscrow,
  rewrapRecovery, checkFingerprint, fingerprintHash, challengeOf, challengeFor };
