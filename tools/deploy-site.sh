#!/bin/bash
# Deploys, updates or deletes one isolated public site (website | competition-demo) with
# plain CloudFormation, as that site's restricted deployer role -- never the CDK bootstrap
# roles, never the administrator role for the change itself. Run with the administrator's
# credentials explicitly selected, e.g.
#   aws_guard.py run production-admin -- tools/deploy-site.sh <site> <command>
# The administrator session is used for one thing: assuming lifedeck-<site>-deployer.
#
#   plan              from an approved release tag: synthesize (offline) and create a change
#                     set; prints it. Changes nothing until it is executed.
#   execute <name>    execute a reviewed change set
#   upload            publish the site from an approved release tag (site-v* / competition-demo-v*)
#   delete            empty the bucket (every version) and delete the stack
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SITE="${1:-}"; CMD="${2:-}"; REGION=us-east-1
case "$SITE" in
  website)          STACK=LifeDeckWebsiteStack;         TAGS="site-v*" ;;
  competition-demo) STACK=LifeDeckCompetitionDemoStack; TAGS="competition-demo-v*" ;;
  *) echo "usage: $0 website|competition-demo plan|execute <change-set>|upload|delete" >&2; exit 2;;
esac
ACCT=$(aws sts get-caller-identity --query Account --output text)
DEPLOYER="arn:aws:iam::$ACCT:role/lifedeck-$SITE-deployer"; CFN_ROLE="arn:aws:iam::$ACCT:role/lifedeck-$SITE-cfn"

# Become this site's deployer (a role, not the caller's own rights) and prove it.
CREDS=$(aws sts assume-role --role-arn "$DEPLOYER" --role-session-name "deploy-$(date -u +%Y%m%dT%H%M%SZ)" --duration-seconds 3600 --query Credentials --output json)
export AWS_ACCESS_KEY_ID=$(jq -r .AccessKeyId <<<"$CREDS") AWS_SECRET_ACCESS_KEY=$(jq -r .SecretAccessKey <<<"$CREDS") AWS_SESSION_TOKEN=$(jq -r .SessionToken <<<"$CREDS")
ARN=$(aws sts get-caller-identity --query Arn --output text)
case "$ARN" in "arn:aws:sts::$ACCT:assumed-role/lifedeck-$SITE-deployer/"*) echo "acting as $ARN";; *) echo "refusing: not the deployer ($ARN)" >&2; exit 1;; esac

