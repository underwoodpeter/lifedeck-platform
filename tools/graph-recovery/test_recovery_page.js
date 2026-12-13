// node --test tools/graph-recovery/test_recovery_page.js -- the in-app
// recovery-key page (app/public/recovery/key.html): its keys are what
// OpenSSL and the command-line tools read, its check answers are what
// LifeDeck expects, a key it makes recovers LifeDeck's wraps with neither
// LifeDeck nor its AWS account, and it can't reach the network or keep
// anything. Synthetic keys and passphrases only. Needs OpenSSL 1.1.1+.
const test = require("node:test");
const assert = require("node:assert");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const vm = require("vm");
const { execFileSync } = require("child_process");
const kr = require("../../cdk/lambda/keyring");
const { PAGE, policy, metaOf } = require("./csp");

const html = fs.readFileSync(PAGE, "utf8");
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
// The page's own code, run as the browser would (WebCrypto, no document).
const page = (() => { const ctx = { crypto: globalThis.crypto, TextEncoder, TextDecoder, btoa, atob, Uint8Array, console }; ctx.globalThis = ctx; vm.runInNewContext(script, ctx); return ctx.LifeDeckRecovery; })();

const OPENSSL = ["/opt/homebrew/bin/openssl", "/opt/homebrew/opt/openssl@3/bin/openssl", "/usr/local/opt/openssl/bin/openssl"].find(p => fs.existsSync(p));
// stdin closed: OpenSSL 4 ignores -passin when stdin is an empty pipe.
const ssl = (args, env = {}) => execFileSync(OPENSSL, args, { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "ldrk-"));
const PASS = "synthetic passphrase for tests only";
const spkiB64 = pem => pem.replace(/-----[^-]+-----|\s/g, "");

test("a key made by the page is read by OpenSSL, with the same public key and id", { skip: !OPENSSL && "needs OpenSSL" }, async () => {
  const made = await page.createKey(PASS);
  assert.match(made.file, /^-----BEGIN ENCRYPTED PRIVATE KEY-----\n/);
  const d = tmp(), f = path.join(d, "k.pem");
  fs.writeFileSync(f, made.file);
  const pub = ssl(["pkey", "-in", f, "-passin", "env:TP", "-pubout"], { TP: PASS }).toString();
  assert.equal(spkiB64(pub), made.publicKey);
  assert.equal(made.rkid, kr.recoveryKeyId(made.publicKey));
  const info = ssl(["asn1parse", "-in", f]).toString();
  assert.match(info, /PBES2/); assert.match(info, /hmacWithSHA256/); assert.match(info, /aes-256-cbc/);
  assert.match(info, /:093A80|:0927C0/i, "600,000 PBKDF2 iterations");
  assert.throws(() => ssl(["pkey", "-in", f, "-passin", "pass:wrong passphrase", "-pubout"]));
});

test("the page opens a key OpenSSL made (the Mac and a-Shell procedure), and refuses a wrong passphrase", { skip: !OPENSSL && "needs OpenSSL" }, async () => {
  const d = tmp(), raw = path.join(d, "raw.pem"), f = path.join(d, "k.pem");
  ssl(["genpkey", "-algorithm", "X25519", "-out", raw]);
  ssl(["pkcs8", "-topk8", "-in", raw, "-v2", "aes-256-cbc", "-v2prf", "hmacWithSHA256", "-iter", "100000", "-passout", "env:TP", "-out", f], { TP: PASS });
  const pub = spkiB64(ssl(["pkey", "-in", raw, "-pubout"]).toString());
  const key = await page.openKey(fs.readFileSync(f, "utf8"), PASS);
  assert.equal(key.publicKey, pub);
  assert.equal(key.privateKey.extractable, false);
  await assert.rejects(page.openKey(fs.readFileSync(f, "utf8"), "wrong passphrase"), /wrong passphrase/);
  await assert.rejects(page.openKey(fs.readFileSync(f, "utf8"), ""), /passphrase/);
  await assert.rejects(page.openKey(ssl(["pkey", "-in", raw, "-pubout"]).toString(), PASS), /public key, not the private key/);
  // OpenSSL's own default encryption (genpkey -aes256) reads too.
  const g = path.join(d, "g.pem");
  ssl(["genpkey", "-algorithm", "X25519", "-aes256", "-pass", "env:TP", "-out", g], { TP: PASS });
  assert.equal((await page.openKey(fs.readFileSync(g, "utf8"), PASS)).rkid, kr.recoveryKeyId(spkiB64(ssl(["pkey", "-in", g, "-passin", "env:TP", "-pubout"], { TP: PASS }).toString())));
});

