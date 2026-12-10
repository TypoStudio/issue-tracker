#!/usr/bin/env bash
# One-shot deploy of issue-tracker (api + web) to a target AWS account.
#
# Usage:
#   ./deploy.sh <config.env>
#
# Steps:
#   1. Source config + verify AWS identity (profile / account)
#   2. Auto-generate JWT_SECRET (Secrets Manager) if absent
#   3. Bootstrap DynamoDB tables + S3 buckets (idempotent)
#   4. serverless deploy api (Lambda + API Gateway)
#   5. Discover API endpoint
#   6. Bootstrap or reuse CloudFront distribution (S3 + API GW origins, OAC)
#   7. Update FRONT_URL in stack (re-deploy api), CORS on upload bucket
#   8. Build web → sync to S3 → invalidate CloudFront
#
# This script does NOT replace the prod CI pipeline (release-branch push).
# It is for cross-account / standalone deploys without Jenkins.

set -euo pipefail

# AWS CLI v2 pipes output through a pager (less) by default, which pauses the script
# until you press q. Disable it so the deploy runs unattended end-to-end.
export AWS_PAGER=""

CONFIG_FILE="${1:-}"
if [ -z "$CONFIG_FILE" ] || [ ! -f "$CONFIG_FILE" ]; then
  echo "usage: $0 <config.env>"
  echo "       see deploy.example.env"
  exit 1
fi

# shellcheck disable=SC1090
set -a; . "$CONFIG_FILE"; set +a

: "${AWS_PROFILE:?AWS_PROFILE required in $CONFIG_FILE}"
: "${AWS_REGION:?AWS_REGION required}"
: "${STAGE:?STAGE required}"
GOOGLE_CLIENT_ID="${GOOGLE_CLIENT_ID:-}"   # optional — empty hides Google login
DEPLOY_LOG_URL="${DEPLOY_LOG_URL:-}"        # optional — empty hides sidebar deploy-history link

export AWS_PROFILE AWS_REGION STAGE GOOGLE_CLIENT_ID DEPLOY_LOG_URL
export AWS_DEFAULT_REGION="$AWS_REGION"
export AWS_DEFAULT_REGION="$AWS_REGION"

ROOT="$(cd "$(dirname "$0")" && pwd)"
STATE_DIR="$ROOT/.deploy-state"
mkdir -p "$STATE_DIR"
STATE_PREFIX="$STATE_DIR/$(basename "$CONFIG_FILE" .env)"

say() { printf '\n=== %s ===\n' "$*"; }

# ---------- identity ----------
say "identity check"
IDENTITY_JSON=$(aws sts get-caller-identity --output json)
ACTUAL_ACCOUNT=$(echo "$IDENTITY_JSON" | awk -F'"' '/Account/ {print $4}')
echo "$IDENTITY_JSON"
if [ -n "${AWS_ACCOUNT_ID:-}" ] && [ "$AWS_ACCOUNT_ID" != "$ACTUAL_ACCOUNT" ]; then
  echo "account mismatch: expected $AWS_ACCOUNT_ID, got $ACTUAL_ACCOUNT — abort"
  exit 1
fi

# Single bucket for both web (front/) and uploads (upload/).
# Default: issue-tracker-<AWS_ACCOUNT_ID> — account-scoped → globally unique.
BUCKET="${BUCKET:-issue-tracker-$ACTUAL_ACCOUNT}"
# serverless.yml + api code read UPLOAD_BUCKET — same bucket, prefix differs.
export BUCKET
export UPLOAD_BUCKET="$BUCKET"
echo "  bucket : $BUCKET  (front/ for web, upload/ for files)"

# ---------- JWT secret (Secrets Manager) ----------
say "JWT secret"
SECRET_ID="issue-tracker/$STAGE/jwt-secret"
if aws secretsmanager describe-secret --secret-id "$SECRET_ID" >/dev/null 2>&1; then
  JWT_SECRET=$(aws secretsmanager get-secret-value --secret-id "$SECRET_ID" --query SecretString --output text)
  echo "  reused $SECRET_ID"
