# syntax=docker/dockerfile:1.6
FROM node:22-alpine

WORKDIR /app

# Install dependencies first for better layer caching.
COPY package.json yarn.lock* ./
RUN corepack enable && yarn install --frozen-lockfile

# App source is bind-mounted in docker-compose so changes hot-reload.
COPY . .

ENV NODE_ENV=development

EXPOSE 5173

CMD ["yarn", "dev", "--host", "0.0.0.0"]
