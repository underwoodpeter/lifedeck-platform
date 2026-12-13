#!/usr/bin/env node
// Makes the owner's offline recovery key for the graph's data keys
// (keyring.js): an X25519 key pair. Run it on a computer you trust, offline
// if you can. It never sends anything anywhere.
//
//   node make_recovery_key.js OUT_DIR
//
// You are asked for a passphrase (twice). It writes:
//   OUT_DIR/lifedeck-recovery-private.pem   the private key, encrypted with
//       your passphrase. Keep two copies in separate places you control
//       (RUNBOOK.md -> Knowledge graph -> Recovery key); never upload it.
//   OUT_DIR/lifedeck-recovery-public.txt    the public key: put it in
//       cdk/config.json as prod.graphRecoveryPublicKey and deploy.
// The key id it prints is how LifeDeck names this key in every wrapped key.
const crypto = require("crypto"), fs = require("fs"), path = require("path"), readline = require("readline");

async function ask(q) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  rl._writeToOutput = s => { if (!rl.muted) rl.output.write(s); };
  return new Promise(res => { rl.question(q, a => { rl.close(); process.stdout.write("\n"); res(a); }); rl.muted = true; });
}
(async () => {
  const out = process.argv[2];
  if (!out) { console.error("usage: node make_recovery_key.js OUT_DIR"); process.exit(2); }
  const pass = process.env.LIFEDECK_RECOVERY_PASSPHRASE || await ask("Passphrase (at least 12 characters): ");
  if (!process.env.LIFEDECK_RECOVERY_PASSPHRASE && pass !== await ask("Again: ")) { console.error("they differ"); process.exit(1); }
  if (pass.length < 12) { console.error("use at least 12 characters"); process.exit(1); }
  const { publicKey, privateKey } = crypto.generateKeyPairSync("x25519", {
    publicKeyEncoding: { type: "spki", format: "der" },
    privateKeyEncoding: { type: "pkcs8", format: "pem", cipher: "aes-256-cbc", passphrase: pass } });
  fs.mkdirSync(out, { recursive: true });
  const pub = Buffer.from(publicKey).toString("base64");
  fs.writeFileSync(path.join(out, "lifedeck-recovery-private.pem"), privateKey, { mode: 0o600, flag: "wx" });
  fs.writeFileSync(path.join(out, "lifedeck-recovery-public.txt"), pub + "\n", { flag: "wx" });
  console.log(`public key: ${pub}`);
  console.log(`key id:     ${crypto.createHash("sha256").update(pub).digest("hex").slice(0, 16)}`);
})();
