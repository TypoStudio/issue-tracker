# syntax=docker/dockerfile:1.6
FROM node:22-alpine

WORKDIR /app

# Install dependencies first for better layer caching.
COPY package.json package-lock.json* ./
RUN npm install --no-audit --no-fund

# App source is bind-mounted in docker-compose so changes hot-reload.
# For a one-off image build (no compose), copy the source as a fallback.
COPY . .

ENV NODE_ENV=development \
    PORT=4000

EXPOSE 4000

CMD ["npx", "nodemon", "src/server.js"]
