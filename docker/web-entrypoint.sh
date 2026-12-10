#!/bin/sh
# Writes the discovery files under /.well-known for this deployment's address, then starts Caddy.
#
# The web bundle is built once for any address (it calls /api on its own origin). These three files
# are the exception: MCP clients and the onboarding CLI read absolute URLs out of them. APP_URL is
# the public address people open, e.g. https://tracker.example.com. Unset, the files keep relative
# URLs, which the web app and the desktop app still work with.
set -eu

APP_URL="${APP_URL:-}"
APP_URL="${APP_URL%/}"

if [ -n "$APP_URL" ]; then
  if ! printf '%s' "$APP_URL" | grep -Eq '^https?://[A-Za-z0-9._:-]+$'; then
    echo "APP_URL must be an origin such as https://tracker.example.com (got: $APP_URL)" >&2
    exit 1
  fi
fi
HOST="${APP_URL#*://}"

SRC=/usr/share/issue-tracker/well-known
DST=/srv/.well-known
mkdir -p "$DST"
for f in issue-tracker-agent.json oauth-protected-resource oauth-authorization-server; do
  sed -e "s#https://app-url\.invalid#${APP_URL}#g" -e "s#app-url\.invalid#${HOST}#g" "$SRC/$f" > "$DST/$f"
done

exec "$@"
