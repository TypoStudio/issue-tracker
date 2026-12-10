# syntax=docker/dockerfile:1.7
#
# Production image of the api. Build from the repository root:
#
#   docker build -f docker/api.Dockerfile -t issue-tracker-api .
#
# (api/Dockerfile is the development image the local stack bind-mounts source into.)
#
# Runs `node src/server.js`: PostgreSQL migrations are applied at start, files are kept under
# /data/files (LOCAL_STORAGE_DIR) and served at /_s3. Mount a volume at /data.

ARG NODE_VERSION=22

# Plain JavaScript only, so the dependencies are installed on the machine doing the build even
# when the image is for another CPU (docker buildx --platform).
FROM --platform=$BUILDPLATFORM node:${NODE_VERSION}-alpine AS deps
WORKDIR /app/api
COPY api/package.json api/package-lock.json ./
# Production dependencies only; none of them needs an install script.
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund

FROM node:${NODE_VERSION}-alpine
LABEL org.opencontainers.image.title="Simple Issue Tracker (api)" \
      org.opencontainers.image.description="API server of Simple Issue Tracker. PostgreSQL, files on a volume." \
      org.opencontainers.image.source="https://github.com/TypoStudio/issue-tracker"
ENV NODE_ENV=production \
    STAGE=prod \
    PORT=4000 \
    DB_BACKEND=postgres \
    LOCAL_STORAGE_DIR=/data/files \
    TRUSTED_PROXY_HOPS=1

WORKDIR /app/api
COPY --from=deps /app/api/node_modules ./node_modules
COPY api/package.json api/knexfile.js ./
COPY api/src ./src
# The S3-compatible local-disk handler LOCAL_STORAGE_DIR mounts (api/src/config/localStorage.js).
COPY server/local-s3.js /app/server/local-s3.js

# A named volume takes this directory's owner the first time it is mounted.
RUN mkdir -p /data/files && chown -R node:node /data
USER node
VOLUME /data

EXPOSE 4000
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=5 \
  CMD wget -qO /dev/null "http://127.0.0.1:${PORT}/health" || exit 1

CMD ["node", "src/server.js"]
