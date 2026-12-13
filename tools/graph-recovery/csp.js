// The recovery-key page's Content Security Policy (app/public/recovery/key.html):
// its one inline script and one inline style, allowed by hash, and nothing
// else -- no network (connect-src 'none'), no other scripts, no forms posting
// anywhere. The same policy is the page's own <meta> tag (so a downloaded
// copy keeps it offline) and CloudFront's response header for /recovery/*
// (cdk/lib/tripdeck-stack.ts).
//
//   node tools/graph-recovery/csp.js          prints the policy
//   node tools/graph-recovery/csp.js --write  updates the page's <meta> after an edit
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const PAGE = path.join(__dirname, "../../app/public/recovery/key.html");
const hashOf = text => `'sha256-${crypto.createHash("sha256").update(text, "utf8").digest("base64")}'`;
const one = (html, tag) => {
  const all = [...html.matchAll(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, "g"))];
  if (all.length !== 1) throw new Error(`the recovery page must have exactly one inline <${tag}>`);
  return all[0][1];
};

function policy(html = fs.readFileSync(PAGE, "utf8")) {
  return [`default-src 'none'`, `script-src ${hashOf(one(html, "script"))}`, `style-src ${hashOf(one(html, "style"))}`, `img-src data:`,
    `connect-src 'none'`, `form-action 'none'`, `base-uri 'none'`, `object-src 'none'`].join("; ");
}
const META = /<meta http-equiv="Content-Security-Policy" content="([^"]*)">/;
const metaOf = html => (html.match(META) || [])[1];

module.exports = { PAGE, policy, metaOf };

if (require.main === module) {
  const html = fs.readFileSync(PAGE, "utf8"), p = policy(html);
  if (process.argv.includes("--write")) fs.writeFileSync(PAGE, html.replace(META, `<meta http-equiv="Content-Security-Policy" content="${p}">`));
  console.log(p);
}
