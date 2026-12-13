#!/usr/bin/env node
// Recovers the graph's data keys from the key escrow with the owner's offline
// recovery key (keyring.recoverFromEscrow): into a replacement AWS account,
// or as a check. Any ONE of your registered recovery keys is enough: each
// opens only its own wrap. Every key the erasure ledger names is refused, so
// recovery never brings back an erased key.
//
//   node recover.js --escrow DIR --erasures DIR --key PEM [--kms-key ARN --region R] [--out FILE]
//
//   --escrow    a downloaded key-escrow export (its data/*.json.gz files)
//   --erasures  the downloaded erasure ledger (s3://<backups>/erasures/)
//   --key       your recovery private key (asks for its passphrase)
//   --kms-key   the replacement account's KEK: writes the recovered key
//               items, wrapped under it, as DynamoDB JSON lines to --out,
//               for `aws dynamodb import-table` (RUNBOOK). Without it, only
//               checks that every live key unwraps.
const fs = require("fs"), path = require("path"), zlib = require("zlib"), crypto = require("crypto"), readline = require("readline");
const L = path.join(__dirname, "../../cdk/lambda/");
const { recoverFromEscrow, kmsKek } = require(L + "keyring");
const { ledger } = require(L + "erasure");

const arg = n => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : null; };
const walk = d => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
async function ask(q) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  rl._writeToOutput = s => { if (!rl.muted) rl.output.write(s); };
  return new Promise(res => { rl.question(q, a => { rl.close(); process.stdout.write("\n"); res(a); }); rl.muted = true; });
}
(async () => {
  const [escrowDir, erasureDir, keyFile] = [arg("escrow"), arg("erasures"), arg("key")];
  if (!escrowDir || !erasureDir || !keyFile) { console.error("usage: node recover.js --escrow DIR --erasures DIR --key PEM [--kms-key ARN --region R --out FILE]"); process.exit(2); }
  const items = walk(escrowDir).filter(f => f.endsWith(".json.gz")).flatMap(f => zlib.gunzipSync(fs.readFileSync(f)).toString().split("\n").filter(Boolean).map(l => JSON.parse(l).Item));
  const entries = walk(erasureDir).filter(f => f.endsWith(".json")).map(f => JSON.parse(fs.readFileSync(f)));
  const led = ledger({ sink: { list: async () => entries, put: async () => { throw new Error("read-only"); } } });
  const { problems } = await led.entries();
  if (problems.length) { console.error(`the erasure ledger doesn't verify: ${problems.join("; ")}`); process.exit(1); }
  const passphrase = process.env.LIFEDECK_RECOVERY_PASSPHRASE || await ask("Recovery key passphrase: ");
  const privateKey = crypto.createPrivateKey({ key: fs.readFileSync(keyFile), passphrase });
  let newKek = { id: "check-only", wrap: async () => "(not re-wrapped: check only)" };
  if (arg("kms-key")) {
    const { KMSClient } = require("@aws-sdk/client-kms");
    newKek = kmsKek({ kms: new KMSClient({ region: arg("region") || "us-east-1" }), keyId: arg("kms-key") });
  }
  const r = await recoverFromEscrow({ items, privateKey, refused: await led.refused(), newKek });
  if (arg("kms-key")) fs.writeFileSync(arg("out") || "recovered-keys.json", r.recovered.map(it => JSON.stringify({ Item: it })).join("\n") + "\n", { flag: "wx" });
  console.log(JSON.stringify({ recoveryKeyId: r.recoveryKeyId, escrowItems: items.length, recovered: r.recovered.length, refusedAsErased: r.refused.length,
    notWrappedToThisKey: r.missing.length, failed: r.failed }, null, 1));
  process.exit(r.failed.length ? 1 : 0);
})();