else
  # No Secrets Manager entry yet. If a Lambda is already live (re-deploy of an env that
  # predates Secrets Manager — e.g. JWT_SECRET set directly in Lambda env), import it so
  # existing user sessions stay valid instead of being invalidated by a brand-new secret.
  EXISTING_JWT=$(aws lambda get-function-configuration \
    --function-name "issue-tracker-api-${STAGE}-api" \
    --query 'Environment.Variables.JWT_SECRET' --output text 2>/dev/null || true)
  if [ -n "$EXISTING_JWT" ] && [ "$EXISTING_JWT" != "None" ]; then
    JWT_SECRET="$EXISTING_JWT"
    echo "  imported JWT_SECRET from existing Lambda env (sessions preserved)"
  else
    # head -c 48 closes the pipe → tr gets SIGPIPE → set -o pipefail kills the script. Suppress pipefail in this subshell.
    JWT_SECRET=$(set +o pipefail; LC_ALL=C tr -dc 'A-Za-z0-9!@#%^&*_+-' </dev/urandom | head -c 48)
    echo "  generated new JWT_SECRET (48 chars)"
  fi
  aws secretsmanager create-secret \
    --name "$SECRET_ID" \
    --description "issue-tracker JWT signing secret ($STAGE)" \
    --secret-string "$JWT_SECRET" >/dev/null
  echo "  stored $SECRET_ID"
fi
export JWT_SECRET

# ---------- DynamoDB ----------
USERS_TABLE="issue-tracker-users"
MANAGER_TABLE="issue-tracker-manager"
ACTIVITY_TABLE="issue-tracker-activity"
ORG_TABLE="issue-tracker-org"
VIEWS_TABLE="issue-tracker-views"
ISSUES_TABLE="issue-tracker-issues"
RELEASES_TABLE="issue-tracker-releases"
CONFIG_TABLE="issue-tracker-config"
NOTIFICATIONS_TABLE="issue-tracker-notifications"

table_exists() { aws dynamodb describe-table --table-name "$1" >/dev/null 2>&1; }

# PK(S) + SK(S), no GSI — used by org/releases/config/notifications.
create_simple_pksk_table() {
  local name=$1
  if ! table_exists "$name"; then
    aws dynamodb create-table \
      --table-name "$name" \
      --attribute-definitions \
        AttributeName=PK,AttributeType=S \
        AttributeName=SK,AttributeType=S \
      --key-schema \
        AttributeName=PK,KeyType=HASH \
        AttributeName=SK,KeyType=RANGE \
      --billing-mode PAY_PER_REQUEST >/dev/null
    aws dynamodb wait table-exists --table-name "$name"
    echo "  created $name"
  else
    echo "  exists  $name"
  fi
}

say "bootstrap DynamoDB"
if ! table_exists "$USERS_TABLE"; then
  aws dynamodb create-table \
    --table-name "$USERS_TABLE" \
    --attribute-definitions AttributeName=UserID,AttributeType=S \
    --key-schema AttributeName=UserID,KeyType=HASH \
    --billing-mode PAY_PER_REQUEST >/dev/null
  aws dynamodb wait table-exists --table-name "$USERS_TABLE"
  echo "  created $USERS_TABLE"
else
  echo "  exists  $USERS_TABLE"
fi

if ! table_exists "$MANAGER_TABLE"; then
  aws dynamodb create-table \
    --table-name "$MANAGER_TABLE" \
    --attribute-definitions \
      AttributeName=PK,AttributeType=S \
      AttributeName=SK,AttributeType=S \
      AttributeName=GSI1PK,AttributeType=S \
      AttributeName=GSI1SK,AttributeType=S \
    --key-schema \
      AttributeName=PK,KeyType=HASH \
      AttributeName=SK,KeyType=RANGE \
    --global-secondary-indexes '[{"IndexName":"GSI1","KeySchema":[{"AttributeName":"GSI1PK","KeyType":"HASH"},{"AttributeName":"GSI1SK","KeyType":"RANGE"}],"Projection":{"ProjectionType":"ALL"}}]' \
    --billing-mode PAY_PER_REQUEST >/dev/null
  aws dynamodb wait table-exists --table-name "$MANAGER_TABLE"
  aws dynamodb update-continuous-backups \
    --table-name "$MANAGER_TABLE" \
    --point-in-time-recovery-specification PointInTimeRecoveryEnabled=true >/dev/null || true
  echo "  created $MANAGER_TABLE (PITR on)"
