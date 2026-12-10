// Phase 5-1: Issue Link / Blocker — repo-delegated implementation (Phase 3.5 rewrite)
// All DynamoDB docClient calls replaced with issueLinkRepo delegation.
// orgId is derived internally via getProjectOrgId; public signatures unchanged.

const { getRepos } = require("../repositories");
const crypto = require("crypto");
const { t } = require("../i18n");

// Lazy repo accessor (backend-agnostic: dynamo or postgres).
const issueLinkRepo = () => getRepos().issueLinkRepo;

// Lazy require to avoid circular dependency:
// issueManagerService → (lazy) issueLinkService → (lazy) issueManagerService.
const _issueMgr = () => require("./issueManagerService");
const getProjectOrgId = (projectId) => _issueMgr().getProjectOrgId(projectId);

const RELATIONS = ["blocks", "blocked-by", "duplicates", "duplicated-by", "relates-to"];
const INVERSE = {
  "blocks": "blocked-by",
  "blocked-by": "blocks",
  "duplicates": "duplicated-by",
  "duplicated-by": "duplicates",
  "relates-to": "relates-to",
};

const uuid = () => crypto.randomUUID();
const nowIso = () => new Date().toISOString();

function buildPublic(item) {
  if (!item) return null;
  return {
    id: item.id,
    projectId: item.projectId,
    issueId: item.issueId,
    relation: item.relation,
    targetProjectId: item.targetProjectId || null,
    targetIssueId: item.targetIssueId || null,
    targetCode: item.targetCode || null,
    externalRef: item.externalRef || null,
    resolvedAt: item.resolvedAt || null,
    createdAt: item.createdAt,
    createdBy: item.createdBy || null,
  };
}

async function createLink(projectId, issueId, payload, createdBy) {
  const { relation, targetProjectId, targetIssueId, targetCode, externalRef, sourceCode } = payload || {};
  if (!RELATIONS.includes(relation)) {
    const e = new Error(t("errors.link.invalid_relation", undefined, { relations: RELATIONS.join(", ") })); e.statusCode = 400; throw e;
  }
  const isExternal = !!externalRef && !targetIssueId;
  if (!isExternal) {
    if (!targetIssueId || !targetProjectId) {
      const e = new Error(t("errors.link.internal_targets_required")); e.statusCode = 400; throw e;
    }
    if (targetIssueId === issueId && targetProjectId === projectId) {
      const e = new Error(t("errors.link.self_link")); e.statusCode = 400; throw e;
    }
  }
  if (isExternal && !externalRef.url && !externalRef.note) {
    const e = new Error(t("errors.link.external_ref_required")); e.statusCode = 400; throw e;
  }

  const orgId = await getProjectOrgId(projectId);
  const linkId = uuid();
  const ts = nowIso();

  // Forward (issue → target) domain object
  const forward = {
    id: linkId,
    projectId,
    issueId,
    relation,
    targetProjectId: targetProjectId || null,
    targetIssueId: targetIssueId || null,
    targetCode: targetCode || null,
    externalRef: externalRef || null,
    resolvedAt: null,
    createdAt: ts,
    createdBy: createdBy || null,
  };

  // Inverse (target → issue) domain object — internal links only
  let inverse = null;
  if (!isExternal) {
    inverse = {
      id: linkId,
      projectId: targetProjectId,
      issueId: targetIssueId,
      relation: INVERSE[relation],
      targetProjectId: projectId,
      targetIssueId: issueId,
      // Reverse record points back to source; its targetCode is the source issue code.
      targetCode: sourceCode || null,
      externalRef: null,
      resolvedAt: null,
      createdAt: ts,
      createdBy: createdBy || null,
    };
  }

  const saved = await issueLinkRepo().create(orgId, forward, inverse);
  return buildPublic(saved);
}

async function listLinks(projectId, issueId) {
  const orgId = await getProjectOrgId(projectId);
  const items = await issueLinkRepo().listByIssue(orgId, projectId, issueId);
  const links = items.map(buildPublic);
  // Denormalize the target issue title/status so the UI can render it even when
  // the target issue isn't in the client's lazy-loaded cache (cross-project or
  // simply not fetched). Internal links only; external refs keep note/url.
  await Promise.all(links.map(async (l) => {
    if (!l.targetProjectId || !l.targetIssueId) return;
    try {
      const target = await _issueMgr().getIssue(l.targetProjectId, l.targetIssueId);
      if (target) {
        l.targetTitle = target.title || null;
        l.targetStatus = target.status || null;
        // IST-11: CRM tickets list their development issues with the release they ship in; the id
        // is enough, the client already holds the release list from loadMeta.
        l.targetReleaseId = target.releaseId || null;
        // IST-108: comment count for the row badge; the comment bodies stay out of the response.
        l.targetCommentCount = Array.isArray(target.comments) ? target.comments.length : 0;
      }
    } catch { /* target unreadable/deleted → leave unresolved */ }
  }));
  return links;
}

async function getLink(projectId, issueId, linkId) {
  const orgId = await getProjectOrgId(projectId);
  return (await issueLinkRepo().get(orgId, projectId, issueId, linkId)) || null;
}

async function deleteLink(projectId, issueId, linkId) {
  const orgId = await getProjectOrgId(projectId);
  const link = await issueLinkRepo().get(orgId, projectId, issueId, linkId);
  if (!link) { const e = new Error(t("errors.link.not_found")); e.statusCode = 404; throw e; }
  await issueLinkRepo().delete(orgId, link);
}

async function resolveLink(projectId, issueId, linkId, resolvedAt) {
  const orgId = await getProjectOrgId(projectId);
  const ts = resolvedAt || nowIso();
  await issueLinkRepo().update(orgId, projectId, issueId, linkId, { resolvedAt: ts });
}

// Query all links pointing to a target issue via GSI1 / target index.
// orgId is required (no external callers in current codebase; signature updated for repo compat).
async function findIncomingLinks(orgId, targetIssueId) {
  return issueLinkRepo().listByTarget(orgId, targetIssueId);
}

// Whether the issue is blocked — true if any blocked-by link has an incomplete blocker.
// allowedTargetProjectIds: when given (a Set), only blocked-by links targeting those projects
// count. This stops the public (anonymous) view from leaking whether a private blocker is still
// open, which would otherwise act as a boolean oracle (#11).
async function computeIsBlocked(projectId, issueId, getIssueFn, allowedTargetProjectIds = null) {
  const links = await listLinks(projectId, issueId);
  const blockedBy = links.filter(l => l.relation === "blocked-by");
  for (const l of blockedBy) {
    if (l.externalRef) {
      if (!l.resolvedAt) return true;
      continue;
    }
    if (!l.targetIssueId || !l.targetProjectId) continue;
    if (allowedTargetProjectIds && !allowedTargetProjectIds.has(l.targetProjectId)) continue;
    try {
      const target = await getIssueFn(l.targetProjectId, l.targetIssueId);
      if (target && target.status !== "done") return true;
    } catch { /* ignore */ }
  }
  return false;
}

function summarizeCounts(links) {
  return {
    blocks: links.filter(l => l.relation === "blocks").length,
    blockedBy: links.filter(l => l.relation === "blocked-by").length,
  };
}

module.exports = {
  RELATIONS,
  INVERSE,
  createLink,
  listLinks,
  getLink,
  deleteLink,
  resolveLink,
  findIncomingLinks,
  computeIsBlocked,
  summarizeCounts,
};
