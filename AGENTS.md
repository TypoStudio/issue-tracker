# Repository Guidelines

## Project Structure & Module Organization

Packages:

- `app/`, `packages/`, `protocol/`, and `scripts/`: the Ari Base app and shared tools from upstream.
- `ops/scripts/`: tracker scripts for local services and CloudFront.
- `api/`: Express/Lambda backend; routes, controllers, services, and repositories.
- `web/`: Vue 3 + Vite frontend. Use `src/views/` for screens, `src/components/` for reusable UI, and `src/stores/` for state.
- `cli/`: OAuth Device Flow onboarding command (`bin/issue-tracker-agent.js`).
- `app/`: the **Simple Issue Tracker** app (Tauri v2 + Rust, a fork of Ari Base). It opens each
  server's web UI in tabs and stays in the tray to run agents and access local resources; one app
  per computer connects to several deployment servers at once. The upstream base is in
  `src-tauri/src/base/` and `src/base/`, the issue tracker feature in `src-tauri/src/tracker/` and
  `src/tracker/` (keep the two apart — `yarn check:base`). Crypto vectors are in `spike/`.
- `protocol/`: agent protocol v2 contract (`README.md`, `fixtures/`, `check-fixtures.mjs`);
  `protocol/tracker/` holds the tracker feature's `tracker.*` commands.
- `server/`: the **Standalone** add-on server package (API + embedded Postgres + web in
  one Node process on `127.0.0.1`). The app downloads it and runs it as a child process so a
  person can use the tracker without a server and without logging in. The run contract is in
  `server/README.md`.
- `docs/public/`: public developer guides and the Standalone run contract.
- `docker/`, `docker-compose.prod.yml`, `docker-compose.coolify.yml`: production deployment with
  Docker, Coolify or Railway (`docs/public/deploy-docker.md`) from images on ghcr.io. The `*.build.yml`
  files (`docker-compose.build.yml`, `docker-compose.coolify.build.yml`) build them from source;
  `docker/publish-images.sh` publishes them. The root `docker-compose.yml` and
  `api/Dockerfile`, `web/Dockerfile` are the development stack.

## Build, Test, and Development Commands

Run the full local stack from the repository root:

```bash
cp .env.example .env
docker compose up --build
```

This starts web (`5173`), API (`4000`), DynamoDB Local, Silo (S3-compatible storage), and Mailpit. Run `cd web && npm run dev`, `cd web && npm run build`, or `cd api && npm run dev`. For the desktop app, run from the root:

```bash
yarn install                                       # workspaces app, web, packages/*
yarn verify                                        # app screens, fixtures, test:relay, server/web tests,
                                                   # check:brand/check:base, cargo check (zero warnings) + cargo test
node protocol/tracker/check-fixtures.mjs           # tracker contract linter (base: yarn check-fixtures)
node web/scripts/check-vendored-agent-client.mjs   # web's vendored relay files match the originals
```

App releases follow `app/README-release.md`; Standalone package releases follow
`server/README.md`.

## Desktop App (Simple Issue Tracker)

In November 2026 (IST-86) the retired desktop app and the relay tray app were merged into this one
app. It keeps the old desktop app's identifiers, so installed copies of the old desktop app update
into it:

| Item | Value |
|---|---|
| Product name | `Simple Issue Tracker` |
| Bundle ID | `kr.typostudio.issue-tracker` (a customer build overrides it with its own overlay config) |
| Deep link | `sitk://` (`pair`, `open`, `draft`) |
| Keychain service | `issue-tracker-desktop` |
| Org setting field | `desktopApp` |
| Update manifest | `latest-{{target}}.json` (falls back to `latest.json`); screen bundles use `ui-latest.json`. Default source: releases of the public repository `TypoStudio/issue-tracker-desktop` |

- **App windows connect to the agent without pairing.** A server tab hands its own key to the app
  over IPC and reaches the loopback through IPC; the app asks once per new (server, account).
  **Standalone windows have no login** — the app signs the token itself. **External browsers pair**
  as before: there is no login button in the app; pairing started from an authenticated browser is
  the login.
- The server flag `RELAY_AGENT_ENABLED` (off by default) gates `/api/agent/devices/*`
  and `/api/agent/relay/*`; when off they return 404. ("relay" remains the internal name of the
  agent connection feature on the server and in code.)
- Protocol fixtures (`protocol/fixtures/`), `app/src-tauri/src/base/runtime/protocol.rs`,
  `packages/agent-client/src/relay/protocol.ts` (vendored into web), and
  `protocol/check-fixtures.mjs` change together in the same commit; for `tracker.*` the same goes
  for `protocol/tracker/`, `app/src-tauri/src/tracker/protocol/` and `trackerProtocol.ts`.
- Commands must reach the app in `seq` order: the app rejects a lower `seq` with
  `403 frame-seq-replay`, which the web client reads as a blocked origin. Send concurrent commands
  through `RelayClient.postCommand`'s sealing queue.