else
  echo "  exists  $MANAGER_TABLE"
fi

if ! table_exists "$ACTIVITY_TABLE"; then
  aws dynamodb create-table \
    --table-name "$ACTIVITY_TABLE" \
    --attribute-definitions \
      AttributeName=PK,AttributeType=S \
      AttributeName=SK,AttributeType=S \
    --key-schema \
      AttributeName=PK,KeyType=HASH \
      AttributeName=SK,KeyType=RANGE \
    --billing-mode PAY_PER_REQUEST >/dev/null
  aws dynamodb wait table-exists --table-name "$ACTIVITY_TABLE"
  echo "  created $ACTIVITY_TABLE"
else
  echo "  exists  $ACTIVITY_TABLE"
fi

# issues 테이블만 GSI1(GSI1PK+GSI1SK) 필요 — 담당자 쿼리, 이슈 링크/멘션 역방향 조회.
if ! table_exists "$ISSUES_TABLE"; then
  aws dynamodb create-table \
    --table-name "$ISSUES_TABLE" \
    --attribute-definitions \
      AttributeName=PK,AttributeType=S \
      AttributeName=SK,AttributeType=S \
      AttributeName=GSI1PK,AttributeType=S \
      AttributeName=GSI1SK,AttributeType=S \
    --key-schema \
      AttributeName=PK,KeyType=HASH \
      AttributeName=SK,KeyType=RANGE \
    --global-secondary-indexes '[{"IndexName":"GSI1","KeySchema":[{"AttributeName":"GSI1PK","KeyType":"HASH"},{"AttributeName":"GSI1SK","KeyType":"RANGE"}],"Projection":{"ProjectionType":"ALL"}}]' \
    --billing-mode PAY_PER_REQUEST >/dev/null
  aws dynamodb wait table-exists --table-name "$ISSUES_TABLE"
  echo "  created $ISSUES_TABLE (GSI1)"
else
  echo "  exists  $ISSUES_TABLE"
fi

# 나머지 4개는 단순 PK+SK.
create_simple_pksk_table "$ORG_TABLE"
create_simple_pksk_table "$VIEWS_TABLE"
create_simple_pksk_table "$RELEASES_TABLE"
create_simple_pksk_table "$CONFIG_TABLE"
create_simple_pksk_table "$NOTIFICATIONS_TABLE"

# ---------- S3 buckets ----------
bucket_exists() { aws s3api head-bucket --bucket "$1" 2>/dev/null; }
create_bucket() {
  local b=$1
  if [ "$AWS_REGION" = "us-east-1" ]; then
    aws s3api create-bucket --bucket "$b" >/dev/null
  else
    aws s3api create-bucket --bucket "$b" \
      --create-bucket-configuration LocationConstraint="$AWS_REGION" >/dev/null
  fi
  aws s3api put-public-access-block --bucket "$b" \
    --public-access-block-configuration "BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true" >/dev/null
}

say "bootstrap S3"
if ! bucket_exists "$BUCKET"; then
  create_bucket "$BUCKET"
  echo "  created $BUCKET"
else
  echo "  exists  $BUCKET"
fi

# ---------- API + CloudFront ----------
# CloudFront depends on the API endpoint; API CORS/FRONT_URL depends on the CF domain.
#   - Re-deploy (CF already exists, or FRONT_URL_OVERRIDE set): FRONT_URL is known up
#     front → deploy the api ONCE.
#   - First bootstrap (no CF yet, no override): deploy with FRONT_URL='*' to discover the
#     endpoint, create CF, then re-deploy with the final FRONT_URL (two passes).
DIST_STATE="$STATE_PREFIX.cloudfront-id"
DIST_ID="${CLOUDFRONT_DISTRIBUTION_ID:-}"
[ -z "$DIST_ID" ] && [ -f "$DIST_STATE" ] && DIST_ID=$(cat "$DIST_STATE")

KNOWN_FRONT_URL=""
if [ -n "${FRONT_URL_OVERRIDE:-}" ]; then
  KNOWN_FRONT_URL="$FRONT_URL_OVERRIDE"
