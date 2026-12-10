// Gitea provider adapter.
// - verifyWebhook: X-Gitea-Signature: <hmac-sha256(rawBody, secret) hex> (no prefix)
// - parseEvent: pull_request / push events → normalized refs (Gitea mirrors the GitHub API shape)
// - postComment / setState: calls REST v1 (Authorization: token) only when cfg.token is set

const crypto = require("crypto");
const { extractCloses } = require("../keywords");
const { safeFetch } = require("../../../utils/outboundGuard");

function verifyWebhook(headers, rawBody, secret) {
  if (!secret) return false;
  const sig = headers["x-gitea-signature"] || headers["X-Gitea-Signature"];
  if (!sig) return false;
  const expected = crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
  const a = Buffer.from(String(sig));
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function stripBranch(ref) {
  return String(ref || "").replace(/^refs\/heads\//, "");
}

function parseEvent(body, headers) {
  const event = headers["x-gitea-event"] || headers["X-Gitea-Event"] || "";
  const repo = body?.repository?.full_name || null;

  if (event === "pull_request" && body?.pull_request) {
    const pr = body.pull_request;
    const action = body.action || null;
    const state = pr.merged ? "merged" : (pr.state === "closed" ? "closed" : "open");
    const message = pr.body || "";
    const ref = {
      kind: "pr",
      number: pr.number,
      sha: pr.head?.sha || null,
      branch: pr.head?.ref || null,
      url: pr.html_url || pr.url || null,
      title: pr.title || null,
      state,
      message,
    };
    return { repo, action, refs: [ref], closesIssueCodes: extractCloses(`${pr.title || ""}\n${message}`) };
  }

  if (event === "push" && Array.isArray(body?.commits)) {
    const branch = stripBranch(body.ref);
    const refs = body.commits.map((c) => ({
      kind: "commit",
      number: null,
      sha: c.id || null,
      branch,
      url: c.url || null,
      title: (c.message || "").split("\n")[0] || null,
      state: null,
      message: c.message || "",
    }));
    const closes = body.commits.flatMap((c) => extractCloses(c.message || ""));
    return { repo, action: "push", refs, closesIssueCodes: [...new Set(closes)] };
  }

  return { repo, action: event || null, refs: [], closesIssueCodes: [] };
}

function authHeaders(cfg) {
  return {
    "Authorization": `token ${cfg.token}`,
    "Content-Type": "application/json",
    "User-Agent": "issue-tracker",
  };
}

// Gitea is self-hosted, so cfg.baseUrl is required (e.g. https://gitea.example.com).
async function postComment(cfg, ref, body) {
  if (!cfg?.token || !cfg?.baseUrl) { console.log("[git:gitea] postComment skipped (no token/baseUrl)"); return; }
  if (!ref?.number) { console.log("[git:gitea] postComment skipped (no PR index)"); return; }
  const url = `${cfg.baseUrl}/api/v1/repos/${cfg.repo}/issues/${ref.number}/comments`;
  await safeFetch(url, { method: "POST", headers: authHeaders(cfg), body: JSON.stringify({ body }) });
}

async function setState(cfg, ref, state) {
  if (!cfg?.token || !cfg?.baseUrl) { console.log("[git:gitea] setState skipped (no token/baseUrl)"); return; }
  if (!ref?.number) { console.log("[git:gitea] setState skipped (no PR index)"); return; }
  const giteaState = state === "open" ? "open" : "closed";
  const url = `${cfg.baseUrl}/api/v1/repos/${cfg.repo}/pulls/${ref.number}`;
  await safeFetch(url, { method: "PATCH", headers: authHeaders(cfg), body: JSON.stringify({ state: giteaState }) });
}

// Manual branch creation: POST api/v1/repos/{repo}/branches. Requires cfg.token, and baseUrl
// because it is self-hosted.
async function createBranch(cfg, { name, base } = {}) {
  if (!cfg?.token) { const e = new Error("git token required"); e.statusCode = 400; e.errorCode = "NO_TOKEN"; throw e; }
  if (!cfg?.baseUrl) { const e = new Error("baseUrl required for gitea"); e.statusCode = 400; e.errorCode = "NO_BASEURL"; throw e; }
  const baseBranch = base || cfg.baseBranch || "main";
  const url = `${cfg.baseUrl}/api/v1/repos/${cfg.repo}/branches`;
  const res = await safeFetch(url, { method: "POST", headers: authHeaders(cfg), body: JSON.stringify({ new_branch_name: name, old_branch_name: baseBranch }) });
  if (!res.ok) { const e = new Error(`gitea create branch failed (${res.status})`); e.statusCode = 502; e.errorCode = "GIT_BRANCH_FAILED"; throw e; }
  const json = await res.json().catch(() => null);
  return { name, url: json?.html_url || null };
}

module.exports = { verifyWebhook, parseEvent, postComment, setState, createBranch };
