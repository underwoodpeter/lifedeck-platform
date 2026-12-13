#!/bin/bash
set -e

# LifeDeck V2 deploy script
# Deploys to the isolated TripdeckStackV2 stack
# Production (TripdeckStack) is untouched

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
APP_DIR="$SCRIPT_DIR/app"
CDK_DIR="$SCRIPT_DIR/cdk"

# Get V2 stack outputs
V2_BUCKET=$(aws cloudformation describe-stacks \
  --stack-name TripdeckStackV2 \
  --query "Stacks[0].Outputs[?OutputKey=='S3SiteBucket'].OutputValue" \
  --output text 2>/dev/null)

V2_DIST=$(aws cloudformation describe-stacks \
  --stack-name TripdeckStackV2 \
  --query "Stacks[0].Outputs[?OutputKey=='CloudFrontDistributionId'].OutputValue" \
  --output text 2>/dev/null)

V2_API=$(aws cloudformation describe-stacks \
  --stack-name TripdeckStackV2 \
  --query "Stacks[0].Outputs[?OutputKey=='ApiEndpoint'].OutputValue" \
  --output text 2>/dev/null)

V2_POOL=$(aws cloudformation describe-stacks \
  --stack-name TripdeckStackV2 \
  --query "Stacks[0].Outputs[?OutputKey=='UserPoolId'].OutputValue" \
  --output text 2>/dev/null)

V2_CLIENT=$(aws cloudformation describe-stacks \
  --stack-name TripdeckStackV2 \
  --query "Stacks[0].Outputs[?OutputKey=='UserPoolClientId'].OutputValue" \
  --output text 2>/dev/null)

if [ -z "$V2_BUCKET" ]; then
  echo "❌ TripdeckStackV2 not found or failed. Run first:"
  echo "   cd cdk && cdk deploy TripdeckStackV2"
  echo "   Then re-run this script."
  exit 1
fi

echo ""
echo "🚀 LIFEDECK V2 DEPLOY"
echo "────────────────────────────────"
echo "   Bucket:  $V2_BUCKET"
echo "   API:     $V2_API"
echo ""

# Write V2 .env
cat > "$APP_DIR/.env.v2" << EOF
VITE_API_URL=$V2_API
VITE_USER_POOL_ID=$V2_POOL
VITE_USER_POOL_CLIENT_ID=$V2_CLIENT
EOF

echo "📦 Building with V2 config..."
cp "$APP_DIR/.env.v2" "$APP_DIR/.env"
cd "$APP_DIR" && npm run build

echo "☁️  Uploading to V2 S3..."
aws s3 sync dist/ "s3://$V2_BUCKET" \
  --delete \
  --cache-control "no-cache,no-store,must-revalidate"

echo "🌐 Invalidating V2 CloudFront..."
aws cloudfront create-invalidation \
  --distribution-id "$V2_DIST" \
  --paths "/*" \
  --query "Invalidation.Status" \
  --output text

# Restore prod .env
if [ -f "$APP_DIR/.env.prod" ]; then
  cp "$APP_DIR/.env.prod" "$APP_DIR/.env"
  echo "✅ Restored prod .env"
fi

echo ""
echo "────────────────────────────────"
echo "✅ V2 DEPLOY COMPLETE"
V2_URL=$(aws cloudformation describe-stacks \
  --stack-name TripdeckStackV2 \
  --query "Stacks[0].Outputs[?OutputKey=='CloudFrontURL'].OutputValue" \
  --output text)
echo "   V2 URL: $V2_URL"
echo "────────────────────────────────"
echo ""
