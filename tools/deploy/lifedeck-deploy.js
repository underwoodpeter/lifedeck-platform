#!/usr/bin/env node
// Deploy a LifeDeck release (a tag of the public repository) with a private
// deployment's encrypted configuration. Run from, or pointed at, a deployment
// repository (--deploy DIR) holding:
//
//   release.lock                  requested: { version, tag, commit, tree }
//   deployed.json                 verified: written only by `verify`, after
//                                 every check passes (history in history.jsonl)
//   config/cdk.config.sops.json   cdk/config.json, SOPS/age-encrypted
//   config/app.env.sops           app/.env, SOPS/age-encrypted (dotenv)
//
//   lifedeck-deploy.js status          requested vs last verified
//   lifedeck-deploy.js plan            fetch + check the tag, build it clean, test, cdk diff, rollback check
//   lifedeck-deploy.js deploy          the planned release (stack, then frontend); never marks it verified
//   lifedeck-deploy.js verify          what runs is what was planned; only then deployed.json
//   lifedeck-deploy.js rollback-check --to vX.Y.Z
//
// Decrypted configuration exists only in a private temporary folder for the
// length of one command, and is never printed: only its fingerprint (SHA-256)
// is recorded. Nothing here creates, deletes or replaces an AWS resource by
// itself: `plan` refuses a diff that would, and `deploy` runs only a plan.
const fs = require("fs"), path = require("path"), os = require("os"), crypto = require("crypto");
const { spawnSync } = require("child_process");

const PUBLIC = "https://github.com/underwoodpeter/lifedeck-platform.git";
const STACK = "TripdeckStack";
const PLAN_TTL_MS = 2 * 3600 * 1000;

// ── Pure rules (tested in test_deploy.js) ────────────────────────────────────
const semver = v => { const m = String(v || "").replace(/^v/, "").match(/^(\d+)\.(\d+)\.(\d+)$/); if (!m) throw new Error(`not a version: ${v}`); return m.slice(1).map(Number); };
const cmpVersion = (a, b) => { const x = semver(a), y = semver(b); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i]; return 0; };

function parseLock(text) {
  const l = JSON.parse(text);
  for (const k of ["version", "tag", "commit", "tree"]) if (!l[k]) throw new Error(`release.lock: ${k} missing`);
  if (!/^[0-9a-f]{40}$/.test(l.commit) || !/^[0-9a-f]{40}$/.test(l.tree)) throw new Error("release.lock: commit and tree are full SHA-1 ids");
  if (l.tag !== `v${l.version}`) throw new Error("release.lock: tag must be v<version>");
  return l;
}

function checkManifest(m, tag) {
  if (m?.schema !== "lifedeck.release/1") throw new Error("release.json: unknown schema");
  if (`v${m.version}` !== tag) throw new Error(`release.json says ${m.version}, the tag is ${tag}`);
  semver(m.minimumRollback);
  for (const [k, s] of Object.entries(m.storage || {})) if (!s.writes || !s.reads?.includes(s.writes)) throw new Error(`release.json: storage ${k} must read what it writes`);
  return m;
}

// Can a deployment move from `from` (what runs, verified) to `to`? Forward
// moves need nothing more. A move back -- a rollback -- needs the target to
// read every format the running release writes, and the running release to
// allow going back that far. A tag alone proves neither.
function rollbackCheck(from, to) {
  const problems = [];
  if (cmpVersion(to.version, from.version) >= 0) return { ok: true, rollback: false, problems };
  if (cmpVersion(to.version, from.minimumRollback) < 0) problems.push(`${from.version} allows rollback only to ${from.minimumRollback} or later`);
  const reads = k => to.storage?.[k]?.reads || from.previous?.[to.version]?.storage?.[k] || null;
  for (const [k, s] of Object.entries(from.storage || {})) {
    const r = reads(k);
    if (!r) problems.push(`${to.version} declares nothing about ${k}: its compatibility is unknown`);
    else if (!r.includes(s.writes)) problems.push(`${to.version} can't read ${k} written as ${s.writes}`);
  }
  return { ok: !problems.length, rollback: true, problems };
}

// cdk diff (change-set method) as text: what would change, and whether any of
// it removes or replaces a resource, or touches IAM or security groups.
function classifyDiff(text) {
  const lines = String(text).split("\n");
  const removed = lines.filter(l => /^\[-\] AWS::/.test(l)).map(l => l.split(" ").slice(1, 3).join(" "));
  const added = lines.filter(l => /^\[\+\] AWS::/.test(l)).map(l => l.split(" ").slice(1, 3).join(" "));
  const changed = lines.filter(l => /^\[~\] AWS::/.test(l)).map(l => l.split(" ").slice(1, 3).join(" "));
  const replaced = lines.filter(l => /requires replacement|may be replaced|replace\)/i.test(l)).map(l => l.trim());
  const iam = /^IAM Statement Changes|^IAM Policy Changes|^Security Group Changes/m.test(text);
  const none = /There were no differences|Number of stacks with differences: 0/.test(text);
  const refused = [...removed.map(r => `removes ${r}`), ...replaced.map(r => `replaces: ${r}`)];
  return { none, added, changed, removed, replaced, iam, refused };
}

