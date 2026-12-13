#!/usr/bin/env node
// The private-to-public release (AGENTS.md → SP): one repeatable path from
// this repository to the public `lifedeck` repository, never its history.
//
//   node tools/public-release/release.js export  --out <dir> [--ref HEAD|worktree]
//   node tools/public-release/release.js scan    --out <dir>
//   node tools/public-release/release.js build   --out <dir>
//   node tools/public-release/release.js stage   --out <dir> --public <clone of the public repo>
//   node tools/public-release/release.js all     --out <dir> --public <clone> [--ref …]
//
// export  the tree at --ref (a commit, or the working tree's uncommitted
//         state), minus exclude.txt, with every passage of a Markdown file
//         between a private:start and a private:end HTML comment removed (deployment
//         records: dates, key ids, applied corrections; they stay here).
// scan    refuses (exit 1) on any finding: the personal values in
//         denylist.local (gitignored, never shipped) and those read from the
//         private configuration (cdk/config.json, app/.env), case-insensitive;
//         and generic patterns (AWS account ids, keys, private keys, emails,
//         IP addresses, UUIDs, AWS hosts, home paths) outside allow.txt.
//         Findings are printed as file:line and the pattern, never the value.
// build   in the exported copy alone, from the example configuration: install,
//         run every synthetic test suite, build the app and the demo, synth the
//         stack; and a dependency licence summary (anything not permissive is
//         listed for review).
//         It also checks what the build made: the app, the demo and the
//         synthesized stack carry no production configuration, and the demo
//         bundle can't reach any LifeDeck API (no AWS hosts, no Cognito, no
//         signed requests); and writes THIRD_PARTY_NOTICES.md from the
//         runtime dependencies that ship.
// secrets an independent secret scan of the tree (Secretlint, its
//         recommended rules, pinned), beside scan's own patterns.
// stage   copies the tree into the public clone (adds, changes and removals),
//         and shows what changed. It never commits or pushes: that's yours.
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");

const HERE = __dirname, REPO = path.resolve(HERE, "../..");
const arg = n => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : null; };
const step = process.argv[2], out = arg("out") && path.resolve(arg("out")), tree = out && path.join(out, "tree");
const lines = f => fs.existsSync(f) ? fs.readFileSync(f, "utf8").split("\n").map(l => l.trim()).filter(l => l && !l.startsWith("#")) : [];
const sh = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1 << 30, ...opts }).toString();
const walk = (d, acc = []) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (e.name === ".git" || e.name === "node_modules") continue; const p = path.join(d, e.name); e.isDirectory() ? walk(p, acc) : acc.push(p); } return acc; };
const rel = p => path.relative(tree, p);
if (!step || !out) { console.error("usage: release.js <export|scan|secrets|build|stage|all> --out <dir> [--ref HEAD|worktree] [--public <clone>]"); process.exit(2); }

function exportTree() {
  const ref = arg("ref") || "HEAD";
  const commit = ref === "worktree" ? (sh("git", ["-C", REPO, "stash", "create"]).trim() || "HEAD") : ref;
  fs.rmSync(out, { recursive: true, force: true }); fs.mkdirSync(tree, { recursive: true });
  const tar = path.join(out, "tree.tar");
  sh("git", ["-C", REPO, "archive", "--format=tar", "-o", tar, commit]);
  sh("tar", ["-xf", tar, "-C", tree]); fs.rmSync(tar);
  for (const ex of lines(path.join(HERE, "exclude.txt"))) fs.rmSync(path.join(tree, ex), { recursive: true, force: true });
  let stripped = 0; const removed = [];
  for (const f of walk(tree).filter(f => f.endsWith(".md"))) {
    const s = fs.readFileSync(f, "utf8");
    const t = s.replace(/^<!-- private:start -->\n([\s\S]*?)^<!-- private:end -->\n?/gm, (_, body) => { stripped++; removed.push(body); return ""; });
    if (/^<!-- private:(start|end) -->/m.test(t)) throw new Error(`${rel(f)}: an unbalanced private marker`);
    if (t !== s) fs.writeFileSync(f, t);
  }
  // Kept outside the tree, to prove none of it is left in it (scan).
  fs.writeFileSync(path.join(out, "private-passages.txt"), removed.join("\n"));
  const head = sh("git", ["-C", REPO, "rev-parse", "--short", commit]).trim();
  fs.writeFileSync(path.join(out, "source.json"), JSON.stringify({ ref, commit: head, exportedAt: new Date().toISOString(), privatePassagesRemoved: stripped }, null, 2));
  console.log(`exported ${walk(tree).length} files from ${ref === "worktree" ? "the working tree" : ref} (${head}); ${stripped} private passages removed`);
}

