#!/bin/bash

# ─── TRIPDECK DEPLOY SCRIPT ───────────────────────────────────────────────────
# Double-click this file or run: bash deploy.sh
# Builds the React app and deploys to AWS S3 + CloudFront

set -e  # Stop on any error

APP_DIR="$(cd "$(dirname "$0")" && pwd)/app"
# Bucket/distribution come from the stack's outputs (cdk deploy TripdeckStack first).
out() { aws cloudformation describe-stacks --stack-name TripdeckStack --region us-east-1 \
  --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue" --output text; }
S3_BUCKET="$(out S3SiteBucket)"
CF_DIST="$(out CloudFrontDistributionId)"
URL="$(out CloudFrontURL)"

echo ""
echo "🚀 TRIPDECK DEPLOY"
echo "────────────────────────────────"

# 1. Build
echo "📦 Building..."
cd "$APP_DIR"
rm -rf dist
npm run build
echo "✅ Build complete"

# 2. Upload JS/CSS with no-cache headers
echo "☁️  Uploading to S3..."
aws s3 sync dist/ "s3://$S3_BUCKET" \
  --delete \
  --cache-control "max-age=0,no-cache,no-store,must-revalidate" \
  --exclude "*.html"

# 3. Upload HTML separately (always no-cache): index.html and the
# standalone pages in public/ (recovery/key.html)
aws s3 sync dist/ "s3://$S3_BUCKET" \
  --exclude "*" --include "*.html" \
  --cache-control "no-cache,no-store,must-revalidate"

echo "✅ S3 upload complete"

# 4. Invalidate CloudFront
echo "🌐 Invalidating CloudFront..."
aws cloudfront create-invalidation \
  --distribution-id "$CF_DIST" \
  --paths "/*" \
  --output text --query 'Invalidation.Status'

echo ""
echo "────────────────────────────────"
echo "✅ DEPLOY COMPLETE"
echo "   Wait ~30 seconds then open:"
echo "   $URL"
echo "   Use a private/incognito window to skip cache"
echo "────────────────────────────────"
echo ""
