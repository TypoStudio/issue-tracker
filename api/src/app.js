const express = require("express");
const compression = require("compression");
const cors = require("cors");
const authRoutes = require("./routes/authRoutes");
const issueManagerRoutes = require("./routes/issueManagerRoutes");
const lookupRoutes = require("./routes/lookupRoutes");
const publicRoutes = require("./routes/publicRoutes");
const agentRoutes = require("./routes/agentRoutes");
const oauthDeviceRoutes = require("./routes/oauthDeviceRoutes");
const mcpRoutes = require("./routes/mcpRoutes");
const oauthDeviceController = require("./controllers/oauthDeviceController");
const errorHandler = require("./middleware/errorHandler");
const registerSwagger = require("./docs/swagger");

const orgRoutes = require("./routes/orgRoutes");
const { validateEnv } = require("./config/env");

// Load file-backed secrets (e.g. JWT_SECRET from the Docker init volume) and
// assert required env vars BEFORE any route/middleware reads process.env.
// This runs on Lambda too (lambda.js requires this module): a missing/empty
// JWT_SECRET now fails loudly at boot instead of silently breaking jwt.sign/verify
// at request time — which manifested as "login bounces back to /login after deploy".
// validateEnv() calls hydrateSecretsFromFiles() internally first.
validateEnv();

const app = express();

// The number of trusted proxy hops, which governs how req.ip and X-Forwarded-For are parsed.
// A client can prepend anything to XFF, so only the real peer IP appended on the right by a trusted proxy
// (nginx, ALB, API Gateway, CloudFront) may be trusted — otherwise ipRateLimitMiddleware can be bypassed.
// Set TRUSTED_PROXY_HOPS to match the deployment: 1 for a self-host behind a single nginx, 2 for API Gateway plus CloudFront.
// 0 means no proxy: XFF is distrusted and the socket address is used.
const trustedProxyHops = Number(process.env.TRUSTED_PROXY_HOPS || 1);
app.set("trust proxy", Number.isFinite(trustedProxyHops) && trustedProxyHops > 0 ? trustedProxyHops : false);

const stage = process.env.STAGE || "dev";
// Remote MCP connectors such as Claude and ChatGPT perform OAuth discovery and registration from a browser
// context, so their origins are allowed to keep CORS from blocking them. This is safe because every route still requires a Bearer token.
const MCP_CONNECTOR_ORIGINS = [
  "https://claude.ai", "https://claude.com",
  "https://chatgpt.com", "https://chat.openai.com", "https://platform.openai.com",
];
const corsOrigins = stage === "prod"
  ? [process.env.FRONT_URL, ...MCP_CONNECTOR_ORIGINS].filter(Boolean)
  : ["http://localhost:5173", "http://localhost:5174", "http://localhost:3000", process.env.FRONT_URL, ...MCP_CONNECTOR_ORIGINS].filter(Boolean);

app.use(cors({
  origin: corsOrigins,
  credentials: true,
  exposedHeaders: ["X-New-Token"],
}));

// gzip response compression — applied to bodies over 1KB. API Gateway v2 (HTTP API) passes Lambda responses
// through as-is, so we compress directly in Lambda. JSON payloads (issue lists etc.) benefit the most.
app.use(compression({ threshold: 1024 }));

// Only the Git webhook route parses a raw body, because HMAC verification needs the original bytes.
// It must be registered before express.json(); the later routes such as /api/git/refs still use the JSON parser below.
app.use("/api/git/:provider/webhook", express.raw({ type: "*/*" }));

// RLY-4-2: the relay surface parses JSON with its own, larger ceiling. Its bodies are ciphertext
// envelopes — up to 256 KiB each and up to 64 of them in one event batch — and express.json's default
// 100 kB limit would refuse a single legitimate envelope with a bare 413 before any route ran, which
// would look to a device like the relay being broken rather than like a size rule.
//
// Registered *before* the general parser, because the first parser to read the stream wins, and with
// the same `verify` hook: the device credential signs `sha256(body)`, so these routes need the raw
// bytes captured exactly as much as the heartbeat does (see relayDeviceAuth, C1).
{
  const relayJson = express.json({
    limit: require("./config/relay").relayLimits().maxBodyBytes,
    verify: require("./middleware/relayDeviceAuth").captureRawBody,
  });
  app.use("/api/agent/devices", relayJson);
  app.use("/api/agent/relay", relayJson);
}

// IST-60: plugin bundles carry up to 20 pages of 2MB each. Registered before the general parser
// for the same first-parser-wins reason as the relay surface above.
// Only the two upload routes get it (every other plugin route keeps the default limit).
{
  const bundleJson = express.json({ limit: "45mb" });
  app.post("/api/plugins", bundleJson);
  app.put("/api/plugins/:id/bundle", bundleJson);
  app.put("/api/plugins/drafts/:id", bundleJson);
}

