# Contributing

Thanks for your interest in contributing to issue-tracker. This guide covers the
basics of getting set up, the kinds of changes we welcome, and the workflow we
use to review and merge them.

By participating in this project you agree to abide by our
[Code of Conduct](./CODE_OF_CONDUCT.md).

## Quick start (local development)

The fastest way to get a full stack running is Docker Compose:

```bash
cp .env.example .env          # tweak ports / credentials if needed
docker compose up --build
```

That brings up:

| Service          | Port            | Purpose                                  |
|------------------|-----------------|------------------------------------------|
| `web`            | `5173`          | Vue 3 + Vite dev server                  |
| `api`            | `4000`          | Express API (Lambda-compatible handler)  |
| `dynamodb-local` | `8000`          | Local DynamoDB                           |
| `silo`           | `9000` / `9001` | S3-compatible object storage (+ console) |
| `init`           | one-shot        | Creates tables and buckets, then exits   |

Open <http://localhost:5173> once the stack is healthy.

See [README.md](./README.md#without-docker) for the non-Docker workflow.

## Project layout

```
api/      Node.js + Express backend (deployable to AWS Lambda)
web/      Vue 3 + Vite + Pinia frontend
cli/      Onboarding CLI (OAuth Device Flow); not part of the deploy bundle
app/      Simple Issue Tracker desktop app, Tauri v2 + Rust (optional)
server/   Standalone package: API + embedded Postgres + web in one process (optional)
docs/     Public design notes
deploy.example.sh  AWS deploy template — copy & customize (CloudFront + S3 + Lambda + DynamoDB)
```

## Deployment

### Self-hosted (recommended)

From the repo root:

```bash
docker compose up --build
```

This brings up web + api + DynamoDB Local + Silo; the `init` container creates
the required tables and the bucket on first run.

### AWS (optional)

Deploy scripts and environment files differ per installation, so **they are not
tracked** — the repo ships only `*.example.*` templates. Copy them and adjust to
your environment:

```bash
cp deploy.example.env deploy.myorg.env   # fill in AWS profile / account / region
cp deploy.example.sh  deploy.sh          # customize if needed
./deploy.sh deploy.myorg.env
```

`.gitignore` excludes the real `deploy.sh`, `api/deploy.sh`, `web/deploy.sh`,
`web/deploy.bat`, and `deploy.*.env`. Secrets (JWT_SECRET, OAuth client IDs, SMTP
credentials) are injected via environment variables — never committed.

## What we welcome

- **Bug fixes** — please include a reproduction or a failing test where possible.
- **Performance improvements** with before/after numbers.
- **Documentation** — typos, clearer wording, missing setup steps, translations.
- **New features** — open an issue first to discuss scope and design before
  sending a large PR.

## What we are cautious about

- Features that significantly expand the surface area (new auth providers, new
  storage backends) without a discussion thread first.
- Reformat-only PRs on files you are not otherwise changing.
- Changes that break the AWS deploy path (Lambda + DynamoDB + S3 + CloudFront).

## Branches

| Branch | Purpose |
|--------|---------|
| `develop` | Integration branch. **Every pull request targets `develop`.** |
| `main` | Releases only. Maintainers bring tested work over from `develop` when they cut a release. |
| `feature/<slug>`, `fix/<slug>`, `docs/<slug>` | Topic branches, cut from `develop`. Use a short kebab-case slug, e.g. `fix/gantt-month-scroll`. |

Pull requests opened against `main` are retargeted to `develop` or closed. Your
change reaches `main` with the release that follows its merge.

## Development workflow

1. **Fork** the repository and create a topic branch from `develop`:

   ```bash
   git remote add upstream https://github.com/TypoStudio/issue-tracker.git   # once
   git fetch upstream develop
   git switch -c fix/<slug> upstream/develop
   ```

   A fork made with GitHub's default "copy the `main` branch only" option has no
   `develop`, which is why the branch starts from `upstream`.

2. **Develop** against the Docker Compose stack or the local processes described
   in `README.md`.
3. **Run the checks** that apply to your change:
   - `cd web && yarn build` — must pass (runs `vue-tsc --build` + `vite build`).
   - `cd api && npm test` — must pass (`node --test`; the `*.pg.test.js` files
     skip unless `TEST_DATABASE_URL` points at a migrated Postgres).
   - `cd web && yarn test` — must pass (vitest).
   - `cd api && npm run dev` — starts the server; sanity-check the endpoints you
     touched, ideally via `api/postman/` collections.
4. **Commit** with a clear, present-tense message in the style the history uses
   (`fix(web): keep the side panel width after reload`). Reference the issue
   number if one exists.
5. **Open a Pull Request** against `develop` — check the base branch before you
   submit. Fill out the PR template; describe the user-visible change, any
   schema migrations, and how you tested.
6. **Keep the branch current** by rebasing on (or merging) `develop` when it
   moves. One topic per pull request.

## Coding conventions

- **Backend** (`api/`)
  - Plain JavaScript, CommonJS. No transpile step.
  - Response envelope: `{ success: boolean, message?, data?, error?: { code } }`.
  - DynamoDB access goes through `src/services/*`; controllers stay thin.
  - When you add a new request filter, update the service, the controller, and
    the Swagger spec at `src/docs/swagger.js`.
- **Frontend** (`web/`)
  - Vue 3 SFCs with `<script setup lang="ts">` + Pinia.
  - Issue/CRUD state lives in `src/stores/issueStore.ts`; read it before
    refactoring anything data-related.
  - Don't add `v-if` and `v-for` to the same element — wrap with
    `<template v-if>`.
  - Add new colors and spacing as tokens in `public/themes/default.css`. Do not
    introduce raw `#hex` values in components.
- **General**
  - Match the surrounding style — we don't run an automatic formatter on legacy
    files, but new files should be 2-space indented.
  - Keep diffs surgical. Don't bundle unrelated refactors into a feature PR.

## Tests

The project ships without a unit test suite today; we lean on Postman collections
under `api/postman/` and manual QA against the Docker Compose stack. If you add
a regression-prone feature, please include either:

- A Postman request that demonstrates the new behaviour, or
- A small `node` script under `api/scripts/` that exercises the path.

If you'd like to introduce a real test harness (Vitest, Jest, supertest…), open
an issue first so we can agree on the choice.

## Reporting security issues

Please **do not** open public GitHub issues for security vulnerabilities. Use
the repository's *Security → Report a vulnerability* (private security advisory)
flow instead. We will acknowledge receipt within a few business days.

## License

By contributing to Issue Tracker, you agree that your contributions will be licensed under the
[Functional Source License, Version 1.1, ALv2 Future License](./LICENSE) (FSL-1.1-ALv2). The parts that come from Ari Base carry the
[Apache License 2.0](./LICENSE-Ari-Base), with its [NOTICE](./NOTICE).