// The decrypted configuration's identity: SHA-256 over its files, in order.
function fingerprint(dir) {
  const h = crypto.createHash("sha256");
  for (const f of ["cdk/config.json", "app/.env"]) { h.update(f + "\0"); h.update(fs.readFileSync(path.join(dir, f))); h.update("\0"); }
  return "sha256:" + h.digest("hex");
}

// ── Effects ──────────────────────────────────────────────────────────────────
const sh = (cmd, args, opt = {}) => {
  const r = spawnSync(cmd, args, { encoding: "utf8", maxBuffer: 1 << 28, ...opt });
  if (r.status !== 0 && !opt.allowFail) throw new Error(`${cmd} ${args.slice(0, 3).join(" ")} failed: ${(r.stderr || r.stdout || "").trim().split("\n").slice(-3).join(" | ")}`);
  return r;
};
const git = (dir, ...a) => sh("git", ["-C", dir, ...a]).stdout.trim();
const readJson = (f, dflt) => fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : dflt;
const writeJson = (f, v) => fs.writeFileSync(f, JSON.stringify(v, null, 2) + "\n");

// The tag, fetched and proven to be the requested commit and tree.
function fetchRelease(deploy, lock, remote) {
  const repo = path.join(deploy, ".cache/platform.git");
  if (!fs.existsSync(repo)) sh("git", ["clone", "--quiet", "--bare", remote, repo]);
  sh("git", ["-C", repo, "fetch", "--quiet", "--force", "--tags", remote, "+refs/heads/*:refs/heads/*"]);
  const commit = git(repo, "rev-parse", `${lock.tag}^{commit}`), tree = git(repo, "rev-parse", `${lock.tag}^{tree}`);
  if (commit !== lock.commit) throw new Error(`${lock.tag} is ${commit}, release.lock says ${lock.commit}`);
  if (tree !== lock.tree) throw new Error(`${lock.tag}'s tree is ${tree}, release.lock says ${lock.tree}`);
  if (git(repo, "cat-file", "-t", lock.tag) !== "tag") throw new Error(`${lock.tag} is not an annotated tag`);
  // A clean export of exactly that tree: nothing untracked can reach a build.
  const build = path.join(deploy, ".cache", `build-${commit.slice(0, 12)}`);
  fs.rmSync(build, { recursive: true, force: true }); fs.mkdirSync(build, { recursive: true });
  const tar = sh("git", ["-C", repo, "archive", "--format=tar", commit], { encoding: "buffer" }).stdout;
  sh("tar", ["-x", "-C", build], { input: tar, encoding: "buffer" });
  return { build, commit, tree };
}

