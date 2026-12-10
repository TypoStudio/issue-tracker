// Gitee provider adapter (Gitee payloads resemble GitHub's).
// - verifyWebhook: plaintext X-Gitee-Token == secret (timing-safe, the GitLab approach).
//   Returns false without a secret.
// - parseEvent: maps the X-Gitee-Event header (e.g. "Merge Request Hook", "Push Hook") into
//   normalized PR / push refs.
// - postComment: Gitee API v5 (access_token) — a no-op without cfg.token.

const crypto = require("crypto");
const { extractCloses } = require("../keywords");
const { safeFetch } = require("../../../utils/outboundGuard");

const API_BASE = "https://gitee.com";

function verifyWebhook(headers, rawBody, secret) {
  if (!secret) return false;
  const token = headers["x-gitee-token"] || headers["X-Gitee-Token"];
  if (!token) return false;
  const a = Buffer.from(String(token));
  const b = Buffer.from(String(secret));
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function stripBranch(ref) {
  return String(ref || "").replace(/^refs\/heads\//, "");
}

function parseEvent(body, headers) {
  const event = headers["x-gitee-event"] || headers["X-Gitee-Event"] || "";
  const repo = body?.repository?.full_name || null;

  if (event === "Merge Request Hook" && body?.pull_request) {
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

  if (event === "Push Hook" && Array.isArray(body?.commits)) {
    const branch = stripBranch(body.ref);
    const refs = body.commits.map((c) => ({
      kind: "commit",
      number: null,
      sha: c.id || c.sha || null,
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

// Gitee API v5 takes access_token in the query string or the body.
async function postComment(cfg, ref, body) {
  if (!cfg?.token) { console.log("[git:gitee] postComment skipped (no token)"); return; }
  if (!ref?.number) { console.log("[git:gitee] postComment skipped (no PR number)"); return; }
  const base = cfg.baseUrl || API_BASE;
  const url = `${base}/api/v5/repos/${cfg.repo}/pulls/${ref.number}/comments`;
  await safeFetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": "issue-tracker" },
    body: JSON.stringify({ access_token: cfg.token, body }),
  });
}

async function setState(cfg, ref, state) {
  if (!cfg?.token) { console.log("[git:gitee] setState skipped (no token)"); return; }
  if (!ref?.number) { console.log("[git:gitee] setState skipped (no PR number)"); return; }
  const base = cfg.baseUrl || API_BASE;
  // Gitee PR state: open / closed (merging has its own API). merged/closed → closed.
  const giteeState = state === "open" ? "open" : "closed";
  const url = `${base}/api/v5/repos/${cfg.repo}/pulls/${ref.number}`;
  await safeFetch(url, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", "User-Agent": "issue-tracker" },
    body: JSON.stringify({ access_token: cfg.token, state: giteeState }),
  });
}

// Manual branch creation: POST api/v5/repos/{repo}/branches (access_token in the body).
// Requires cfg.token.
async function createBranch(cfg, { name, base } = {}) {
  if (!cfg?.token) { const e = new Error("git token required"); e.statusCode = 400; e.errorCode = "NO_TOKEN"; throw e; }
  const apiBase = cfg.baseUrl || API_BASE;
  const baseBranch = base || cfg.baseBranch || "main";
  const url = `${apiBase}/api/v5/repos/${cfg.repo}/branches`;
  const res = await safeFetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": "issue-tracker" },
    body: JSON.stringify({ refs: baseBranch, branch_name: name, access_token: cfg.token }),
  });
  if (!res.ok) { const e = new Error(`gitee create branch failed (${res.status})`); e.statusCode = 502; e.errorCode = "GIT_BRANCH_FAILED"; throw e; }
  const json = await res.json().catch(() => null);
  return { name, url: json?.html_url || null };
}

module.exports = { verifyWebhook, parseEvent, postComment, setState, createBranch };