elif [ -n "$DIST_ID" ]; then
  _cf=$(aws cloudfront get-distribution --id "$DIST_ID" --query 'Distribution.DomainName' --output text 2>/dev/null || true)
  [ -n "$_cf" ] && [ "$_cf" != "None" ] && KNOWN_FRONT_URL="https://$_cf"
fi

say "api: deploy (FRONT_URL=${KNOWN_FRONT_URL:-'*' bootstrap})"
cd "$ROOT/api"
[ -d node_modules ] || npm install
FRONT_URL="${KNOWN_FRONT_URL:-*}" serverless deploy --stage "$STAGE" --region "$AWS_REGION"

# ---------- CloudFront (create or reuse) ----------
say "cloudfront"
if [ -z "$DIST_ID" ]; then
  # No distribution yet — discover the API endpoint (needed as the CF origin), then create.
  API_URL=$(set +o pipefail; serverless info --stage "$STAGE" --region "$AWS_REGION" 2>/dev/null \
    | grep -oE 'https://[a-z0-9]+\.execute-api\.[a-z0-9-]+\.amazonaws\.com' \
    | head -1)
  if [ -z "$API_URL" ]; then
    # serverless v4 `info`는 endpoint 출력 포맷이 다를 수 있음. AWS CLI로 직접 조회.
    API_URL=$(aws apigatewayv2 get-apis \
      --query "Items[?Name=='${STAGE}-issue-tracker-api'].ApiEndpoint | [0]" \
      --output text 2>/dev/null || true)
    [ "$API_URL" = "None" ] && API_URL=""
  fi
  [ -n "$API_URL" ] || { echo "could not detect API endpoint"; exit 1; }
  API_HOST="${API_URL#https://}"
  echo "  api endpoint : $API_URL"

  # Create OAC
  CALLER_REF="issue-tracker-$STAGE-$(date +%s)"
  OAC_ID=$(aws cloudfront create-origin-access-control \
    --origin-access-control-config "{
      \"Name\":\"issue-tracker-$STAGE-$BUCKET\",
      \"OriginAccessControlOriginType\":\"s3\",
      \"SigningBehavior\":\"always\",
      \"SigningProtocol\":\"sigv4\"
    }" --query 'OriginAccessControl.Id' --output text)
  echo "  OAC $OAC_ID"

  DIST_CONFIG=$(cat <<JSON
{
  "CallerReference": "$CALLER_REF",
  "Comment": "issue-tracker $STAGE",
  "Enabled": true,
  "DefaultRootObject": "index.html",
  "Origins": {
    "Quantity": 3,
    "Items": [
      {
        "Id": "s3-front",
        "DomainName": "${BUCKET}.s3.${AWS_REGION}.amazonaws.com",
        "OriginPath": "/front",
        "S3OriginConfig": {"OriginAccessIdentity": ""},
        "OriginAccessControlId": "$OAC_ID",
        "CustomHeaders": {"Quantity": 0}
      },
      {
        "Id": "api-gw",
        "DomainName": "$API_HOST",
        "CustomOriginConfig": {
          "HTTPPort": 80,
          "HTTPSPort": 443,
          "OriginProtocolPolicy": "https-only",
          "OriginSslProtocols": {"Quantity": 1, "Items": ["TLSv1.2"]},
          "OriginReadTimeout": 30,
          "OriginKeepaliveTimeout": 5
        },
        "CustomHeaders": {"Quantity": 0}
      },
      {
        "Id": "s3-uploads",
        "DomainName": "${BUCKET}.s3.${AWS_REGION}.amazonaws.com",
        "S3OriginConfig": {"OriginAccessIdentity": ""},
        "OriginAccessControlId": "$OAC_ID",
        "CustomHeaders": {"Quantity": 0}
      }
    ]
  },
  "DefaultCacheBehavior": {
    "TargetOriginId": "s3-front",
    "ViewerProtocolPolicy": "redirect-to-https",
    "AllowedMethods": {
      "Quantity": 2,
      "Items": ["GET", "HEAD"],
      "CachedMethods": {"Quantity": 2, "Items": ["GET", "HEAD"]}
    },
    "Compress": true,
    "CachePolicyId": "658327ea-f89d-4fab-a63d-7e88639e58f6"
  },
  "CacheBehaviors": {
    "Quantity": 2,
    "Items": [{
      "PathPattern": "/api/*",
      "TargetOriginId": "api-gw",
      "ViewerProtocolPolicy": "redirect-to-https",
      "AllowedMethods": {
        "Quantity": 7,
        "Items": ["GET","HEAD","OPTIONS","PUT","POST","PATCH","DELETE"],
        "CachedMethods": {"Quantity": 2, "Items": ["GET","HEAD"]}
      },
      "Compress": true,
      "CachePolicyId": "4135ea2d-6df8-44a3-9df3-4b5a84be39ad",
      "OriginRequestPolicyId": "b689b0a8-53d0-40ab-baf2-68738e2966ac"
    },
    {
      "PathPattern": "/upload/*",
      "TargetOriginId": "s3-uploads",
      "ViewerProtocolPolicy": "redirect-to-https",
      "AllowedMethods": {
        "Quantity": 2,
        "Items": ["GET","HEAD"],
        "CachedMethods": {"Quantity": 2, "Items": ["GET","HEAD"]}
      },
      "Compress": true,
      "CachePolicyId": "658327ea-f89d-4fab-a63d-7e88639e58f6"
    }]
  },
  "CustomErrorResponses": {
    "Quantity": 2,
    "Items": [
      {"ErrorCode": 403, "ResponsePagePath": "/index.html", "ResponseCode": "200", "ErrorCachingMinTTL": 0},
      {"ErrorCode": 404, "ResponsePagePath": "/index.html", "ResponseCode": "200", "ErrorCachingMinTTL": 0}
    ]
  },
  "PriceClass": "PriceClass_200",
  "ViewerCertificate": {"CloudFrontDefaultCertificate": true},
  "HttpVersion": "http2"
}
JSON
)
  DIST_JSON=$(aws cloudfront create-distribution --distribution-config "$DIST_CONFIG")
  DIST_ID=$(echo "$DIST_JSON" | awk -F'"' '/"Id":/ {print $4; exit}')
  echo "$DIST_ID" > "$DIST_STATE"
  echo "  created distribution $DIST_ID (will take ~10–15 min to deploy)"

  # Bucket policy: CloudFront OAC may read the front/ prefix (SPA) and the upload/ prefix
  # (attachments served via the /upload/* behavior — needed for external office viewers).
  # NOTE: editor-images public-read (Principal "*") is managed by make-editor-images-public.js
  # with a separate Sid; in prod merge both statements rather than overwriting one.
  aws s3api put-bucket-policy --bucket "$BUCKET" --policy "{
    \"Version\":\"2012-10-17\",
    \"Statement\":[{
      \"Sid\":\"AllowCloudFrontOACReadFrontAndUpload\",
      \"Effect\":\"Allow\",
      \"Principal\":{\"Service\":\"cloudfront.amazonaws.com\"},
      \"Action\":\"s3:GetObject\",
      \"Resource\":[\"arn:aws:s3:::$BUCKET/front/*\",\"arn:aws:s3:::$BUCKET/upload/*\"],
      \"Condition\":{\"StringEquals\":{\"AWS:SourceArn\":\"arn:aws:cloudfront::$ACTUAL_ACCOUNT:distribution/$DIST_ID\"}}
    }]
  }" >/dev/null
