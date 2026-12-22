#!/usr/bin/env node
// Refuses a LifeDeckDnsVerificationStack template that is anything but one TXT record set at the
// apex of the configured domain, with only recognised verification values.
//   node tools/check-dns-verification-template.mjs <cdk.out dir> <domain>
import fs from "node:fs";
import path from "node:path";

const VALUE = /^"(google-site-verification=[A-Za-z0-9_-]{20,100}|MS=ms[0-9]{6,12})"$/;

export function check(template, domain) {
  const problems = [], res = Object.entries(template.Resources || {});
  if (res.length !== 1) problems.push(`expected exactly one resource, found ${res.length}: ${res.map(([, r]) => r.Type).join(", ")}`);
  for (const [id, r] of res) {
    if (r.Type !== "AWS::Route53::RecordSet") { problems.push(`${id}: ${r.Type} is not allowed`); continue; }
    const p = r.Properties || {};
    if (p.Type !== "TXT") problems.push(`${id}: record type ${p.Type}, only TXT`);
    if (p.Name !== `${domain}.`) problems.push(`${id}: name ${p.Name}, only the apex ${domain}.`);
    if (p.AliasTarget) problems.push(`${id}: alias records are not allowed`);
    const values = p.ResourceRecords || [];
    if (!values.length || values.length > 5) problems.push(`${id}: one to five values`);
    for (const v of values) if (!VALUE.test(v)) problems.push(`${id}: not a recognised verification value: ${String(v).slice(0, 30)}…`);
  }
  if (template.Outputs && Object.keys(template.Outputs).length) problems.push("no outputs expected");
  return problems;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [dir, domain] = process.argv.slice(2);
  if (!dir || !domain) { console.error("usage: check-dns-verification-template.mjs <cdk.out dir> <domain>"); process.exit(2); }
  const t = JSON.parse(fs.readFileSync(path.join(dir, "LifeDeckDnsVerificationStack.template.json"), "utf8"));
  const problems = check(t, domain);
  for (const p of problems) console.error("refused: " + p);
  if (problems.length) process.exit(1);
  console.log("template: one apex TXT record set with recognised verification values only");
}
