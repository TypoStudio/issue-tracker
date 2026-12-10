# Deploying with Docker, Coolify or Railway

A production deployment is three containers on one address:

| Container | What it is | Image |
|---|---|---|
| `web` | The built web app behind Caddy. The only public one: it also passes `/api` and `/_s3` (files) on to the api. | `docker/web.Dockerfile` |
| `api` | The API server (`node src/server.js`). Applies database migrations when it starts. | `docker/api.Dockerfile` |
| `postgres` | PostgreSQL 16. | `postgres:16-alpine` |

Uploaded files are kept on a volume (`/data/files` in the api container), so no S3 server is
needed. An S3-compatible store can be used instead: see [Files on S3](#files-on-s3).

`docker-compose.yml` in the repository root is the **development** stack (source mounted, dev
servers, DynamoDB Local). Do not run it in production. The files for production are:

| File | For |
|---|---|
| `docker-compose.prod.yml` | Docker Compose on your own server |
| `docker-compose.coolify.yml` | Coolify |
| `docker/env.example` | Settings template for `docker-compose.prod.yml` |
| `docker/api.Dockerfile`, `docker/web.Dockerfile` | The two images (build context: the repository root) |

Whatever the platform, **the first account to sign up becomes the master user**. Sign up right
after the first deploy, before sharing the address.

## Docker Compose

```bash
git clone https://github.com/TypoStudio/issue-tracker.git
cd issue-tracker
cp docker/env.example .env.prod
```

Set the three required values in `.env.prod`:

| Variable | Value |
|---|---|
| `APP_URL` | The address people open, e.g. `https://tracker.example.com`. No trailing slash. |
| `POSTGRES_PASSWORD` | `openssl rand -hex 24` |
| `JWT_SECRET` | `openssl rand -hex 32`. Signs logins and encrypts stored integration secrets: do not change it once the instance is in use. |

Then build and start:

```bash
docker compose --env-file .env.prod -f docker-compose.prod.yml up -d --build
```

The stack listens on port 80 (plain HTTP). Choose one of these for HTTPS:

- **A reverse proxy or load balancer you already run** ends TLS and forwards to port 80. Set
  `HTTP_PORT` if 80 is taken, and `TRUSTED_PROXIES` to the proxy's address range
  (`private_ranges` for one on the same host) so the client address is read from its headers.
  The proxy must pass the `Host` header through unchanged: file links are signed for the host
  name in `APP_URL`.
- **Let the stack get its own certificate**: set `SITE_ADDRESS=tracker.example.com` in
  `.env.prod`. Ports 80 and 443 must be reachable from the internet and the name must resolve
  to the server. Caddy obtains and renews the certificate.

### Updating

```bash
git pull
docker compose --env-file .env.prod -f docker-compose.prod.yml up -d --build
```

The api applies new database migrations when it starts. Back up first.

### Backing up

Everything that matters is in two volumes: `postgres-data` (the database) and `app-data`
(uploaded files).

```bash
# database
docker compose --env-file .env.prod -f docker-compose.prod.yml exec -T postgres \
  pg_dump -U issuetracker issuetracker | gzip > issuetracker-$(date +%F).sql.gz

# files
docker compose --env-file .env.prod -f docker-compose.prod.yml exec -T api \
  tar -C /data -czf - files > issuetracker-files-$(date +%F).tar.gz
```

Keep `.env.prod` too: without the same `JWT_SECRET`, stored integration secrets cannot be read.

## Coolify

1. **New Resource → Public or Private Repository**, pick this repository, and choose the
   **Docker Compose** build pack.
2. Set **Docker Compose Location** to `/docker-compose.coolify.yml`.
3. Deploy. Coolify builds the two images and generates the database password and the signing
   secret itself (`SERVICE_PASSWORD_*`), so there is nothing to fill in.
4. Coolify gives the `web` service a generated domain. To use your own, edit the domain of the
   `web` service and redeploy. `api` and `postgres` need no domain.

Optional settings (mail, Google sign-in, sign-up policy) go in **Environment Variables**; the
names are the ones in `docker/env.example`.

Coolify's proxy ends TLS and sits on the same Docker network, which is why the compose file
sets `SITE_ADDRESS=:80` and `TRUSTED_PROXIES=private_ranges` and publishes no port.

## Railway

> These steps follow how Railway is documented to work. They have not been run on Railway yet:
> treat the first deploy as a trial and adjust where the dashboard differs.

Create one project with three services.

**1. PostgreSQL**: add Railway's PostgreSQL database to the project.

**2. `api`**: a service from this GitHub repository, with these variables:

| Variable | Value |
|---|---|
| `RAILWAY_DOCKERFILE_PATH` | `docker/api.Dockerfile` |
| `PORT` | `4000` |
| `DATABASE_URL` | `${{Postgres.DATABASE_URL}}` |
| `JWT_SECRET` | a generated 64-character secret |
| `FRONT_URL` | `https://<the web service's public domain>` |
| `IT_SELF_HOST` | `http://127.0.0.1:4000` |
| `RAILWAY_RUN_UID` | `0` (the image runs as a non-root user, and a Railway volume is owned by root) |

Attach a **volume** mounted at `/data`. Do not give this service a public domain.

**3. `web`**: a second service from the same repository:

| Variable | Value |
|---|---|
| `RAILWAY_DOCKERFILE_PATH` | `docker/web.Dockerfile` |
| `PORT` | `80` |
| `APP_URL` | `https://<this service's public domain>` |
| `API_UPSTREAM` | `api.railway.internal:4000` |
| `TRUSTED_PROXIES` | `private_ranges 100.64.0.0/10` |

Generate a public domain for `web` (target port 80), or attach your own.

Railway's storage buckets are not used: they have no public-read prefix, which the images
pasted into issue bodies rely on. Files stay on the api's volume.

## Settings

The compose files pass these to the containers. On Railway, set them as service variables.

### api

| Variable | Default | Purpose |
|---|---|---|
| `FRONT_URL` | required | Public address of the deployment. Used for links in mail and notifications, CORS, and to sign file links. |
| `JWT_SECRET` | required | At least 32 bytes. |
| `DATABASE_URL`, or `PGHOST` `PGPORT` `PGUSER` `PGPASSWORD` `PGDATABASE` | required | PostgreSQL connection. The role must be able to `CREATE EXTENSION pg_trgm`. |
| `LOCAL_STORAGE_DIR` | `/data/files` | Where uploaded files are kept. Empty switches to S3 (below). |
| `PORT` | `4000` | |
| `IT_SELF_HOST` | (falls back to `FRONT_URL`) | Where the MCP tools call the api. `http://127.0.0.1:4000` keeps that inside the container. |
| `TRUSTED_PROXY_HOPS` | `1` | Proxies between the client and the api. The web container always counts as exactly one. |
| `PUBLIC_SIGNUP` | `true` | `false` = invitation only (after the first account). |
| `MAX_UPLOAD_MB` | `50` | Largest attachment a project may allow. |
| `SMTP_HOST` `SMTP_PORT` `SMTP_USER` `SMTP_PASS` `SMTP_SECURE` `MAIL_FROM` | none | Outgoing mail. Without `SMTP_HOST`, mail is written to the log only. |
| `GOOGLE_CLIENT_ID` `GOOGLE_CLIENT_SECRET` | none | Google sign-in. |
| `ANTHROPIC_API_KEY` | none | AI features. |
| `RELAY_AGENT_ENABLED` | `false` | The desktop app's agent connection. |
| `DB_AUTO_INIT` | `true` | `false` stops the api from migrating at start (run `npx knex migrate:latest` yourself). |

The image sets `NODE_ENV=production`, `STAGE=prod` and `DB_BACKEND=postgres`.

### web

| Variable | Default | Purpose |
|---|---|---|
| `APP_URL` | none | Public address. Written into the discovery files under `/.well-known` that MCP clients and the onboarding CLI read. |
| `SITE_ADDRESS` | `:80` | What Caddy listens on. A host name makes it obtain a certificate. |
| `API_UPSTREAM` | `api:4000` | Where the api is. |
| `TRUSTED_PROXIES` | none | Address ranges of a proxy in front of this container. |
| `MAX_FILE_BODY` | `64MB` | Largest upload passed on to `/_s3`. Raise it together with `MAX_UPLOAD_MB`. |

Build arguments (they are compiled into the bundle, so changing one takes a rebuild):
`VITE_SITE_NAME`, `VITE_GOOGLE_CLIENT_ID`, `VITE_SLACK_CLIENT_ID`.

## Files on S3

To keep files in an S3-compatible store instead of the volume, set on the api:

| Variable | Value |
|---|---|
| `LOCAL_STORAGE_DIR` | empty |
| `S3_ENDPOINT` | The store's address as the api reaches it |
| `S3_PUBLIC_ENDPOINT` | The store's address as a browser reaches it (often the same) |
| `S3_FORCE_PATH_STYLE` | `true` for most self-hosted stores |
| `UPLOAD_BUCKET` | An existing bucket |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | The store's key pair. In `.env.prod` these are written `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY`. |

The bucket needs two things the volume gives for free: a CORS rule that allows `GET`, `PUT`,
`POST` and `HEAD` from `APP_URL`, and public read on the prefix `upload/editor-images/`
(images pasted into issue bodies are plain links). `ops/scripts/init-local.sh` shows both for
the development stack.

## How files on the volume work

With `LOCAL_STORAGE_DIR` set, the api serves an S3-compatible endpoint at `/_s3` from that
directory, the same one the Standalone package uses, and points its own S3 client at it. The
rest of the api is unchanged: uploads and downloads still go through presigned links, now of
the form `https://tracker.example.com/_s3/...`. Every request is signature-checked except
reads under `upload/editor-images/`.

The signing key pair is derived from `JWT_SECRET` unless `AWS_ACCESS_KEY_ID` and
`AWS_SECRET_ACCESS_KEY` are set.

Run a single api instance per volume. For several instances, use S3 and set
`DB_AUTO_INIT=false` on all but the one that migrates.
