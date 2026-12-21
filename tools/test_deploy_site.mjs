// tools/deploy-site.sh, offline: a stub `aws` on PATH answers the calls it makes and logs them,
// and the script runs in a throwaway clone of this repository with release tags made there.
//   node --test tools/test_deploy_site.mjs        (needs cdk/node_modules and jq)
// Covers: the repository root is found wherever the script is run from (incident 2026-12-21:
// it looked one directory too high and refused); the website and competition-demo paths plan
// their own stack from their own tag; and anything but a clean checkout at an annotated tag of
// that site's kind fails closed, before any change set, upload or deletion.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";

const REPO = path.resolve(new URL("..", import.meta.url).pathname);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "deploy-site-"));
const clone = path.join(tmp, "clone"), bin = path.join(tmp, "bin"), log = path.join(tmp, "calls.log"), cfg = path.join(tmp, "config");
const git = (...a) => execFileSync("git", ["-C", clone, "-c", "user.name=test", "-c", "user.email=test@example.invalid", ...a], { encoding: "utf8" }).trim();

// A clone of the committed tree with the working copy of the script under test, and the
// repository's installed CDK modules (excluded, so the clone stays clean).
execFileSync("git", ["clone", "-q", "--no-hardlinks", REPO, clone]);
fs.copyFileSync(path.join(REPO, "tools/deploy-site.sh"), path.join(clone, "tools/deploy-site.sh"));
fs.symlinkSync(path.join(REPO, "cdk/node_modules"), path.join(clone, "cdk/node_modules"));
fs.appendFileSync(path.join(clone, ".git/info/exclude"), "cdk/node_modules\n");
git("commit", "-q", "--allow-empty", "-am", "script under test");

fs.mkdirSync(bin); fs.mkdirSync(path.join(cfg, "cdk"), { recursive: true });
// A certificate ARN of the right shape, built here (a literal id would look like a real one to the release scan).
const placeholderCertificate = n => `arn:aws:acm:us-east-1:111122223333:certificate/${["0".repeat(8), "0".repeat(4), "0".repeat(4), "0".repeat(4), String(n).padStart(12, "0")].join("-")}`;
const example = JSON.parse(fs.readFileSync(path.join(REPO, "cdk/config.example.json"), "utf8"));
fs.writeFileSync(path.join(cfg, "cdk/config.json"), JSON.stringify({ ...example, web: { domain: "example.org", hostedZoneId: "Z0000000000EXAMPLE",
  adminRoleArn: "arn:aws:iam::111122223333:role/Admin", budgetEmail: "owner@example.invalid", budgetLimitUsd: 5,
  certificateArns: { website: placeholderCertificate(1), "competition-demo": placeholderCertificate(2) } } }));
fs.writeFileSync(path.join(bin, "aws"), `#!/bin/bash
echo "$*" >> "${log}"
case "$1 $2" in
  "sts get-caller-identity") if [[ "$*" == *Arn* ]]; then echo "arn:aws:sts::111122223333:assumed-role/$STUB_ROLE/test"; else echo 111122223333; fi;;
  "sts assume-role") echo '{"AccessKeyId":"STUB","SecretAccessKey":"stub","SessionToken":"stub"}';;
  "cloudformation describe-stacks") [ -n "$STUB_STATUS" ] || exit 254; case "$*" in *"--output text"*) echo "$STUB_STATUS";; *) echo '["'"$STUB_STATUS"'", null]';; esac;;
  "cloudformation execute-change-set") ;;
  "cloudformation create-change-set") echo '{}';;
  "cloudformation wait") ;;
  "cloudformation describe-change-set") echo '{"Status":"CREATE_COMPLETE"}';;
  *) echo "stub: unexpected call: $*" >&2; exit 1;;
esac
`, { mode: 0o755 });

const run = (site, cmd, { cwd = os.tmpdir(), script = path.join(clone, "tools/deploy-site.sh"), args = [], env = {} } = {}) => {
  fs.writeFileSync(log, "");
  const r = spawnSync("bash", [script, site, cmd, ...args], { cwd, encoding: "utf8",
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, LIFEDECK_CONFIG_DIR: cfg, STUB_ROLE: `lifedeck-${site}-deployer`, TS_NODE_TRANSPILE_ONLY: "1", ...env } });
  return { code: r.status, out: r.stdout + r.stderr, calls: fs.readFileSync(log, "utf8").split("\n").filter(Boolean) };
};
const changesNothing = calls => calls.every(c => /^sts /.test(c) || /^cloudformation describe-stacks/.test(c));
const tag = (name, annotated = true) => annotated ? git("tag", "-a", name, "-m", name) : git("tag", name);
const untag = name => git("tag", "-d", name);

