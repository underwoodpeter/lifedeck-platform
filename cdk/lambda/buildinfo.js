// Which code is running, for run manifests: the commit the stack was
// deployed from (SOURCE_COMMIT, set at synth; SOURCE_DIRTY "1" when
// cdk/lambda had uncommitted changes then, as it does for every DCP, which
// deploys before it commits) and a build id: the SHA-256 of the handler
// sources themselves, so a manifest names the exact code even when the
// commit came after the deploy. Recompute it from any checkout:
//   node cdk/lambda/buildinfo.js
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

// Every top-level .js file but the tests, by name, in name order.
function buildId(dir = __dirname) {
  const h = crypto.createHash("sha256");
  for (const f of fs.readdirSync(dir).filter(f => f.endsWith(".js") && !f.startsWith("test_")).sort())
    h.update(`${f}\0`).update(fs.readFileSync(path.join(dir, f))).update("\0");
  return h.digest("hex");
}

let cached = null;
function buildInfo() {
  const dirty = process.env.SOURCE_DIRTY;
  return cached ||= { commit: process.env.SOURCE_COMMIT || null, dirty: dirty === "1" ? true : dirty === "0" ? false : null, buildId: buildId() };
}

if (require.main === module) console.log(buildId());

module.exports = { buildId, buildInfo };
