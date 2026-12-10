#!/usr/bin/env bash
# Publish ops/scripts/cloudfront/spa-rewrite.js to a CloudFront Function (viewer-request, default behavior).
#
# For distributions that route SPA paths with a function instead of global CustomErrorResponses
# (which would also turn /api/* 403/404 into index.html). deploy.sh does not touch the function,
# so run this alongside it. Re-running is a no-op when LIVE already matches the file.
#
# Usage:
#   ops/scripts/publish-spa-rewrite.sh <function-name> [aws-profile]
#
# Example:
#   ops/scripts/publish-spa-rewrite.sh <name>-spa-rewrite <aws-profile>

set -euo pipefail

NAME="${1:-}"
PROFILE="${2:-}"
if [ -z "$NAME" ]; then
  echo "usage: $0 <function-name> [aws-profile]" >&2
  exit 1
fi

SRC="$(cd "$(dirname "$0")" && pwd)/cloudfront/spa-rewrite.js"
CF=(aws cloudfront)
[ -n "$PROFILE" ] && CF=(aws --profile "$PROFILE" cloudfront)
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

"${CF[@]}" get-function --name "$NAME" --stage LIVE "$TMP/live.js" >/dev/null
if cmp -s "$TMP/live.js" "$SRC"; then
  echo "  $NAME: LIVE is up to date"
  exit 0
fi

etag() { "${CF[@]}" describe-function --name "$NAME" --query ETag --output text; }

# 1) DEVELOPMENT stage only — live traffic is untouched until publish.
"${CF[@]}" update-function --name "$NAME" --if-match "$(etag)" \
  --function-config 'Comment=SPA routing: non-asset paths to index.html (excludes api/upload/well-known),Runtime=cloudfront-js-1.0' \
  --function-code "fileb://$SRC" >/dev/null

# 2) Test the DEVELOPMENT stage: an email-shaped route must hit the shell, an asset must pass through.
expect() {
  printf '{"version":"1.0","context":{"eventType":"viewer-request"},"viewer":{"ip":"1.2.3.4"},"request":{"method":"GET","uri":"%s","querystring":{},"headers":{},"cookies":{}}}' "$1" > "$TMP/event.json"
  local out
  out="$("${CF[@]}" test-function --name "$NAME" --if-match "$(etag)" --stage DEVELOPMENT \
    --event-object "fileb://$TMP/event.json" --query 'TestResult.FunctionOutput' --output text)"
  if ! printf '%s' "$out" | grep -q "\"uri\":\"$2\""; then
    echo "  test failed: $1 should become $2 — not publishing" >&2
    echo "  output: $out" >&2
    exit 1
  fi
}
expect '/o/profile/a@b.com' '/index.html'
expect '/o/issues' '/index.html'
expect '/assets/index.js' '/assets/index.js'
expect '/.well-known/oauth-protected-resource' '/.well-known/oauth-protected-resource'

# 3) Publish to LIVE (takes effect within minutes, no invalidation needed).
"${CF[@]}" publish-function --name "$NAME" --if-match "$(etag)" >/dev/null
echo "  $NAME: published"