else
  echo "  reuse $DIST_ID"
fi

CF_DOMAIN=$(aws cloudfront get-distribution --id "$DIST_ID" --query 'Distribution.DomainName' --output text)
FRONT_URL="${FRONT_URL_OVERRIDE:-https://$CF_DOMAIN}"
export FRONT_URL
echo "  domain : $FRONT_URL"

# ---------- Upload bucket CORS (now that we know FRONT_URL) ----------
say "bucket CORS (presigned upload)"
aws s3api put-bucket-cors --bucket "$BUCKET" --cors-configuration "{
  \"CORSRules\":[{
    \"AllowedOrigins\":[\"$FRONT_URL\"],
    \"AllowedMethods\":[\"GET\",\"PUT\",\"POST\",\"HEAD\"],
    \"AllowedHeaders\":[\"*\"],
    \"ExposeHeaders\":[\"ETag\"],
    \"MaxAgeSeconds\":3000
  }]
}" >/dev/null
echo "  origin: $FRONT_URL"

# ---------- API: second deploy with the final FRONT_URL (first-bootstrap path only) ----------
# On re-deploy FRONT_URL was already known, so the single deploy above was final.
if [ -z "$KNOWN_FRONT_URL" ]; then
  say "api: redeploy with FRONT_URL=$FRONT_URL"
  cd "$ROOT/api"
  serverless deploy --stage "$STAGE" --region "$AWS_REGION"