# Publishing only from an annotated release tag at HEAD, in a clean checkout.
release_tag() {
  [ -z "$(git -C "$ROOT" status --porcelain)" ] || { echo "refusing: the checkout has uncommitted changes" >&2; exit 1; }
  local t; t=$(git -C "$ROOT" describe --exact-match --match "$TAGS" HEAD 2>/dev/null) || { echo "refusing: HEAD is not a $TAGS release tag" >&2; exit 1; }
  [ "$(git -C "$ROOT" cat-file -t "$t")" = tag ] || { echo "refusing: $t is not an annotated tag" >&2; exit 1; }
  echo "$t"
}
exists() { aws cloudformation describe-stacks --stack-name "$STACK" --region $REGION > /dev/null 2>&1; }
out() { aws cloudformation describe-stacks --region $REGION --stack-name "$STACK" --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue" --output text; }
case "$CMD" in
  plan)
    TAG=$(release_tag); echo "planning $STACK from $TAG"
    OUT=$(mktemp -d)
    ( cd "$ROOT/cdk" && LIFEDECK_CONFIG_DIR="${LIFEDECK_CONFIG_DIR:?a private configuration directory}" CDK_OUTDIR="$OUT" CDK_DEFAULT_ACCOUNT="$ACCT" CDK_DEFAULT_REGION=$REGION \
      ./node_modules/.bin/ts-node --prefer-ts-exts bin/tripdeck.ts > /dev/null )
    TPL="$OUT/$STACK.template.json"
    # Only a static site's resource types, tagged, private, read only through OAC; the exact function.
    node "$ROOT/tools/check-site-templates.mjs" "$OUT" || { echo "refusing: the templates are not as docs/PUBLIC_SITES.md describes" >&2; exit 1; }
    NAME="lifedeck-$SITE-$(date -u +%Y%m%dT%H%M%SZ)"; TYPE=$(exists && echo UPDATE || echo CREATE)
    aws cloudformation create-change-set --region $REGION --stack-name "$STACK" --change-set-name "$NAME" --change-set-type "$TYPE" \
      --template-body "file://$TPL" --role-arn "$CFN_ROLE" --tags Key=lifedeck:site,Value=$SITE --description "$TAG" > /dev/null
    aws cloudformation wait change-set-create-complete --region $REGION --stack-name "$STACK" --change-set-name "$NAME" || true
    aws cloudformation describe-change-set --region $REGION --stack-name "$STACK" --change-set-name "$NAME" \
      --query '{Status:Status,Reason:StatusReason,Changes:Changes[].ResourceChange.[Action,ResourceType,LogicalResourceId,Replacement]}' --output json
    echo "review, then: $0 $SITE execute $NAME";;
  execute)
    NAME="${3:?change set name}"
    # A new stack waits in REVIEW_IN_PROGRESS: wait for its creation, otherwise for the update. A
    # failure ends here with the stack's final status, never a wait on the wrong waiter.
    WAITER=stack-update-complete; [ "$(aws cloudformation describe-stacks --region $REGION --stack-name "$STACK" --query 'Stacks[0].StackStatus' --output text)" = REVIEW_IN_PROGRESS ] && WAITER=stack-create-complete
    aws cloudformation execute-change-set --region $REGION --stack-name "$STACK" --change-set-name "$NAME"
    aws cloudformation wait $WAITER --region $REGION --stack-name "$STACK" || true
    STATUS=$(aws cloudformation describe-stacks --region $REGION --stack-name "$STACK" --query 'Stacks[0].StackStatus' --output text)
    aws cloudformation describe-stacks --region $REGION --stack-name "$STACK" --query 'Stacks[0].[StackStatus,Outputs]' --output json
    case "$STATUS" in CREATE_COMPLETE|UPDATE_COMPLETE) ;; *) echo "failed: $STACK is $STATUS (see its events)" >&2; exit 1;; esac;;
  upload)
    TAG=$(release_tag); echo "publishing $TAG"
    if [ "$SITE" = website ]; then
      node "$ROOT/site/build.mjs"; DIST="$ROOT/site/dist"
    else
      "$ROOT/tools/competition-demo/fetch-jspdf.sh"; ( cd "$ROOT/app" && rm -rf dist-competition && npx vite build --mode competition ); DIST="$ROOT/app/dist-competition"
    fi
    # build-info.json: the release tag, the commit and every file's SHA-256 (checked after publishing)
    node -e 'const fs=require("fs"),c=require("crypto"),p=require("path"),[d,tag,commit]=process.argv.slice(1),f={};
      (function w(x){for(const n of fs.readdirSync(x).sort()){const q=p.join(x,n);if(fs.statSync(q).isDirectory())w(q);else if(n!=="build-info.json")f[p.relative(d,q)]=c.createHash("sha256").update(fs.readFileSync(q)).digest("hex");}})(d);
      const old=fs.existsSync(p.join(d,"build-info.json"))?JSON.parse(fs.readFileSync(p.join(d,"build-info.json"))):{};
      fs.writeFileSync(p.join(d,"build-info.json"),JSON.stringify({...old,release:tag,commit,files:f},null,1));' "$DIST" "$TAG" "$(git -C "$ROOT" rev-parse HEAD)"
    B=$(out DemoBucketName); D=$(out DemoDistributionId)
    aws s3 sync "$DIST/" "s3://$B" --delete --cache-control "max-age=300"
    aws cloudfront create-invalidation --distribution-id "$D" --paths "/*" --query Invalidation.Status --output text
    echo "published $TAG to $(out DemoUrl)";;
  delete)
    B="lifedeck-$SITE-site-$ACCT"
    while :; do
      V=$(aws s3api list-object-versions --bucket "$B" --max-items 500 --query '{Objects: [Versions[].{Key:Key,VersionId:VersionId}, DeleteMarkers[].{Key:Key,VersionId:VersionId}][] }' --output json 2>/dev/null || echo '{"Objects":null}')
      [ "$(jq '.Objects | length' <<<"$V")" -gt 0 ] 2>/dev/null || break
      aws s3api delete-objects --bucket "$B" --delete "$V" > /dev/null
    done; echo "emptied $B"
    aws cloudformation delete-stack --region $REGION --stack-name "$STACK" --role-arn "$CFN_ROLE"
    aws cloudformation wait stack-delete-complete --region $REGION --stack-name "$STACK" && echo "$STACK deleted";;
  *) echo "usage: $0 website|competition-demo plan|execute <change-set>|upload|delete" >&2; exit 2;;
esac