test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test("fails closed: no release tag, a lightweight tag, the other site's tag, a dirty checkout", () => {
  for (const site of ["website", "competition-demo"]) for (const cmd of ["plan", "upload"]) {
    const r = run(site, cmd);
    assert.notEqual(r.code, 0, `${site} ${cmd} without a tag`); assert.match(r.out, /refusing: HEAD is not a .* release tag/); assert.ok(changesNothing(r.calls), r.calls.join("\n"));
  }
  tag("site-v0.0.1", false);
  let r = run("website", "plan"); assert.notEqual(r.code, 0); assert.match(r.out, /not an annotated tag|not a site-v\* release tag/); assert.ok(changesNothing(r.calls));
  untag("site-v0.0.1");
  tag("competition-demo-v0");
  r = run("website", "plan"); assert.notEqual(r.code, 0, "a demo tag can't release the website"); assert.ok(changesNothing(r.calls));
  untag("competition-demo-v0");
  tag("site-v0.0.2");
  fs.writeFileSync(path.join(clone, "site/pages/index.md"), "changed\n");
  r = run("website", "plan"); assert.notEqual(r.code, 0); assert.match(r.out, /uncommitted changes/); assert.ok(changesNothing(r.calls));
  git("checkout", "-q", "--", "site/pages/index.md"); untag("site-v0.0.2");
  r = run("nonsense", "plan"); assert.equal(r.code, 2); assert.equal(r.calls.length, 0);
});

test("finds the repository root from any working directory, and plans each site's own stack from its own tag", () => {
  tag("site-v0.0.3"); tag("competition-demo-v0");
  for (const [site, stack, release] of [["website", "LifeDeckWebsiteStack", "site-v0.0.3"], ["competition-demo", "LifeDeckCompetitionDemoStack", "competition-demo-v0"]]) {
    for (const [where, opts] of [["an unrelated directory", { cwd: os.tmpdir() }], ["the repository root", { cwd: clone, script: "tools/deploy-site.sh" }], ["tools/", { cwd: path.join(clone, "tools"), script: "./deploy-site.sh" }]]) {
      const r = run(site, "plan", opts);
      assert.equal(r.code, 0, `${site} from ${where}: ${r.out}`);
      assert.match(r.out, new RegExp(`planning ${stack} from ${release}`));
      const create = r.calls.find(c => c.startsWith("cloudformation create-change-set"));
      assert.ok(create, "a change set is created");
      assert.match(create, new RegExp(`--stack-name ${stack} `));
      assert.match(create, new RegExp(`--role-arn arn:aws:iam::111122223333:role/lifedeck-${site}-cfn`));
      assert.match(create, new RegExp(`--description ${release}`));
      assert.match(create, new RegExp(`${stack}\\.template\\.json`));
      assert.ok(!r.calls.some(c => /execute-change-set|delete-stack|s3 |s3api /.test(c)), "plan executes, uploads and deletes nothing");
    }
  }
  untag("site-v0.0.3"); untag("competition-demo-v0");
});

test("execute waits on the right waiter and fails with the stack's status, not an hour on the wrong one", () => {
  for (const [status, want, waiter] of [["REVIEW_IN_PROGRESS", 1, "stack-create-complete"], ["UPDATE_COMPLETE", 0, "stack-update-complete"]]) {
    const r = run("website", "execute", { args: ["lifedeck-website-x"], env: { STUB_STATUS: status } });
    assert.ok(r.calls.some(c => c.startsWith(`cloudformation wait ${waiter}`)), `${status}: ${waiter}\n${r.calls.join("\n")}`);
    assert.equal(r.calls.filter(c => c.startsWith("cloudformation wait")).length, 1, "one waiter only");
    // the stub keeps reporting the starting status: REVIEW_IN_PROGRESS after execution is a failure
    assert.equal(r.code === 0 ? 0 : 1, want, `${status}: ${r.out}`);
  }
});
