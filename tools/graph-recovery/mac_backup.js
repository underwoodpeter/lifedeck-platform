#!/usr/bin/env node
// A backup copy of the Mac's recovery key, made on the Mac without anyone at
// it, for the temporary gate exception (RUNBOOK.md -> Temporary gate
// exception). The backup passphrase is chosen on your iPhone and never
// leaves it unencrypted; the copy reaches the iPhone encrypted to a key that
// exists only in the recovery-key page you have open. Prints nothing secret.
//
//   node mac_backup.js start  APP_URL
//       makes a one-time key (KEY_DIR/backup-session.pem, deleted by finish)
//       and prints the link to open on the iPhone
//   node mac_backup.js finish REQUEST BUCKET
//       REQUEST: what the page gave you (sealed to the one-time key). Opens
//       the passphrase in memory, re-encrypts the key under it
//       (change_passphrase.js), seals the copy to the page's key, uploads it
//       for 15 minutes and prints the download link
//   node mac_backup.js cleanup BUCKET SESSION
//       deletes every version of the uploaded copy
//
// The Mac key's current passphrase comes from the login Keychain
// (lifedeck-graph-recovery-passphrase), into memory only, or as for
// change_passphrase.js from LIFEDECK_RECOVERY_PASSPHRASE.
const crypto = require("crypto"), fs = require("fs"), os = require("os"), path = require("path");
const { execFileSync } = require("child_process");
const kr = require("../../cdk/lambda/keyring");
const { reencrypt } = require("./change_passphrase");

const KEY_DIR = process.env.LIFEDECK_RECOVERY_DIR || path.join(os.homedir(), ".lifedeck/recovery");
const KEY = path.join(KEY_DIR, "lifedeck-recovery-private.pem");
const SESSION = path.join(KEY_DIR, "backup-session.pem");
const SESSION_TTL_MS = 3600e3;
const REQUEST = "lifedeck-mac-backup-request/1", REPLY = "lifedeck-mac-backup-reply/1";
const aad = (session, part) => `mac-backup:${session}:${part}`;
const b64url = b => b.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

function start(appUrl) {
  if (!/^https:\/\//.test(appUrl || "")) throw new Error("usage: mac_backup.js start https://<your LifeDeck address>");
  const pair = crypto.generateKeyPairSync("x25519");
  const pub = pair.publicKey.export({ format: "der", type: "spki" }).toString("base64");
  const session = kr.recoveryKeyId(pub);
  fs.writeFileSync(SESSION, pair.privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
  return { session, link: `${appUrl.replace(/\/$/, "")}/recovery/key.html#macbackup=${encodeURIComponent(pub)}` };
}

function sessionKey() {
  if (!fs.existsSync(SESSION)) throw new Error("no backup session: run start first");
  if (Date.now() - fs.statSync(SESSION).mtimeMs > SESSION_TTL_MS) { fs.rmSync(SESSION); throw new Error("the session expired (an hour): run start again"); }
  const priv = crypto.createPrivateKey(fs.readFileSync(SESSION));
  return { priv, session: kr.recoveryKeyId(crypto.createPublicKey(priv).export({ format: "der", type: "spki" }).toString("base64")) };
}

// The sealed request -> the reply (the copy sealed to the page's key), in memory.
function make(requestText, { keyPem = fs.readFileSync(KEY), currentPassphrase = process.env.LIFEDECK_RECOVERY_PASSPHRASE || keychainPassphrase(), now = sessionKey() } = {}) {
  let req;
  try { req = JSON.parse(Buffer.from(String(requestText).trim(), "base64").toString()); } catch { throw new Error("that isn't the page's request: copy all of it"); }
  if (req.format !== REQUEST || req.session !== now.session) throw new Error("that request is for another session: run start again and use its link");
  const passphrase = kr.recoveryUnwrap(now.priv, req.seal, aad(req.session, "request"));
  let copy;
  try { copy = reencrypt(keyPem, currentPassphrase, passphrase.toString()); } finally { passphrase.fill(0); }
  const reply = kr.recoveryWrap(kr.normalizePublicKey(req.reply), Buffer.from(copy.pem), aad(req.session, "reply"));
  return { keyId: copy.keyId, session: req.session, body: JSON.stringify({ format: REPLY, session: req.session, keyId: copy.keyId, wrap: reply }) };
}
function keychainPassphrase() {
  return execFileSync("security", ["find-generic-password", "-w", "-s", "lifedeck-graph-recovery-passphrase"], { stdio: ["ignore", "pipe", "ignore"] }).toString().replace(/\n$/, "");
}

const aws = (...args) => execFileSync("aws", args, { stdio: ["ignore", "pipe", "pipe"] }).toString();
const objectKey = session => `recovery-relay/${session}.lifedeck`;
function upload(bucket, session, body) {
  const tmp = path.join(KEY_DIR, `relay-${session}.lifedeck`);
  fs.writeFileSync(tmp, body, { mode: 0o600 });
  try {
    aws("s3api", "put-object", "--bucket", bucket, "--key", objectKey(session), "--body", tmp, "--content-type", "application/octet-stream",
      "--content-disposition", `attachment; filename="lifedeck-mac-backup-${session}.lifedeck"`, "--output", "text");
  } finally { fs.rmSync(tmp); }
  return aws("s3", "presign", `s3://${bucket}/${objectKey(session)}`, "--expires-in", "900").trim();
}
function cleanup(bucket, session) {
  const v = JSON.parse(aws("s3api", "list-object-versions", "--bucket", bucket, "--prefix", objectKey(session), "--output", "json"));
  const all = [...(v.Versions || []), ...(v.DeleteMarkers || [])].filter(x => x.Key === objectKey(session));
  for (const x of all) aws("s3api", "delete-object", "--bucket", bucket, "--key", x.Key, "--version-id", x.VersionId);
  return all.length;
}

module.exports = { start, make, cleanup, REQUEST, REPLY, aad };

if (require.main === module) {
  try {
    const [cmd, a, b] = process.argv.slice(2);
    if (cmd === "start") { const s = start(a); console.log(`session ${s.session}\nopen on the iPhone: ${s.link}`); }
    else if (cmd === "finish") {
      const r = make(a);
      const url = upload(b, r.session, r.body);
      fs.rmSync(SESSION);
      console.log(`backup copy of key ${r.keyId} made under your passphrase; sealed to your open page\ndownload (15 minutes): ${url}`);
    } else if (cmd === "cleanup") console.log(`deleted ${cleanup(a, b)} version(s)`);
    else { console.error("usage: mac_backup.js start APP_URL | finish REQUEST BUCKET | cleanup BUCKET SESSION"); process.exit(2); }
  } catch (e) { console.error(e.message); process.exit(1); }
}
