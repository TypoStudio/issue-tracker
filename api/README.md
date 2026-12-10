# Issue Tracker — API

The Node.js + Express backend for Issue Tracker. It uses DynamoDB and S3;
self-hosting with Docker is the default, with optional AWS Lambda deployment.

> 한국어: [README.ko.md](./README.ko.md) · Full product and deployment guide:
> [root README](../README.md)

## Highlights

- Authentication and sessions: password, Google and Slack OAuth, token-version
  JWTs, scoped `itk_…` API tokens, and OAuth 2.0 Device Flow.
- Multi-tenant organizations: per-org member identity and roles, with Model C
  access control through the `X-Org-Id` request scope.
- Issues: CRUD, sub-issues, links, mentions, custom fields, suggestions,
  defer/triage, idempotency, and optimistic concurrency.
- Scheduling: per-issue work time, a daily workload quota with org holidays and
  personal leave, and a planner that pushes lower-priority work back — previewed
  before saving, and confirmed with `workloadConfirm` on API-token requests.
- Search, dashboard/sidebar statistics, in-app and external notifications,
  project webhooks, global triggers, and org-isolated audit logs with CSV export.
- AIW and MCP: natural-language work agent, approval-first change proposals,
  run history/revert previews, local-CLI loops, bot accounts, intent dispatch,
  and MCP HTTP (JSON-RPC 2.0) tools/resources/prompts.

## Run locally

```bash
npm install
cp .env.example .env
npm run dev
```

The example environment is local-only and does not connect to AWS. Start its
backing services from the repository root with:

```bash
docker compose up dynamodb-local minio init
```

Entry points are `src/server.js` (local) and `src/lambda.js` (Lambda); both
mount `src/app.js`. Swagger UI is at `http://localhost:4000/api/docs` and the
spec is at `/api/docs.json`.

## Response shape

```json
{ "success": true, "data": { "...": "..." } }
{ "success": false, "message": "...", "error": { "code": "..." } }
```

## Key environment variables

```dotenv
AWS_REGION=us-east-1
DYNAMODB_TABLE_NAME=issue-tracker-users
DYNAMODB_ENDPOINT=...       # DynamoDB Local for local development
S3_ENDPOINT=...             # MinIO for local development (S3_FORCE_PATH_STYLE=true)
JWT_SECRET=...
PORT=4000
GOOGLE_CLIENT_ID=...         # optional
ANTHROPIC_API_KEY=...        # optional: enables server-run AIW
AI_MODEL=claude-opus-5       # optional: model, budget, and step limits are configurable
MAX_UPLOAD_MB=50
```

The default per-project attachment limit is 3 MB and can be raised up to
`MAX_UPLOAD_MB`. Leave `ANTHROPIC_API_KEY` blank to hide the server-run AIW
entry point. Desktop local-CLI agents run their model on the client; this API
keeps their run, permission, proposal, and audit records.

For table keys, `applyIssueFilters`, and other implementation details, see
[CLAUDE.md](../CLAUDE.md).