// Personal values: denylist.local, plus every string value of the private
// configuration (the owner, account, hosts, device ids, places…).
function personalValues() {
  const vals = new Set(lines(path.join(HERE, "denylist.local")));
  const common = new Set(lines(path.join(HERE, "common-words.txt")).map(w => w.toLowerCase()));
  const take = v => { if (typeof v === "string") { if (v.length >= 4 && !common.has(v.toLowerCase())) vals.add(v); } else if (Array.isArray(v)) v.forEach(take); else if (v && typeof v === "object") Object.values(v).forEach(take); };
  try { take(JSON.parse(fs.readFileSync(path.join(REPO, "cdk/config.json"), "utf8"))); } catch { /* none */ }
  try { for (const l of fs.readFileSync(path.join(REPO, "app/.env"), "utf8").split("\n")) { const m = l.match(/=\s*["']?([^"'\s]{6,})/); if (m) vals.add(m[1]); } } catch { /* none */ }
  return [...vals];
}
const GENERIC = [
  ["aws-account-id", /\b\d{12}\b/],
  ["aws-access-key", /\b(AKIA|ASIA)[A-Z0-9]{16}\b/],
  ["private-key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ["email", /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[a-z]{2,}/],
  ["ip-address", /\b(10\.\d{1,3}|172\.(1[6-9]|2\d|3[01])|192\.168)\.\d{1,3}\.\d{1,3}\b(?!\.)/],
  ["uuid", /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i],
  ["aws-host", /\b[a-z0-9]{10,14}\.(cloudfront\.net|execute-api\.[a-z0-9-]+\.amazonaws\.com)\b/],
  ["cognito-pool", /\b[a-z]{2}-[a-z]+-\d_[A-Za-z0-9]{9}\b/],
  ["home-path", /\/Users\/[a-z][a-z0-9._-]+/],
];
function scan() {
  const allow = lines(path.join(HERE, "allow.txt")).map(l => { const [file, ...re] = l.split(" "); return { file: new RegExp(file), re: new RegExp(re.join(" "), "i") }; });
  const values = personalValues().map(v => v.toLowerCase());
  const findings = [];
  for (const f of walk(tree)) {
    if (/\.(png|jpg|jpeg|gif|ico|woff2?|ttf|zip|gz|pdf)$/i.test(f)) continue;
    const name = rel(f), text = fs.readFileSync(f, "utf8");
    text.split("\n").forEach((line, i) => {
      const low = line.toLowerCase();
      // The licence names its copyright holder on purpose.
      if (name !== "LICENSE") values.forEach((v, n) => { if (low.includes(v)) findings.push(`${name}:${i + 1} personal value #${n + 1}`); });
      for (const [kind, re] of GENERIC) {
        const m = line.match(re);
        if (m && !allow.some(a => a.file.test(name) && a.re.test(m[0]))) findings.push(`${name}:${i + 1} ${kind}`);
      }
    });
  }
  // Every line of a removed private passage is absent from the tree.
  const passages = fs.existsSync(path.join(out, "private-passages.txt")) ? fs.readFileSync(path.join(out, "private-passages.txt"), "utf8").split("\n").map(l => l.trim()).filter(l => l.length >= 24) : [];
  const all = walk(tree).filter(f => f.endsWith(".md")).map(f => fs.readFileSync(f, "utf8")).join("\n");
  for (const l of passages) if (all.includes(l)) findings.push(`a private passage line is still in the documents: ${l.slice(0, 40)}…`);
  if (/^<!-- private:(start|end) -->/m.test(all)) findings.push("a private marker is left in the documents");
  console.log(`private passages: ${passages.length} lines checked absent`);
  fs.writeFileSync(path.join(out, "scan.txt"), findings.join("\n") + "\n");
  console.log(`scanned ${walk(tree).length} files against ${values.length} personal values and ${GENERIC.length} patterns: ${findings.length} finding(s)`);
  if (findings.length) { console.log(findings.slice(0, 60).join("\n")); process.exit(1); }
}

function build() {
  const run = (label, cmd, args, cwd, env = {}) => {
    const r = spawnSync(cmd, args, { cwd, env: { ...process.env, ...env }, encoding: "utf8", maxBuffer: 1 << 30 });
    const ok = r.status === 0; results.push({ step: label, ok });
    console.log(`${ok ? "ok  " : "FAIL"} ${label}`);
    if (!ok) console.log((r.stdout + r.stderr).split("\n").filter(l => /✖|FAIL|Error|error/.test(l)).slice(0, 15).join("\n"));
    return ok;
  };
  const results = [];
  fs.copyFileSync(path.join(tree, "cdk/config.example.json"), path.join(tree, "cdk/config.json"));
  run("app: npm ci", "npm", ["ci", "--no-audit", "--no-fund"], path.join(tree, "app"));
  run("cdk: npm ci", "npm", ["ci", "--no-audit", "--no-fund"], path.join(tree, "cdk"));
  run("lambda: npm ci", "npm", ["ci", "--no-audit", "--no-fund", "--omit=dev"], path.join(tree, "cdk/lambda"));
  const tests = walk(tree).filter(f => /\/test_[a-z_]+\.js$/.test(f) && !/node_modules/.test(f)).map(rel).sort();
  for (const t of tests) run(`test ${t}`, "node", ["--test", t], tree);
  for (const t of walk(tree).filter(f => /\/test_[a-z_]+\.py$/.test(f)).map(rel).sort()) run(`test ${t}`, "python3", ["-m", "unittest", t], tree);
  run("app: build", "npm", ["run", "build"], path.join(tree, "app"));
  // The demo is built with a stand-in production .env present (as it would
  // be in a real deployment's repository): none of it may reach the bundle.
  const fakeEnv = { api: "https://zzfakeapi0.execute-api.us-east-1.amazonaws.com/prod", pool: "us-east-1_FAKEPOOL0", client: "fakeclientid0000000000000", towns: "zzfaketown0:ZZ" };
  fs.writeFileSync(path.join(tree, "app/.env"), `VITE_API_URL=${fakeEnv.api}\nVITE_USER_POOL_ID=${fakeEnv.pool}\nVITE_USER_POOL_CLIENT_ID=${fakeEnv.client}\nVITE_CITY_STATES=${fakeEnv.towns}\n`);
  run("app: demo build (with a production .env present)", "npx", ["vite", "build", "--mode", "demo"], path.join(tree, "app"));
  fs.rmSync(path.join(tree, "app/.env"));
  // As an independent owner would: no credentials of this deployment.
  run("cdk: synth (example configuration, no AWS credentials)", "npx", ["cdk", "synth", "TripdeckStack", "--quiet"], path.join(tree, "cdk"),
    { TS_NODE_TRANSPILE_ONLY: "1", CDK_DEFAULT_ACCOUNT: "123456789012", CDK_DEFAULT_REGION: "us-east-1", AWS_PROFILE: "", AWS_ACCESS_KEY_ID: "", AWS_SECRET_ACCESS_KEY: "", AWS_SESSION_TOKEN: "",
      AWS_CONFIG_FILE: "/dev/null", AWS_SHARED_CREDENTIALS_FILE: "/dev/null", AWS_EC2_METADATA_DISABLED: "true" });
  // Licences of everything installed.
  const lic = {}, review = [];
  for (const dir of ["app", "cdk", "cdk/lambda"]) {
    const nm = path.join(tree, dir, "node_modules");
    if (!fs.existsSync(nm)) continue;
    const pk = []; const find = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (!e.isDirectory()) continue; const p = path.join(d, e.name);
      if (e.name.startsWith("@")) find(p); else if (fs.existsSync(path.join(p, "package.json"))) { pk.push(p); if (fs.existsSync(path.join(p, "node_modules"))) find(path.join(p, "node_modules")); } } };
    find(nm);
    for (const p of pk) { let j; try { j = JSON.parse(fs.readFileSync(path.join(p, "package.json"), "utf8")); } catch { continue; }
      const l = typeof j.license === "string" ? j.license : j.license?.type || (Array.isArray(j.licenses) ? j.licenses.map(x => x.type || x).join(" OR ") : "UNKNOWN");
      lic[l] = (lic[l] || 0) + 1;
      if (!/^\(?(MIT|ISC|Apache-2\.0|BSD-[23]-Clause|0BSD|BlueOak-1\.0\.0|CC0-1\.0|CC-BY-4\.0|Python-2\.0|Unlicense|MPL-2\.0)( (OR|AND) (MIT|ISC|Apache-2\.0|BSD-[23]-Clause|CC0-1\.0|0BSD|MPL-2\.0|CC-BY-3\.0))*\)?$/.test(l)) review.push(`${dir}: ${j.name}@${j.version} ${l}`); }
  }
  // What the build made: no production configuration in the app, the demo
  // or the stack template; the demo bundle reaches no LifeDeck API.
  // (The build folder's own path is where the copy was built, not configuration.)
  const values = personalValues().map(v => v.toLowerCase()).filter(v => !out.toLowerCase().includes(v));
  const artifacts = ["app/dist", "app/dist-demo", "cdk/cdk.out"].flatMap(d => fs.existsSync(path.join(tree, d)) ? walk(path.join(tree, d)) : [])
    .filter(f => /\.(js|html|json|css|txt|map)$/.test(f) && !/node_modules/.test(f));
  const leaks = [];
  for (const f of artifacts) { const t = fs.readFileSync(f, "utf8").toLowerCase(); values.forEach((v, n) => { if (t.includes(v)) leaks.push(`${rel(f)}: personal value #${n + 1}`); }); }
  results.push({ step: `artifacts: no production configuration (${artifacts.length} files)`, ok: !leaks.length });
  console.log(`${leaks.length ? "FAIL" : "ok  "} artifacts: no production configuration in ${artifacts.length} built files`); if (leaks.length) console.log(leaks.slice(0, 10).join("\n"));
  const demo = fs.existsSync(path.join(tree, "app/dist-demo")) ? walk(path.join(tree, "app/dist-demo")).filter(f => f.endsWith(".js")).map(f => fs.readFileSync(f, "utf8")).join("\n") : "";
  const reach = [/execute-api/, /cognito-idp|amazoncognito/i, /zzfakeapi0|FAKEPOOL0|fakeclientid0|zzfaketown0/].filter(re => re.test(demo)).map(String);
  const demoOk = !!demo && !reach.length;
  results.push({ step: "demo: can't reach any LifeDeck API", ok: demoOk });
  console.log(`${demoOk ? "ok  " : "FAIL"} demo: no API address, user pool or client id in the bundle, even with a production .env present${reach.length ? ` (found ${reach.join(", ")})` : ""}`);
  // Notices for what ships to a browser or a Lambda (production dependencies).
  const notices = [];
  for (const dir of ["app", "cdk/lambda"]) {
    let tree_; try { tree_ = JSON.parse(sh("npm", ["ls", "--omit=dev", "--all", "--json"], { cwd: path.join(tree, dir) })); } catch (e) { tree_ = JSON.parse(e.stdout?.toString() || "{}"); }
    const seen = new Map(); const visit = deps => { for (const [n, d] of Object.entries(deps || {})) { if (!seen.has(`${n}@${d.version}`)) { seen.set(`${n}@${d.version}`, n); visit(d.dependencies); } } };
    visit(tree_.dependencies);
    for (const [nv, n] of [...seen].sort()) {
      const pdir = path.join(tree, dir, "node_modules", n); let j = {}; try { j = JSON.parse(fs.readFileSync(path.join(pdir, "package.json"), "utf8")); } catch { continue; }
      const lf = fs.existsSync(pdir) ? fs.readdirSync(pdir).find(f => /^(licen[cs]e|copying|notice)/i.test(f)) : null;
      const copy = lf ? (fs.readFileSync(path.join(pdir, lf), "utf8").split("\n").find(l => /copyright/i.test(l)) || "").trim() : "";
      notices.push(`| ${nv} | ${typeof j.license === "string" ? j.license : j.license?.type || "see package"} | ${dir === "app" ? "browser" : "Lambda"} | ${copy.replace(/\|/g, "\\|").slice(0, 120)} |`);
    }
  }
  fs.writeFileSync(path.join(out, "THIRD_PARTY_NOTICES.md"), `# Third-party notices\n\nLifeDeck is MIT-licensed (\`LICENSE\`). These packages are bundled into the app or the Lambdas when you build and deploy it; each is under its own licence, whose full text is in its package (\`node_modules/<name>/\`). Development-only tools (the build, the CDK, linters, test helpers) aren't listed: they don't ship.\n\n| Package | Licence | Ships in | Copyright |\n|---|---|---|---|\n${[...new Set(notices)].join("\n")}\n`);
  console.log(`notices: ${new Set(notices).size} runtime packages`);
  fs.rmSync(path.join(tree, "cdk/config.json"));
  for (const d of ["app/node_modules", "app/dist", "app/dist-demo", "cdk/node_modules", "cdk/cdk.out", "cdk/lambda/node_modules"]) fs.rmSync(path.join(tree, d), { recursive: true, force: true });
  fs.writeFileSync(path.join(out, "build.json"), JSON.stringify({ results, licences: lic, review: [...new Set(review)] }, null, 2));
  console.log("licences:", JSON.stringify(lic));
  if (review.length) console.log("for review:\n" + [...new Set(review)].join("\n"));
  if (results.some(r => !r.ok)) process.exit(1);
}

function secrets() {
  const tools = path.join(out, ".secretlint");
  fs.mkdirSync(tools, { recursive: true });
  if (!fs.existsSync(path.join(tools, "node_modules/secretlint"))) sh("npm", ["install", "--prefix", tools, "--no-audit", "--no-fund", "--silent", "secretlint@14.1.0", "@secretlint/secretlint-rule-preset-recommend@13.1.0"]);
  fs.writeFileSync(path.join(out, "secretlintrc.json"), JSON.stringify({ rules: [{ id: "@secretlint/secretlint-rule-preset-recommend" }] }));
  const r = spawnSync(path.join(tools, "node_modules/.bin/secretlint"), ["--secretlintrc", path.join(out, "secretlintrc.json"), "--secretlintignore", "/dev/null", "**/*", "!**/package-lock.json"],
    { cwd: tree, encoding: "utf8", env: { ...process.env, NODE_PATH: path.join(tools, "node_modules") } });
  fs.writeFileSync(path.join(out, "secrets.txt"), (r.stdout || "") + (r.stderr || ""));
  console.log(`secretlint (independent): ${r.status === 0 ? "no secrets found" : "FINDINGS, see secrets.txt"}`);
  if (r.status !== 0) { console.log((r.stdout || r.stderr).split("\n").slice(0, 30).join("\n")); process.exit(1); }
}

function stage() {
  if (fs.existsSync(path.join(out, "THIRD_PARTY_NOTICES.md"))) fs.copyFileSync(path.join(out, "THIRD_PARTY_NOTICES.md"), path.join(tree, "THIRD_PARTY_NOTICES.md"));
  const pub = arg("public") && path.resolve(arg("public"));
  if (!pub || !fs.existsSync(path.join(pub, ".git"))) { console.error("--public must be a clone of the public repository"); process.exit(2); }
  const want = new Set(walk(tree).map(rel));
  for (const f of walk(pub).map(p => path.relative(pub, p))) if (!want.has(f)) fs.rmSync(path.join(pub, f));
  for (const f of want) { fs.mkdirSync(path.dirname(path.join(pub, f)), { recursive: true }); fs.copyFileSync(path.join(tree, f), path.join(pub, f)); }
  sh("git", ["-C", pub, "add", "-A"]);
  console.log(sh("git", ["-C", pub, "diff", "--cached", "--stat"]).split("\n").slice(-2).join("\n"));
  console.log(`staged in ${pub}; not committed, not pushed`);
}

if (step === "export" || step === "all") exportTree();
if (step === "scan" || step === "all") scan();
if (step === "secrets" || step === "all") secrets();
if (step === "build" || step === "all") build();
if (step === "stage" || step === "all") stage();
