// Agent capability manifest
//
// Called once at startup by clients (agents) to learn server capabilities.
// Richer than .well-known/issue-tracker-agent.json — returned after token authentication.

const { RELAY_PROTOCOL_VERSIONS, isRelayEnabled, relayDeploymentOrigin } = require("../config/relay");

const SUPPORTED_SCOPES = [
  "issues:read", "issues:write", "issues:delete",
  "comments:write",
  "webhooks:admin", "agents:admin", "config:admin",
];

const QUIRKS = [
  "issue codes are unique per project (e.g. FON-123)",
  "subissue codes append child index (e.g. FON-123-1)",
  "deletes are soft by default; hard delete needs issues:delete scope",
  "JWT tokens are revoked by tokenVersion bump on password change",
  "Idempotency-Key 헤더는 mutation에 권장",
  "If-Match는 옵션이며 미사용 시 마지막-쓰기-승리. ETag는 응답에 항상 부여",
  "list 응답은 ?fields= projection과 ?cursor= 페이지네이션 지원",
  "Suggestion API로 제안 후 사람 승인 받기를 권장 (직접 mutation 자제)",
];

const RATE_LIMITS = {
  humanPerMinute: 600,
  agentPerMinute: 300,
  windowSeconds: 60,
};

function buildManifest(req) {
  const host = req.get("host") || "localhost:4000";
  const proto = req.get("x-forwarded-proto") || (req.secure ? "https" : "http");
  const base = `${proto}://${host}`;
  const version = process.env.SERVICE_VERSION || "dev";

  // intentRunner scans directory on startup — wrapped in try/catch for safety
  let intents = [];
  try {
    const runner = require("./intentRunner");
    intents = runner.getCatalog();
  } catch (e) {
    // Return empty array if intentRunner is unavailable
  }

  return {
    service: "issue-tracker-api",
    version,
    schemaVersion: 1,
    base,
    openapiUrl: `${base}/api/docs.json`,
    supportedScopes: SUPPORTED_SCOPES,
    rateLimits: RATE_LIMITS,
    quirks: QUIRKS,
    intents,
    // Relay app entry point (dev plan D6). `deploymentOrigin` is the deploymentId the relay app
    // binds sessions to (D8) — the browser refuses pairing when location.origin differs.
    relay: {
      enabled: isRelayEnabled(),
      protocolVersions: RELAY_PROTOCOL_VERSIONS,
      deploymentOrigin: relayDeploymentOrigin(),
    },
    endpoints: {
      ready: `${base}/api/ready`,
      health: `${base}/health`,
      manifest: `${base}/api/agent/manifest`,
      quota: `${base}/api/agent/quota`,
      guide: `${base}/api/agent/guide`,
      prompts: `${base}/api/agent/prompts`,
      context: `${base}/api/agent/context`,
      activity: `${base}/api/manage/projects/<id>/activity?since=<iso>`,
      suggestions: `${base}/api/manage/issues/<projectId>/<issueId>/suggestions`,
      issuesByCode: `${base}/api/issues/<code>`,
    },
    contentTypes: {
      standard: "application/json",
      agent: "application/vnd.tracker.agent+json",
    },
    headers: {
      idempotency: "Idempotency-Key",
      ifMatch: "If-Match",
      etag: "ETag",
      rateLimit: ["X-RateLimit-Limit", "X-RateLimit-Remaining", "Retry-After"],
      newToken: "X-New-Token",
      challenge: "WWW-Authenticate",
    },
  };
}

module.exports = { buildManifest, SUPPORTED_SCOPES, RATE_LIMITS, QUIRKS };
