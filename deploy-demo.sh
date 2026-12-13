#!/bin/bash

# ─── LIFEDECK PUBLIC DEMO DEPLOY ──────────────────────────────────────────────
# Builds the demo (sample data, no login: vite build --mode demo) and uploads it
# to the LifeDeckDemoStack bucket. Bucket/distribution come from the stack's
# outputs, so run `cdk deploy LifeDeckDemoStack` once first.

set -e

APP_DIR="$(cd "$(dirname "$0")" && pwd)/app"
out() { aws cloudformation describe-stacks --stack-name LifeDeckDemoStack --region us-east-1 \
  --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue" --output text; }
S3_BUCKET="$(out DemoBucketName)"
CF_DIST="$(out DemoDistributionId)"
URL="$(out DemoUrl)"

echo "📦 Building demo..."
cd "$APP_DIR"
rm -rf dist-demo
npx vite build --mode demo

echo "☁️  Uploading to s3://$S3_BUCKET ..."
aws s3 sync dist-demo/ "s3://$S3_BUCKET" --delete \
  --cache-control "max-age=0,no-cache,no-store,must-revalidate"

echo "🌐 Invalidating CloudFront..."
aws cloudfront create-invalidation --distribution-id "$CF_DIST" --paths "/*" \
  --output text --query 'Invalidation.Status'

echo "✅ Demo live: $URL"