// IST-89-1: an `.itk` import posts the file's JSON documents (attachments go straight to storage).
// The service enforces the real cap on the parsed payload; this only has to let it arrive, and stays
// under Lambda's 6 MB request limit. Registered before the general parser, first parser wins.
{
  const transferJson = express.json({ limit: "6mb" });
  app.post("/api/manage/transfer/issues/preview", transferJson);
  app.post("/api/manage/transfer/issues/prepare", transferJson);
  // The commit's write deadline counts from here, so parsing a large body comes out of its budget.
  app.post("/api/manage/transfer/issues/commit", (req, _res, next) => { req.itkStartedAt = Date.now(); next(); }, transferJson);
  app.post(/^\/api\/manage\/transfer\/(docs\/(context|begin)|projects\/(context|begin|resume|prepare|chunk|finish|abort)|org\/(context|begin|part|project|finish|abort))$/, (req, _res, next) => { req.itkStartedAt = Date.now(); next(); }, transferJson);
}

// Parse JSON request bodies. The `verify` hook keeps the raw bytes of a `Relay-Device` request only
// (relayDeviceAuth.captureRawBody): that credential is a signature over the request *including its
// body*, and a re-serialised object hashes to different bytes than the device signed.
app.use(express.json({ verify: require("./middleware/relayDeviceAuth").captureRawBody }));

// Per RFC 6749, OAuth 2.0 token and registration requests arrive as application/x-www-form-urlencoded
// — this covers the /token calls from every OAuth client, Claude, ChatGPT and mcp-remote alike — so the form
// parser must be registered too, or grant_type, code and code_verifier never reach req.body and the exchange fails.
app.use(express.urlencoded({ extended: true }));

// API responses are dynamic. The ETag is version-based, so it stays unchanged after
// version-less mutations (e.g. adding a comment); when used for HTTP cache validation the
// conditional request gets a 304 and the browser/CloudFront replays a stale response
// (new comments missing on a normal reload, visible only after a hard reload). no-store
// disables response caching so clients always get fresh data; the ETag is retained purely
// for optimistic locking.
app.use((req, res, next) => { res.set("Cache-Control", "no-store"); next(); });

// A light set of security response headers. The API returns JSON and attachments, so blocking MIME sniffing genuinely helps.
// The frontend CSP belongs to the static hosting layer (CloudFront/S3); a CSP on API responses achieves little.
app.use((req, res, next) => {
  res.set("X-Content-Type-Options", "nosniff");
  res.set("X-Frame-Options", "DENY");
  res.set("Referrer-Policy", "no-referrer");
  // HSTS is set only in prod, to prevent TLS downgrade and stripping. It is omitted on dev and localhost, which are plain HTTP.
  if (stage === "prod") res.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  next();
});

// ETag / If-Match optimistic locking: response body version → ETag header,
// request If-Match → req.expectedVersion (service layer validates with ConditionExpression).
const etagMiddleware = require("./middleware/etagMiddleware");
app.use(etagMiddleware);

// Agent envelope: if Accept: application/vnd.tracker.agent+json, synthesize hint into response.
const agentEnvelopeMiddleware = require("./middleware/agentEnvelopeMiddleware");
app.use(agentEnvelopeMiddleware);

// Cost/limit awareness headers (X-Cost-Class, X-Cost-Estimate-Usd).
const costHeadersMiddleware = require("./middleware/costHeadersMiddleware");
app.use(costHeadersMiddleware);

// X-Agent-Run-Id header → req.actor.runId (for grouping runs).
const agentContextMiddleware = require("./middleware/agentContextMiddleware");
app.use(agentContextMiddleware);

// Basic health check endpoint (liveness — is the process alive).
app.get("/health", (req, res) => {
  return res.status(200).json({
    success: true,
    message: "ok",
    data: null,
  });
});

