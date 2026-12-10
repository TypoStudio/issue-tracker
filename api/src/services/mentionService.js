// Mention graph — bidirectional index for `[[FON-123]]` patterns
// V2: direct docClient calls replaced by mentionRepo delegation, shared by the dynamo and
// postgres backends. orgId is derived internally; the public signatures are unchanged.
//
// scope: "desc" or "comment#<commentId>"
// fields: targetCode, sourceProjectId, sourceIssueId, sourceCode, scope, createdAt

"use strict";

const { getRepos } = require("../repositories");

// Backend-agnostic lazy accessor.
const mentionRepo = () => getRepos().mentionRepo;

// Lazy require to break the cycle issueManagerService → mentionService → issueManagerService.
const _issueMgr = () => require("./issueManagerService");
const getProjectOrgId = (projectId) => _issueMgr().getProjectOrgId(projectId);

const CODE_RX = /\[\[([A-Z][A-Z0-9]*-\d+(?:-\d+)?)\]\]/g;

function extractCodes(text) {
  if (!text || typeof text !== "string") return [];
  const out = new Set();
  let m;
  while ((m = CODE_RX.exec(text))) out.add(m[1]);
  return [...out];
}

// targetCode (e.g. "FON-123") → prefix → getProjectByPrefix → orgIds[0].
// issueController's listReverseMentions call site does not pass an orgId, so it is derived here.
async function _resolveOrgIdFromCode(targetCode) {
  const prefix = targetCode && targetCode.split("-")[0];
  if (!prefix) return null;
  const project = await _issueMgr().getProjectByPrefix(prefix, null);
  return (project && Array.isArray(project.orgIds) && project.orgIds[0]) || null;
}

async function listReverseMentions(targetCode) {
  const orgId = await _resolveOrgIdFromCode(targetCode);
  if (!orgId) return [];
  const items = await mentionRepo().listReverse(orgId, targetCode);
  return items.map((i) => ({
    sourceProjectId: i.sourceProjectId,
    sourceIssueId: i.sourceIssueId,
    sourceCode: i.sourceCode || null,
    scope: i.scope,
    createdAt: i.createdAt,
  }));
}

async function syncMentions({ sourceProjectId, sourceIssueId, sourceCode, scope, text }) {
  if (!sourceProjectId || !sourceIssueId || !scope) return { added: [], removed: [] };

  const orgId = await getProjectOrgId(sourceProjectId);
  if (!orgId) return { added: [], removed: [], error: "could not resolve orgId" };

  const newCodes = extractCodes(text);
  let existingItems = [];
  try {
    existingItems = await mentionRepo().listFromSource(orgId, sourceProjectId, sourceIssueId, scope);
  } catch (err) {
    console.error("mention sync 조회 실패(무시):", err?.message || err);
    return { added: [], removed: [], error: err?.message };
  }

  const existing = existingItems.map((i) => i.targetCode).filter(Boolean);
  const newSet = new Set(newCodes);
  const oldSet = new Set(existing);
  const toAdd = [...newSet].filter((c) => !oldSet.has(c));
  const toDel = [...oldSet].filter((c) => !newSet.has(c));

  await Promise.all([
    ...toAdd.map((targetCode) =>
      mentionRepo().upsertPair(orgId, {
        sourceProjectId,
        sourceIssueId,
        sourceCode: sourceCode || null,
        targetCode,
        scope,
      })
    ),
    ...toDel.map((targetCode) =>
      mentionRepo().deletePair(orgId, {
        sourceProjectId,
        sourceIssueId,
        targetCode,
        scope,
      })
    ),
  ]);

  return { added: toAdd, removed: toDel };
}

module.exports = {
  extractCodes,
  syncMentions,
  listReverseMentions,
};
