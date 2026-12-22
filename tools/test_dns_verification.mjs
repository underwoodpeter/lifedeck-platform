// Search engine domain verification (LifeDeckDnsVerificationStack): synthesized from a synthetic
// configuration and checked: one apex TXT record set with recognised values, nothing else; no stack
// without values; bad values refused at synthesis; weakened templates refused by the checker; the
// other public-site stacks byte-identical with and without it.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { check } from "./check-dns-verification-template.mjs";

const REPO = path.resolve(new URL("..", import.meta.url).pathname);
const GOOGLE = "google-site-verification=" + "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcd";   // synthetic

function synth(web) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dns-verify-")), cfg = path.join(tmp, "config"), out = path.join(tmp, "out");
  fs.mkdirSync(path.join(cfg, "cdk"), { recursive: true });
  const example = JSON.parse(fs.readFileSync(path.join(REPO, "cdk/config.example.json"), "utf8"));
  fs.writeFileSync(path.join(cfg, "cdk/config.json"), JSON.stringify({ ...example, web: { domain: "example.org", hostedZoneId: "Z0000000000EXAMPLE",
    adminRoleArn: "arn:aws:iam::111122223333:role/Admin", budgetEmail: "owner@example.invalid", budgetLimitUsd: 5, ...web } }));
  execFileSync(path.join(REPO, "cdk/node_modules/.bin/ts-node"), ["--prefer-ts-exts", "bin/tripdeck.ts"], { cwd: path.join(REPO, "cdk"),
    env: { ...process.env, LIFEDECK_CONFIG_DIR: cfg, CDK_OUTDIR: out, CDK_DEFAULT_ACCOUNT: "111122223333", CDK_DEFAULT_REGION: "us-east-1", TS_NODE_TRANSPILE_ONLY: "1" }, stdio: "pipe" });
  return out;
}
const read = (out, stack) => { const f = path.join(out, `${stack}.template.json`); return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : null; };

const without = synth({}), withIt = synth({ dnsVerification: { txt: [GOOGLE] } });

test("one TXT record set at the apex, with the configured value, and nothing else", () => {
  const t = read(withIt, "LifeDeckDnsVerificationStack");
  assert.deepEqual(check(t, "example.org"), []);
  const [r] = Object.values(t.Resources);
  assert.equal(r.Type, "AWS::Route53::RecordSet");
  assert.deepEqual(r.Properties.ResourceRecords, [`"${GOOGLE}"`]);
  assert.equal(r.Properties.Name, "example.org."); assert.equal(r.Properties.HostedZoneId, "Z0000000000EXAMPLE");
  assert.ok(!JSON.stringify(t).includes("AWS::IAM"), "no IAM");
});

test("no stack unless the private configuration names values", () => {
  assert.equal(read(without, "LifeDeckDnsVerificationStack"), null);
});

test("the other public-site stacks are identical with and without it", () => {
  for (const f of fs.readdirSync(without).filter(f => f.endsWith(".template.json")))
    assert.deepEqual(read(withIt, f.replace(".template.json", "")), read(without, f.replace(".template.json", "")), f);
});

test("unrecognised or duplicate values are refused at synthesis", () => {
  for (const txt of [["v=spf1 include:example.org ~all"], ["google-site-verification=short"], [GOOGLE, GOOGLE], ["google-site-verification=" + "x".repeat(30) + '" evil']])
    assert.throws(() => synth({ dnsVerification: { txt } }), undefined, JSON.stringify(txt));
});

test("the checker refuses weakened templates", () => {
  const t = read(withIt, "LifeDeckDnsVerificationStack"), id = Object.keys(t.Resources)[0];
  const variant = f => { const c = structuredClone(t); f(c, c.Resources[id]); return check(c, "example.org"); };
  assert.ok(variant((c, r) => { r.Properties.Type = "A"; }).length);
  assert.ok(variant((c, r) => { r.Properties.Name = "www.example.org."; }).length);
  assert.ok(variant((c, r) => { r.Properties.ResourceRecords = ['"v=spf1 -all"']; }).length);
  assert.ok(variant(c => { c.Resources.Extra = { Type: "AWS::IAM::Role", Properties: {} }; }).length);
  assert.ok(variant((c, r) => { r.Properties.AliasTarget = { DNSName: "x" }; }).length);
});