// Decrypted for one command into a private folder; removed whatever happens.
function withConfig(deploy, fn) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lifedeck-cfg-")); fs.chmodSync(tmp, 0o700);
  try {
    for (const [src, dst, type] of [["config/cdk.config.sops.json", "cdk/config.json", "json"], ["config/app.env.sops", "app/.env", "dotenv"]]) {
      fs.mkdirSync(path.join(tmp, path.dirname(dst)), { recursive: true, mode: 0o700 });
      const out = sh("sops", ["--decrypt", "--input-type", type, "--output-type", type, path.join(deploy, src)]).stdout;
      fs.writeFileSync(path.join(tmp, dst), out, { mode: 0o600 });
    }
    return fn(tmp, fingerprint(tmp));
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

const envWith = cfg => ({ ...process.env, LIFEDECK_CONFIG_DIR: cfg, TS_NODE_TRANSPILE_ONLY: "1" });
const install = build => {
  sh("npm", ["ci", "--no-audit", "--no-fund", "--silent"], { cwd: path.join(build, "app") });
  sh("npm", ["ci", "--no-audit", "--no-fund", "--silent"], { cwd: path.join(build, "cdk") });
  sh("npm", ["ci", "--no-audit", "--no-fund", "--silent", "--omit=dev"], { cwd: path.join(build, "cdk/lambda") });
};
const assetKeys = template => [...new Set(Object.values(template.Resources || {}).filter(r => r.Type === "AWS::Lambda::Function" && r.Properties?.Code?.S3Key).map(r => r.Properties.Code.S3Key))];

function plan(deploy, remote, opts) {
  const lock = parseLock(fs.readFileSync(path.join(deploy, "release.lock"), "utf8"));
  const { build, commit, tree } = fetchRelease(deploy, lock, remote);
  const manifest = checkManifest(readJson(path.join(build, "release.json")), lock.tag);
  const verified = readJson(path.join(deploy, "deployed.json"), null);
  const rb = verified?.manifest ? rollbackCheck(verified.manifest, manifest) : { ok: true, rollback: false, problems: [] };
  if (!rb.ok) throw new Error(`rollback refused: ${rb.problems.join("; ")}`);
  install(build);
  if (!opts.skipTests) for (const t of fs.readdirSync(path.join(build, "cdk/lambda")).filter(f => /^test_.*\.js$/.test(f)))
    sh("node", ["--test", path.join("cdk/lambda", t)], { cwd: build, env: { ...process.env, AWS_CONFIG_FILE: "/dev/null", AWS_SHARED_CREDENTIALS_FILE: "/dev/null" } });
  return withConfig(deploy, (cfg, configFingerprint) => {
    const out = path.join(build, "cdk/cdk.out");
    sh("npx", ["cdk", "synth", STACK, "--quiet", "-o", out], { cwd: path.join(build, "cdk"), env: envWith(cfg) });
    const template = readJson(path.join(out, `${STACK}.template.json`));
    const diffText = sh("npx", ["cdk", "diff", STACK, "-a", out], { cwd: path.join(build, "cdk"), env: envWith(cfg), allowFail: true }).stdout;
    const diff = classifyDiff(diffText);
    if (diff.refused.length) throw new Error(`plan refused: ${diff.refused.join("; ")}`);
    if (diff.iam && !opts.allowIam) throw new Error("plan refused: IAM or security-group changes need --allow-iam (separately authorized)");
    const p = { requested: lock, manifest, configFingerprint, assets: assetKeys(template), diff: { none: diff.none, added: diff.added, changed: diff.changed, iam: diff.iam },
      rollback: rb.rollback, writePause: manifest.writePause, at: new Date().toISOString() };
    fs.mkdirSync(path.join(deploy, ".state"), { recursive: true });
    writeJson(path.join(deploy, ".state/plan.json"), p);
    fs.writeFileSync(path.join(deploy, ".state/diff.txt"), diffText);
    return p;
  });
}

function loadPlan(deploy) {
  const p = readJson(path.join(deploy, ".state/plan.json"), null);
  if (!p) throw new Error("no plan: run `plan` first");
  const lock = parseLock(fs.readFileSync(path.join(deploy, "release.lock"), "utf8"));
  if (p.requested.commit !== lock.commit) throw new Error("release.lock changed since the plan");
  if (Date.now() - Date.parse(p.at) > PLAN_TTL_MS) throw new Error("the plan is more than two hours old: plan again");
  return p;
}

const aws = (...a) => JSON.parse(sh("aws", [...a, "--output", "json"]).stdout || "null");
const concurrency = fn => aws("lambda", "get-function-concurrency", "--function-name", fn)?.ReservedConcurrentExecutions ?? null;
const stackFunctions = () => aws("cloudformation", "list-stack-resources", "--stack-name", STACK).StackResourceSummaries
  .filter(r => r.ResourceType === "AWS::Lambda::Function" && /^Tripdeck(Api|Pending)Lambda/.test(r.LogicalResourceId)).map(r => r.PhysicalResourceId);

function deploy(deploy, opts) {
  const p = loadPlan(deploy);
  const build = path.join(deploy, ".cache", `build-${p.requested.commit.slice(0, 12)}`);
  if (p.writePause?.required) {
    const open = stackFunctions().filter(fn => concurrency(fn) !== 0);
    if (open.length) throw new Error(`this release needs writes paused (RUNBOOK → Record integrity); still open: ${open.join(", ")}`);
  }
  return withConfig(deploy, (cfg, fp) => {
    if (fp !== p.configFingerprint) throw new Error("the configuration changed since the plan: plan again");
    writeJson(path.join(deploy, ".state/deploying.json"), { requested: p.requested, configFingerprint: fp, startedAt: new Date().toISOString() });
    sh("npx", ["cdk", "deploy", STACK, "-a", path.join(build, "cdk/cdk.out"), "--require-approval", "never"], { cwd: path.join(build, "cdk"), env: envWith(cfg), stdio: "inherit" });
    if (!opts.stackOnly) sh("./deploy.sh", [], { cwd: build, env: envWith(cfg), stdio: "inherit" });
    return { deployed: p.requested.tag, verified: false };
  });
}

// What runs must be what was planned, before it counts as deployed.
async function verify(deploy, opts) {
  const p = loadPlan(deploy);
  const build = path.join(deploy, ".cache", `build-${p.requested.commit.slice(0, 12)}`);
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok: !!ok, ...(detail ? { detail } : {}) });
  const stack = aws("cloudformation", "describe-stacks", "--stack-name", STACK).Stacks[0];
  check("stack settled", /_COMPLETE$/.test(stack.StackStatus) && !/ROLLBACK/.test(stack.StackStatus), stack.StackStatus);
  const live = JSON.parse(sh("aws", ["cloudformation", "get-template", "--stack-name", STACK, "--query", "TemplateBody", "--output", "json"]).stdout);
  check("Lambda code is the planned package", JSON.stringify(assetKeys(live).sort()) === JSON.stringify([...p.assets].sort()), assetKeys(live).join(","));
  const pending = stackFunctions().find(f => /Pending/.test(f));
  const sc = pending && aws("lambda", "get-function-configuration", "--function-name", pending).Environment?.Variables?.SOURCE_COMMIT;
  check("the pending Lambda reports the requested commit", sc && p.requested.commit.startsWith(sc), sc);
  for (const fn of stackFunctions()) check(`${fn} accepts work (writes not paused)`, concurrency(fn) !== 0);
  if (!opts.stackOnly) {
    const url = stack.Outputs.find(o => o.OutputKey === "CloudFrontURL")?.OutputValue?.replace(/\/$/, "");
    const dist = path.join(build, "app/dist"); const files = [];
    const walk = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); e.isDirectory() ? walk(f) : files.push(path.relative(dist, f)); } };
    walk(dist);
    let same = 0; const differ = [];
    for (const f of files) { const r = await fetch(`${url}/${f}`); const b = Buffer.from(await r.arrayBuffer()); b.equals(fs.readFileSync(path.join(dist, f))) ? same++ : differ.push(f); }
    check(`frontend: ${same} of ${files.length} files are the built release`, !differ.length, differ.slice(0, 5).join(","));
  }
  const ok = checks.every(c => c.ok);
  const record = { ...p.requested, manifest: p.manifest, configFingerprint: p.configFingerprint, assets: p.assets, verifiedAt: new Date().toISOString(), checks };
  if (ok) { writeJson(path.join(deploy, "deployed.json"), record); fs.appendFileSync(path.join(deploy, "history.jsonl"), JSON.stringify(record) + "\n"); }
  return { ok, checks };
}

