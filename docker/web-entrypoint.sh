#!/bin/sh
# Fits the prebuilt web bundle to this deployment, then starts Caddy.
#
# The bundle is built once for any address and any installation (it calls /api on its own origin).
# What differs per deployment is written here, from the container's environment:
#
#   APP_URL            the public address, e.g. https://tracker.example.com. Goes into the
#                      discovery files under /.well-known, which MCP clients and the onboarding CLI
#                      read absolute URLs from. Unset, they keep relative URLs, which the web app
#                      and the desktop app still work with.
#   SITE_NAME          shown in the browser tab, the intro logo and the installed-app name.
#   GOOGLE_CLIENT_ID   offers Google sign-in (the api needs the same value).
#   SLACK_CLIENT_ID    offers Slack sign-in.
#   DEPLOY_LOG_URL     a link to this deployment's change log, in the app's menu.
#
# The last four reach the page through /runtime-config.js (web/src/utils/runtimeConfig.ts).
set -eu

SHARE=/usr/share/issue-tracker
WEB=/srv

no_newline() {
  case "$2" in
    *"
"*) echo "$1 must be a single line" >&2; exit 1 ;;
  esac
}

# A value as the inside of a JSON string. "<" is escaped too, so a value can never close the
# script it is served in.
json_string() {
  printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' -e 's/</\\u003c/g' -e 's/	/ /g'
}

# ── /.well-known ──────────────────────────────────────────────────────────────
APP_URL="${APP_URL:-}"
APP_URL="${APP_URL%/}"
if [ -n "$APP_URL" ]; then
  if ! printf '%s' "$APP_URL" | grep -Eq '^https?://[A-Za-z0-9._:-]+$'; then
    echo "APP_URL must be an origin such as https://tracker.example.com (got: $APP_URL)" >&2
    exit 1
  fi
fi
HOST="${APP_URL#*://}"

mkdir -p "$WEB/.well-known"
for f in issue-tracker-agent.json oauth-protected-resource oauth-authorization-server; do
  sed -e "s#https://app-url\.invalid#${APP_URL}#g" -e "s#app-url\.invalid#${HOST}#g" \
    "$SHARE/well-known/$f" > "$WEB/.well-known/$f"
done

# ── /runtime-config.js ────────────────────────────────────────────────────────
SITE_NAME="${SITE_NAME:-}"
GOOGLE_CLIENT_ID="${GOOGLE_CLIENT_ID:-}"
SLACK_CLIENT_ID="${SLACK_CLIENT_ID:-}"
DEPLOY_LOG_URL="${DEPLOY_LOG_URL:-}"
no_newline SITE_NAME "$SITE_NAME"
no_newline GOOGLE_CLIENT_ID "$GOOGLE_CLIENT_ID"
no_newline SLACK_CLIENT_ID "$SLACK_CLIENT_ID"
no_newline DEPLOY_LOG_URL "$DEPLOY_LOG_URL"

{
  printf '// Written by web-entrypoint.sh from this container'"'"'s environment.\n'
  printf 'window.__ISSUE_TRACKER_CONFIG__ = {\n'
  printf '  "siteName": "%s",\n' "$(json_string "$SITE_NAME")"
  printf '  "googleClientId": "%s",\n' "$(json_string "$GOOGLE_CLIENT_ID")"
  printf '  "slackClientId": "%s",\n' "$(json_string "$SLACK_CLIENT_ID")"
  printf '  "deployLogUrl": "%s"\n' "$(json_string "$DEPLOY_LOG_URL")"
  printf '};\n'
} > "$WEB/runtime-config.js"

# ── the site name where no script runs: the page title and the web app manifest ──
# Always from the copies the image was built with, so a restart with another name starts clean.
if [ -n "$SITE_NAME" ]; then
  SITE_NAME_JSON="$(json_string "$SITE_NAME")" \
  awk '
    /^  "name": "/       { print "  \"name\": \"" ENVIRON["SITE_NAME_JSON"] "\","; next }
    /^  "short_name": "/ { print "  \"short_name\": \"" ENVIRON["SITE_NAME_JSON"] "\","; next }
    { print }
  ' "$SHARE/manifest.json" > "$WEB/manifest.json"

  SITE_NAME_HTML="$(printf '%s' "$SITE_NAME" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g' -e 's/"/\&quot;/g')" \
  awk '
    /<title>.*<\/title>/ {
      sub(/<title>.*<\/title>/, ""); line = $0
      print line "<title>" ENVIRON["SITE_NAME_HTML"] "</title>"; next
    }
    /<meta name="apple-mobile-web-app-title" content="[^"]*">/ {
      i = index($0, "<meta name=\"apple-mobile-web-app-title\""); indent = substr($0, 1, i - 1)
      print indent "<meta name=\"apple-mobile-web-app-title\" content=\"" ENVIRON["SITE_NAME_HTML"] "\">"; next
    }
    { print }
  ' "$SHARE/index.html" > "$WEB/index.html"
else
  cp "$SHARE/manifest.json" "$WEB/manifest.json"
  cp "$SHARE/index.html" "$WEB/index.html"
fi

exec "$@"
