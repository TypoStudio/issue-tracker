// Azure DevOps provider adapter (Service Hooks).
// - verifyWebhook: not HMAC — Service Hooks use Basic Auth. Decode
//   Authorization: Basic base64(user:secret) and compare password === secret timing-safely.
//   Returns false when the header or the secret is missing.
// - parseEvent: maps body.eventType → git.pullrequest.* / git.push. The payload sits under resource.
// - postComment: best-effort Azure REST (PR threads, PAT) — a no-op without cfg.token.

const crypto = require("crypto");
const { extractCloses } = require("../keywords");
const { safeFetch } = require("../../../utils/outboundGuard");

function verifyWebhook(headers, rawBody, secret) {
  if (!secret) return false;
  const auth = headers["authorization"] || headers["Authorization"];
  if (!auth || !/^Basic\s+/i.test(auth)) return false;
  let decoded;
  try {
    decoded = Buffer.from(auth.replace(/^Basic\s+/i, ""), "base64").toString("utf8");
  } catch (_e) {
    return false;
  }
  const idx = decoded.indexOf(":");
  const password = idx >= 0 ? decoded.slice(idx + 1) : "";
  const a = Buffer.from(password);
  const b = Buffer.from(String(secret));
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

// eventType → PR state. "updated" with status abandoned counts as closed.
function prStateForEvent(eventType, resource) {
  if (eventType === "git.pullrequest.merged") return "merged";
  if (eventType === "git.pullrequest.updated" && resource?.status === "abandoned") return "closed";
  if (resource?.status === "completed") return "merged";
  if (resource?.status === "abandoned") return "closed";
  return "open"; // git.pullrequest.created and friends
}

function stripBranch(ref) {
  return String(ref || "").replace(/^refs\/heads\//, "");
}

function parseEvent(body, headers) {
  const eventType = body?.eventType || "";
  const resource = body?.resource || null;
  const repo = resource?.repository?.name || resource?.pullRequest?.repository?.name || null;

  if (eventType.startsWith("git.pullrequest.") && resource) {
    const state = prStateForEvent(eventType, resource);
    const message = resource.description || "";
    const url = resource._links?.web?.href
      || (resource.repository?.url ? `${resource.repository.url}/pullrequest/${resource.pullRequestId}` : null);
    const ref = {
      kind: "pr",
      number: resource.pullRequestId,
      sha: resource.lastMergeSourceCommit?.commitId || null,
      branch: stripBranch(resource.sourceRefName),
      url,
      title: resource.title || null,
      state,
      message,
    };
    return { repo, action: eventType, refs: [ref], closesIssueCodes: extractCloses(`${resource.title || ""}\n${message}`) };
  }

  if (eventType === "git.push" && Array.isArray(resource?.commits)) {
    const refs = resource.commits.map((c) => ({
      kind: "commit",
      number: null,
      sha: c.commitId || null,
      branch: null,
      url: c.url || null,
      title: (c.comment || "").split("\n")[0] || null,
      state: null,
      message: c.comment || "",
    }));
    const closes = resource.commits.flatMap((c) => extractCloses(c.comment || ""));
    return { repo, action: "push", refs, closesIssueCodes: [...new Set(closes)] };
  }

  return { repo, action: eventType || null, refs: [], closesIssueCodes: [] };
}

// Azure DevOps PR thread comment (REST 7.0; a PAT goes in as Basic base64(":"+PAT)).
// Assumes cfg.repo has the form "{organization}/{project}/{repositoryId}".
async function postComment(cfg, ref, body) {
  if (!cfg?.token || !cfg?.baseUrl) { console.log("[git:azuredevops] postComment skipped (no token/baseUrl)"); return; }
  if (!ref?.number) { console.log("[git:azuredevops] postComment skipped (no PR id)"); return; }
  const url = `${cfg.baseUrl}/${cfg.repo}/_apis/git/repositories/${cfg.repo}/pullRequests/${ref.number}/threads?api-version=7.0`;
  const authValue = Buffer.from(`:${cfg.token}`).toString("base64");
  await safeFetch(url, {
    method: "POST",
    headers: {
      "Authorization": `Basic ${authValue}`,
      "Content-Type": "application/json",
      "User-Agent": "issue-tracker",
    },
    body: JSON.stringify({ comments: [{ parentCommentId: 0, content: body, commentType: 1 }], status: 1 }),
  });
}

// An Azure PR state transition (PATCH status) needs org/project context, so this is a
// best-effort no-op.
async function setState(cfg, ref, state) {
  console.log("[git:azuredevops] setState no-op", state, ref?.number);
}

// Branch creation is unsupported: Azure DevOps requires the refs push API
// (oldObjectId 0000… → newObjectId sha), which means looking up the existing commit sha first —
// too much context to carry here. The other six providers implement it; this one reports
// unsupported.
async function createBranch() {
  const e = new Error("azure devops branch creation not supported");
  e.statusCode = 400; e.errorCode = "NOT_SUPPORTED"; throw e;
}

module.exports = { verifyWebhook, parseEvent, postComment, setState, createBranch };
