# syntax=docker/dockerfile:1.7
#
# Production image of the web app: the built SPA behind Caddy, which also passes /api and /_s3 to
# the api so the whole deployment is one origin. Build from the repository root:
#
#   docker build -f docker/web.Dockerfile -t issue-tracker-web .
#
# (web/Dockerfile is the development image that runs the Vite dev server.)
#
# The bundle calls /api on its own origin, so one image serves any address and any installation.
# What differs per deployment (the address in the discovery files under /.well-known, the site
# name, the sign-in client ids) is written by docker/web-entrypoint.sh from the container's
# environment when it starts.

ARG NODE_VERSION=22
ARG CADDY_VERSION=2

# The bundle is the same for every CPU, so it is built on the machine doing the build even when
# the image is for another one (docker buildx --platform).
FROM --platform=$BUILDPLATFORM node:${NODE_VERSION}-alpine AS build
WORKDIR /repo
# Yarn workspaces: the lockfile is the root one, so every workspace manifest has to be present.
COPY package.json yarn.lock .yarnrc ./
COPY app/package.json app/
COPY web/package.json web/
COPY packages/agent-client/package.json packages/agent-client/
COPY packages/agent-ui/package.json packages/agent-ui/
RUN yarn install --frozen-lockfile --non-interactive

COPY web web
# web's build packs cli/ into /agent/cli.tgz.
COPY cli cli

# `yarn build` without its type-check, which reads test fixtures from outside web/ and belongs
# to CI rather than to an image build.
RUN cd web \
  && export VITE_API_URL=/api \
  && yarn build-only \
  && node scripts/build-wellknown.mjs \
  && node scripts/build-agent-tarballs.mjs
# The discovery files once more, against a placeholder the entrypoint swaps for APP_URL.
RUN cd web \
  && mkdir -p /well-known \
  && VITE_API_URL=https://app-url.invalid/api node scripts/build-wellknown.mjs \
  && cp dist/.well-known/issue-tracker-agent.json dist/.well-known/oauth-protected-resource dist/.well-known/oauth-authorization-server /well-known/

FROM caddy:${CADDY_VERSION}-alpine
LABEL org.opencontainers.image.title="Simple Issue Tracker (web)" \
      org.opencontainers.image.description="Web app of Simple Issue Tracker behind Caddy; passes /api and /_s3 to the api container." \
      org.opencontainers.image.source="https://github.com/TypoStudio/issue-tracker"

COPY --from=build /repo/web/dist /srv
COPY --from=build /well-known /usr/share/issue-tracker/well-known
# The entrypoint rewrites these two for SITE_NAME, each time from these copies.
COPY --from=build /repo/web/dist/index.html /repo/web/dist/manifest.json /usr/share/issue-tracker/
COPY docker/Caddyfile /etc/caddy/Caddyfile
COPY docker/web-entrypoint.sh /usr/local/bin/web-entrypoint.sh
RUN chmod +x /usr/local/bin/web-entrypoint.sh && caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile

EXPOSE 80 443
HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=5 \
  CMD wget -qO /dev/null http://127.0.0.1:8081/healthz || exit 1

ENTRYPOINT ["/usr/local/bin/web-entrypoint.sh"]
CMD ["caddy", "run", "--config", "/etc/caddy/Caddyfile", "--adapter", "caddyfile"]
