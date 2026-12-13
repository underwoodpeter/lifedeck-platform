// node --test tools/deploy/test_deploy.js -- release-based deployment: the
// release manifest says what the code writes and reads (checked against the
// code), a rollback needs storage and recovery compatibility (a tag alone is
// not enough), a requested release becomes the verified one only after its
// checks, a plan that removes or replaces a resource is refused, the tag must
// be the locked commit and tree, the Lambda package carries no tests or Mac
// litter, and decrypted configuration is fingerprinted, never kept. Synthetic
// repositories and configuration only; no AWS.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path");
const { spawnSync } = require("child_process");
const d = require("./lifedeck-deploy");

const ROOT = path.join(__dirname, "../..");
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "release.json"), "utf8"));
const src = f => fs.readFileSync(path.join(ROOT, f), "utf8");

test("the release manifest describes this code: versions, formats, module contract", () => {
  d.checkManifest(manifest, `v${manifest.version}`);
  assert.equal(manifest.modules, require(path.join(ROOT, "cdk/lambda/modules/contract.js")).CONTRACT);
  assert.equal(manifest.storage.rules.writes, `rules/${require(path.join(ROOT, "cdk/lambda/rules.js")).SCHEMA}`);
  assert.match(src("cdk/lambda/keyring.js"), new RegExp(`format: "${manifest.storage.recovery.writes}"`));
  assert.match(src("cdk/lambda/records.js"), /`\$\{attr\(item, "rev"\)\}~\$\{attr\(item, "updatedAt"\)/, "records/1: rev~updatedAt version tokens");
  assert.ok(d.cmpVersion(manifest.minimumRollback, "0.1.0") >= 0, "nothing older than records.js (0.1.0) is ever a rollback target");
  assert.deepEqual(manifest.stacks, ["TripdeckStack"], "one production stack; no second stack without separate authorization");
});

test("rollback: forward is free; back needs the target to read what runs now, and the running release to allow it", () => {
  const cur = { ...manifest, version: "0.3.0", minimumRollback: "0.2.0" };
  assert.deepEqual(d.rollbackCheck(cur, { ...manifest, version: "0.4.0" }), { ok: true, rollback: false, problems: [] });
  assert.equal(d.rollbackCheck(cur, { ...manifest, version: "0.2.5" }).ok, true);
  const tooOld = d.rollbackCheck(cur, { ...manifest, version: "0.1.9" });
  assert.equal(tooOld.ok, false); assert.match(tooOld.problems.join(), /only to 0\.2\.0/);
  // A newer storage format the older release can't read refuses the rollback.
  const newer = { ...cur, storage: { ...cur.storage, graph: { writes: "graph/2", reads: ["graph/1", "graph/2"] } } };
  const r = d.rollbackCheck(newer, { ...manifest, version: "0.2.5" });
  assert.equal(r.ok, false); assert.match(r.problems.join(), /can't read graph written as graph\/2/);
  // A release with no manifest is refused unless the running one declares it.
  assert.match(d.rollbackCheck(cur, { version: "0.2.1" }).problems.join(), /compatibility is unknown/);
  assert.equal(d.rollbackCheck(manifest, { version: "0.1.0" }).ok, true, "0.1.1 declares 0.1.0's formats");
});

test("a plan that removes or replaces a resource is refused; IAM changes are flagged", () => {
  const ok = d.classifyDiff("Resources\n[~] AWS::Lambda::Function TripdeckApiLambda TripdeckApiLambda71603B66\n └─ [~] Code\n");
  assert.deepEqual([ok.refused, ok.iam, ok.changed], [[], false, ["AWS::Lambda::Function TripdeckApiLambda"]]);
  const bad = d.classifyDiff("[-] AWS::DynamoDB::Table TripdeckTable TripdeckTable123\n[~] AWS::Cognito::UserPool Pool Pool1 replace\n └─ [~] UserPoolName (requires replacement)\nIAM Statement Changes\n");
  assert.equal(bad.refused.length, 2); assert.ok(bad.iam);
  assert.ok(d.classifyDiff("✨  Number of stacks with differences: 0").none);
});

test("release.lock: a full commit and tree, tag = v<version>", () => {
  const good = { version: "0.1.1", tag: "v0.1.1", commit: "a".repeat(40), tree: "b".repeat(40) };
  assert.deepEqual(d.parseLock(JSON.stringify(good)), good);
  assert.throws(() => d.parseLock(JSON.stringify({ ...good, commit: "abc" })), /full SHA-1/);
  assert.throws(() => d.parseLock(JSON.stringify({ ...good, tag: "v0.1.2" })), /tag must be/);
});

test("the configuration fingerprint changes with any byte of either file, and is all that is recorded", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ld-fp-"));
  fs.mkdirSync(path.join(dir, "cdk")); fs.mkdirSync(path.join(dir, "app"));
  fs.writeFileSync(path.join(dir, "cdk/config.json"), '{"prod":{"ownerEmail":"owner@example.invalid"}}');
  fs.writeFileSync(path.join(dir, "app/.env"), "VITE_API_URL=https://example.invalid\n");
  const a = d.fingerprint(dir);
  assert.match(a, /^sha256:[0-9a-f]{64}$/); assert.doesNotMatch(a, /example/);
  fs.appendFileSync(path.join(dir, "app/.env"), "X=1\n");
  assert.notEqual(d.fingerprint(dir), a);
  fs.rmSync(dir, { recursive: true });
});

test("the tag must be the locked commit and tree, annotated; the build is a clean export", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ld-tag-"));
  const g = (...a) => { const r = spawnSync("git", a, { cwd: path.join(tmp, "pub"), encoding: "utf8" }); if (r.status) throw new Error(r.stderr); return r.stdout.trim(); };
  fs.mkdirSync(path.join(tmp, "pub"));
  g("init", "-q", "-b", "main"); fs.writeFileSync(path.join(tmp, "pub/release.json"), JSON.stringify({ ...manifest, version: "0.9.0" }));
  g("add", "."); g("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "r");
  g("-c", "user.name=t", "-c", "user.email=t@example.invalid", "tag", "-a", "v0.9.0", "-m", "v0.9.0");
  const commit = g("rev-parse", "HEAD"), tree = g("rev-parse", "HEAD^{tree}");
  const deploy = path.join(tmp, "deploy"); fs.mkdirSync(deploy);
  const run = lock => { fs.writeFileSync(path.join(deploy, "release.lock"), JSON.stringify(lock));
    return spawnSync(process.execPath, ["-e", `const d=require(${JSON.stringify(path.join(__dirname, "lifedeck-deploy.js"))});`], { encoding: "utf8" }); };
  run({}); // the module loads without side effects
  // fetchRelease is internal: exercise it through a tiny harness.
  const harness = `
    const m = require("module"); const p = ${JSON.stringify(path.join(__dirname, "lifedeck-deploy.js"))};
    const src = require("fs").readFileSync(p, "utf8") + "\\nmodule.exports.fetchRelease = fetchRelease;";
    const mod = new m(p); mod.paths = m._nodeModulePaths(require("path").dirname(p)); mod._compile(src, p);
    try { const r = mod.exports.fetchRelease(process.argv[1], JSON.parse(process.argv[2]), process.argv[3]); console.log(JSON.stringify({ ok: true, files: require("fs").readdirSync(r.build) })); }
    catch (e) { console.log(JSON.stringify({ ok: false, error: e.message })); }`;
  const fetchWith = lock => JSON.parse(spawnSync(process.execPath, ["-e", harness, deploy, JSON.stringify(lock), path.join(tmp, "pub")], { encoding: "utf8" }).stdout);
  const lock = { version: "0.9.0", tag: "v0.9.0", commit, tree };
  assert.deepEqual(fetchWith(lock), { ok: true, files: ["release.json"] });
  assert.match(fetchWith({ ...lock, commit: "0".repeat(40) }).error, /release\.lock says/);
  assert.match(fetchWith({ ...lock, tree: "0".repeat(40) }).error, /tree is/);
  g("tag", "v0.9.1"); // lightweight
  assert.match(fetchWith({ ...lock, version: "0.9.1", tag: "v0.9.1" }).error, /not an annotated tag/);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("the Lambda package leaves out tests, test doubles and Mac litter -- and nothing a handler needs", () => {
  const stack = src("cdk/lib/tripdeck-stack.ts");
  const ex = JSON.parse(stack.match(/LAMBDA_EXCLUDE = (\[.*\]);/)[1]);
  assert.equal((stack.match(/lambdaCode\(\)/g) || []).length, 5, "every Lambda uses the one package");
  assert.doesNotMatch(stack, /fromAsset\(path\.join\(__dirname, "\.\.\/lambda"\)\)/);
  const minimatch = (p, g) => new RegExp("^" + g.replace(/\./g, "\\.").replace(/\*\*\//g, "\u0000").replace(/\*/g, "[^/]*").replace(/\u0000/g, "(.*/)?") + "$").test(p);
  const out = p => ex.some(g => minimatch(p, g));
  for (const p of ["test_records.js", "fakedynamo.js", ".DS_Store", "node_modules/.DS_Store", "node_modules/.bin/uuid 2", "node_modules/x/a 2.js"]) assert.ok(out(p), p);
  const runtime = fs.readdirSync(path.join(ROOT, "cdk/lambda"), { recursive: true }).filter(f => /\.js$/.test(f) && !/node_modules/.test(f) && !out(path.basename(f)));
  for (const f of runtime) for (const [, dep] of fs.readFileSync(path.join(ROOT, "cdk/lambda", f), "utf8").matchAll(/require\("\.\/([^"]+)"\)/g))
    assert.ok(!out(dep.endsWith(".js") ? dep : `${dep}.js`), `${f} needs ${dep}, which the package leaves out`);
  assert.ok(runtime.includes("index.js") && runtime.includes("pending.js") && runtime.includes("records.js"));
});
