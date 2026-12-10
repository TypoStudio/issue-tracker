// GitLab provider adapter.
// - verifyWebhook: plaintext X-Gitlab-Token == secret
// - parseEvent: merge_request / push events → normalized refs
// - postComment / setState: calls REST v4 (PRIVATE-TOKEN) only when cfg.token is set

const crypto = require("crypto");
const { extractCloses } = require("../keywords");
const { safeFetch } = require("../../../utils/outboundGuard");

const API_BASE = "https://gitlab.com";

function verifyWebhook(headers, rawBody, secret) {
  if (!secret) return false;
  const token = headers["x-gitlab-token"] || headers["X-Gitlab-Token"];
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
  const kind = body?.object_kind || headers["x-gitlab-event"] || "";
  const repo = body?.project?.path_with_namespace || null;

  if (kind === "merge_request" && body?.object_attributes) {
    const mr = body.object_attributes;
    const action = mr.action || null; // open / merge / close / update ...
    const state = mr.state === "merged" ? "merged" : (mr.state === "closed" ? "closed" : "open");
    const message = mr.description || "";
    const ref = {
      kind: "pr",
      number: mr.iid,
      sha: mr.last_commit?.id || null,
      branch: mr.source_branch || null,
      url: mr.url || null,
      title: mr.title || null,
      state,
      message,
    };
    return { repo, action, refs: [ref], closesIssueCodes: extractCloses(`${mr.title || ""}\n${message}`) };
  }

  if (kind === "push" && Array.isArray(body?.commits)) {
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

  return { repo, action: kind || null, refs: [], closesIssueCodes: [] };
}

function authHeaders(cfg) {
  return {
    "PRIVATE-TOKEN": cfg.token,
    "Content-Type": "application/json",
    "User-Agent": "issue-tracker",
  };
}

function projectPath(cfg) {
  return encodeURIComponent(cfg.repo);
}

async function postComment(cfg, ref, body) {
  if (!cfg?.token) { console.log("[git:gitlab] postComment skipped (no token)"); return; }
  if (!ref?.number) { console.log("[git:gitlab] postComment skipped (no MR iid)"); return; }
  const base = cfg.baseUrl || API_BASE;
  const url = `${base}/api/v4/projects/${projectPath(cfg)}/merge_requests/${ref.number}/notes`;
  await safeFetch(url, { method: "POST", headers: authHeaders(cfg), body: JSON.stringify({ body }) });
}

async function setState(cfg, ref, state) {
  if (!cfg?.token) { console.log("[git:gitlab] setState skipped (no token)"); return; }
  if (!ref?.number) { console.log("[git:gitlab] setState skipped (no MR iid)"); return; }
  const base = cfg.baseUrl || API_BASE;
  // GitLab MR state_event: close / reopen (merging has its own API). merged/closed → close.
  const stateEvent = state === "open" ? "reopen" : "close";
  const url = `${base}/api/v4/projects/${projectPath(cfg)}/merge_requests/${ref.number}`;
  await safeFetch(url, { method: "PUT", headers: authHeaders(cfg), body: JSON.stringify({ state_event: stateEvent }) });
}

// Manual branch creation: POST repository/branches?branch=&ref=. Requires cfg.token (PRIVATE-TOKEN).
async function createBranch(cfg, { name, base } = {}) {
  if (!cfg?.token) { const e = new Error("git token required"); e.statusCode = 400; e.errorCode = "NO_TOKEN"; throw e; }
  const apiBase = cfg.baseUrl || API_BASE;
  const baseBranch = base || cfg.baseBranch || "main";
  const url = `${apiBase}/api/v4/projects/${projectPath(cfg)}/repository/branches?branch=${encodeURIComponent(name)}&ref=${encodeURIComponent(baseBranch)}`;
  const res = await safeFetch(url, { method: "POST", headers: authHeaders(cfg) });
  if (!res.ok) { const e = new Error(`gitlab create branch failed (${res.status})`); e.statusCode = 502; e.errorCode = "GIT_BRANCH_FAILED"; throw e; }
  const json = await res.json().catch(() => null);
  return { name, url: json?.web_url || null };
}

module.exports = { verifyWebhook, parseEvent, postComment, setState, createBranch };
