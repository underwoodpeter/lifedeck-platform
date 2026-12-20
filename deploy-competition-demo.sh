#!/bin/bash

# ─── LIFEDECK OPENCLAW CHALLENGE DEMO DEPLOY ──────────────────────────────────
# Builds the competition demo (vite build --mode competition: the recovered synthetic
# household, no login, no backend) and uploads it to the LifeDeckCompetitionDemoStack
# bucket. Bucket/distribution come from that stack's outputs, so run
# `cdk deploy LifeDeckCompetitionDemoStack` once first. The general demo
# (LifeDeckDemoStack, deploy-demo.sh) is a separate stack and is not touched.
#
# Run it with credentials selected for the intended account, e.g.
#   aws_guard.py run production-admin -- tools/competition-demo/deploy-stack.sh upload
# It refuses a checkout with uncommitted changes, so the build matches a commit.

set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
APP_DIR="$ROOT/app"
STACK=LifeDeckCompetitionDemoStack
[ -z "$(git -C "$ROOT" status --porcelain)" ] || { echo "Refusing: the checkout has uncommitted changes." >&2; exit 1; }
COMMIT="$(git -C "$ROOT" rev-parse HEAD)"
# Only as the restricted deployer role (tools/competition-demo/deploy-stack.sh upload).
case "$(aws sts get-caller-identity --query Arn --output text)" in */lifedeck-competition-demo-deployer/*) ;; *) echo "Refusing: run through tools/competition-demo/deploy-stack.sh upload (the deployer role)." >&2; exit 1;; esac

out() { aws cloudformation describe-stacks --stack-name "$STACK" --region us-east-1 \
  --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue" --output text; }
S3_BUCKET="$(out DemoBucketName)"
CF_DIST="$(out DemoDistributionId)"
URL="$(out DemoUrl)"
[ -n "$S3_BUCKET" ] && [ "$S3_BUCKET" != "None" ] || { echo "No $STACK outputs: deploy the stack first." >&2; exit 1; }

echo "📦 Building the competition demo from $COMMIT..."
cd "$APP_DIR"
rm -rf dist-competition
"$ROOT/tools/competition-demo/fetch-jspdf.sh"     # pinned by SHA-256; the build refuses anything else
npx vite build --mode competition
node -e '
const fs = require("fs"), crypto = require("crypto"), path = require("path");
const files = []; (function walk(d) { for (const f of fs.readdirSync(d).sort()) { const p = path.join(d, f);
  if (fs.statSync(p).isDirectory()) walk(p); else files.push([path.relative("dist-competition", p), crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex")]); } })("dist-competition");
const ds = fs.readFileSync("src/demo/competition/dataset.js", "utf8");
fs.writeFileSync("dist-competition/build-info.json", JSON.stringify({ commit: process.argv[1], datasetVersion: ds.match(/DATASET_VERSION = "([^"]+)"/)[1],
  datasetSha256: crypto.createHash("sha256").update(ds).digest("hex"), builtAt: new Date().toISOString(), files: Object.fromEntries(files) }, null, 1));
' "$COMMIT"

echo "☁️  Uploading to s3://$S3_BUCKET ..."
aws s3 sync dist-competition/ "s3://$S3_BUCKET" --delete \
  --cache-control "max-age=0,no-cache,no-store,must-revalidate"

echo "🌐 Invalidating CloudFront ($CF_DIST)..."
aws cloudfront create-invalidation --distribution-id "$CF_DIST" --paths "/*" \
  --output text --query 'Invalidation.Status'

echo "✅ Competition demo live: $URL  (build-info.json: $URL/build-info.json)"
