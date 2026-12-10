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
| `docker-compose.prod.yml` | Docker Compose on your own server. Pulls the published images. |
| `docker-compose.build.yml` | Override for `docker-compose.prod.yml` that builds the images from the repository |
| `docker-compose.coolify.yml` | Coolify. Uses the published images. |
| `docker-compose.coolify.build.yml` | The Coolify stack built from the repository (for a fork) |
| `docker/env.example` | Settings template for `docker-compose.prod.yml` |
| `docker/api.Dockerfile`, `docker/web.Dockerfile` | The two images (build context: the repository root) |
| `docker/publish-images.sh` | Builds and pushes the images (see [Publishing the images](#publishing-the-images)) |

The images are `ghcr.io/typostudio/issue-tracker-api` and `ghcr.io/typostudio/issue-tracker-web`,
both with the tag `latest` unless you pin another.

Whatever the platform, **the first account to sign up becomes the master user**. Sign up right
after the first deploy, before sharing the address.

## Docker Compose

A server needs two files and no clone of the repository: `docker-compose.prod.yml` and
`docker/env.example`. Put them in one folder and copy the template:

```bash
cp env.example .env.prod
```

(If you did clone the repository, run `cp docker/env.example .env.prod` from its root.)

Set the three required values in `.env.prod`:

| Variable | Value |
|---|---|
| `APP_URL` | The address people open, e.g. `https://tracker.example.com`. No trailing slash. |
| `POSTGRES_PASSWORD` | `openssl rand -hex 24` |
| `JWT_SECRET` | `openssl rand -hex 32`. Signs logins and encrypts stored integration secrets: do not change it once the instance is in use. |

Then start. The two images are pulled from ghcr.io:

```bash
docker compose --env-file .env.prod -f docker-compose.prod.yml up -d
```

To build the images from a clone of the repository instead (a fork, or changes of your own),
add the override file:

```bash
docker compose --env-file .env.prod -f docker-compose.prod.yml -f docker-compose.build.yml up -d --build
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
docker compose --env-file .env.prod -f docker-compose.prod.yml pull
docker compose --env-file .env.prod -f docker-compose.prod.yml up -d
```

To stay on one release, set `IMAGE_TAG` in `.env.prod` to its release tag, a date such as
`2026.12.10` that both images carry. Without it the tag is `latest`. `API_IMAGE` and `WEB_IMAGE`
take full image names instead, for images of your own.

When you build from source, update with `git pull` and then:

```bash
docker compose --env-file .env.prod -f docker-compose.prod.yml -f docker-compose.build.yml up -d --build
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

`docker-compose.coolify.yml` uses the published images, so nothing is built on the Coolify
server. Two ways to use it:

- **Paste it**: create a resource of type **Docker Compose Empty** and paste the file.
- **From a Git repository**: choose the **Docker Compose** build pack and set **Docker Compose
  Location** to `/docker-compose.coolify.yml`.

Then:

1. Deploy. Coolify pulls the two images and generates the database password and the signing
   secret itself (`SERVICE_PASSWORD_*`), so there is nothing to fill in.
2. Coolify gives the `web` service a generated domain. To use your own, edit the domain of the
   `web` service and redeploy. `api` and `postgres` need no domain.

For a fork or changes of your own, use `/docker-compose.coolify.build.yml` from a Git repository
instead. It is the same stack, built from the repository.

Optional settings (site name, mail, Google sign-in, sign-up policy) go in **Environment Variables**; the
names are the ones in `docker/env.example`.

Coolify's proxy ends TLS and sits on the same Docker network, which is why the compose file
sets `SITE_ADDRESS=:80` and `TRUSTED_PROXIES=private_ranges` and publishes no port.

## Railway

> These steps follow how Railway is documented to work. They have not been run on Railway yet:
> treat the first deploy as a trial and adjust where the dashboard differs.

Create one project with three services. Each of the two app services can be created in either
of two ways: from the published image (below), or from this repository with a Dockerfile path.

**1. PostgreSQL**: add Railway's PostgreSQL database to the project.

**2. `api`**: create the service from a Docker image, `ghcr.io/typostudio/issue-tracker-api:latest`
(the package must be public, see [Publishing the images](#publishing-the-images)). With these
variables:

| Variable | Value |
|---|---|
| `PORT` | `4000` |
| `DATABASE_URL` | `${{Postgres.DATABASE_URL}}` |
| `JWT_SECRET` | a generated 64-character secret |
| `FRONT_URL` | `https://<the web service's public domain>` |
| `IT_SELF_HOST` | `http://127.0.0.1:4000` |
| `RAILWAY_RUN_UID` | `0` (the image runs as a non-root user, and a Railway volume is owned by root) |

Add the optional api settings from [Settings](#settings) as needed. Attach a **volume** mounted
at `/data`. Do not give this service a public domain.

**3. `web`**: a second service from the image `ghcr.io/typostudio/issue-tracker-web:latest`:

| Variable | Value |
|---|---|
| `PORT` | `80` |
| `APP_URL` | `https://<this service's public domain>` |
| `API_UPSTREAM` | `api.railway.internal:4000` |
| `TRUSTED_PROXIES` | `private_ranges 100.64.0.0/10` |

Generate a public domain for `web` (target port 80), or attach your own.

`SITE_NAME`, `GOOGLE_CLIENT_ID` and `SLACK_CLIENT_ID` are read by both services, so set them on
`web` as well as on `api`. On `web` they take effect when the service restarts.

**Building from the repository instead**: create each service from this GitHub repository and
add the variable `RAILWAY_DOCKERFILE_PATH`: `docker/api.Dockerfile` for `api`,
`docker/web.Dockerfile` for `web`. The other variables are the same.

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
| `SITE_NAME` | `Simple Issue Tracker` | Shown in mail. Set the same value on `web`. |
| `GOOGLE_CLIENT_ID` `GOOGLE_CLIENT_SECRET` | none | Google sign-in. Set `GOOGLE_CLIENT_ID` on `web` too. |
| `SLACK_CLIENT_ID` `SLACK_CLIENT_SECRET` | none | Slack sign-in. Set `SLACK_CLIENT_ID` on `web` too. |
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
| `SITE_NAME` | none | Site name in the browser tab, the intro logo and the web app manifest. |
| `GOOGLE_CLIENT_ID` | none | Shows the Google sign-in button. Same value as on the api. |
| `SLACK_CLIENT_ID` | none | Shows the Slack sign-in button. Same value as on the api. |
| `DEPLOY_LOG_URL` | none | Optional. A link to this deployment's change log, shown in the app's menu. |

The last four are read when the container starts (`docker/web-entrypoint.sh` writes
`/runtime-config.js`, the page title and the manifest). Changing one takes a restart of the web
container (`docker compose ... up -d`), not a rebuild. The compose files pass `SITE_NAME`,
`GOOGLE_CLIENT_ID` and `SLACK_CLIENT_ID` to both containers from the same setting.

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

## Publishing the images

For maintainers. `docker/publish-images.sh` builds the api and web images for `linux/amd64` and
`linux/arm64` with `docker buildx` and pushes them to `ghcr.io/typostudio`.

```bash
docker login ghcr.io        # once; the account needs the write:packages scope
docker/publish-images.sh
```

Each image gets three tags: its own version (from `api/package.json` and `web/package.json`,
which differ), the release (today's date such as `2026.12.10`, the same on both images, which is
what `IMAGE_TAG` pins) and `latest`. Settings, all optional: `REGISTRY`, `PLATFORMS`, `RELEASE`,
`TAGS` (further tags), `ONLY` (`api` or `web`), and `DRY_RUN=1` to build without pushing.

A package pushed to ghcr.io for the first time is private, and servers cannot pull it. Make it
public once on GitHub: Packages, the package, Package settings, Change visibility. Do this for
both packages.
