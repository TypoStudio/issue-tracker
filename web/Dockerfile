# syntax=docker/dockerfile:1.6
#
# Development image of the web app: the Vite dev server with hot reload. Build from the repository
# root (docker-compose.yml does):
#
#   docker build -f web/Dockerfile -t issue-tracker-web-dev .
#
# (docker/web.Dockerfile is the production image.)
#
# web is a Yarn workspace, so its lockfile is the root yarn.lock; web/ has none of its own. The
# install step is the same as docker/web.Dockerfile's, so both images resolve the same versions.
FROM node:22-alpine

WORKDIR /repo

# Install dependencies first for better layer caching. Every workspace manifest has to be present
# for --frozen-lockfile to accept the root lockfile.
COPY package.json yarn.lock .yarnrc ./
COPY app/package.json app/
COPY web/package.json web/
COPY packages/agent-client/package.json packages/agent-client/
COPY packages/agent-ui/package.json packages/agent-ui/
RUN yarn install --frozen-lockfile --non-interactive

# App source is bind-mounted in docker-compose so changes hot-reload.
COPY web web

WORKDIR /repo/web
ENV NODE_ENV=development

EXPOSE 5173

CMD ["yarn", "dev", "--host", "0.0.0.0"]
