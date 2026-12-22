#!/bin/bash
# Deploys, checks or removes the public sites' statistics (LifeDeckSiteStatsStack) with plain
# CloudFormation, as the administrator -- the site stacks and their deployer roles are not used or
# changed. Run with the administrator's credentials explicitly selected:
#   aws_guard.py run production-admin -- tools/deploy-site-stats.sh <command>
#
#   plan              synthesize (offline) from a clean, committed checkout; refuse a template that
#                     isn't as docs/PUBLIC_SITES.md describes; create a change set and print it.
#                     Changes nothing until executed.
#   execute <name>    execute a reviewed change set (this is what turns logging on)
#   verify            read-only: deliveries and their fields, bucket rules, recent raw and daily objects
#   disable           delete the two log deliveries only (logging stops at once; counts are kept)
#   delete            delete the stack (the retained buckets stay; empty and delete them by hand if wanted)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CMD="${1:-}"; REGION=us-east-1; STACK=LifeDeckSiteStatsStack
ACCT=$(aws sts get-caller-identity --query Account --output text)
ARN=$(aws sts get-caller-identity --query Arn --output text)
echo "acting as $ARN"
case "$ARN" in *":assumed-role/"*) ;; *) echo "refusing: use the administrator role (an assumed role), not $ARN" >&2; exit 1;; esac
exists() { aws cloudformation describe-stacks --stack-name "$STACK" --region $REGION > /dev/null 2>&1; }
case "$CMD" in
  plan)
    [ -z "$(git -C "$ROOT" status --porcelain)" ] || { echo "refusing: the checkout has uncommitted changes" >&2; exit 1; }
    OUT=$(mktemp -d)
    ( cd "$ROOT/cdk" && LIFEDECK_CONFIG_DIR="${LIFEDECK_CONFIG_DIR:?a private configuration directory}" CDK_OUTDIR="$OUT" CDK_DEFAULT_ACCOUNT="$ACCT" CDK_DEFAULT_REGION=$REGION \
      ./node_modules/.bin/ts-node --prefer-ts-exts bin/tripdeck.ts > /dev/null )
    [ -f "$OUT/$STACK.template.json" ] || { echo "refusing: no $STACK (web.siteStats.distributionIds missing from the private configuration)" >&2; exit 1; }
    node "$ROOT/tools/check-site-stats-template.mjs" "$OUT" || { echo "refusing: the template is not as docs/PUBLIC_SITES.md describes" >&2; exit 1; }
    NAME="lifedeck-site-stats-$(date -u +%Y%m%dT%H%M%SZ)"; TYPE=$(exists && echo UPDATE || echo CREATE)
    aws cloudformation create-change-set --region $REGION --stack-name "$STACK" --change-set-name "$NAME" --change-set-type "$TYPE" \
      --template-body "file://$OUT/$STACK.template.json" --capabilities CAPABILITY_NAMED_IAM --tags Key=lifedeck:site,Value=site-stats \
      --description "site statistics from $(git -C "$ROOT" rev-parse --short HEAD)" > /dev/null
    aws cloudformation wait change-set-create-complete --region $REGION --stack-name "$STACK" --change-set-name "$NAME" || true
    aws cloudformation describe-change-set --region $REGION --stack-name "$STACK" --change-set-name "$NAME" \
      --query '{Status:Status,Reason:StatusReason,Changes:Changes[].ResourceChange.{Action:Action,Type:ResourceType,Id:LogicalResourceId,Replacement:Replacement}}' --output json
    echo "review, then: tools/deploy-site-stats.sh execute $NAME";;
  execute)
    NAME="${2:?change set name}"
    WAITER=stack-update-complete; exists && [ "$(aws cloudformation describe-stacks --region $REGION --stack-name "$STACK" --query 'Stacks[0].StackStatus' --output text)" = REVIEW_IN_PROGRESS ] && WAITER=stack-create-complete
    exists || WAITER=stack-create-complete
    aws cloudformation execute-change-set --region $REGION --stack-name "$STACK" --change-set-name "$NAME"
    aws cloudformation wait $WAITER --region $REGION --stack-name "$STACK" || true
    STATUS=$(aws cloudformation describe-stacks --region $REGION --stack-name "$STACK" --query 'Stacks[0].StackStatus' --output text)
    echo "$STACK: $STATUS"
    case "$STATUS" in CREATE_COMPLETE|UPDATE_COMPLETE) ;; *) echo "failed: see the stack's events" >&2; exit 1;; esac;;
  verify)
    for s in website competition-demo; do
      echo "== lifedeck-$s-stats"
      aws logs describe-deliveries --region $REGION --query "deliveries[?deliverySourceName=='lifedeck-$s-stats'].{fields:recordFields,suffix:s3DeliveryConfiguration.suffixPath}" --output json
    done
    aws s3api get-bucket-lifecycle-configuration --bucket "lifedeck-site-logs-$ACCT" --query 'Rules[].{id:ID,days:Expiration.Days}' --output json
    aws s3api get-bucket-versioning --bucket "lifedeck-site-logs-$ACCT" --output json
    echo "raw objects (count, newest):"; aws s3api list-objects-v2 --bucket "lifedeck-site-logs-$ACCT" --query '[length(Contents || `[]`), max_by(Contents || `[]`, &LastModified).LastModified]' --output json
    # The fields actually received: the newest raw object of each site, field NAMES only (no values printed).
    WANT='["c-country","cs(User-Agent)","cs-method","cs-uri-stem","date","sc-bytes","sc-content-type","sc-range-start","sc-status","time","x-host-header"]'
    for s in website competition-demo; do
      DID=$(aws logs describe-delivery-sources --region $REGION --query "deliverySources[?name=='lifedeck-$s-stats'].resourceArns[0]" --output text | sed 's|.*/||')
      KEY=$(aws s3api list-objects-v2 --bucket "lifedeck-site-logs-$ACCT" --query "sort_by(Contents[?contains(Key, '$DID/')] || \`[]\`, &LastModified)[-1].Key" --output text)
      if [ -z "$KEY" ] || [ "$KEY" = None ]; then echo "$s: no raw object yet"; continue; fi
      # The whole object to a private temporary file, then the set of field names over EVERY record
      # (no early-closing pipe, so pipefail can't fail on a large object; values never printed).
      TMP=$(mktemp); aws s3 cp "s3://lifedeck-site-logs-$ACCT/$KEY" "$TMP" --only-show-errors
      GOT=$(gunzip -cf "$TMP" | jq -c -s 'map(keys) | unique | if length == 1 then .[0] else . end'); rm -f "$TMP"
      [ "$GOT" = "$WANT" ] && echo "$s: received fields are exactly the approved list" || { echo "$s: UNEXPECTED fields: $GOT" >&2; FAIL=1; }
    done
    echo "daily counts:"; aws s3 ls "s3://lifedeck-site-stats-$ACCT/daily/" --recursive | tail -6
    [ -z "${FAIL:-}" ] || { echo "verify failed: run 'disable' and investigate" >&2; exit 1; };;
  disable)
    for s in website competition-demo; do
      for id in $(aws logs describe-deliveries --region $REGION --query "deliveries[?deliverySourceName=='lifedeck-$s-stats'].id" --output text); do
        aws logs delete-delivery --region $REGION --id "$id" && echo "deleted delivery $id (lifedeck-$s-stats): logging stopped"
      done
    done
    echo "raw records expire on their own; daily counts are kept. Re-enable with plan/execute.";;
  delete)
    aws cloudformation delete-stack --region $REGION --stack-name "$STACK"
    aws cloudformation wait stack-delete-complete --region $REGION --stack-name "$STACK" && echo "$STACK deleted (the two buckets are retained)";;
  *) echo "usage: $0 plan|execute <change-set>|verify|disable|delete" >&2; exit 2;;
esac