// Readiness probe — 200 if DB and required env are healthy, 503 otherwise.
// Used by agents/orchestrators for polling immediately after boot.
app.get("/api/ready", async (req, res) => {
  const checks = {};
  let ok = true;
  // The Postgres backend (Docker postgres profile, Standalone) has no DynamoDB tables to name or ping.
  const postgres = (process.env.DB_BACKEND || "dynamo").toLowerCase() === "postgres";

  // required env vars
  const requiredEnv = postgres
    ? ["JWT_SECRET"]
    : ["DYNAMODB_TABLE_NAME", "DYNAMODB_MANAGER_TABLE", "DYNAMODB_VIEWS_TABLE", "DYNAMODB_ACTIVITY_TABLE", "JWT_SECRET"];
  const missing = requiredEnv.filter(k => !process.env[k]);
  checks.env = missing.length === 0 ? "ok" : `missing: ${missing.join(",")}`;
  if (missing.length) ok = false;

  if (postgres) {
    try {
      await require("./repositories/postgres/pool").raw("select 1");
      checks.postgres = "ok";
    } catch (e) {
      checks.postgres = `error: ${e.code || e.message || "unknown"}`;
      ok = false;
    }
  } else {
    // DynamoDB ping (DescribeTable — lightweight, control plane)
    try {
      const { DynamoDBClient, DescribeTableCommand } = require("@aws-sdk/client-dynamodb");
      const ddb = new DynamoDBClient({ region: process.env.AWS_REGION || "us-east-1" });
      await ddb.send(new DescribeTableCommand({ TableName: process.env.DYNAMODB_TABLE_NAME }));
      checks.dynamodb = "ok";
    } catch (e) {
      checks.dynamodb = `error: ${e.name || e.message || "unknown"}`;
      ok = false;
    }
  }

  return res.status(ok ? 200 : 503).json({
    success: ok,
    data: {
      ready: ok,
      version: process.env.SERVICE_VERSION || null,
      checks,
      checkedAt: new Date().toISOString(),
    },
  });
});

// Discovery manifest (.well-known/issue-tracker-agent.json) is generated as a static file
// by the web build (web/scripts/build-wellknown.mjs). Served from the host root on any
// platform (CF/Vercel/Netlify/Nginx) without API origin routing.

// Swagger UI and raw JSON spec.
registerSwagger(app);

// The anonymous, read-only public routes. Mounted before the authenticated ones so they bypass authMiddleware.
// Only projects with the public toggle (project.isPublicReadable) are exposed.
app.use("/api/public", require("./middleware/ipRateLimitMiddleware")({ max: 120, bucket: "public" }), publicRoutes);

// Mount auth-related routes under /api/auth.
app.use("/api/auth", authRoutes);

// The global org router.
app.use("/api/orgs", orgRoutes);
// The V2 org-scoped router at /api/o/:orgId is unfinished and unused, so it is left unmounted. Production traffic goes through V1 (/api/manage) scoped by the X-Org-Id header.

// Mount issue manager routes under /api/manage.
app.use("/api/manage", issueManagerRoutes);

// Documents (Confluence-like) under /api/documents.
app.use("/api/documents", require("./routes/documentRoutes"));

// Org plugins (IST-60, docs/design-org-plugins.md).
app.use("/api/plugins", require("./routes/pluginRoutes"));

// Git integration (multi-provider, bidirectional): webhook intake plus GITREF reads and deletes.
app.use("/api/git", require("./routes/gitRoutes"));

// Site widget — the embeddable floating issue button. /config is unauthenticated (the panel loads
// before there is a session), so the whole surface is IP rate-limited like the other public one.
app.use("/api/widget", require("./middleware/ipRateLimitMiddleware")({ max: 120, bucket: "widget" }), require("./routes/widgetRoutes"));

// Phase 10-4: agent guide/prompts/context
//
// RLY-4-11 (D2): IP rate limited like every other prefix that answers a caller with no session.
// `/api/agent` holds the pairing-time routes (`/devices/pairings/*`, and the device-signed queue
// routes), all of which sit above `authMiddleware`, so the 401 that used to stand between a stranger
// and a database read is not there for them. `rateLimitMiddleware` is per *user* and has never
// covered this prefix. 120/분 matches `/api/public` and `/api/widget`; the relay app's own polling
// (a heartbeat every 15s plus a command poll) stays far below it.
app.use("/api/agent", require("./middleware/ipRateLimitMiddleware")({ max: 120, bucket: "agent" }), agentRoutes);

// MCP HTTP transport (JSON-RPC 2.0). Authorization: Bearer <itk_...|JWT> required.
app.use("/api/mcp", mcpRoutes);

// Phase 10-1: OAuth Device Flow
app.use("/api/oauth/device", require("./middleware/ipRateLimitMiddleware")({ max: 30, bucket: "device" }), oauthDeviceRoutes);
app.get("/oauth/device", oauthDeviceController.devicePage);

// OAuth 2.1 authorization code with PKCE and dynamic client registration, for remote MCP connectors such as Claude Desktop.
// It must be mounted after /device so that /api/oauth/device/* matches first.
app.use("/api/oauth", require("./middleware/ipRateLimitMiddleware")({ max: 30, bucket: "oauth" }), require("./routes/oauthRoutes"));

// Mount lookup-by-code routes under /api (e.g. /api/projects/FON, /api/issues/FON-123).
app.use("/api", lookupRoutes);

// Global error handler should always be registered last.
app.use(errorHandler);

module.exports = app;
