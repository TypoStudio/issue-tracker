// Device-flow client registry.
//
// `client_id` used to be one of four public strings held in a Set. A public string is not an
// identity: any program could send `claude-code`, and the consent screen showed neither the name it
// claimed nor the scopes it asked for, so the user had nothing to judge. The registry below gives
// the server something to display that the client did not supply, and an upper bound on what each
// client may ask for.
//
// Trust levels
//   verified   — the deployment configured a shared secret for this client_id, so the client proves
//                itself at /authorize and /token. Only these may request privileged scopes.
//   unverified — no secret configured. A locally distributed CLI cannot keep one, so this is the
//                normal state for the shipped clients. They are labelled "unverified" on the consent
//                screen, are capped at the working scopes (never deletion, integrations, agent or
//                configuration administration), and receive shorter-lived tokens.
//
// Registration stays deployment-admin controlled: the entries here plus a per-client secret in the
// environment. There is no dynamic public registration for the device flow.

const crypto = require("crypto");
const { ALL_SCOPES, WORKING_SCOPES, DEFAULT_SCOPES } = require("./scopes");

const DAY = 86400;

// Lifetimes. Device-flow tokens used to be created with expiresAt=null and outlived the flow for
// ever; every grant is finite now.
const VERIFIED_LIFETIME_SECONDS = 90 * DAY;
const UNVERIFIED_LIFETIME_SECONDS = 30 * DAY;

const REGISTRY = [
  { clientId: "claude-code", displayName: "Claude Code", publisher: "Anthropic", website: "https://claude.com/claude-code" },
  { clientId: "claude-desktop", displayName: "Claude Desktop", publisher: "Anthropic", website: "https://claude.ai/download" },
  { clientId: "claude-cowork", displayName: "Claude Cowork", publisher: "Anthropic", website: "https://claude.ai" },
  { clientId: "cli-generic", displayName: "Command-line client", publisher: null, website: null },
];

// OAUTH_DEVICE_CLIENT_SECRET_CLAUDE_CODE, and so on. Setting one promotes that client to verified —
// which also means every copy of it must then send the secret, so only do it for a client the
// deployment actually controls (a server-side connector, not a CLI handed to users).
function secretEnvKey(clientId) {
  return `OAUTH_DEVICE_CLIENT_SECRET_${String(clientId).toUpperCase().replace(/[^A-Z0-9]/g, "_")}`;
}

function build(entry) {
  const secret = process.env[secretEnvKey(entry.clientId)] || "";
  const verified = secret.length > 0;
  return {
    ...entry,
    secret,
    trustLevel: verified ? "verified" : "unverified",
    allowedScopes: verified ? ALL_SCOPES : WORKING_SCOPES,
    defaultScopes: DEFAULT_SCOPES.filter((s) => (verified ? ALL_SCOPES : WORKING_SCOPES).includes(s)),
    tokenLifetimeSeconds: verified ? VERIFIED_LIFETIME_SECONDS : UNVERIFIED_LIFETIME_SECONDS,
  };
}

// The registry entry for a client_id, or null when it is not registered. Read fresh each call so a
// secret added to the environment takes effect without a rebuild of a cached object.
function getClient(clientId) {
  const entry = REGISTRY.find((c) => c.clientId === clientId);
  return entry ? build(entry) : null;
}

function listClientIds() {
  return REGISTRY.map((c) => c.clientId);
}

// Constant-time secret comparison. A client with no configured secret is public: there is nothing
// to prove, and a secret sent anyway is ignored rather than treated as a credential.
function authenticateClient(client, providedSecret) {
  if (!client) return false;
  if (!client.secret) return true;
  const expected = Buffer.from(client.secret);
  const given = Buffer.from(String(providedSecret || ""));
  if (expected.length !== given.length) return false;
  return crypto.timingSafeEqual(expected, given);
}

// What the consent screen is allowed to show. Never includes the secret, and never echoes anything
// the requesting client sent — the browser must not be able to choose the name it sees.
function publicClient(client) {
  return {
    clientId: client.clientId,
    displayName: client.displayName,
    publisher: client.publisher || null,
    website: client.website || null,
    trustLevel: client.trustLevel,
  };
}

module.exports = {
  getClient,
  listClientIds,
  authenticateClient,
  publicClient,
  secretEnvKey,
  VERIFIED_LIFETIME_SECONDS,
  UNVERIFIED_LIFETIME_SECONDS,
};