function status(deploy) {
  const lock = fs.existsSync(path.join(deploy, "release.lock")) ? parseLock(fs.readFileSync(path.join(deploy, "release.lock"), "utf8")) : null;
  const v = readJson(path.join(deploy, "deployed.json"), null);
  return { requested: lock && `${lock.tag} ${lock.commit.slice(0, 12)}`, verified: v ? `${v.tag || v.label} ${String(v.commit || "").slice(0, 12)} at ${v.verifiedAt || v.observedAt}` : null,
    matches: !!(lock && v && v.commit === lock.commit) };
}

module.exports = { semver, cmpVersion, parseLock, checkManifest, rollbackCheck, classifyDiff, fingerprint };

if (require.main === module) {
  const argv = process.argv.slice(2), cmd = argv[0];
  const arg = n => { const i = argv.indexOf(`--${n}`); return i > 0 ? argv[i + 1] : null; };
  const flag = n => argv.includes(`--${n}`);
  const dir = path.resolve(arg("deploy") || process.cwd());
  const opts = { skipTests: flag("skip-tests"), allowIam: flag("allow-iam"), stackOnly: flag("stack-only") };
  (async () => {
    if (cmd === "status") return status(dir);
    if (cmd === "plan") return plan(dir, arg("public") || PUBLIC, opts);
    if (cmd === "deploy") return deploy(dir, opts);
    if (cmd === "verify") return verify(dir, opts);
    if (cmd === "rollback-check") {
      const v = readJson(path.join(dir, "deployed.json"), null);
      if (!v?.manifest) throw new Error("nothing verified to roll back from");
      const to = arg("to"); if (!to) throw new Error("--to vX.Y.Z");
      const repo = path.join(dir, ".cache/platform.git");
      if (!fs.existsSync(repo)) sh("git", ["clone", "--quiet", "--bare", arg("public") || PUBLIC, repo]);
      sh("git", ["-C", repo, "fetch", "--quiet", "--force", "--tags", arg("public") || PUBLIC]);
      const shown = sh("git", ["-C", repo, "show", `${to}:release.json`], { allowFail: true });
      return rollbackCheck(v.manifest, shown.status === 0 ? JSON.parse(shown.stdout) : { version: to.replace(/^v/, "") });
    }
    throw new Error("usage: lifedeck-deploy.js status|plan|deploy|verify|rollback-check [--deploy DIR]");
  })().then(r => { console.log(JSON.stringify(r, null, 2)); if (r && r.ok === false) process.exit(1); })
    .catch(e => { console.error(`✗ ${e.message}`); process.exit(1); });
}
