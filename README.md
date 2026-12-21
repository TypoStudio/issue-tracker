<p align="center">
  <img src="web/public/logo.svg" width="64" height="64" alt="Simple Issue Tracker logo">
</p>

<h1 align="center">Simple Issue Tracker</h1>

<p align="center"><b>A self-hosted issue tracker where your team and its AI agents work side by side.</b></p>

<p align="center">Issues, releases, docs and customer support in one place, with a built-in MCP server so Claude Code, Codex and other agents can read and update your issues. What an agent may write is limited by its token, and every change is kept in the issue history.</p>

<p align="center">
  <a href="#quick-start"><b>Quick start</b></a> ·
  <a href="https://demo.sitk.app/_/GUIDE"><b>Live demo</b></a> ·
  <a href="https://github.com/TypoStudio/issue-tracker-desktop/releases/latest"><b>Download the app</b></a> ·
  <a href="https://sitk.app">sitk.app</a> ·
  <a href="#features">Features</a>
</p>

<p align="center">
  <a href="README.md">English</a> ·
  <a href="README.ko.md">한국어</a> ·
  <a href="README.ja.md">日本語</a>
</p>

<p align="center">
  <a href="#license"><img src="https://img.shields.io/badge/license-AGPL--3.0-555" alt="License: AGPL-3.0"></a>
  <img src="https://img.shields.io/badge/Docker-compose-2496ED?logo=docker&logoColor=white" alt="Docker Compose">
  <img src="https://img.shields.io/badge/MCP-server-555" alt="MCP server">
  <img src="https://img.shields.io/badge/app-macOS%20%7C%20Windows-555" alt="Desktop app for macOS and Windows">
  <a href="https://www.opensourcealternatives.to"><img src="https://www.opensourcealternatives.to/badge-osa.svg" alt="As seen on Open Source Alternatives" height="20"></a>
</p>

<p align="center">
  <img src="guides/images/demo.gif" alt="The desktop app's agent, the dashboard, issues, quick search and the timeline" width="900">
</p>

## Quick start

**On a server, with Docker.** No clone and no build: the images come from ghcr.io.

```bash
curl -fsSLO https://raw.githubusercontent.com/TypoStudio/issue-tracker/main/docker-compose.prod.yml
printf 'APP_URL=http://localhost\nPOSTGRES_PASSWORD=%s\nJWT_SECRET=%s\n' $(openssl rand -hex 24) $(openssl rand -hex 32) > .env.prod
docker compose --env-file .env.prod -f docker-compose.prod.yml up -d
```

Open http://localhost and sign up: the first account becomes the master user and gets a sample project with a guide. If port 80 is taken, add `HTTP_PORT=8080` to `.env.prod` and use `http://localhost:8080` in `APP_URL`. For a real domain, HTTPS and backups, see [Production](#production-docker-coolify-or-railway).

