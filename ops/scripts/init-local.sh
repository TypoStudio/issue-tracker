#!/bin/sh
# Idempotent bootstrap for the local Docker Compose stack:
#   - creates the DynamoDB tables the api expects
#   - creates the Silo bucket used for attachments + applies CORS
#
# Run automatically by the `init` service in docker-compose.yml. Safe to re-run.

set -eu

DDB_ENDPOINT="${DYNAMODB_ENDPOINT:-http://dynamodb-local:8000}"
S3_ENDPOINT="${S3_ENDPOINT:-http://silo:9000}"
REGION="${AWS_REGION:-us-east-1}"
BUCKET="${UPLOAD_BUCKET:-issue-tracker-upload}"

ddb() { aws --endpoint-url "$DDB_ENDPOINT" --region "$REGION" dynamodb "$@"; }
s3api() { aws --endpoint-url "$S3_ENDPOINT" --region "$REGION" s3api "$@"; }

# Generate a random JWT secret into the shared volume on first run.
# Persisted across restarts (named volume), so issued tokens stay valid.
# Skipped if JWT_SECRET_FILE is unset or the file already exists.
JWT_SECRET_FILE="${JWT_SECRET_FILE:-}"
if [ -n "$JWT_SECRET_FILE" ]; then
  if [ ! -s "$JWT_SECRET_FILE" ]; then
    echo "==> generating random JWT secret at $JWT_SECRET_FILE"
    mkdir -p "$(dirname "$JWT_SECRET_FILE")"
    # 64 hex chars (256-bit) from the kernel CSPRNG. tr is present in the aws-cli image.
    LC_ALL=C tr -dc 'a-f0-9' < /dev/urandom | head -c 64 > "$JWT_SECRET_FILE"
    echo "    done (persisted in the jwt-secret volume)"
  else
    echo "==> JWT secret already present at $JWT_SECRET_FILE (reusing)"
  fi
fi

echo "==> waiting for DynamoDB at $DDB_ENDPOINT"
for _ in $(seq 1 30); do
  if ddb list-tables >/dev/null 2>&1; then break; fi
  sleep 1
done

table_exists() {
  ddb describe-table --table-name "$1" >/dev/null 2>&1
}

create_users_table() {
  echo "  + $1 (UserID HASH, +UserNameIndex, +UserEmailLocalIndex)"
  ddb create-table \
    --table-name "$1" \
    --attribute-definitions \
        AttributeName=UserID,AttributeType=S \
        AttributeName=gsiNameBucket,AttributeType=S \
        AttributeName=searchName,AttributeType=S \
        AttributeName=searchEmailLocal,AttributeType=S \
    --key-schema AttributeName=UserID,KeyType=HASH \
    --global-secondary-indexes '[{"IndexName":"UserNameIndex","KeySchema":[{"AttributeName":"gsiNameBucket","KeyType":"HASH"},{"AttributeName":"searchName","KeyType":"RANGE"}],"Projection":{"ProjectionType":"ALL"}},{"IndexName":"UserEmailLocalIndex","KeySchema":[{"AttributeName":"searchEmailLocal","KeyType":"HASH"}],"Projection":{"ProjectionType":"ALL"}}]' \
    --billing-mode PAY_PER_REQUEST >/dev/null
}

create_pksk_table() {
  echo "  + $1 (PK HASH, SK RANGE)"
  ddb create-table \
    --table-name "$1" \
    --attribute-definitions \
        AttributeName=PK,AttributeType=S \
        AttributeName=SK,AttributeType=S \
    --key-schema \
        AttributeName=PK,KeyType=HASH \
        AttributeName=SK,KeyType=RANGE \
    --billing-mode PAY_PER_REQUEST >/dev/null
}

create_pksk_gsi1_table() {
  echo "  + $1 (PK HASH, SK RANGE, GSI1)"
  ddb create-table \
    --table-name "$1" \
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
}

echo "==> creating DynamoDB tables (idempotent)"

# Users / auth — single-attribute key.
table_exists "issue-tracker-users"         || create_users_table     "issue-tracker-users"

# Issues + manager need GSI1 for assignee / reverse-link queries.
table_exists "issue-tracker-issues"        || create_pksk_gsi1_table "issue-tracker-issues"
table_exists "issue-tracker-manager"       || create_pksk_gsi1_table "issue-tracker-manager"

# Plain PK+SK tables.
table_exists "issue-tracker-org"           || create_pksk_table      "issue-tracker-org"
table_exists "issue-tracker-views"         || create_pksk_table      "issue-tracker-views"
table_exists "issue-tracker-releases"      || create_pksk_table      "issue-tracker-releases"
table_exists "issue-tracker-config"        || create_pksk_table      "issue-tracker-config"
table_exists "issue-tracker-notifications" || create_pksk_table      "issue-tracker-notifications"
table_exists "issue-tracker-activity"      || create_pksk_table      "issue-tracker-activity"
table_exists "issue-tracker-documents"     || create_pksk_table      "issue-tracker-documents"

echo "==> waiting for Silo at $S3_ENDPOINT"
for _ in $(seq 1 30); do
  if s3api list-buckets >/dev/null 2>&1; then break; fi
  sleep 1
done

echo "==> creating Silo bucket: $BUCKET"
if ! s3api head-bucket --bucket "$BUCKET" >/dev/null 2>&1; then
  s3api create-bucket --bucket "$BUCKET" >/dev/null
fi

echo "==> applying bucket CORS (any origin, best-effort)"
cat >/tmp/cors.json <<JSON
{
  "CORSRules": [{
    "AllowedOrigins": ["*"],
    "AllowedMethods": ["GET", "PUT", "POST", "HEAD"],
    "AllowedHeaders": ["*"],
    "ExposeHeaders": ["ETag"],
    "MaxAgeSeconds": 3000
  }]
}
JSON
# Silo implements PutBucketCors, and a bucket rule replaces the server-level
# MINIO_API_CORS_ALLOW_ORIGIN for that bucket. The rule therefore allows any origin, as the
# server-level setting does: a rule naming one origin would refuse browser uploads from every
# other address the local stack is opened at (another WEB_PORT, 127.0.0.1, a LAN address).
# A server without PutBucketCors (older MinIO) keeps the server-level setting. Either way, do
# not fail init on this step.
if s3api put-bucket-cors --bucket "$BUCKET" --cors-configuration "file:///tmp/cors.json" 2>/tmp/cors.err; then
  echo "    applied via PutBucketCors"
else
  echo "    skipped (server does not implement PutBucketCors — using server-level CORS)"
fi

# Editor images are embedded in issue bodies as static URLs, so that one prefix has to be readable
# without a signature — the same policy the deploy applies through
# api/scripts/make-editor-images-public.js. Only upload/editor-images/* is granted, and never
# ListBucket, so reaching an object still requires knowing its uuid key.
echo "==> bucket policy: public read for upload/editor-images/*"
cat >/tmp/editor-images-policy.json <<JSON
{
  "Version": "2012-10-17",
  "Statement": [{
    "Sid": "PublicReadEditorImages",
    "Effect": "Allow",
    "Principal": "*",
    "Action": "s3:GetObject",
    "Resource": "arn:aws:s3:::$BUCKET/upload/editor-images/*"
  }]
}
JSON
if s3api put-bucket-policy --bucket "$BUCKET" --policy "file:///tmp/editor-images-policy.json" 2>/tmp/policy.err; then
  echo "    applied"
else
  echo "    skipped ($(head -1 /tmp/policy.err))"
fi

echo "==> init complete"
