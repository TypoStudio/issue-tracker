// MCP JSON-RPC 2.0 dispatcher (POST /api/mcp).
//
// Input: Express req (after authMiddleware) — Bearer token extracted from req.
// Output: JSON-RPC response object (single or batch array).
//
// Supported methods:
//   initialize, ping,
//   tools/list, tools/call,
//   resources/list, resources/templates/list, resources/read,
//   prompts/list, prompts/get
//
// Limitation: no SSE/notifications. HTTP request-response 1:1.

const jwt = require("jsonwebtoken");
const { createClient } = require("./apiClient");
const { TOOLS, callTool } = require("./tools");
const { PROMPTS, getPrompt } = require("./prompts");
const { listResources, readResource, listResourceTemplates } = require("./resources");

const SERVER_INFO = { name: "issue-tracker", version: "0.1.0" };
const PROTOCOL_VERSION = "2025-06-18";
// Echo the version the client asked for when it is supported (as the spec recommends);
// otherwise fall back to the server default.
const SUPPORTED_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];

function jsonRpcError(id, code, message, data) {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message, ...(data ? { data } : {}) } };
}
function jsonRpcResult(id, result) {
  return { jsonrpc: "2.0", id: id ?? null, result };
}

// The origin the MCP tools loop back to when they call this API.
//
// It used to be assembled from X-Forwarded-Host / Host, which are request headers — so the caller
// chose where the server sent its own authenticated requests. Combined with the missing auth on the
// route, that was an unauthenticated SSRF primitive against anything the server could reach
// (SEC-08). Configuration only, now: no request input contributes to the target.
function selfHost() {
  const configured = process.env.IT_SELF_HOST || process.env.FRONT_URL;
  if (configured && /^https?:\/\//.test(configured)) return configured.replace(/\/+$/, "");
  return `http://127.0.0.1:${process.env.PORT || 3000}`;
}

function bearerToken(req) {
  const h = req.headers.authorization || "";
  const m = h.match(/^Bearer\s+(.+)$/i);
  return m ? m[1] : null;
}

async function dispatch({ method, params = {}, id }, client) {
  switch (method) {
    case "initialize":
      return jsonRpcResult(id, {
        protocolVersion: SUPPORTED_PROTOCOL_VERSIONS.includes(params.protocolVersion)
          ? params.protocolVersion
          : PROTOCOL_VERSION,
        capabilities: {
          tools: {},
          resources: { subscribe: false },
          prompts: {},
        },
        serverInfo: SERVER_INFO,
      });
    case "notifications/initialized":
      // notifications require no response
      return null;
    case "ping":
      return jsonRpcResult(id, { ok: true, host: client.HOST });
    case "tools/list":
      return jsonRpcResult(id, { tools: TOOLS });
    case "tools/call":
      return jsonRpcResult(id, await callTool(client, params.name, params.arguments || {}));
    case "resources/list":
      return jsonRpcResult(id, { resources: await listResources(client) });
    case "resources/templates/list":
      return jsonRpcResult(id, { resourceTemplates: listResourceTemplates() });
    case "resources/read":
      return jsonRpcResult(id, await readResource(client, params.uri));
    case "prompts/list":
      return jsonRpcResult(id, { prompts: PROMPTS });
    case "prompts/get":
      return jsonRpcResult(id, await getPrompt(client, params.name, params.arguments || {}));
    default:
      return jsonRpcError(id, -32601, `Method not found: ${method}`);
  }
}

async function handleOne(payload, client) {
  if (!payload || typeof payload !== "object" || payload.jsonrpc !== "2.0" || !payload.method) {
    return jsonRpcError(payload?.id ?? null, -32600, "Invalid Request");
  }
  try {
    return await dispatch(payload, client);
  } catch (e) {
    // e.body is the raw body of the internal API call. Echoing it turned a failed self-request into a
    // readable response channel, so only this API's own error envelope is passed on.
    const safeData = e && e.body && typeof e.body === "object" && e.body.error ? { error: e.body.error } : undefined;
    return jsonRpcError(payload.id ?? null, -32000, e?.message || "internal error", safeData);
  }
}

// The 401 an MCP client is meant to see: a JSON-RPC error carrying the RFC 9728 discovery header,
// not the API's usual error envelope. Used both for a missing token and for one that fails
// verification, so an invalid credential is no more informative than an absent one.
function sendMcpUnauthorized(req, res, message) {
  // The metadata is served from the public frontend origin (CloudFront/static hosting), so
  // FRONT_URL wins over selfHost — the internal API Gateway host that Lambda sees when it sits
  // behind CloudFront. It also wins over IT_SELF_HOST: in a container that one is the loopback
  // address the tools call (http://127.0.0.1:<port>), which no MCP client outside can reach.
  const frontUrl = process.env.FRONT_URL && /^https?:\/\//.test(process.env.FRONT_URL)
    ? process.env.FRONT_URL.replace(/\/$/, "")
    : null;
  const publicOrigin = frontUrl || process.env.IT_SELF_HOST || selfHost();
  const resourceMetadata = `${publicOrigin}/.well-known/oauth-protected-resource`;
  res.status(401).set({
    "WWW-Authenticate": `Bearer realm="issue-tracker-mcp", resource_metadata="${resourceMetadata}"`,
  });
  return res.json(jsonRpcError(null, -32001, message));
}

// Verifies the bearer token before any tool runs.
//
// The route carried no authMiddleware at all: rpcHandler checked only that an Authorization header
// was *present*, and the self-loop calls were expected to be rejected downstream. They were — but
// the request still went out, to an origin the caller controlled, which is the SSRF half of SEC-08.
// Authentication belongs at the entrance.
//
// authMiddleware cannot simply be mounted on the route, because MCP clients need the JSON-RPC +
// RFC 9728 shape above rather than the REST error envelope. So it runs here and its 401 is translated.
function authenticateMcp(req, res) {
  const authMiddleware = require("../middleware/authMiddleware");
  // Only the MCP route gets here, however its URL was cased, so this is what makes a Standalone
  // local token need `aud: "mcp"` (authMiddleware localAudienceFor).
  req.requiredAudience = "mcp";
  return new Promise((resolve) => {
    authMiddleware(req, res, (err) => {
      if (err) {
        sendMcpUnauthorized(req, res, "Invalid or expired credentials");
        return resolve(false);
      }
      resolve(true);
    });
  });
}

// The token the tools' self-loop calls carry. The caller's own, except for a Standalone local token
// (authMiddleware): that one is for `/api/mcp` only, so the REST routes the tools call get the same
// account under the `web` audience, as short-lived as what the app signs. An `mcp` token therefore
// acts as the admin through the tools, as the old app's admin token did; the audience separates
// callers, it does not limit what the tools may do.
function selfLoopToken(req, token) {
  if (!req.user || req.user.authType !== "standalone_local") return token;
  return jwt.sign({ sub: "local", aud: "web" }, process.env.JWT_SECRET, { algorithm: "HS256", expiresIn: "15m" });
}

async function handleMcpRequest(req, res) {
  const token = bearerToken(req);
  if (!token) {
    // RFC 9728: advertise the Protected Resource Metadata location via resource_metadata to
    // trigger OAuth discovery. (Remote MCP connectors such as Claude Desktop read this header,
    // fetch the .well-known metadata and start the OAuth flow.)
    return sendMcpUnauthorized(req, res, "Authorization header required");
  }

  if (!(await authenticateMcp(req, res))) return;

  const client = createClient({ host: selfHost(), token: selfLoopToken(req, token) });
  const payload = req.body;

  if (Array.isArray(payload)) {
    const results = await Promise.all(payload.map(p => handleOne(p, client)));
    const filtered = results.filter(r => r !== null);
    // A batch holding only notifications/responses produces no result → 202 Accepted with no
    // body, per the spec.
    if (filtered.length === 0) return res.status(202).end();
    return res.json(filtered);
  }

  const out = await handleOne(payload, client);
  if (out === null) {
    // A notification has no response body → 202 Accepted, per the spec.
    return res.status(202).end();
  }
  return res.json(out);
}

module.exports = { handleMcpRequest };