**On your own computer, with no server.** [Download the desktop app](https://github.com/TypoStudio/issue-tracker-desktop/releases/latest) for macOS or Windows and install **Standalone** from it (Apple Silicon Mac or Windows x64). No server, sign-up or login, and your issues stay on your computer. Then [connect an AI agent](#connect-an-ai-agent).

**License, in short:** open source under [AGPL-3.0](#license). You may use, self-host, change and redistribute it for any purpose, at home or at work; you must share the source code of what you distribute, or of a changed version you run for others over a network, under the same license.

## What's inside

Keep the familiar Jira-style workflow without the sprawl.

- **Self-hosted:** One `docker compose up` brings up the whole stack. DynamoDB or PostgreSQL, S3 or Silo (MinIO-compatible). No cloud account required.
- **Focused workflow:** Projects, issues, sub-issues, releases, teams, Gantt timeline, and a `Cmd+K` quick search with a query DSL. Read-only public projects and confidential projects.
- **Agent-native:** Built-in MCP server, per-user API tokens, OAuth device flow plus OAuth 2.1 (PKCE) for remote MCP connectors, webhooks and triggers. Agent runs wait for a person to approve their writes; direct MCP and API writes are bounded by token scopes and project access.
- **Multi-tenant:** Organizations with per-org roles, team-scoped project access, org-isolated audit logs, and personal-data masking for customer contacts.
- **Batteries included:** Documents with versions and backlinks, customer support (accounts, contacts, tickets, SLA), notifications to Slack, Google Chat, Chatto, and email, plugin themes and icon packs, Korean, English and Japanese UI.
- **Git integration and data transfer:** Link PRs, commits, and branches from seven Git services to issues, and export or import issues, projects, document spaces, or a whole organization as `.itk` files.
- **Optional AWS deploy:** A one-shot script provisions Lambda, API Gateway, CloudFront, S3, and DynamoDB when you want managed hosting.

The full feature catalog is in the [Features](#features) section below. To use it on your own with no server, or to connect the AI agents on your computer, see [Desktop app and Standalone](#desktop-app-and-standalone).

## Screenshots

| | |
|:---:|:---:|
| <img src="guides/images/screenshots/02-issues.png" alt="Issues with a side panel"><br>Read and edit an issue in a side panel, without leaving the list. | <img src="guides/images/screenshots/03-timeline.png" alt="Timeline"><br>Issues and releases on one Gantt chart. |
| <img src="guides/images/screenshots/04-releases.png" alt="Releases"><br>Group issues into releases and see what is still open. | <img src="guides/images/screenshots/05-docs.png" alt="Documents"><br>Project documents with a page tree and version history. |
| <img src="guides/images/screenshots/06-search.png" alt="Quick search"><br>`Cmd+K` quick search across issues, documents, releases and menus. | <img src="guides/images/screenshots/07-dark.png" alt="Dark mode"><br>Light and dark modes, plus theme and icon packs. |
| <img src="guides/images/screenshots/08-agent.png" alt="Agent conversations in the desktop app"><br>The desktop app runs the AI agents on your computer against your issues. | <img src="guides/images/screenshots/09-agent-settings.png" alt="AI agent settings in the desktop app"><br>Use Claude Code, Codex, Ollama, an API key, or a built-in local model. |

The screens show sample data.

## Getting Started

### Docker (recommended)

This builds the development stack from source. To run the published images instead, with no clone and no build, go to [Production](#production-docker-coolify-or-railway).

```bash
git clone https://github.com/TypoStudio/issue-tracker.git
cd issue-tracker
cp .env.example .env
docker compose up --build
```

The `init` container creates the tables and bucket on first boot, then exits. Once `api` and `web` report ready:

| Service | URL |
|---|---|
| Web app | http://localhost:5173 |
| API + Swagger UI | http://localhost:4000/api/docs |
| Mailpit (captured outbound mail) | http://localhost:8025 |
| Silo console | http://localhost:9001 |

The first account to sign up becomes the master user and is auto-approved. It gets a sample project, a sample release, and an 11-page guide written as project documents.

To use PostgreSQL instead of DynamoDB Local, set `DB_BACKEND=postgres` in `.env` and start with the profile:

```bash
docker compose --profile postgres up --build
```

Stop with `docker compose down` (add `-v` to drop the data volumes).

### Without Docker

Start only the backing services, then run the API and web natively:

```bash
docker compose up dynamodb-local silo init

cd api && npm install && cp .env.example .env && npm run dev   # http://localhost:4000
cd web && yarn && yarn dev                                     # http://localhost:5173
```

`api/.env.example` points at DynamoDB Local and Silo with dummy credentials, so nothing reaches a real AWS account. To use managed DynamoDB and S3, change the endpoints and credentials in `api/.env`.

### Production: Docker, Coolify or Railway

The stack above is for development. For a real deployment, three containers (web, api, PostgreSQL) run on one address, with uploaded files on a volume. The web and api images are published on ghcr.io and can be pulled without signing in:

| Image | What it is |
|---|---|
| [`ghcr.io/typostudio/issue-tracker-web`](https://github.com/TypoStudio/issue-tracker/pkgs/container/issue-tracker-web) | The built web app behind Caddy |
| [`ghcr.io/typostudio/issue-tracker-api`](https://github.com/TypoStudio/issue-tracker/pkgs/container/issue-tracker-api) | The API server |

Both are built for `linux/amd64` and `linux/arm64`. The tag is `latest`, or a release date such as `2026.12.11` that both images carry.

A server needs two files and no clone of the repository:

```bash
mkdir issue-tracker && cd issue-tracker
curl -fsSLO https://raw.githubusercontent.com/TypoStudio/issue-tracker/main/docker-compose.prod.yml
curl -fsSL -o .env.prod https://raw.githubusercontent.com/TypoStudio/issue-tracker/main/docker/env.example
# set APP_URL, POSTGRES_PASSWORD and JWT_SECRET in .env.prod, then:
docker compose --env-file .env.prod -f docker-compose.prod.yml up -d
```

The stack listens on port 80, and the first account to sign up becomes the master user. In a clone of the repository, `cp docker/env.example .env.prod` replaces the two downloads. To build the images from the repository instead, add `-f docker-compose.build.yml` and `--build`. Coolify uses `docker-compose.coolify.yml` (published images) or `docker-compose.coolify.build.yml` (built from a fork), and Railway can run the same two images. Steps, settings and backups are in [docs/public/deploy-docker.md](docs/public/deploy-docker.md).

### AWS Lambda (optional)

```bash
cp deploy.example.sh deploy.sh
cp deploy.example.env deploy.acme.env   # fill in AWS_PROFILE, region, stage
./deploy.sh deploy.acme.env
```

The script is idempotent and provisions everything, including a JWT secret in Secrets Manager. Prerequisites, the config reference, custom domains, and rollback are covered in [Deploy to AWS Lambda](#optional-deploy-to-aws-lambda) below.

## Desktop app and Standalone

Installers and packages are not released from this repository but from the two repositories below. All of the source is here.

| | What it is | Where to get it | Source |
|---|---|---|---|
| **Simple Issue Tracker**<br>(desktop app) | An app for macOS and Windows. Register several Issue Tracker servers and open them, and connect the coding agents and local models installed on this computer to the tracker. | [issue-tracker-desktop releases](https://github.com/TypoStudio/issue-tracker-desktop/releases/latest) | `app/` |
| **Standalone** | An add-on of the desktop app. It runs the API, an embedded PostgreSQL and the web app on `127.0.0.1`, so you can use the tracker on your own with no server, sign-up or login. Issues, documents and attachments stay on this computer. | Install it from **Manage standalone** in the desktop app. The app downloads it from the [issue-tracker-standalone](https://github.com/TypoStudio/issue-tracker-standalone) releases and verifies its signature. | `server/` |

- Platforms: the desktop app runs on macOS 10.15 or later (Apple Silicon and Intel) and Windows x64; Standalone on macOS (Apple Silicon) and Windows x64.
- Once installed, the app checks for updates and verifies each download's signature before installing it.
- Features and install steps are in each repository's README ([desktop app](https://github.com/TypoStudio/issue-tracker-desktop#readme), [Standalone](https://github.com/TypoStudio/issue-tracker-standalone#readme)) and the [Windows install guide](guides/install-windows.ko.md) (Korean). The Standalone README also lists what Standalone leaves out compared with the server edition.
- To build and release them yourself, see `app/README-release.md` (app) and `server/README.md` (Standalone package).
- To change the tracker's features from the released app, with no development setup of your own, use **Install so features can be changed** on the app's Standalone page (app 0.3.16 or later): the app gets this repository, installs Node, yarn and git, builds it, and runs your copy as Standalone. Ask for a change as an issue in its IST project and a coding agent on this computer makes it. Details are under [Desktop app — Simple Issue Tracker](#desktop-app--simple-issue-tracker).
- The desktop app is a fork of [Ari Base](https://github.com/TypoStudio/ari-base), and its agent features are the Ari Base source merged into this repository. Before building or changing the app, read [Desktop app and Ari Base](#desktop-app-and-ari-base).

## Connect an AI agent

Every deployment publishes a discovery manifest at `/.well-known/issue-tracker-agent.json` and hosts its own onboarding CLI. Point Claude Code (or any MCP client) at your instance:

```bash
# one command: device-flow sign-in in the browser, then `claude mcp add` is printed for you
npx -y https://issues.example.com/agent/cli.tgz connect https://issues.example.com

# or wire it up by hand with a token from Settings > Agents
claude mcp add issue-tracker --transport http https://issues.example.com/api/mcp \
  --header "Authorization: Bearer $IT_TOKEN"
```

Tokens carry only the scopes the user ticked on the approval screen (`issues:read`, `issues:write`, `comments:write`, …) and can be revoked at any time in **Settings > Agents**.

The MCP server exposes 45 tools, 4 resource templates, and 8 prompts:

- **Issues:** `search_issues`, `get_issue`, `list_project_issues`, `create_issue`, `add_comment`, `create_suggestion`, `list_triage_inbox`, `list_blocked_issues`, `find_my_overdue_issues`, `attach_file`, `download_attachment`
- **Projects and releases:** `list_projects`, `list_releases`, `get_dashboard_stats`, `get_workload`, `summarize_project`
- **Documents:** `list_docs`, `search_docs`, `get_doc`, `get_doc_by_code`, `create_doc`, `update_doc`, `list_doc_comments`, `add_doc_comment`
- **Customer support:** read `list_accounts`, `get_account`, `get_contact`, `list_taxonomies`, `list_resolutions`, `list_statuses`, `get_crm_stats` · write `create_ticket`, `create_account`, `create_contact`, `create_taxonomy`, `create_status`
- **Extensions:** `install_plugin`, `update_plugin_bundle`, `save_plugin_draft`, `get_plugin_source`
- **Account and app settings:** `get_password_reset_link`, `set_desktop_app`
- **Work intents:** `triage_inbox`, `propose_status_transition`, `apply_intent` — writes are stored as proposals and applied only after a person approves in the web app
- **Resource templates:** `issue-tracker://issue/{code}`, `issue-tracker://project/{prefix}`, `issue-tracker://doc/{code}`, `issue-tracker://space/{spaceId}`
- **Prompts:** `triage-issue`, `release-notes`, `summarize-thread`, `summarize-doc`, `review-doc`, `issue-to-doc`, `build-plugin`, `convert-to-plugin`

Remote MCP connectors such as Claude Desktop can connect with OAuth 2.1 authorization code + PKCE (dynamic client registration at `POST /api/oauth/register`, consent screen `/oauth/authorize`, token at `POST /api/oauth/token`).

Agent write operations never reach a real write path directly. Each run records its plan, tool calls, result, and approver, and an applied run can be reverted after a dry-run preview.

## API

Everything the web app does goes through the REST API under `/api`. Swagger UI is served at `/api/docs`.

```bash
# per-user API token from Profile > API tokens (itk_...)
export IT_TOKEN=itk_xxxxxxxx_yyyyyyyy

# an issue by code
curl -H "Authorization: Bearer $IT_TOKEN" https://issues.example.com/api/issues/APP-12

# cross-project search, server-paged
curl -H "Authorization: Bearer $IT_TOKEN" \
  "https://issues.example.com/api/manage/issues/search?status=in_progress&priority=high&pageSize=20"
```

Responses use one envelope: `{ success, data?, message?, error?: { code } }`. Project webhooks and multi-project triggers push `issue.*`, `comment.added`, and `release.completed` events to Slack, Discord, Google Chat, Chatto, or any custom endpoint with a signed secret.

## Features

The full feature catalog, grounded in the public codebase (`api/src/routes`·`controllers`·`services`
and `web/src/views`·`components`·`stores`). The live path is the `/api/manage` router
(`/api/manage` with org scope via the `X-Org-Id` header).

### Auth / session
- ID/password signup·login (`POST /api/auth/signup`, `/login`). The first user
  becomes master and is auto-approved; later signups are blocked until an admin
  approves (`approved`)
- Google OAuth (`POST /api/auth/google`) and Slack OAuth/OpenID
  (`POST /api/auth/slack`, enabled when `SLACK_CLIENT_ID/_SECRET` are set, links
  `slackUserId`/`slackTeamId`)
- JWT (`{ sub, name, email, tokenVersion }`) with `tokenVersion`-based force
  logout — single (`/logout`) or all devices (`/logout-all`). Password change/reset
  bumps `tokenVersion` to invalidate existing tokens
- Per-user API tokens (`itk_<tokenId>_<secret>`) create/list/revoke
  (`/api/auth/me/tokens`); expiry `never`/`30d`/`90d`/`1y`/custom ISO; stored as
  sha256, usable as `Authorization: Bearer itk_...`
- Password reset (request/confirm) and a self-service reset link for
  authenticated users (used by MCP)
- Mail abstraction (`emailService`) — SES or SMTP (nodemailer; MailHog/Mailpit/Gmail)
- OAuth 2.0 Device Authorization Grant (RFC 8628) for CLI/desktop onboarding,
  approved/denied from the web (`/oauth/device`)
- OAuth 2.1 authorization code + PKCE with dynamic client registration, for remote
  MCP connectors (`POST /api/oauth/register`·`/authorize`·`/token`, consent screen
  `/oauth/authorize`). `/api/mcp` answers unauthenticated requests with the location of
  `.well-known/oauth-protected-resource`

#### Connect a third-party app

CLI and AI clients can connect without asking users to copy a password or create
a token by hand. The client first requests a short-lived device code, then opens
the tracker in a browser. After the user signs in, the approval screen shows the
app's name, publisher, whether it is verified, and every permission it asked
for — all read from what the server recorded when the request started, never
from the URL. The user ticks the permissions to allow and approves or denies.

Approval records consent only. The token is minted when the client exchanges its
device code, carries exactly the ticked permissions, is returned once, and
expires on a finite schedule.

Clients are registered on the server. A client the deployment has configured a
shared secret for is **verified** and must prove itself on every call; any other
client is labelled **unverified** on the approval screen and may never request
the privileged scopes (`issues:delete`, `webhooks:admin`, `triggers:admin`,
`agents:admin`, `config:admin`, `widget:admin`, `triggers:me`) — so a program cannot claim a well-known
`client_id` and quietly obtain administrative reach. `agents:jobs:update` is reserved for the token the
server mints per agent job and cannot be requested by a user or client.

Use the smallest scope set the client needs, for example `issues:read` for a
read-only assistant or `issues:read comments:write` for an assistant that adds
comments. The raw token is shown only to the client at issuance: store it in an
OS keychain or a secure environment variable, never in source control. Every
device-flow token records which client holds it and when consent was given, and
users can revoke one at any time in **Settings > Agents**; the client then loses
access immediately. The bundled onboarding CLI documents the concrete
device-flow endpoints and can generate connection commands for supported clients.

### Users / profile
- View/edit own profile (`GET/PATCH /api/auth/me`): name, email, phone,
  locale (`ko`/`en`/`ja`), timezone, personal webhook, Slack DM toggle
- Change password (`/me/password`), delete account (`DELETE /me`)
- Profile photo upload (S3 presigned PUT/GET)
- Per-user theme/mode/icon (`themeId`/`themeMode`/`iconId`), synced via silent PATCH
- Profile > Settings: landing page after sign-in (dashboard, profile, my to-do, my in-progress,
  issue list), how issues open (auto, modal, page), working days
- PWA install prompt (`PwaInstallPrompt.vue`, based on the browser's `beforeinstallprompt` event)
- Master powers: user list/detail, create·approve·deactivate accounts, role
  changes, team assignment, forced password reset
- **Member deletion = organization removal/withdrawal (archive), non-destructive** —
  "Delete" is not a hard account delete; it marks the org membership as withdrawn.
  Assigned/created issues, comments, and activity logs are preserved, and a withdrawn
  user still shows as a "Withdrawn member" (distinct avatar) in issue views and stays
  searchable. If the user belongs to multiple orgs only the current one is removed; if
  it's their last org, account sign-in is blocked. Restore and permanent delete (only
  when there is zero work history) live under **Organization settings > Members >
  Archived**. Allowed for **master·owner or platform_admin** only (not user/leader).
  Endpoints: `DELETE /api/orgs/:orgId/members/:userId` (withdraw),
  `POST .../restore`, `DELETE .../purge` (permanent, only when footprint is zero).

### Roles / permissions
- Per-org grade `userRole` (master/leader/user) stored on the membership;
  leaders are scoped to their own projects, master is unrestricted within the org
- Platform grade `platformRole` (platform_admin/platform_user) for org
  create/archive/delete; only `platform_admin` can grant it (not master)
- Org grade `orgRole` (owner/member); org info·slug·member-role changes are
  owner-only, the last owner can't be demoted
- Middleware guards: `requireRole`, `requireProjectAccess`, `requireScope`
- API token scopes (`api/src/config/scopes.js`): `issues:read|write|delete`, `comments:write`,
  `webhooks:admin`, `triggers:admin`, `agents:admin`, `config:admin`, `widget:admin`,
  `triggers:me`, `agents:jobs:update` (soft-delete by default, hard-delete needs
  `issues:delete`). `triggers:me` lets a user create personal triggers that run a prompt
  on their own computer, so it is kept apart from `triggers:admin`; `agents:jobs:update`
  belongs to the short-lived token the server issues for one agent job and allows only
  reporting that job's progress

### Organizations (multi-tenant)
- Create (platform_admin) / edit (name, avatar color/image) / archive (reversible)
  / hard-delete (cascade with batched progress + S3 backup)
- Slug change (owner) with a redirect window for the old slug
- Invites — email (`/api/auth/invite`), slug signup link (`/<slug>/signup`), slug
  self-join, owner-side member add
- My memberships (`/api/orgs/me`), org switch via the `X-Org-Id` header on every
  `/api/manage` request
- **Per-org member profile** — display name, color, avatar stored per org; falls
  back to the global profile
- **Per-org grade** — `userRole` stored on the membership; joining another org
  defaults to `user` (grades are not inherited)
- **Access model C** — effective project access = (projects owned by my team) ∪
  (explicit `projectIds`). `softOrgContext` expands the user's `projectIds` to that
  union; master/platform_admin are unrestricted

### Issues
- Issue CRUD, one-level sub-issues (move to/detach from a parent), comments,
  attachments, tags
- Auto codes: top-level `<PREFIX>-<n>`, sub-issue `<parentCode>-<m>`; gaps from
  deletes are normal
- Multi-assignee, single reporter, watchers, start/due dates, priority, status,
  type, category, estimate points
- Custom status/type options (color, order, done-category) and custom field
  definitions/validation
- Move an issue to another project (PK move + sub-issues + code re-prefix)
- Links/relations (blocks/duplicates …) with reverse lookup (GSI1) and a blocked
  list; cross-references (`[[FON-123]]`) synced both ways
- Change suggestions (agent/human proposes instead of editing → approve/reject),
  comment reactions
- Defer/Resume (snooze) and a Triage inbox (`status=triage`)
- Jira-wiki markup → HTML, rich editor with inline image upload. The editor switches
  between Rich / Markdown / Jira / HTML modes
- Issue change history with point-in-time revert (`GET /issues/:projectId/:issueId/history`,
  `POST .../revert`)
- Pasting Markdown into the rich editor converts headings, lists, tables,
  links and code blocks to formatted content
- Idempotency (`Idempotency-Key`), optimistic concurrency (`ETag`/`If-Match`),
  field projection (`?fields=`), cursor pagination
- Search DSL — `status:`, `assignee:`, date tokens parsed inside `keyword`

### Search / stats / screens
- `GET /api/manage/issues/project/:projectId` — paged per-project search
  (`?all=true` for the full array)
- `GET /api/manage/issues/search` — cross-project paged search
- Shared query keys: `keyword, assigneeId, type, priority, status, tag, sortBy,
  sortOrder, startBefore, endAfter, releaseId, parentId, includeSubIssues, …`
- `GET /api/manage/stats/dashboard` — totals, by priority, by project status, by
  assignee, by release, urgent, recent
- `GET /api/manage/stats/sidebar` — due-soon/overdue/this-week/unassigned plus
  per-assignee workload
- Tags: list, count summary, delete; code/prefix shortcuts (`/api/issues/:code`,
  `/api/projects/:prefix`)
- Quick search palette (`Cmd/Ctrl+K`, also the sidebar **Quick search** button) — one input over
  issues, docs, projects, releases, members, menu routes and commands.
  Typing an issue code (`APP-12`) jumps straight there without a round trip, a
  bare number (`12`) ranks issues whose code number matches, `>` switches to
  command mode (new issue, my issues, light/dark, org switch), `d ` searches
  docs only, and `key:value` tokens open the issue list with that filter.
  Recent picks are kept per browser
- Search DSL shared by the palette and the issue list screen: `status:`, `assignee:me`,
  `priority:`, `type:`, `tag:`, `release:`, `created:>7d`, `updated:<30d`,
  `due:<2026-12-31`, `blocked:true`, `deferred:true`
- Dashboard: cards for total, created this week, due soon, overdue, unassigned and releases;
  project status, open issues by priority, team workload, active today, due soon, upcoming
  releases, recent activity. Clicking a card opens the matching issues in a popup
- Issue list (`/issues`): server-paged search, column header filters (`HeaderFilter`), issue detail
  as a modal or a page (profile setting), and an Excel (xlsx) download below the list — it carries
  names, so it asks for a reason that is written to the audit log. The API has a bulk issue
  endpoint (`POST /issues/bulk`), but the web list has no bulk-edit screen
- Timeline (`/gantt`): timeline and calendar modes, group by assignee, delayed-only filter, release
  bars (collapsed into one row or expanded per release), holiday and weekend shading, drag a bar to
  reschedule
- Releases (`/releases`): All / Planned / In progress / Released tabs, lazy per card, per-release
  public flag
- Team workload (`/team`): per-member issues. The public view shows only a lock notice
- Agent work (`/agents`), notification inbox (header bell: unread marks, mark read), documents,
  user profile, and desktop-app downloads (`/downloads`)

### Documents
- An org-wide space (`org`) and one space per project. Pages form a tree; drag to reorder or
  re-parent (`POST /api/documents/docs/reorder`). Move a page between spaces (`.../move`)
- Share links use a document code (`DEV-1`, `ORG-3`) (`GET /api/documents/code/:code`)
- Every save keeps a version; list versions, view one, diff it, restore it (`/versions`, `/restore`).
  Backlinks (`/backlinks`)
- Comments (edit, delete), `@name` mention notifications, comment attachments, page attachments.
  Like/dislike reaction on a page
- Visibility `org`/`team`/`private` (`team` takes a team list), tags, document search (`/docs/search`)
- `org`-visible docs of a public project can be read without signing in, read-only. The org space is
  never public
- MCP doc tools, resources, and prompts let agents read and write
  (`list_docs`, `get_doc`, `create_doc`, `update_doc`, `list_doc_comments`, `add_doc_comment`, …)
- Exporting and importing a whole document space as `.itk`: see [Import / export](#import--export)

### Scheduling / daily workload cap
- Each issue has a work time (`workMinutes`, `1d` = 8h). When an assignee's day adds up to more
  than the org's **daily quota** (default 8h, **Org settings › Work days & holidays**), lower-priority
  work is pushed back — and you see exactly what moves before anything is saved
- A day's capacity follows the person: weekly work days and per-date leave (full / half / quarter
  day off, or an extra work day) set in **Profile › Settings › Work days**, or for a member by a
  master, leader or org admin in **User management**; org public holidays are imported per year from
  [Nager.Date](https://nagerholidays.com/) and can be edited
- What moves first: lower priority, then the earlier assignment; in-progress and in-review issues
  stay put. A pushed issue keeps its start date when that day still has room and grows its end date,
  its total hours never change, and the push chains on to later days. It gets a red `+1d` marker on
  the **Timeline**, with the issue that caused it in its history
- Checked wherever the schedule changes: the issue form, assign-to-me, the assignee menu on
  **Issues**, dragging bars on the **Timeline**, and **Extensions** (the tracker shows the dialog)
- API: `POST /api/manage/workload/plan` previews, `POST /api/manage/workload/apply` pushes. Requests
  made with an API token (REST, MCP, triggers) that would overfill a day are not saved: they get
  `409 WORKLOAD_CONFIRM_REQUIRED` with the plan, and are sent again with
  `workloadConfirm: "apply"` (push as planned) or `"keep"` (save and stay over)

```bash
# 1st call: refused with the plan
curl -X POST -H "Authorization: Bearer $IT_TOKEN" -H "Content-Type: application/json" \
  -d '{"projectId":"<id>","title":"Hotfix","priority":"urgent","assigneeIds":["<user>"],
       "startDate":"2026-12-14","endDate":"2026-12-14","workMinutes":240}' \
  https://issues.example.com/api/manage/issues
# → 409 { error: { code: "WORKLOAD_CONFIRM_REQUIRED" }, data: { workload: { moves: [...] } } }

# 2nd call: same body + "workloadConfirm": "apply"  → 201, the others are pushed
```

### Projects / teams / releases
- Team CRUD + ordering, user-team mapping, per-team color. A team belongs to a
  single org; a project inherits its org from its team
- Project CRUD + ordering (name, prefix, color, `webhookUrl`, upload limit, team),
  with creator/updater tracking
- Project archive (soft, reversible) + hard purge (preview count, batched purge)
- Release CRUD, issue grouping, completion (`/complete`)
- **Public projects** — turn on `isPublicReadable` in the project settings and the project opens
  read-only without sign-in: issues (`/<org slug>/public/<prefix>`), dashboard, timeline, releases,
  docs. Served by `/api/public/*`; private and missing projects both answer 404. Only releases marked
  `isPublic` and only `org`-visible docs appear, and anonymous queries have no assignee or reporter
  filter. Team workload shows only a lock notice
- **Confidential projects** — turn on `confidential` in the project settings and the server filters
  issues row by row (`issueVisibility.js`). master, platform_admin and org owner/admin see everything,
  a leader sees issues reported by members of the same team, everyone else sees only issues they
  reported. The reporter may edit their own issue; deleting it stays with the project's team. With it
  off, no filter applies

### Customer support (CRM)
- Project template `crm` — a ticket cannot be created without a company (account). The first
  creation seeds the taxonomies and statuses and never overwrites what already exists
- Company and contact CRUD (`/api/manage/accounts`; delete is master-only and returns 409 while
  issues reference it), and a reverse lookup for the intake form by phone number, name, or e-mail
  (`/api/manage/contacts/lookup`)
- Taxonomies: channel, service type, reception type, resolution method, cause. The org edits them
  (master), with an `isFault` flag on reception types and an `isTransfer` flag on resolution methods
  for the counts
- SLA: first-response and resolution targets (minutes) per reception type. The clock pauses in a
  status with `pausesSla` (on hold), and reopening from done raises a reopen count. The SLA record is
  written by the server only (`crmSla.js`)
- CRM dashboard (`/api/manage/stats/crm`): received, resolved, unresolved, transferred, fault rate,
  average resolution time, first-response and resolution SLA compliance, reopen rate, broken down by
  channel, service type, company, and major category. Monthly CSV download
- Escalate to a development issue (`POST /issues/:projectId/:issueId/escalate`): the contact's name,
  phone, and e-mail never reach the development issue, which identifies the customer by company name
  and ticket code only. The ticket text is copied only when `includeDescription` is chosen. The ticket
  moves to a transferred status and is linked as `blocks` by the development issue; when that issue is
  completed, the linked tickets are notified
- Personal-data masking: list responses carry contact names, phones, and e-mails already masked on
  the server (`홍*동`, `010-****-5678`, `gi*****@example.com`). A single-record lookup, an unmask
  (`?reveal=1&reason=`), and an export all require a reason, which is stored in the audit log
  (`privacyAudit.js`)
- The `.itk` export and import of a CRM project carries companies, contacts, and SLA records

### Git integration
- Seven services: GitHub, GitLab, Gitea, Gogs, Gitee, Bitbucket, Azure DevOps
  (`gitIntegration/providers/`). A master registers the repository, secret, token, and target
  projects on the Git integration screen (`/settings/git`)
- The webhook receiver `POST /api/git/:provider/webhook` verifies the sender: HMAC
  `X-Hub-Signature-256` for GitHub and Bitbucket, an HMAC signature header for Gitea and Gogs, a
  secret token header for GitLab and Gitee, Basic auth for Azure DevOps. Without a secret it rejects
- An issue code (`APP-12`) in a PR/MR title, a commit message, or a branch name links that PR, commit,
  or branch to the issue and writes an activity-log entry (`GET /api/git/refs`)
- `close/closes/closed`, `fix/fixes/fixed`, `resolve/resolves/resolved` followed by an issue code move
  the issue according to the status map. The map has four keys — PR opened, PR merged, PR closed,
  commit — and an empty key moves nothing
- A branch-name template (`{code}`, `{slug}`, `{type}`; default `{code}-{slug}`) and branch creation
  from an issue (`POST /api/git/integrations/:id/branch`). It needs a token. Six providers implement
  it; Azure DevOps does not support it. A branch can also be created automatically when an issue
  moves to a chosen status (`autoBranchStatus`)
- With a token set, a "Linked to issue …" comment is posted on the linked PR (best-effort, per
  provider)
- The issue shows its linked PRs, commits, and branches (`GitRefSection`); with the desktop app
  connected it also shows local branch status and the Git graph and diff of the local repository
- Works on both the DynamoDB and the PostgreSQL storage. The Standalone edition hides the screen

### Import / export
- `.itk` is a zip that the browser builds and opens (`manifest.json` + `data/*.json` + `files/`).
  Content is uploaded in pieces, so the API body limit does not apply
- Four levels: a single issue (`GET /issues/:projectId/:issueId/export`), a project (issues, releases,
  settings, CRM included), a document space, and a whole organization
  (`/api/manage/transfer/{issues,projects,docs,org}/*`). Projects and document spaces need master or
  leader; an organization needs a master who is also org owner/admin
- A preview shows the validation result before anything is written. People in the file are matched to
  current members (`mapping.users`), and status, type, priority, resolution, and custom-field values
  are mapped to this side's values
- A project or document-space import runs in pieces and can be resumed after it stops (`resume`);
  project, document-space, and organization imports can undo what that import created (`abort`,
  "Undo" in the dialog)
- On export, personal data is chosen as name only, name + e-mail, or anonymized, and the reason is
  written to the audit log
- A single issue can also be exported as PDF, and the issue list downloads as Excel (xlsx)
- There is no importer for other trackers' files; only `.itk` is imported

### Status / type / custom-field config
- Status options CRUD + ordering (`/config/statuses`) — color, order, done-category
- Issue-type options CRUD + ordering (`/config/types`)
- Custom field definitions CRUD (`/config/custom-fields`)
- Upload-limit metadata (`/config/upload-limit`), admin usage (`/admin/usage`)

### Audit / activity log
- Records user, org, project, team, status and issue-type events, each with
  `orgId`·`actor`·`ip`·`userAgent`
- Per-issue activity log (event-sourced) — issue/project timelines
- **Org isolation** — only that org's events are shown by `orgId`; org-agnostic
  events (login, etc.) show per member
- Query APIs: global (master), per-org (owner/platform_admin), per-user, self
- CSV export — local time, up to 1,000 rows

### Notifications
- In-app queue — issue create/update/assign/status/watcher/release, comments,
  mentions; list / unread count / mark read
- Google Chat webhook — per-project (`webhookUrl`) card push
- Slack DM — with `SLACK_BOT_TOKEN` + the user's `slackUserId`, toggled by
  `slackNotifyEnabled`
- Personal webhook — pushes the user's own events to their `webhookUrl`
- Chatto personal notifications — put a server URL, bot token, and room ID in the profile and a
  one-line text goes out through ConnectRPC `CreateMessage` (toggle `chattoNotifyEnabled`; the token
  stays on the server)
- Mail — 24 e-mail templates (signup, approval, password reset, invite; issue created, updated,
  deleted, assigned, mentioned, commented, linked; doc comment and mention; release; attachment; agent
  risk and report) are edited per org and per language (ko/en) on the e-mail template screen
  (`/settings/email-templates`, org owner). Each template can be switched off, previewed, and
  test-sent (`/api/manage/config/email-templates`). The org language (`emailLang`) decides the send
  language
- Mail is sent through SES or SMTP, chosen at runtime. A platform admin saves the transport and the
  SMTP connection (`/api/manage/config/mail-transport`; the SMTP password is stored encrypted). With
  nothing saved it follows `MAIL_TRANSPORT` and the `SMTP_*` environment variables, and with neither it
  sends nothing and only logs. There is no per-org SMTP setting

### Project webhooks / triggers
- Project webhooks (`webhookService`) — per-project register/delete; events:
  `issue.created/updated/deleted`, `comment.added`, `release.completed`,
  `issue.linked/unlinked/unblocked`
- Triggers (`triggerService`, master) — multi-project, secret signing, delivery
  history, test fire. The events are the webhook events plus `release.created/updated/deleted`,
  `attachment.added/removed`, `agent.risk_detected`, and `agent.report_ready`; a filter condition
  (for example `attachment.mime`) can be set
- Trigger delivery kinds: webhook (output adapters `tracker-v1`, `slack`, `discord`, `google-chat`,
  `chatto`, `custom`), e-mail (to, cc, subject, body with `{{variable}}` substitution), and agent
  (personal triggers, below)
- A host check on the target URL and a per-minute send cap (`TRIGGER_RATE_LIMIT_PER_MIN`, default 60)
  apply

### Personal triggers
- A user creates their own rule (`/api/manage/triggers/me`, token scope `triggers:me`, screen
  `PersonalTriggerPanel`). When an event such as an issue or release event matches the filter, the
  server queues a job in the owner's queue
- The server cannot reach a user's computer, so the desktop app claims the job (`claim`), runs it with
  a local agent, and reports progress (`PATCH /triggers/me/jobs/:id`)
- Safety checks: the owner's current role and project access are checked when the job is built and
  again when it is claimed; a claimed job must renew a 5-minute lease, and one that stops reporting is
  failed and never re-run; chains where an agent's write fires another trigger are cut at depth 3; each
  rule has a cooldown (default 6 hours); a queued job expires after 7 days
- Each rule sets the prompt (up to 8000 characters), runner, permission mode, model, and whether to
  continue the issue's existing session

### Extensions
- **Extensions** — owners and admins install a manifest plus single-file HTML pages under `Org settings > Extensions`.
  The install settings choose who can use it (teams, users) and the target projects; users in the audience get a menu under the sidebar's **Extensions** section. Pages
  run in a `srcdoc` + sandbox iframe (opaque origin, external calls blocked by CSP) and the host calls the API
  for them through a message bridge (`/api/plugins/*`).
- Agents convert an HTML artifact with the MCP prompt `convert-to-plugin` and upload it with `install_plugin`;
  the result is a pending install that an admin must approve. Sample: `Org settings > Extensions > Sample and manifest format` (source `web/src/plugins-host/samples/design-request/`).

### Site widget
One `<script>` tag on a customer's admin page collects issues from that screen.
`widget.js` is **not a file you copy in — it is an address this tracker serves**, so updating the
tracker updates the widget on every page that embeds it.

**1) Create the widget** under `Organization > Site widget` (owner/admin).
- **Project** — where issues filed through it land (one project)
- **Allowed origins** — the **exact** origin of the page you will embed it on. No wildcards:
  `https://admin.example.com`, or `http://localhost:3000` including the port while developing.
  A site that is not listed gets no token, even with a copied key.
- **Default type / priority / tags**, and the **URL rules** (ignore query, fold ids in the path)
- Saving gives you the key (`wk_…`) and a ready-made install snippet.

**2) Install it** just before `</body>`:
```html
<script src="https://issue.example.com/widget.js" data-key="wk_..." async></script>
```
`src` is **this tracker's own address**:
- production: `https://<tracker-domain>/widget.js`
- development (`yarn dev` or docker compose): `http://localhost:5173/widget.js`

**3) Using it** — the button sits in the bottom-right corner:
- First time, a consent popup signs the user in (org members only; read issues, file issues,
  comment; valid 30 days).
- With **no issue on this page that you reported, are assigned to, or watch**, the report form opens
  straight away. It asks for a title, details, priority and type; the URL, page title, viewport and
  browser are attached automatically.
- **Screenshots are taken on request** — `Select area` (drag out a region) or `Whole page`
  (including what is scrolled out of view). `Attach a file` takes logs and the like alongside
  (5MB each, up to 5). A screenshot also goes straight into the body, so the description can be
  written underneath it.
- Otherwise the list comes first (status, resolution, your relation). Opening a row shows the
  detail — body, attachments and **commenting**.
- On a later visit, an issue of yours that has since been closed marks the button and shows a notice.
- The foot of the list says whose account is in use. **Sign out** is there — it revokes the issued
  token rather than only forgetting it locally, so switching accounts on a shared machine leaves
  nothing behind.

**Marking up a screenshot.** The pencil icon in the attachment list opens the editor **across the
whole window**. One rectangle says where the problem is faster than a paragraph does.
- **Drag on the image to draw a red box.** Draw as many as you need.
- **Drag a box to move it**, use the corner handle to **resize** it, and the × to remove it.
- The icons above are **undo** and **clear all**.
- **Apply** burns the marks into the image — the tracker, mail and exports all show the same
  picture, with nothing for the reader to reinterpret. The unmarked original is not kept, and the
  copy already in the body is replaced with the marked one.

**Hide what should not be captured.** Mark any element holding personal data with `data-it-mask`
and it is left out of the screenshot entirely:
```html
<td data-it-mask>010-1234-5678</td>
```

**Host-page API** (`window.ItWidget`)
```js
ItWidget.open()                               // open without the button
ItWidget.open(myReportButton)                 // open under your own button, anchored to it
ItWidget.close()
ItWidget.setContext({ tenant: 'acme', build: '2026.09.1' })  // recorded on every report
ItWidget.mask('.customer-phone, .ssn')        // hide by selector when you cannot edit the markup
```

**In the desktop app**, if the admin page was opened there ("Open in desktop" under
`Organization > Site widget`), the detail screen's **Talk to the agent** hands the page and issue
context to the local agent conversation. It only fills the prompt — sending is the user's move.

**Notes**
- The panel is an iframe on the tracker origin, so no token is stored on the customer's page and an
  XSS there cannot take one.
- Capture uses `modern-screenshot` (SVG foreignObject); cross-origin images and web fonts may not
  render. The point is recognising the screen — check the preview, retake it or drop it.
- Issues filed through the widget notify, log and trigger exactly like any other issue.
- Works on both the DynamoDB and the PostgreSQL storage. Hidden in the Standalone edition.

### Attachments
- S3 presigned PUT/GET + multipart direct upload, editor inline images
- Per-file metadata, file-count cap, per-project size limit (default 3 MB, up to
  `MAX_UPLOAD_MB`, default 50 MB)

### Agents / MCP (AI integration)
- Bot (agent) accounts create/list/deactivate (`/api/auth/agents`, master); a new agent token is
  shown with how to connect an agent with it (MCP address, header, OAuth)
- Agent manifest, quota, guide, prompt, context (`/api/agent/*`)
- Intent catalog + single dispatcher (`/api/agent/intents`) —
  `summarizeProject`, `triageInbox`, `updateIssueFields`, with run tracking and
  revert
- Rate limits (per-minute human 600 / agent 300) + monthly call metering
- MCP HTTP transport (JSON-RPC 2.0, `POST /api/mcp`, Bearer auth) — 45 tools,
  4 resource templates (issue, project, doc, space), 8 prompts
- **AI work agent (AIW)** — ask questions in natural language from the floating
  agent button, the issue view, or quick search. It can search/navigate across
  the current organization; its answer renders as Markdown and conversations
  persist locally in the browser
- **Approval-first changes** — agent write operations become stored proposals;
  a person must approve or reject them before anything changes. Runs record the
  plan, tool calls, result, approver, and activity-log `actorRunId`, and an
  applied run supports a dry-run revert preview
- Built-in work intents cover issue/project/organization summaries, semantic
  issue search and related-issue discovery, risk and blocker checks, triage,
  weekly reports, work overview, issue breakdown proposals, issue creation,
  and issue-field updates. Scheduled checks are read-only and can dispatch
  `agent.risk_detected` / `agent.report_ready` triggers
- Model usage, tool/scope permissions, run limits, guide, prompts, and dynamic
  context are available through the API. Local coding-agent work is available
  through the desktop app.
- Server model: `AI_PROVIDER=cloud` (the default, the Anthropic API) is switched on by setting
  `ANTHROPIC_API_KEY`; model, length, and reasoning effort come from `AI_MODEL`, `AI_MAX_TOKENS`, and
  `AI_EFFORT` (`services/modelProvider/`). Run limits are `AI_RUN_TOKEN_BUDGET` (default 200,000
  tokens) and `AI_RUN_MAX_STEPS` (default 12). Without a model configuration the AI entry point is hidden
- Token usage is counted per call by org, user, and month (`aiUsageService`). There is no billing or
  credit deduction
- Tools are classified as read, write, or external send and shown on the permissions screen
  (`toolScopeService`); a tool that sends data outside needs explicit approval
- Between the desktop app's local agent and the server sits a relay (`/api/agent/relay`, open only when
  `RELAY_AGENT_ENABLED=true`). Commands and events are encrypted with AES-256-GCM and the server cannot
  decrypt them (`protocol/README.md`); it only routes, checks authorization, counts usage, and keeps
  data for 30 days

#### AIW workflow and safety boundary

1. **Ask with context.** The agent is available from the floating button, an
   issue, and quick search. The client sends the current route, project and
   issue code; the server also supplies the active organization, the caller's
   permissions, team instructions and personal instructions. It cannot search
   outside the active organization.
2. **Investigate and propose navigation.** A normal question is read-only. The
   model uses the same intent catalog and issue-filter rules as the product,
   and may propose a route/filter; the person must accept that navigation.
   Each turn has a run record even when it only reads data, including its tool
   calls, token usage, result and errors.
3. **Preview a requested change.** Write-capable intents are unavailable until
   the user opts in. Even then AIW executes them only as a dry run and saves an
   immutable proposal with its preview. The model never receives a path to a
   real write operation.
4. **Human decision and audit.** Approve applies exactly the saved proposal;
   reject applies nothing. The approving human remains the activity actor and
   the run id links every applied event to its AIW run. Revert is previewed
   first. Tools that may send data outside the tracker are classified separately
   in the permissions view and require explicit approval.

In the browser, the configured server-side model works with tracker data. The
optional desktop app, **Simple Issue Tracker**, adds local coding-agent work. Without
a configured server model or the desktop app, the AI entry point is not offered.

### Desktop app — Simple Issue Tracker
- Optional, macOS and Windows. Source in `app/` (Tauri v2 + Rust), installers and
  updates from the [releases of `TypoStudio/issue-tracker-desktop`](https://github.com/TypoStudio/issue-tracker-desktop/releases/latest). An organization owner
  can also put download links in **Organization settings**, which the download screen shows.
- Windows install guide for first-time users (Korean, with screenshots):
  [guides/install-windows.ko.md](guides/install-windows.ko.md).
- Add the URL of this Issue Tracker deployment and sign in in the app's tab. That window
  connects to the agents on the same computer without any pairing step, so a locally
  configured coding agent can work on a mapped checkout; its completed work and approval
  requests appear in the web application. A regular browser can still use this computer's
  agents by pairing once ("Connect this computer").
  If no agent is installed, the **AI agent install guide** among the org docs
  shows how to install one.
- **Standalone** is an optional add-on of the app for using the tracker with no server:
  the app downloads a package (`server/`: API + embedded Postgres + web) and runs
  it on `127.0.0.1`. There is no login screen, and issues, documents and attachments stay
  on that computer.
- **Changing features yourself (source install):** **Install so features can be changed** on the
  Standalone page builds and runs Standalone from a checkout of this repository instead of the released
  package — cloned for you onto a work branch of its own (named under **Advanced** from app 0.3.17, and
  changed later with **Change the work branch** under More), or a folder you already have. It sets up the
  IST project; an issue moved to **Agent working** there is handed to a coding agent working in that
  checkout, and the data is backed up before each job. **Update the source** merges the official `main`
  (your changes are kept apart from it, and an update can be undone), and **Go back to the package**
  returns to the release (`app/src-tauri/src/base/standalone/source/`, `app/src-tauri/src/tracker/source.rs`)
- **Agent auto-detection:** finds installed coding-agent CLIs (Claude Code, Codex CLI, Gemini CLI, Aider,
  Cursor Agent, GitHub Copilot CLI, and others) and local model servers (Ollama, LM Studio, llama.cpp,
  Jan, LocalAI) and registers them as runners (`app/src-tauri/src/base/runtime/runners.rs`). Custom
  runners can be added
- **Built-in local models:** downloads a GGUF chat model from a catalog or Hugging Face
  and runs it as a local server; a GGUF file already on the computer can be used too
  (`base/localmodel/`). It searches all of Hugging Face, runs LoRA adapters, and in a chat with a work
  folder it reads, searches and edits that folder's files under the chat's permission mode
  (`base/runtime/toolhost/folder.rs`)
- **Approval prompts:** when an agent asks for a tool permission, the app stores the request and the
  web app allows or denies it. It waits until answered, and write/exec tools cannot be approved from a
  browser until they have been allowed on this computer
- **Auto mode:** in the chat modes **auto** and **don't ask**, everyday issue work (changing fields,
  comments, creating issues, starting work) runs without a prompt. The server marks each tool's and
  intent's risk (`_meta.risk`, `toolScopeService`); deletes, accounts, settings and anything sent
  outside still ask (or are refused in **don't ask**)
- **Work folders and local git:** a project is mapped to a local checkout folder where the agent runs,
  and the web app shows per-issue branch status plus the Git graph and diff
- **Hidden in Standalone:** login, sign-up and password reset screens, app downloads, the Git
  integration, site widget and e-mail template settings, and the public project screens. Features that
  need mail or several users are hidden too (`web/src/router/index.ts`, `server/README.md`)

### Theming / icons (plugin)
- Theme (`public/themes/<id>.css`) and icon-pack (`public/icons/<id>.json`)
  catalog defined by `public/manifest.json`
- Server stores/validates only per-user `themeId`/`themeMode`/`iconId`; frontend
  priority: profile DB → localStorage → manifest default → hard fallback;
  `bootstrapTheme` applies it flicker-free

### Onboarding / Swagger
- First-user bootstrap (`seedFirstUserService`) — org + sample project/release/issues.
  Creating a new org seeds the same content
- Guide docs (`seedGuideDocs`) — an 11-page reference manual (index, quick start,
  issues, command palette & search DSL, screens, docs, AI agent, automation,
  org/permissions, API/MCP, ops) created as the sample project's docs. Deleting
  the sample project removes them too
- Swagger UI at `/api/docs`, spec at `/api/docs.json` (hand-written in `src/docs/swagger.js`)

## Optional: deploy to AWS Lambda

Self-hosting needs none of this. When you want a managed AWS deployment, the
repo ships templates for a one-shot, cross-account deploy script that provisions
Lambda + API Gateway + CloudFront + S3 + DynamoDB.

### Prerequisites

- AWS CLI v2 (`aws --version`)
- Node.js 20+, `yarn`, `npm`
- Serverless Framework v4 (`npm i -g serverless` or `npx serverless`)
- Credentials for the target AWS account — `aws configure --profile <name>`
- IAM permissions: `lambda:*`, `apigateway:*`, `cloudfront:*`, `dynamodb:*`,
  `s3:*`, `iam:PassRole` and `iam:CreateRole/PutRolePolicy`,
  `secretsmanager:CreateSecret/GetSecretValue/DescribeSecret`, `cloudformation:*`

### Deploy in one shot

```bash
cp deploy.example.sh  deploy.sh          # your working copy of the script
cp deploy.example.env deploy.acme.env    # any name works
$EDITOR deploy.acme.env                  # fill in AWS_PROFILE, region, stage
./deploy.sh deploy.acme.env
```

The first run takes ~10–15 minutes (CloudFront propagation); later runs are
faster. Everything is idempotent and safe to re-run.

### Config reference

| Variable | Required | Notes |
|------|:--:|------|
| `AWS_PROFILE` | ✓ | AWS CLI profile name |
| `AWS_REGION` | ✓ | e.g. `us-east-1` |
| `STAGE` | ✓ | Serverless stage (`prod`, `staging`, …) |
| `AWS_ACCOUNT_ID` | recommended | Guard against deploying to the wrong account; aborts on mismatch |
| `BUCKET` | – | Single S3 bucket. Default `issue-tracker-<AWS_ACCOUNT_ID>`. Folders: `front/` (web), `upload/` (files) |
| `GOOGLE_CLIENT_ID` | – | Empty hides the Google button/divider on the login screen |
| `GOOGLE_CLIENT_SECRET` | – | Only needed for desktop app sign-in, which exchanges an authorization code. Same OAuth client as the web login. Empty hides the Google button in the desktop app only |
| `CLOUDFRONT_DISTRIBUTION_ID` | – | Reuse an existing distribution; otherwise auto-created and cached in `.deploy-state/` |
| `FRONT_URL_OVERRIDE` | – | Custom domain (after wiring ACM + CF alternate domain yourself) |

### What the deploy script does

1. `aws sts get-caller-identity` account check (guard)
2. Generate `JWT_SECRET` → AWS Secrets Manager `issue-tracker/<STAGE>/jwt-secret` (reused on redeploy)
3. Create the required DynamoDB tables + a single S3 bucket (`front/`+`upload/`, public access blocked)
4. First API deploy (`FRONT_URL=*`) → extract the API Gateway endpoint
5. Create (OAC, S3 + API GW origin, SPA fallback) or reuse a CloudFront distribution
6. Set the upload bucket CORS to the CloudFront domain
7. Second API deploy (`FRONT_URL=<cf>`)
8. Write `web/.env.production` → `yarn build` → S3 sync → CloudFront invalidation

### Custom domain (optional)

CloudFront auto-creation uses the default `*.cloudfront.net` certificate. For a
custom domain:

1. Issue a certificate in ACM (us-east-1)
2. Attach an alternate domain + certificate to the CloudFront distribution
3. Add a CNAME in Route 53/DNS
4. Add `FRONT_URL_OVERRIDE=https://issues.example.com` to `deploy.<acme>.env`
5. Re-run `./deploy.sh deploy.<acme>.env` → API CORS, upload CORS and the web
   build all pick up the new domain

### Rollback / ops notes

- API: `cd api && serverless rollback --stage <stage>`
- Frontend: re-`aws s3 sync ... --delete` the previous `dist/`, then invalidate
- DynamoDB: PITR-enabled tables can be point-in-time restored from the console
- JWT secret rotation: update `issue-tracker/<STAGE>/jwt-secret` in Secrets
  Manager → redeploy the API

### Security checklist

- [ ] `JWT_SECRET` is managed automatically in Secrets Manager
- [ ] All S3 buckets block public access (script-enforced)
- [ ] CloudFront → S3 allows OAC only (script-enforced)
- [ ] CloudFront viewer is `redirect-to-https` (script-enforced)
- [ ] `deploy.*.env` and the `deploy.sh` working copy are `.gitignore`d — never commit

## Development

Repository map:

- `api/`: Express backend. Runs as a plain Node server or as a Lambda handler. DynamoDB and PostgreSQL repositories behind one interface.
- `web/`: Vue 3 + Vite + TypeScript + Pinia frontend. Themes and icon packs are plugins under `web/public/`.
- `app/`: The Simple Issue Tracker desktop app (Tauri v2 + Rust). Installers are released from `TypoStudio/issue-tracker-desktop`.
- `server/`: The Standalone server package. Released from `TypoStudio/issue-tracker-standalone`.
- `cli/`: Onboarding CLI (OAuth device flow). Built into `web/dist/agent/cli.tgz`, not published to npm.
- `docker-compose.yml`: Full local stack (web, api, DynamoDB Local or PostgreSQL, Silo, Mailpit).
- `docker-compose.prod.yml` / `docker-compose.coolify.yml` / `docker/`: Production deployment with Docker, Coolify or Railway, using images from ghcr.io ([guide](docs/public/deploy-docker.md)). `docker-compose.build.yml` and `docker-compose.coolify.build.yml` build them from the repository instead; `docker/publish-images.sh` publishes them.
- `deploy.example.sh` / `deploy.example.env`: Templates for the optional AWS deploy.

### Desktop app and Ari Base

The desktop app (`app/`) is a fork of [Ari Base](https://github.com/TypoStudio/ari-base), a desktop app template that talks to the AI agents on your computer. This repository adds only the issue tracker feature on top of it. The direction is one way: Ari Base is the upstream.

- **From Ari Base (everything about agents):** agent conversations, runner detection with account and model settings, the permission prompt, work folders, the built-in local model, offering the app's tools over MCP, windows, tray and menu, storage, automatic updates and the signing and release tools. It lives in `app/src/base/`, `app/src-tauri/src/base/`, `packages/agent-client/`, `packages/agent-ui/`, `protocol/` (except `protocol/tracker/`) and `scripts/`.
- **This repository's own (the issue tracker feature):** server connection and sign-in, browser pairing, local git, personal trigger jobs and so on. It lives in `app/src/tracker/`, `app/src-tauri/src/tracker/`, `protocol/tracker/`, plus `server/` and `web/`. The full list is in `fork-owned.txt`.
- **The desktop app gets its agent features by merging the Ari Base source.** They are not built separately here. To bring an agent feature that Ari Base added or fixed into the app, merge Ari Base first with the commands below, before the desktop work. Do not edit the base folders directly in this repository (the next merge would conflict).

```bash
git remote add ari-base https://github.com/TypoStudio/ari-base.git   # once
git fetch ari-base
bash scripts/merge-upstream.sh ari-base/main   # keeps this repository's side for the paths in fork-owned.txt; does not commit
git status                                      # resolve what is left, check, then git commit; git merge --abort backs out
```

For the first merge in a repository that shares no history with upstream, run `bash scripts/merge-upstream.sh --allow-unrelated-histories ari-base/main`. After a merge, run `yarn verify` to check everything. `yarn check:base` checks that the base and the issue tracker feature stay apart. Details are in [docs/public/dev-guide-ari-base.md](docs/public/dev-guide-ari-base.md) (§2.4, §6.5, §7).

Common commands:

```bash
# backend
cd api
npm run dev          # nodemon on :4000
npm test             # node --test

# frontend
cd web
yarn dev             # vite on :5173
yarn type-check      # vue-tsc --build
yarn build           # type-check + vite build + well-known manifest + agent tarballs
```

Contributions are welcome. Read [CONTRIBUTING.md](./CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md) first.

## Sponsor

If Simple Issue Tracker helps you, you can support its development.

- [Sponsor on GitHub](https://github.com/sponsors/TypoStudio)

<a href="https://buymeacoffee.com/typ0s2d10"><img src="https://cdn.buymeacoffee.com/buttons/v2/default-yellow.png" alt="Buy Me a Coffee" height="44"></a>

## License

Issue Tracker is free and open source software under the [GNU Affero General Public License, version 3](./LICENSE) (AGPL-3.0-only). You may use, copy, modify and redistribute it for any purpose. If you distribute it, changed or not, or run a changed version that other people use over a network, you must offer them its complete source code under the same license. Releases up to app 0.3.17, Standalone 0.1.18 and API 1.14.3 came out under the Functional Source License (FSL-1.1-ALv2) and keep those terms.

The parts that come from [Ari Base](https://github.com/TypoStudio/ari-base) — mainly `app/` outside the tracker's own folders, `packages/`, `protocol/` outside `protocol/tracker/`, and `scripts/` — are covered by the [Apache License 2.0](./LICENSE-Ari-Base) instead, with its [NOTICE](./NOTICE).

The license grants no rights to the Simple Issue Tracker and TypoStudio names and logos ([NOTICE](./NOTICE)).
