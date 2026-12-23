#!/bin/bash
# Search engine domain verification (LifeDeckDnsVerificationStack: one apex TXT record set), with plain
# CloudFormation, as the administrator. Each step changing DNS needs the owner's approval.
#   aws_guard.py run production-admin -- tools/deploy-dns-verification.sh <command>
#
#   plan              synthesize from a clean checkout and the private configuration (web.dnsVerification.txt);
#                     refuse a template that is anything but one apex TXT record set with recognised values;
#                     create a change set and print it. Changes nothing until executed.
#   execute <name>    execute a reviewed change set
#   verify            read-only: the record as Route 53 holds it, and as public DNS answers (value prefixes only)
#   delete            delete the stack (removes the TXT record set)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CMD="${1:-}"; REGION=us-east-1; STACK=LifeDeckDnsVerificationStack
ARN=$(aws sts get-caller-identity --query Arn --output text); ACCT=$(aws sts get-caller-identity --query Account --output text)
echo "acting as $ARN"
case "$ARN" in *":assumed-role/"*) ;; *) echo "refusing: use the administrator role (an assumed role), not $ARN" >&2; exit 1;; esac
CFG="${LIFEDECK_CONFIG_DIR:?a private configuration directory}/cdk/config.json"
DOMAIN=$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1])).web.domain)' "$CFG")
ZONE=$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1])).web.hostedZoneId)' "$CFG")
exists() { aws cloudformation describe-stacks --stack-name "$STACK" --region $REGION > /dev/null 2>&1; }
# A stack whose only change set was deleted before execution stays in REVIEW_IN_PROGRESS with no
# resources: its next change set must be a CREATE, not an UPDATE.
stack_status() { aws cloudformation describe-stacks --stack-name "$STACK" --region $REGION --query 'Stacks[0].StackStatus' --output text 2>/dev/null || echo NONE; }
case "$CMD" in
  plan)
    [ -z "$(git -C "$ROOT" status --porcelain)" ] || { echo "refusing: the checkout has uncommitted changes" >&2; exit 1; }
    OUT=$(mktemp -d)
    ( cd "$ROOT/cdk" && CDK_OUTDIR="$OUT" CDK_DEFAULT_ACCOUNT="$ACCT" CDK_DEFAULT_REGION=$REGION ./node_modules/.bin/ts-node --prefer-ts-exts bin/tripdeck.ts > /dev/null )
    [ -f "$OUT/$STACK.template.json" ] || { echo "refusing: no $STACK (web.dnsVerification.txt is empty in the private configuration)" >&2; exit 1; }
    node "$ROOT/tools/check-dns-verification-template.mjs" "$OUT" "$DOMAIN" || exit 1
    NAME="lifedeck-dns-verification-$(date -u +%Y%m%dT%H%M%SZ)"; case "$(stack_status)" in NONE|REVIEW_IN_PROGRESS) TYPE=CREATE;; *) TYPE=UPDATE;; esac
    aws cloudformation create-change-set --region $REGION --stack-name "$STACK" --change-set-name "$NAME" --change-set-type "$TYPE" \
      --template-body "file://$OUT/$STACK.template.json" --tags Key=lifedeck:site,Value=dns-verification \
      --description "search engine domain verification from $(git -C "$ROOT" rev-parse --short HEAD)" > /dev/null
    aws cloudformation wait change-set-create-complete --region $REGION --stack-name "$STACK" --change-set-name "$NAME" || true
    aws cloudformation describe-change-set --region $REGION --stack-name "$STACK" --change-set-name "$NAME" \
      --query '{Status:Status,Reason:StatusReason,Changes:Changes[].ResourceChange.{Action:Action,Type:ResourceType,Id:LogicalResourceId,Replacement:Replacement}}' --output json
    echo "review, then: tools/deploy-dns-verification.sh execute $NAME";;
  execute)
    NAME="${2:?change set name}"
    WAITER=stack-update-complete
    if ! exists || [ "$(aws cloudformation describe-stacks --region $REGION --stack-name "$STACK" --query 'Stacks[0].StackStatus' --output text)" = REVIEW_IN_PROGRESS ]; then WAITER=stack-create-complete; fi
    aws cloudformation execute-change-set --region $REGION --stack-name "$STACK" --change-set-name "$NAME"
    aws cloudformation wait $WAITER --region $REGION --stack-name "$STACK" || true
    STATUS=$(aws cloudformation describe-stacks --region $REGION --stack-name "$STACK" --query 'Stacks[0].StackStatus' --output text)
    echo "$STACK: $STATUS"
    case "$STATUS" in CREATE_COMPLETE|UPDATE_COMPLETE) ;; *) echo "failed: see the stack's events" >&2; exit 1;; esac;;
  verify)
    aws route53 list-resource-record-sets --hosted-zone-id "$ZONE" --query "ResourceRecordSets[?Type=='TXT' && Name=='$DOMAIN.'].ResourceRecords[].Value" --output text \
      | tr '\t' '\n' | sed -E 's/^"([^=]*=.{6}).*/  route53: \1…/'
    for ns in 1.1.1.1 8.8.8.8; do dig +short TXT "$DOMAIN" @"$ns" | sed -E "s/^\"([^=]*=.{6}).*/  public DNS ($ns): \1…/"; done;;
  delete)
    aws cloudformation delete-stack --region $REGION --stack-name "$STACK"
    aws cloudformation wait stack-delete-complete --region $REGION --stack-name "$STACK" && echo "$STACK deleted";;
  *) echo "usage: $0 plan|execute <change-set>|verify|delete" >&2; exit 2;;
esac
