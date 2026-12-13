#!/usr/bin/env node
// Re-encrypts a copy of the recovery private key under a new passphrase,
// for the offline copies. Nothing is printed but the key id; the key itself
// is never shown.
//
//   node change_passphrase.js IN_PEM OUT_PEM
//
// Asks for the current passphrase (or reads LIFEDECK_RECOVERY_PASSPHRASE),
// then the new one twice. OUT_PEM must not exist. The copy is a PKCS#8 PEM
// under PBES2 (PBKDF2-HMAC-SHA256, 600,000 iterations, AES-256-CBC), the
// format the recovery-key page writes and OpenSSL reads.
const crypto = require("crypto"), fs = require("fs"), readline = require("readline");
const ITERATIONS = 600000;

// DER, just enough for EncryptedPrivateKeyInfo.
const len = n => { if (n < 128) return Buffer.from([n]); const b = []; while (n) { b.unshift(n & 255); n >>= 8; } return Buffer.from([0x80 | b.length, ...b]); };
const tlv = (tag, ...parts) => { const body = Buffer.concat(parts); return Buffer.concat([Buffer.from([tag]), len(body.length), body]); };
const seq = (...p) => tlv(0x30, ...p), oct = b => tlv(0x04, b), oid = h => tlv(0x06, Buffer.from(h, "hex"));
const int = n => { let h = n.toString(16); if (h.length % 2) h = "0" + h; if (parseInt(h[0], 16) >= 8) h = "00" + h; return tlv(0x02, Buffer.from(h, "hex")); };
const NULL = Buffer.from([5, 0]);

// key: a KeyObject (private). Returns the encrypted PEM.
function encryptedPem(key, passphrase) {
  const pkcs8 = key.export({ type: "pkcs8", format: "der" });
  const salt = crypto.randomBytes(16), iv = crypto.randomBytes(16);
  const k = crypto.pbkdf2Sync(passphrase, salt, ITERATIONS, 32, "sha256");
  const c = crypto.createCipheriv("aes-256-cbc", k, iv);
  const data = Buffer.concat([c.update(pkcs8), c.final()]);
  k.fill(0); pkcs8.fill(0);
  const der = seq(seq(oid("2a864886f70d01050d"), seq(seq(oid("2a864886f70d01050c"), seq(oct(salt), int(ITERATIONS), seq(oid("2a864886f70d0209"), NULL))),
    seq(oid("60864801650304012a"), oct(iv)))), oct(data));
  return `-----BEGIN ENCRYPTED PRIVATE KEY-----\n${der.toString("base64").match(/.{1,64}/g).join("\n")}\n-----END ENCRYPTED PRIVATE KEY-----\n`;
}
const keyIdOf = key => crypto.createHash("sha256").update(crypto.createPublicKey(key).export({ format: "der", type: "spki" }).toString("base64")).digest("hex").slice(0, 16);

// The same key under a new passphrase, reopened before it's returned.
function reencrypt(pem, current, next) {
  if (!next || next.length < 12) throw new Error("the new passphrase needs at least 12 characters");
  if (next === current) throw new Error("the copy needs its own passphrase");
  const key = crypto.createPrivateKey({ key: pem, passphrase: current });
  const out = encryptedPem(key, next);
  if (keyIdOf(crypto.createPrivateKey({ key: out, passphrase: next })) !== keyIdOf(key)) throw new Error("the copy didn't come out as the same key");
  return { pem: out, keyId: keyIdOf(key) };
}
module.exports = { reencrypt, encryptedPem, keyIdOf, ITERATIONS };

async function ask(q) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  rl._writeToOutput = s => { if (!rl.muted) rl.output.write(s); };
  return new Promise(res => { rl.question(q, a => { rl.close(); process.stdout.write("\n"); res(a); }); rl.muted = true; });
}
if (require.main === module) (async () => {
  const [inPem, outPem] = process.argv.slice(2);
  if (!inPem || !outPem) { console.error("usage: node change_passphrase.js IN_PEM OUT_PEM"); process.exit(2); }
  const current = process.env.LIFEDECK_RECOVERY_PASSPHRASE || await ask("Current passphrase: ");
  const next = await ask("New passphrase (at least 12 characters): ");
  if (next !== await ask("Again: ")) { console.error("they differ"); process.exit(1); }
  const r = reencrypt(fs.readFileSync(inPem), current, next);
  fs.writeFileSync(outPem, r.pem, { mode: 0o600, flag: "wx" });
  console.log(`written; key id ${r.keyId}`);
})().catch(e => { console.error(e.message); process.exit(1); });
