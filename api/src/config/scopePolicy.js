// Central API-token scope policy.
//
// requireScope() was opt-in per route, and only eleven routes ever opted in. Everything else — issue
// creation, comments, attachments, raw updates, the whole document surface, user administration —
// accepted any valid token regardless of what it had been granted. A token issued as `issues:read`
// could edit issues and, before SEC-01 was fixed, promote its owner to platform admin (SEC-05).
//
// The table below is the authority. It is consulted for API-token requests only; browser JWTs carry
// no scopes and are governed by the role/project checks on each route.
//
// Fail-closed: a path that matches no rule is denied. A new route surface therefore has to be
// classified deliberately rather than inheriting whatever the default happened to be.

const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

// DENY marks a surface no API token may reach at any scope: minting further credentials, changing
// passwords, issuing invitations. Those are interactive, human-authenticated actions — a token that
// could mint tokens would make revocation meaningless.
const DENY = Symbol("deny");

// ANY marks the opposite: a surface every valid API token may reach whatever it was granted. There
// is exactly one, and it is not a privilege — `DELETE /api/auth/me/tokens/self` destroys the very
// credential the call authenticated with. A token that cannot revoke itself is the problem, not the
// safeguard: with the whole token surface denied, an app whose only credential is an `itk_` token
// could clear the local copy on sign-out and leave a working token on the server that nothing in
// the product named well enough to find by hand.
//
// The relay app was the case that motivated it and is no longer the case that needs it (RLY-4-10):
// its credential is minted by pairing and bound to a device, so `DELETE /api/agent/devices/:id`
// takes the two away together. The capability stands on its own for any other `itk_` holder.
const ANY = Symbol("any");

