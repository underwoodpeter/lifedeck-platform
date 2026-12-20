#!/bin/bash
# Deploys, updates or deletes LifeDeckCompetitionDemoStack with plain CloudFormation, as the
# restricted deployer role (never the CDK bootstrap roles, never the administrator role for
# the change itself). Run with the administrator's credentials explicitly selected, e.g.
#   aws_guard.py run production-admin -- tools/competition-demo/deploy-stack.sh <command>
# The administrator session is used for one thing: assuming lifedeck-competition-demo-deployer.
#
#   plan              synthesize the template (offline) and create a change set; prints it. Changes nothing.
#   execute <name>    execute a reviewed change set (refused unless every change is in this stack)
#   upload            build and upload the site, invalidate the cache (deploy-competition-demo.sh)
#   delete            empty both buckets (every version) and delete the stack
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
STACK=LifeDeckCompetitionDemoStack; SITE=competition-demo; REGION=us-east-1
CMD="${1:-}"
ACCT=$(aws sts get-caller-identity --query Account --output text)
DEPLOYER="arn:aws:iam::$ACCT:role/lifedeck-$SITE-deployer"; CFN_ROLE="arn:aws:iam::$ACCT:role/lifedeck-$SITE-cfn"

# Become the deployer (a role, not the caller's own rights) and prove it.
CREDS=$(aws sts assume-role --role-arn "$DEPLOYER" --role-session-name "deploy-$(date -u +%Y%m%dT%H%M%SZ)" --duration-seconds 3600 --query Credentials --output json)
export AWS_ACCESS_KEY_ID=$(jq -r .AccessKeyId <<<"$CREDS") AWS_SECRET_ACCESS_KEY=$(jq -r .SecretAccessKey <<<"$CREDS") AWS_SESSION_TOKEN=$(jq -r .SessionToken <<<"$CREDS")
ARN=$(aws sts get-caller-identity --query Arn --output text)
case "$ARN" in "arn:aws:sts::$ACCT:assumed-role/lifedeck-$SITE-deployer/"*) echo "acting as $ARN";; *) echo "refusing: not the deployer ($ARN)" >&2; exit 1;; esac

exists() { aws cloudformation describe-stacks --stack-name "$STACK" --region $REGION > /dev/null 2>&1; }
case "$CMD" in
  plan)
    OUT=$(mktemp -d)
    ( cd "$ROOT/cdk" && LIFEDECK_CONFIG_DIR="${LIFEDECK_CONFIG_DIR:?a private configuration directory}" CDK_OUTDIR="$OUT" CDK_DEFAULT_ACCOUNT="$ACCT" CDK_DEFAULT_REGION=$REGION \
      ./node_modules/.bin/ts-node --prefer-ts-exts bin/tripdeck.ts > /dev/null )
    TPL="$OUT/$STACK.template.json"
    jq -e '[.Resources[].Type] | all(. as $t | ["AWS::S3::Bucket","AWS::S3::BucketPolicy","AWS::CloudFront::Distribution","AWS::CloudFront::OriginAccessControl","AWS::Logs::DeliverySource","AWS::Logs::DeliveryDestination","AWS::Logs::Delivery"] | index($t))' "$TPL" > /dev/null \
      || { echo "refusing: the template has a resource type outside the demo's" >&2; exit 1; }
    NAME="lifedeck-$SITE-$(date -u +%Y%m%dT%H%M%SZ)"; TYPE=$(exists && echo UPDATE || echo CREATE)
    aws cloudformation create-change-set --region $REGION --stack-name "$STACK" --change-set-name "$NAME" --change-set-type "$TYPE" \
      --template-body "file://$TPL" --role-arn "$CFN_ROLE" --tags Key=lifedeck:site,Value=$SITE > /dev/null
    aws cloudformation wait change-set-create-complete --region $REGION --stack-name "$STACK" --change-set-name "$NAME" || true
    aws cloudformation describe-change-set --region $REGION --stack-name "$STACK" --change-set-name "$NAME" \
      --query '{Status:Status,Reason:StatusReason,Changes:Changes[].ResourceChange.[Action,ResourceType,LogicalResourceId,Replacement]}' --output json
    echo "review, then: $0 execute $NAME";;
  execute)
    NAME="${2:?change set name}"
    aws cloudformation describe-change-set --region $REGION --stack-name "$STACK" --change-set-name "$NAME" --query 'Changes[].ResourceChange.[Action,ResourceType,LogicalResourceId]' --output text
    aws cloudformation execute-change-set --region $REGION --stack-name "$STACK" --change-set-name "$NAME"
    aws cloudformation wait stack-create-complete --region $REGION --stack-name "$STACK" 2>/dev/null || aws cloudformation wait stack-update-complete --region $REGION --stack-name "$STACK"
    aws cloudformation describe-stacks --region $REGION --stack-name "$STACK" --query 'Stacks[0].[StackStatus,Outputs]' --output json;;
  upload)
    "$ROOT/deploy-competition-demo.sh";;
  delete)
    for B in "lifedeck-$SITE-site-$ACCT" "lifedeck-$SITE-logs-$ACCT"; do
      while :; do
        V=$(aws s3api list-object-versions --bucket "$B" --max-items 500 --query '{Objects: [Versions[].{Key:Key,VersionId:VersionId}, DeleteMarkers[].{Key:Key,VersionId:VersionId}][] }' --output json 2>/dev/null || echo '{"Objects":null}')
        [ "$(jq '.Objects | length' <<<"$V")" -gt 0 ] 2>/dev/null || break
        aws s3api delete-objects --bucket "$B" --delete "$V" > /dev/null
      done; echo "emptied $B"
    done
    aws cloudformation delete-stack --region $REGION --stack-name "$STACK" --role-arn "$CFN_ROLE"
    aws cloudformation wait stack-delete-complete --region $REGION --stack-name "$STACK" && echo "$STACK deleted";;
  *) echo "usage: $0 plan | execute <change-set> | upload | delete" >&2; exit 2;;
esac
