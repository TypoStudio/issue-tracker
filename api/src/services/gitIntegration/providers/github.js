// GitHub provider adapter.
// - verifyWebhook: X-Hub-Signature-256: sha256=<hmac-sha256(rawBody, secret)>
// - parseEvent: pull_request / push events → normalized refs
// - postComment / setState: calls the REST API (both directions) only when cfg.token is set

const crypto = require("crypto");
const { extractCloses } = require("../keywords");
const { safeFetch } = require("../../../utils/outboundGuard");

const API_BASE = "https://api.github.com";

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

function stripBranch(ref) {
  return String(ref || "").replace(/^refs\/heads\//, "");
}

function parseEvent(body, headers) {
  const event = headers["x-github-event"] || headers["X-GitHub-Event"] || "";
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
      url: pr.html_url || null,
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
    "Accept": "application/vnd.github+json",
    "User-Agent": "issue-tracker",
    "Content-Type": "application/json",
  };
}

// PR and issue comments (on GitHub, PRs can be commented on through the issues endpoint too).
async function postComment(cfg, ref, body) {
  if (!cfg?.token) { console.log("[git:github] postComment skipped (no token)"); return; }
  if (!ref?.number) { console.log("[git:github] postComment skipped (no PR number)"); return; }
  const base = cfg.baseUrl || API_BASE;
  const url = `${base}/repos/${cfg.repo}/issues/${ref.number}/comments`;
  await safeFetch(url, { method: "POST", headers: authHeaders(cfg), body: JSON.stringify({ body }) });
}

async function setState(cfg, ref, state) {
  if (!cfg?.token) { console.log("[git:github] setState skipped (no token)"); return; }
  if (!ref?.number) { console.log("[git:github] setState skipped (no PR number)"); return; }
  const base = cfg.baseUrl || API_BASE;
  // A GitHub PR state is only open or closed; merging has its own API, so merged maps to closed here.
  const ghState = state === "open" ? "open" : "closed";
  const url = `${base}/repos/${cfg.repo}/pulls/${ref.number}`;
  await safeFetch(url, { method: "PATCH", headers: authHeaders(cfg), body: JSON.stringify({ state: ghState }) });
}

// Manual branch creation: look up the base branch's sha, then create a new ref. Requires
// cfg.token (Bearer).
async function createBranch(cfg, { name, base } = {}) {
  if (!cfg?.token) { const e = new Error("git token required"); e.statusCode = 400; e.errorCode = "NO_TOKEN"; throw e; }
  const apiBase = cfg.baseUrl || API_BASE;
  const baseBranch = base || cfg.baseBranch || "main";
  const headers = { "Authorization": `Bearer ${cfg.token}`, "Accept": "application/vnd.github+json", "User-Agent": "issue-tracker", "Content-Type": "application/json" };
  const refRes = await safeFetch(`${apiBase}/repos/${cfg.repo}/git/ref/heads/${baseBranch}`, { method: "GET", headers });
  if (!refRes.ok) { const e = new Error(`github base ref lookup failed (${refRes.status})`); e.statusCode = 502; e.errorCode = "GIT_BRANCH_FAILED"; throw e; }
  const refJson = await refRes.json().catch(() => null);
  const sha = refJson?.object?.sha;
  if (!sha) { const e = new Error("github base sha not found"); e.statusCode = 502; e.errorCode = "GIT_BRANCH_FAILED"; throw e; }
  const res = await safeFetch(`${apiBase}/repos/${cfg.repo}/git/refs`, { method: "POST", headers, body: JSON.stringify({ ref: `refs/heads/${name}`, sha }) });
  if (!res.ok) { const e = new Error(`github create ref failed (${res.status})`); e.statusCode = 502; e.errorCode = "GIT_BRANCH_FAILED"; throw e; }
  const json = await res.json().catch(() => null);
  return { name, url: json?.url || null };
}

module.exports = { verifyWebhook, parseEvent, postComment, setState, createBranch };