// Ordered; the first matching prefix wins, so put the specific surfaces above the general ones.
const RULES = [
  // ── credential and identity surfaces no token may touch ──
  // Above the DENY below, because the first match wins. One exact path, one method, and the handler
  // reads the token id from the authenticated request rather than from the URL — there is no id to
  // put there, so this cannot be pointed at somebody else's token.
  { match: /^\/api\/auth\/me\/tokens\/self$/, methods: ["DELETE"], read: DENY, write: ANY },
  { prefix: "/api/auth/me/tokens", read: DENY, write: DENY },
  { prefix: "/api/auth/me/password", read: DENY, write: DENY },
  { prefix: "/api/auth/me/password-reset-link", read: DENY, write: DENY },
  { prefix: "/api/auth/invite", read: DENY, write: DENY },
  { prefix: "/api/auth/invite-link", read: DENY, write: DENY },
  { prefix: "/api/auth/logout", read: DENY, write: DENY },
  { prefix: "/api/auth/logout-all", read: DENY, write: DENY },
  // OAuth consent and device approval mint credentials for *another* client. A token granting new
  // credentials on its owner's behalf would defeat revoking that token.
  { prefix: "/api/oauth/authorize", read: DENY, write: DENY },
  { prefix: "/api/oauth/device/requests", read: DENY, write: DENY },
  { prefix: "/api/oauth/device/approve", read: DENY, write: DENY },
  { prefix: "/api/oauth/device/deny", read: DENY, write: DENY },

  // ── user and agent administration ──
  { prefix: "/api/auth/agents", read: "agents:admin", write: "agents:admin" },
  { prefix: "/api/auth/users", read: "issues:read", write: "agents:admin" },
  // The token owner's own profile.
  { prefix: "/api/auth/me", read: "issues:read", write: "issues:write" },

  // ── org configuration ──
  { prefix: "/api/orgs", read: "issues:read", write: "config:admin" },

  // ── project configuration and integrations ──
  { prefix: "/api/manage/config", read: "issues:read", write: "config:admin" },
  { prefix: "/api/manage/webhooks", read: "webhooks:admin", write: "webhooks:admin" },
  // Personal triggers (docs/design-personal-triggers.md §3). These three rules are ordered from the
  // narrowest surface outwards, because the first match wins and the general trigger rule below
  // would otherwise swallow all of them.
  //
  // A job token may PATCH exactly one path — its own job's progress. Its scope is not granted on the
  // rest of the personal prefix, so it cannot create a trigger, claim another job or cancel one.
  // The rule is method-bound as well as path-bound: GET on the same path is the owner's read, not
  // the job's, and a job token has no business there.
  { match: /^\/api\/manage\/triggers\/me\/jobs\/[^/]+$/, methods: ["PATCH"], read: DENY, write: "agents:jobs:update" },
  { prefix: "/api/manage/triggers/me", read: "triggers:me", write: "triggers:me" },
  { prefix: "/api/manage/triggers", read: "triggers:admin", write: "triggers:admin" },
  { prefix: "/api/git", read: "issues:read", write: "webhooks:admin" },
  // Site widget. Minting the panel's token is credential creation, so no API token may reach it —
  // the same reason /api/auth/me/tokens is denied. Integration administration is org configuration;
  // the panel's own surface is ordinary issue work, with commenting split out as elsewhere.
  { prefix: "/api/widget/session", read: DENY, write: DENY },
  { prefix: "/api/widget/integrations", read: "widget:admin", write: "widget:admin" },
  { match: /^\/api\/widget\/issues\/[^/]+\/comments(\/|$)/, read: "issues:read", write: ["issues:write", "comments:write"] },
  { prefix: "/api/widget", read: "issues:read", write: "issues:write" },

  // ── the working surface ──
  // comments:write exists so a token can comment *without* being able to edit issues, so the comment
  // sub-paths are matched on their own. A prefix alone cannot express "…/comments" in the middle of a
  // path, and folding them into the issue rule would have handed every commenting token issue-edit
  // rights — the narrower scope would have meant nothing.
  // An `.itk` import attributes content to people the caller names. That is a human's call made in
  // the preview, so no token may reach it at any scope.
  { prefix: "/api/manage/transfer", read: DENY, write: DENY },
  { match: /^\/api\/manage\/issues\/[^/]+\/[^/]+\/comments(\/|$)/, read: "issues:read", write: ["issues:write", "comments:write"] },
  { prefix: "/api/manage/issues", read: "issues:read", write: "issues:write" },
  { prefix: "/api/manage", read: "issues:read", write: "issues:write" },
  { match: /^\/api\/documents\/docs\/[^/]+\/[^/]+\/comments(\/|$)/, read: "issues:read", write: ["issues:write", "comments:write"] },
  { prefix: "/api/documents", read: "issues:read", write: "issues:write" },
  // Relay device enrolment registers a long-lived key that can drive a computer, which is the
  // same class of action as minting a token — no API token may reach any of it, including the
  // `agentToken` a finalisation mints (RLY-4-10/RLY-4-11).
  //
  // D6: with one exception this rule does not reach. The pairing-time routes
  // (`GET /devices/pairings/:id`, `POST …/proposals`, `GET …/result`) are mounted **above**
  // `authMiddleware`, so `enforceTokenScopePolicy` never runs for them — a caller who attaches
  // `Authorization: Bearer itk_…` there is not refused 403, the header is simply not read. That is
  // not an escalation (the holder already has the pairing id, which is what those routes are
  // answered by) but the comment used to claim a refusal that does not happen, so it says what
  // actually happens instead. Everything under this prefix that *is* behind `authMiddleware` —
  // `enroll`, the device list, `finalize`, revocation — is refused here as it always was.
  { prefix: "/api/agent/devices", read: DENY, write: DENY },
  // RLY-4-2: the same rule for the relay itself. An API token that could queue commands would be a
  // bearer credential able to drive the owner's computer, and worse, one the owner's app cannot tell
  // apart from their own browser — the design puts that decision behind an approved browser key
  // (§7.2), not behind a token pasted into a script.
  { prefix: "/api/agent/relay", read: DENY, write: DENY },
  { prefix: "/api/agent", read: "issues:read", write: "issues:write" },

  // ── org plugins (IST-60) ──
  // An agent may upload a plugin (MCP install_plugin / update_plugin_bundle), but the result is
  // always a pending install that a person approves in the admin screen. Every other plugin path —
  // settings, approval, the runtime the sandboxed page talks through — is people-only.
  { match: /^\/api\/plugins$/, methods: ["POST"], read: DENY, write: "config:admin" },
  { match: /^\/api\/plugins\/[^/]+\/bundle$/, methods: ["PUT"], read: DENY, write: "config:admin" },
  // Drafts are inert — nothing runs them until a person installs one from the plugin screen — so
  // the relay agent's ordinary issues:write token may save them (MCP save_plugin_draft), and read
  // an installed plugin's files to edit them (get_plugin_source). Both still require an org admin.
  { match: /^\/api\/plugins\/drafts\/[^/]+$/, methods: ["PUT"], read: DENY, write: "issues:write" },
  { match: /^\/api\/plugins\/[^/]+\/source$/, methods: ["GET"], read: "issues:read", write: DENY },
  { prefix: "/api/plugins", read: DENY, write: DENY },

  // ── MCP transport. Per-tool authorization happens on the routes the tools call back into. ──
  { prefix: "/api/mcp", read: "issues:read", write: "issues:read" },

  // ── read-only lookups (lookupRoutes: /api/projects/:prefix, /api/issues/:code) ──
  { prefix: "/api/projects", read: "issues:read", write: "issues:write" },
  { prefix: "/api/issues", read: "issues:read", write: "issues:write" },
  { prefix: "/api/health", read: "issues:read", write: DENY },
];

