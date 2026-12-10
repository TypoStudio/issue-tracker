const linkSvc = require("../services/issueLinkService");
const issueSvc = require("../services/issueManagerService");
const visSvc = require("../services/issueVisibility");
const webhookSvc = require("../services/webhookService");
const { assertProjectAccess, assertProjectInActiveOrg } = require("../middleware/roleMiddleware");
const { t, resolveRequestLocale } = require("../i18n");

const RELATION_KO = {
  "blocks": "차단",
  "blocked-by": "차단됨",
  "duplicates": "중복",
  "duplicated-by": "중복 원본",
  "relates-to": "관련",
};

const INVERSE_LABEL = {
  "blocks": "blocked-by",
  "blocked-by": "blocks",
  "duplicates": "duplicated-by",
  "duplicated-by": "duplicates",
  "relates-to": "relates-to",
};

async function appendLinkActivity(projectId, issueId, relation, targetCode, mode, actor) {
  // record in both inline activities and the separate ACTIVITY_TABLE.
  const verb = mode === "linked" ? "추가" : "해제";
  const relKo = RELATION_KO[relation] || relation;
  const targetDesc = targetCode ? ` [${targetCode}]` : "";
  // Display name (falls back to userId). Use the ` (name)` convention shared by other
  // activities so the frontend's cleanDesc strips it and shows the name, not the email.
  const actorLabel = actor?.name || actor?.userId || null;
  const byText = actorLabel ? ` (${actorLabel})` : "";
  const description = `연관 이슈(${relKo})${targetDesc}${verb}${byText}`;

  // ACTIVITY_TABLE (event sourcing)
  issueSvc.recordActivity(projectId, {
    issueId,
    eventType: mode === "linked" ? "issue_linked" : "issue_unlinked",
    actor: actor || null,
    after: { relation, targetCode: targetCode || null },
  }).catch(err => console.error("issue link recordActivity 실패(무시):", err?.message || err));

  // inline activities — so they appear immediately in modal history
  try {
    const issue = await issueSvc.getIssue(projectId, issueId);
    if (!issue) return;
    const acts = Array.isArray(issue.activities) ? [...issue.activities] : [];
    acts.push({
      id: `lnk-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      type: mode === "linked" ? "issue_linked" : "issue_unlinked",
      description,
      params: { relation, targetCode: targetCode || null },
      timestamp: new Date().toISOString(),
      user: actorLabel,
    });
    await issueSvc.updateIssueRaw(projectId, issueId, { activities: acts });
  } catch (err) {
    console.error("issue link 인라인 activity 갱신 실패(무시):", err?.message || err);
  }
}

exports.createLink = async (req, res, next) => {
  try {
    const { projectId, issueId } = req.params;
    let { relation, targetCode, targetProjectId, targetIssueId, externalRef } = req.body || {};

    // if targetCode is given, look it up
    if (targetCode && !targetIssueId) {
      const found = await issueSvc.findIssueByCode(targetCode);
      if (!found) { const e = new Error(t("errors.link.target_issue_not_found", resolveRequestLocale(req), { code: targetCode })); e.statusCode = 404; throw e; }
      targetIssueId = found.issue.id;
      targetProjectId = found.issue.projectId;
      if (!targetCode) targetCode = found.issue.code;
    }

    const actor = req.actor || (req.user ? { userId: req.user.sub, name: req.user.name || null, type: "human" } : null);

    // Source issue — its code is stored on the reverse link record + used in the reverse activity log.
    const srcIssue = await issueSvc.getIssue(projectId, issueId);

    const link = await linkSvc.createLink(
      projectId, issueId,
      { relation, targetCode, targetProjectId, targetIssueId, externalRef, sourceCode: srcIssue?.code },
      actor?.userId,
    );
    // webhook
    webhookSvc.dispatch(projectId, "issue.linked", {
      issueId, relation, targetIssueId: link.targetIssueId, targetProjectId: link.targetProjectId, externalRef: link.externalRef,
    }, actor);

    // activity log (forward direction)
    await appendLinkActivity(projectId, issueId, relation, link.targetCode, "linked", actor);
    // reverse direction (internal links only)
    if (link.targetIssueId && link.targetProjectId) {
      await appendLinkActivity(link.targetProjectId, link.targetIssueId, INVERSE_LABEL[relation] || relation, srcIssue?.code || null, "linked", actor);
    }

    res.status(201).json({ success: true, data: link });
  } catch (e) { next(e); }
};

exports.listLinks = async (req, res, next) => {
  try {
    const { projectId, issueId } = req.params;
    const items = await linkSvc.listLinks(projectId, issueId);
    res.json({ success: true, data: items });
  } catch (e) { next(e); }
};

exports.deleteLink = async (req, res, next) => {
  try {
    const { projectId, issueId, linkId } = req.params;
    const actor = req.actor || (req.user ? { userId: req.user.sub, name: req.user.name || null, type: "human" } : null);
    // capture info before delete (for reverse activity log)
    const existing = await linkSvc.getLink(projectId, issueId, linkId);
    await linkSvc.deleteLink(projectId, issueId, linkId);
    webhookSvc.dispatch(projectId, "issue.unlinked", { issueId, linkId }, actor);

    if (existing) {
      await appendLinkActivity(projectId, issueId, existing.relation, existing.targetCode, "unlinked", actor);
      if (existing.targetIssueId && existing.targetProjectId) {
        const srcIssue = await issueSvc.getIssue(projectId, issueId);
        await appendLinkActivity(existing.targetProjectId, existing.targetIssueId, INVERSE_LABEL[existing.relation] || existing.relation, srcIssue?.code || null, "unlinked", actor);
      }
    }

    res.json({ success: true, message: t("messages.link.deleted", resolveRequestLocale(req)), data: null });
  } catch (e) { next(e); }
};

exports.resolveLink = async (req, res, next) => {
  try {
    const { projectId, issueId, linkId } = req.params;
    await linkSvc.resolveLink(projectId, issueId, linkId);
    res.json({ success: true, message: t("messages.link.resolved", resolveRequestLocale(req)), data: null });
  } catch (e) { next(e); }
};

exports.listBlocked = async (req, res, next) => {
  try {
    const { projectId } = req.query;
    if (!projectId) { const e = new Error(t("errors.link.projectId_required", resolveRequestLocale(req))); e.statusCode = 400; throw e; }
    // Prerequisites: the project membership and org guards (previously unfiltered) plus
    // row-level visibility for confidential projects.
    assertProjectAccess(req, projectId);
    await assertProjectInActiveOrg(req, projectId);
    let issues = await issueSvc.getIssuesByProject(projectId);
    const viewer = await visSvc.buildViewer(req);
    if (!viewer.isManager) {
      issues = visSvc.filterIssues(issues, viewer, await issueSvc.confidentialProjectIdSet(req.activeOrgId));
    }
    const result = [];
    for (const it of issues) {
      const blocked = await linkSvc.computeIsBlocked(projectId, it.id, issueSvc.getIssue);
      if (blocked) result.push({ id: it.id, code: it.code, title: it.title, status: it.status, assigneeId: it.assigneeId, projectId });
    }
    res.json({ success: true, data: result });
  } catch (e) { next(e); }
};