test("the page answers LifeDeck's possession and recovery checks, and only for its own key", async () => {
  const made = await page.createKey(PASS);
  const key = await page.openKey(made.file, PASS);
  // possession: a fresh secret wrapped to the key (pending.js challengeRecoveryKey)
  const c = kr.challengeFor(made.publicKey, `check:possession:${made.rkid}:1`);
  const answer = await page.answerCheck(JSON.parse(JSON.stringify(c.challenge)), key);
  assert.equal(kr.fingerprintHash(answer), c.answerHash);
  // recovery: a live data key's own wrap
  const secret = crypto.randomBytes(32), unit = `canary:${made.rkid}:2026-12-12T00:00:00Z`;
  const r = kr.challengeOf(kr.recoveryWrap(made.publicKey, secret, unit), unit, secret);
  assert.equal(kr.fingerprintHash(await page.answerCheck(r.challenge, key)), r.answerHash);
  // another key's check, or a tampered one, is refused
  const other = await page.createKey(PASS);
  const theirs = kr.challengeFor(other.publicKey, "check:possession:x:1").challenge;
  await assert.rejects(page.answerCheck(theirs, key), /this check is for key/);
  const bent = JSON.parse(JSON.stringify(c.challenge)); bent.unit = "check:possession:other";
  await assert.rejects(page.answerCheck(bent, key), /doesn't open/);
  await assert.rejects(page.answerCheck({ format: "something else" }, key), /isn't a LifeDeck recovery check/);
});

test("a key the page made recovers LifeDeck's data keys with only OpenSSL or Node: no LifeDeck page, no AWS", { skip: !OPENSSL && "needs OpenSSL" }, async () => {
  const made = await page.createKey(PASS);
  const d = tmp(), f = path.join(d, "k.pem");
  fs.writeFileSync(f, made.file);
  // The escrow as recover.js reads it from a long-term export: wraps to this key.
  const dek = crypto.randomBytes(32), unit = "graph:household:entity:ent_1";
  const wrap = kr.recoveryWrap(made.publicKey, dek, unit);
  // Node alone (tools/graph-recovery/recover.js opens the key this way)
  const privateKey = crypto.createPrivateKey({ key: fs.readFileSync(f), passphrase: PASS });
  assert.ok(kr.recoveryUnwrap(privateKey, wrap, unit).equals(dek));
  // OpenSSL alone: the X25519 exchange, then the wrap's HKDF and AES-GCM by hand
  const epk = path.join(d, "epk.pem");
  fs.writeFileSync(epk, `-----BEGIN PUBLIC KEY-----\n${wrap.epk}\n-----END PUBLIC KEY-----\n`);
  const shared = ssl(["pkeyutl", "-derive", "-inkey", f, "-passin", "env:TP", "-peerkey", epk], { TP: PASS });
  const k = Buffer.from(crypto.hkdfSync("sha256", shared, Buffer.alloc(0), Buffer.from(`lifedeck-recovery|${unit}`), 32));
  const dc = crypto.createDecipheriv("aes-256-gcm", k, Buffer.from(wrap.iv, "base64"));
  dc.setAAD(Buffer.from(unit)); dc.setAuthTag(Buffer.from(wrap.tag, "base64"));
  assert.ok(Buffer.concat([dc.update(Buffer.from(wrap.ct, "base64")), dc.final()]).equals(dek));
});

test("a backup copy is the same key under its own passphrase, read by OpenSSL and answering LifeDeck's check", { skip: !OPENSSL && "needs OpenSSL" }, async () => {
  const made = await page.createKey(PASS), BACKUP = "a different synthetic backup passphrase";
  const b = await page.reencryptKey(made.file, PASS, BACKUP);
  assert.equal(b.rkid, made.rkid);
  await assert.rejects(page.openKey(b.file, PASS), /wrong passphrase/);
  await assert.rejects(page.reencryptKey(made.file, PASS, PASS), /its own passphrase/);
  await assert.rejects(page.reencryptKey(made.file, "wrong passphrase", BACKUP), /wrong passphrase/);
  const f = path.join(tmp(), "b.pem"); fs.writeFileSync(f, b.file);
  assert.equal(spkiB64(ssl(["pkey", "-in", f, "-passin", "env:TP", "-pubout"], { TP: BACKUP }).toString()), made.publicKey);
  const secret = crypto.randomBytes(32), unit = `canary:${made.rkid}:backup`;
  const c = kr.challengeOf(kr.recoveryWrap(made.publicKey, secret, unit), unit, secret);
  assert.equal(kr.fingerprintHash(await page.answerCheck(c.challenge, await page.openKey(fs.readFileSync(f, "utf8"), BACKUP))), c.answerHash);
});

test("the Mac backup: passphrase chosen on the phone, copy made on the Mac, opened only in the tab that asked", { skip: !OPENSSL && "needs OpenSSL" }, async () => {
  const mb = require("./mac_backup"), MACPASS = "synthetic mac keychain passphrase", BACKUP = "synthetic backup passphrase from the phone";
  const mac = crypto.generateKeyPairSync("x25519");
  const keyPem = mac.privateKey.export({ type: "pkcs8", format: "pem", cipher: "aes-256-cbc", passphrase: MACPASS });
  const macId = kr.recoveryKeyId(mac.publicKey.export({ format: "der", type: "spki" }).toString("base64"));
  const sess = crypto.generateKeyPairSync("x25519"), sessPub = sess.publicKey.export({ format: "der", type: "spki" }).toString("base64");
  const now = { priv: sess.privateKey, session: kr.recoveryKeyId(sessPub) };
  // phone: the request carries the passphrase only sealed to the Mac's one-time key
  const req = await page.macBackupRequest(sessPub, BACKUP);
  assert.equal(req.session, now.session);
  assert.ok(!Buffer.from(req.text, "base64").toString().includes(BACKUP));
  // Mac: re-encrypted under the phone's passphrase, sealed back to the tab
  const r = mb.make(req.text, { keyPem, currentPassphrase: MACPASS, now });
  assert.equal(r.keyId, macId);
  assert.ok(!r.body.includes("PRIVATE KEY"), "the copy travels sealed");
  // phone: opens with the tab's key, then the backup passphrase opens the key
  const got = await page.macBackupOpen(r.body, req.tabKey, req.session);
  assert.equal((await page.openKey(got.pem, BACKUP)).rkid, macId);
  await assert.rejects(page.openKey(got.pem, MACPASS), /wrong passphrase/, "the copy isn't under the Mac's passphrase");
  const f = path.join(tmp(), "m.pem"); fs.writeFileSync(f, got.pem);
  assert.match(ssl(["asn1parse", "-in", f]).toString(), /:093A80|:0927C0/i, "600,000 iterations");
  assert.equal(spkiB64(ssl(["pkey", "-in", f, "-passin", "env:TP", "-pubout"], { TP: BACKUP }).toString()), mac.publicKey.export({ format: "der", type: "spki" }).toString("base64"));
  // another tab, another session, or a bent request: refused
  const other = await page.macBackupRequest(sessPub, BACKUP);
  await assert.rejects(page.macBackupOpen(r.body, other.tabKey, other.session), /doesn't open/);
  const elsewhere = crypto.generateKeyPairSync("x25519");
  assert.throws(() => mb.make(req.text, { keyPem, currentPassphrase: MACPASS, now: { priv: elsewhere.privateKey, session: "0000000000000000" } }), /another session/);
  const bent = JSON.parse(Buffer.from(req.text, "base64")); bent.seal.ct = Buffer.from("x").toString("base64");
  assert.throws(() => mb.make(Buffer.from(JSON.stringify(bent)).toString("base64"), { keyPem, currentPassphrase: MACPASS, now }));
  assert.throws(() => mb.make(req.text, { keyPem, currentPassphrase: "wrong", now }));
  // change_passphrase.js (the same code) refuses reusing the passphrase
  assert.throws(() => require("./change_passphrase").reencrypt(keyPem, MACPASS, MACPASS), /its own passphrase/);
});

test("the page can't reach the network or keep anything, and its CSP matches its code", () => {
  const p = policy(html);
  assert.equal(metaOf(html), p, "run: node tools/graph-recovery/csp.js --write");
  for (const d of ["default-src 'none'", "connect-src 'none'", "form-action 'none'", "base-uri 'none'", "object-src 'none'"]) assert.ok(p.includes(d), d);
  assert.doesNotMatch(p, /unsafe-|https?:|\*/);
  assert.equal((html.match(/<script/g) || []).length, 1, "one inline script, no others");
  assert.doesNotMatch(html, /<script[^>]+src=|<link[^>]+stylesheet|<iframe|<img[^>]+src="http|\sstyle="/);
  for (const banned of ["localStorage", "sessionStorage", "indexedDB", "document.cookie", "fetch(", "XMLHttpRequest", "WebSocket", "sendBeacon", "EventSource", "console.", "importScripts", "eval(", "new Function"])
    assert.ok(!script.includes(banned), `the page uses ${banned}`);
  assert.match(script, /addEventListener\("hashchange", \(\) => location\.reload\(\)\)/, "a new link in an open tab reloads the page");
  // Messages go only to the LifeDeck tab that opened it, same origin, and carry no private material.
  assert.match(script, /postMessage\(\{ type: "lifedeck-recovery", \.\.\.msg \}, location\.origin\)/);
  const sent = [...script.matchAll(/tell\((\{[^}]*\})\)/g)].map(m => m[1]);
  assert.deepEqual(sent, ['{ kind: "publicKey", publicKey: key.publicKey, rkid: key.rkid }', '{ kind: "answer", rkid: key.rkid, answer }']);
});
