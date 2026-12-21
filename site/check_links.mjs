// Checks every link in resources.json before a release. External URLs are fetched without
// credentials (so a private repository or a page needing sign-in can't pass as public): each
// must end in 200 after redirects; one marked "signIn" may end at GitHub's sign-in page. Site
// paths are checked in the build (site/dist), or on a live site with --base. Downloads with a
// SHA-256 are fetched and hashed.
//   node site/check_links.mjs --online [--base https://lifedeckai.org]
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const HERE = path.dirname(new URL(import.meta.url).pathname);
const RES = JSON.parse(fs.readFileSync(path.join(HERE, "resources.json"), "utf8"));
const args = process.argv.slice(2);
if (!args.includes("--online")) { console.error("usage: node site/check_links.mjs --online [--base <https://site>]"); process.exit(2); }
const base = args.includes("--base") ? args[args.indexOf("--base") + 1].replace(/\/$/, "") : null;
const sha = b => crypto.createHash("sha256").update(b).digest("hex");

let failed = 0;
for (const r of RES.resources) {
  let line;
  try {
    if (r.url.startsWith("/") && !base) {
      const f = path.join(HERE, "dist", r.url.endsWith("/") ? path.join(r.url, "index.html") : r.url);
      if (!fs.existsSync(f)) throw new Error("not in site/dist (run node site/build.mjs)");
      if (r.sha256 && sha(fs.readFileSync(f)) !== r.sha256) throw new Error("SHA-256 differs");
      line = `ok   ${r.id} ${r.url} (build${r.sha256 ? ", SHA-256 matches" : ""})`;
    } else {
      const url = r.url.startsWith("/") ? base + r.url : r.url;
      const res = await fetch(url, { redirect: "follow", headers: { "user-agent": "lifedeck-link-check" } });
      const body = Buffer.from(await res.arrayBuffer());
      const final = new URL(res.url);
      const atSignIn = final.host === "github.com" && final.pathname === "/login";
      if (res.status !== 200) throw new Error(`HTTP ${res.status} at ${res.url}`);
      if (atSignIn && !r.signIn) throw new Error("ends at a sign-in page: not public");
      if (r.sha256 && sha(body) !== r.sha256) throw new Error(`SHA-256 differs (${sha(body)})`);
      line = `ok   ${r.id} ${url}${res.url !== url ? ` -> ${res.url.replace(/\?.*$/, "?…")}` : ""}${r.sha256 ? " (SHA-256 matches)" : ""}`;
    }
  } catch (e) { failed++; line = `FAIL ${r.id} ${r.url}: ${e.message}`; }
  console.log(line);
}
console.log(`${RES.resources.length - failed}/${RES.resources.length} links ok`);
process.exit(failed ? 1 : 0);
