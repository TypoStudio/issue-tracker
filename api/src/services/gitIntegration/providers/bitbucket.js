// Bitbucket provider adapter.
// - verifyWebhook: X-Hub-Signature-256: sha256=<hmac-sha256(rawBody, secret) hex> (Server/DC + secret, timing-safe).
//   Returns false when the signature header or the secret is missing. Unsigned Bitbucket Cloud
//   webhooks are not supported.
// - parseEvent: maps the X-Event-Key header → pullrequest:* / repo:push. Bitbucket's payload
//   structure differs from GitHub's.
// - postComment: Bitbucket REST v2.0 (token) — a no-op without cfg.token.

const crypto = require("crypto");
const { extractCloses } = require("../keywords");
const { safeFetch } = require("../../../utils/outboundGuard");

const API_BASE = "https://api.bitbucket.org";

function verifyWebhook(headers, rawBody, secret) {
  if (!secret) return false;
  const sig = headers["x-hub-signature-256"] || headers["X-Hub-Signature-256"];
  if (!sig) return false;
  const expected = "sha256=" + crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
  const a = Buffer.from(String(sig));
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

// X-Event-Key → PR state. Other pullrequest events such as update count as open.
function prStateForEvent(eventKey) {
  if (eventKey === "pullrequest:fulfilled") return "merged";
  if (eventKey === "pullrequest:rejected") return "closed";
  return "open"; // pullrequest:created and friends
}

function parseEvent(body, headers) {
  const event = headers["x-event-key"] || headers["X-Event-Key"] || "";
  const repo = body?.repository?.full_name || null;

  if (event.startsWith("pullrequest:") && body?.pullrequest) {
    const pr = body.pullrequest;
    const state = prStateForEvent(event);
    const message = pr.description || "";
    const ref = {
      kind: "pr",
      number: pr.id,
      sha: pr.source?.commit?.hash || null,
      branch: pr.source?.branch?.name || null,
      url: pr.links?.html?.href || null,
      title: pr.title || null,
      state,
      message,
    };
    return { repo, action: event, refs: [ref], closesIssueCodes: extractCloses(`${pr.title || ""}\n${message}`) };
  }

  if (event === "repo:push" && Array.isArray(body?.push?.changes)) {
    const commits = body.push.changes.flatMap((ch) => Array.isArray(ch.commits) ? ch.commits : []);
    const refs = commits.map((c) => ({
      kind: "commit",
      number: null,
      sha: c.hash || null,
      branch: null,
      url: c.links?.html?.href || null,
      title: (c.message || "").split("\n")[0] || null,
      state: null,
      message: c.message || "",
    }));
    const closes = commits.flatMap((c) => extractCloses(c.message || ""));
    return { repo, action: "push", refs, closesIssueCodes: [...new Set(closes)] };
  }

  return { repo, action: event || null, refs: [], closesIssueCodes: [] };
}

function authHeaders(cfg) {
  return {
    "Authorization": `Bearer ${cfg.token}`,
    "Content-Type": "application/json",
    "User-Agent": "issue-tracker",
  };
}

// Bitbucket REST v2.0 PR comment. cfg.repo has the form workspace/repo_slug.
async function postComment(cfg, ref, body) {
  if (!cfg?.token) { console.log("[git:bitbucket] postComment skipped (no token)"); return; }
  if (!ref?.number) { console.log("[git:bitbucket] postComment skipped (no PR id)"); return; }
  const base = cfg.baseUrl || API_BASE;
  const url = `${base}/2.0/repositories/${cfg.repo}/pullrequests/${ref.number}/comments`;
  await safeFetch(url, { method: "POST", headers: authHeaders(cfg), body: JSON.stringify({ content: { raw: body } }) });
}

// Bitbucket exposes PR state transitions as separate actions (create/decline/…), so setState is a no-op.
async function setState(cfg, ref, state) {
  console.log("[git:bitbucket] setState no-op", state, ref?.number);
}

// Manual branch creation: POST 2.0/repositories/{repo}/refs/branches. Requires cfg.token (Bearer).
async function createBranch(cfg, { name, base } = {}) {
  if (!cfg?.token) { const e = new Error("git token required"); e.statusCode = 400; e.errorCode = "NO_TOKEN"; throw e; }
  const apiBase = cfg.baseUrl || API_BASE;
  const baseBranch = base || cfg.baseBranch || "main";
  const url = `${apiBase}/2.0/repositories/${cfg.repo}/refs/branches`;
  const res = await safeFetch(url, { method: "POST", headers: authHeaders(cfg), body: JSON.stringify({ name, target: { hash: baseBranch } }) });
  if (!res.ok) { const e = new Error(`bitbucket create branch failed (${res.status})`); e.statusCode = 502; e.errorCode = "GIT_BRANCH_FAILED"; throw e; }
  const json = await res.json().catch(() => null);
  return { name, url: json?.links?.html?.href || null };
}

module.exports = { verifyWebhook, parseEvent, postComment, setState, createBranch };