fi

# ---------- Web: build + sync ----------
say "web: build + upload"
cd "$ROOT/web"
cat > .env.production <<EOF
VITE_API_URL=$FRONT_URL/api
VITE_GOOGLE_CLIENT_ID=$GOOGLE_CLIENT_ID
VITE_DEPLOY_LOG_URL=$DEPLOY_LOG_URL
VITE_ORG_SCOPED=${VITE_ORG_SCOPED:-true}
VITE_SITE_NAME=$VITE_SITE_NAME
EOF
[ -d node_modules ] || yarn install
yarn build  # → dist/.well-known/issue-tracker-agent.json + dist/agent/{cli,mcp}.tgz 포함

# Two-phase upload so browsers never run a stale SPA shell after a deploy
# (a cached index.html pointing at already-deleted hashed chunks → blank/login bounce):
#   1) hashed assets are content-addressed → cache forever (immutable). --delete purges old chunks.
#   2) the shell (index.html/sw.js/manifest.json) must always be re-validated, and is uploaded
#      LAST so the new chunks it references already exist.
#   3) the site widget's loader and panel document are addressed by a fixed name from a customer's
#      own <script> tag, so they must be re-validated too — an immutable widget.js would pin a
#      customer's page to whatever loader shipped the day they installed it.
aws s3 sync dist/ "s3://$BUCKET/front/" --delete \
  --exclude "index.html" --exclude "sw.js" --exclude "manifest.json" \
  --exclude "widget.js" --exclude "widget.html" \
  --cache-control "public,max-age=31536000,immutable"
aws s3 sync dist/ "s3://$BUCKET/front/" \
  --exclude "*" --include "index.html" --include "sw.js" --include "manifest.json" \
  --include "widget.js" --include "widget.html" \
  --cache-control "no-cache"

# ---------- OAuth well-known: content-type + path-aware 변형 ----------
# `aws s3 sync` 는 확장자 없는 well-known 파일을 binary/octet-stream 으로 올리고,
# RFC 9728/8414 의 경로형 변형(/.well-known/<meta>/api/mcp)은 만들지 않아 SPA index.html 로 폴백된다.
# 원격 MCP 커넥터(Claude 등)의 OAuth 디스커버리가 깨지므로 root + 경로형 키를 application/json 으로 재업로드.
say "web: oauth well-known (content-type + path-aware)"
for _meta in oauth-protected-resource oauth-authorization-server; do
  if [ -f "dist/.well-known/$_meta" ]; then
    for _key in "$_meta" "$_meta/api/mcp"; do
      aws s3 cp "dist/.well-known/$_meta" "s3://$BUCKET/front/.well-known/$_key" \
        --content-type application/json --cache-control "no-cache"
    done
  fi
done

# ---------- CloudFront invalidation ----------
say "cloudfront invalidation"
aws cloudfront create-invalidation \
  --distribution-id "$DIST_ID" \
  --paths "/*" --query 'Invalidation.Id' --output text

# ---------- Done ----------
say "done"
echo "  account     : $ACTUAL_ACCOUNT"
echo "  api gw      : ${API_URL:-(reused existing CloudFront origin)}"
echo "  cloudfront  : $FRONT_URL  ($DIST_ID)"
echo "  bucket      : s3://$BUCKET/   front/=web, upload/=files"
echo "  jwt secret  : $SECRET_ID (Secrets Manager)"
echo
echo "first-time CF deployment takes ~10-15 min before $FRONT_URL responds."