- Web/API release: raise `web/package.json`, and `api/package.json` when api changed, with
  `npm version <v> --no-git-tag-version` in that folder so `api/package-lock.json` follows (web has no
  lockfile of its own; it installs from the root `yarn.lock`).
- App release: bump with `bash app/scripts/bump-version.sh` so `app/package.json`,
  `app/src-tauri/Cargo.toml`, and `app/src-tauri/tauri.conf.json` stay equal; upload
  with `app/scripts/publish-github.sh` (it does not update the org `desktopApp` setting); build
  Windows in a Parallels VM (`app/README-release.md`, "Windows (Parallels VM)"). The app's screen
  bundle is versioned separately in `app/ui-version.json` (`build-ui-bundle.sh`); raise its `api`
  when the screens need a new native command.

## Coding Style & Naming Conventions

Match surrounding code and use 2-space indentation. Backend code is CommonJS JavaScript; keep controllers thin and put business logic in `api/src/services/`. Preserve `{ success, message?, data?, error?: { code } }`.

Frontend code uses Vue SFCs with `<script setup lang="ts">`, Pinia, and TypeScript. Use PascalCase component/view filenames (for example, `IssueDetailView.vue`) and camelCase elsewhere. Add theme tokens instead of raw component hex colors. No formatter or linter is configured.

## UI Design & Shared Components

A new screen must look like it was always part of the app. Before writing a page, read
`web/DESIGN.md` (the visual system: colours, type, radius, spacing, components) and, for CRM
surfaces, the root `design.md`. Then copy the structure of the closest existing page instead of
designing a new one: settings-style pages follow `TriggerSettingsView.vue` or
`WidgetSettingsView.vue`, list/board pages follow `IssueListView.vue`, dashboards follow
`DashboardView.vue`.

Page skeleton (settings, management and dashboard pages):

- The page title and subtitle come from the route's `meta.titleKey` / `meta.subtitleKey`, drawn by
  `App.vue`'s header. Do not add a second page-level `<h1>` or a custom hero inside the view.
- Wrap the content in `.settings-wrap`; for two columns use `.settings-cols` > `.settings-col`
  (main column first). Do not invent another grid for the same job.
- Each section is one `<section class="card">` with a `<header class="card-head">` holding
  `<h2 class="card-title">` + `<svg class="card-title-icon">` (icon from `actionIcon()` in
  `utils/uiIcons.ts`) + optional `.card-count`, and a `.card-desc` line under it. Collapsible
  sections use `useCollapsibleSections` (`sec-head`, `sec-toggle`, `sec-chev`). One containment
  layer: never a bordered card inside another card.

Use the shared pieces, never a look-alike:

- Buttons: `btn` + `btn-primary` (the one main action), `btn-ghost`/`btn-outline` (secondary),
  `btn-danger`, sizes `btn-sm`/`btn-xs`; row actions `btn-action`; plain text `btn-text`.
  Inputs: `field` (`field-sm`). Status: `pill` (`pill-sm`) with the semantic tones. These are
  UnoCSS shortcuts (`web/uno.config.ts`) and globals in `web/src/assets/main.scss`.
- Components: `BaseModal` for any dialog, `useDialog()` (`stores/dialogStore.ts`) for confirm /
  alert / prompt (never `window.alert`/`confirm`), `ComboSelect`, `SegmentSelect`,
  `AssigneeSelect`, `ProjectPicker`, `DateField`, `DateRangeControl`, `LoadingInline` /
  `Skeleton` for loading, `UserAvatar`, `IssueStatusPill`.
- Colours, spacing, radius, shadow and fonts only through the theme tokens (`--primary-*`,
  `--neutral-*`, semantic tones, `--space-*`, `--radius-*`, `--shadow-*`, `--font-*`). No raw hex,
  no new hues, no decorative gradients; check both light and dark mode and every theme in
  `web/public/themes/`.
- Scoped CSS in a view may arrange the page (layout, responsive collapse). It must not redraw the
  chrome of a button, input, card, pill or modal that already exists. If a pattern is genuinely
  missing, add it once as a shared component or shortcut, document it in `web/DESIGN.md`, and use
  it from there.
- Every visible string goes through i18n with keys in `ko.json`, `en.json` and `ja.json`
  (`web/src/i18n/ja.test.ts` checks the key sets match).

Before finishing a UI change, look at it next to an existing page in the running app (light and
dark, narrow and wide) and fix anything that does not line up: title size, card spacing, button
height, colours.

## Testing Guidelines

No automated suite is implemented; `TESTING.md` proposes Playwright. Verify changed flows against Docker Compose and use `api/postman/` for API checks. For regression-prone changes, add a focused script under `api/scripts/` or a Postman request and record validation in the pull request.

## Commit & Pull Request Guidelines

Follow the existing scoped Conventional Commit style: `feat(web): add release filter` or `fix(api): validate org context`. Keep commits narrow. Pull requests target `develop` (see `CONTRIBUTING.md`; `main` holds releases only) and state behavior, linked issues, schema/deployment impact, and verification. Include UI screenshots. Do not commit `.env`, deployment scripts, credentials, or other secrets; discuss large features first.