// Express routes on a *normalized* path; this table used to match the raw request string. Anywhere
// the two disagreed, the looser rule won: `/api/auth/me/%74okens`, `/api/auth/me//tokens`,
// `/api/auth/me/./tokens` and `/api/manage/../auth/me/tokens` all reach the token-creation handler,
// but as raw strings they fall through to the general `/api/auth/me` rule. An `issues:write` token
// could mint new API tokens by encoding one character — which is precisely what the DENY rules above
// exist to prevent.
//
// So the path is normalized here at least as aggressively as the router does, before any rule is
// consulted. Over-normalizing is safe (an unrecognised path is refused); under-normalizing is not.
// Returns null for input that cannot be normalized, which the caller treats as a refusal.
function normalizePath(rawPath) {
  const raw = String(rawPath || "").split("?")[0].split("#")[0].replace(/\\/g, "/");

  // Structure first, on the *raw* path: resolve "." / ".." and drop empty segments. This has to
  // happen before decoding, because %2F is not a separator to the router either — decoding it first
  // would split one path parameter into several segments and let a request classified as user
  // administration re-resolve into a looser rule. Under-normalizing lets a strict rule be skipped;
  // over-normalizing lets a loose one be reached. Both are bypasses, in opposite directions.
  const segments = [];
  for (const segment of raw.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") { segments.pop(); continue; }
    segments.push(segment);
  }

  // Then decode within each segment, repeatedly for double-encoding, never re-splitting. Malformed
  // encoding is refused rather than guessed at.
  const decoded = [];
  for (const segment of segments) {
    let value = segment;
    for (let i = 0; i < 4; i++) {
      let next;
      try { next = decodeURIComponent(value); } catch { return null; }
      if (next === value) break;
      value = next;
    }
    decoded.push(value);
  }

  // Express matches case-insensitively by default, so the table must too.
  return "/" + decoded.join("/").toLowerCase();
}

// The scopes a request needs: a string, an array (any one suffices), DENY, ANY, or null when the path
// is unclassified. Callers treat both DENY and null as a refusal — they differ only in the message —
// and ANY as "no scope required" (see the symbol's comment: there is one such path).
function requiredScopesFor(method, rawPath) {
  const path = normalizePath(rawPath);
  if (path === null) return null;

  const rule = RULES.find(r => (
    (!r.methods || r.methods.includes(method))
    && (r.match
      ? r.match.test(path)
      : (path === r.prefix || path.startsWith(r.prefix + "/")))
  ));
  if (!rule) return null;
  const required = READ_METHODS.has(method) ? rule.read : rule.write;
  if (required === DENY || required === ANY) return required;
  return Array.isArray(required) ? required : [required];
}

module.exports = { requiredScopesFor, normalizePath, DENY, ANY, RULES };
