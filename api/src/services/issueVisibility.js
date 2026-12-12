// Row-level visibility for confidential projects.
//
// Rules (applied only when the project has confidential=true):
//   - master / platform_admin / org owner·admin  → everything
//   - leader                                     → issues reported by members of the same team (teamId)
//   - everyone else                              → only issues they reported themselves (reporterId)
// Projects with confidential=false are not filtered at all (existing behavior is fully preserved).
//
// Server-enforced only. Client-side filtering is a UX aid and is never trusted.
// Issues carry no team field, so the leader's team scope is resolved at query time by building
// the set of userIds sharing the same teamId from the user directory (getAllUsers) and matching
// on reporterId — no migration required.

const { effectiveRole, isOrgManager, activeTeamId } = require("../middleware/roleMiddleware");

// req → viewer. { isManager, reporterIds: Set|null, userId }
//   isManager=true  → sees everything (reporterIds is ignored)
//   reporterIds Set → in confidential projects, only issues whose reporterId is in this set
async function buildViewer(req) {
  const userId = (req.currentUser && (req.currentUser.userId || req.currentUser.UserID)) || (req.user && req.user.sub) || null;
  if (isOrgManager(req)) return { isManager: true, reporterIds: null, userId };

  const reporterIds = new Set(userId ? [userId] : []);
  if (effectiveRole(req) === "leader") {
    try {
      const users = await require("./authService").getAllUsers(req.activeOrgId);
      const me = (users || []).find(u => (u.userId || u.id) === userId);
      const teamId = (me && me.teamId) || activeTeamId(req) || "";
      if (teamId) {
        for (const u of users) {
          const uid = u.userId || u.id;
          if (uid && (u.teamId || "") === teamId) reporterIds.add(uid);
        }
      }
    } catch (err) {
      console.error("buildViewer(leader team) 실패:", err && err.message);
      // On failure fall back to own issues only (fail-closed) — under-exposing beats leaking.
    }
  }
  return { isManager: false, reporterIds, userId };
}

// Whether a single issue is visible to the viewer. confidentialProjectIds is a Set of
// confidential project ids.
function canView(issue, viewer, confidentialProjectIds) {
  if (!viewer || viewer.isManager) return true;
  if (!confidentialProjectIds || !confidentialProjectIds.has || !confidentialProjectIds.has(issue.projectId)) return true;
  return viewer.reporterIds.has(issue.reporterId);
}

// Remove the confidential-project issues the viewer may not see from an issue array.
function filterIssues(issues, viewer, confidentialProjectIds) {
  if (!Array.isArray(issues)) return issues;
  if (!viewer || viewer.isManager) return issues;
  if (!confidentialProjectIds || (confidentialProjectIds.size !== undefined && confidentialProjectIds.size === 0)) return issues;
  const set = confidentialProjectIds instanceof Set ? confidentialProjectIds : new Set(confidentialProjectIds || []);
  if (!set.size) return issues;
  return issues.filter(i => canView(i, viewer, set));
}

// ---------------------------------------------------------------------------
// Edit/delete rights on a single issue (IST-72, IST-95). Viewing stays as above; this decides who
// may change or remove an issue they can already see.
//
//   org manager (master / platform_admin / org owner·admin) → edit + delete every issue
//   any member of the project's team (project.teamId)       → edit every issue in that project
//   leader of the project's team                            → also delete every issue in that project
//   assignee (main or secondary) or reporter               → edit + delete that issue
// In a confidential project a relation alone is not enough once the project is closed to its team:
// the assignee/reporter must also belong to the project's team. The one exception is the reporter,
// who may still edit their own report — it is the only issue an off-team member sees there, and a
// report its author cannot correct is of no use to the team either. Deleting it stays with the team,
// because that also removes sub-issues the reporter cannot see.
// Team members may take over and reschedule each other's issues (IST-95), but deleting someone
// else's issue — which also removes its sub-issues — stays with the leader.
// Comments, sub-issues, reactions and suggestions are deliberately not gated by this.

function idList(v) {
  if (Array.isArray(v)) return v.filter(Boolean);
  return v ? [v] : [];
}

// req → editor. Synchronous: everything comes from the active membership.
function buildEditor(req) {
  const userId = (req.currentUser && (req.currentUser.userId || req.currentUser.UserID)) || (req.user && req.user.sub) || null;
  return {
    isManager: isOrgManager(req),
    isLeader: effectiveRole(req) === "leader",
    teamId: activeTeamId(req) || "",
    userId,
  };
}

function canModify(issue, editor, project, action) {
  if (!issue || !editor) return false;
  if (editor.isManager) return true;
  const uid = editor.userId;
  if (!uid) return false;
  const projectTeamId = (project && project.teamId) || "";
  const onProjectTeam = !!projectTeamId && editor.teamId === projectTeamId;
  if (onProjectTeam && (action === "edit" || editor.isLeader)) return true;
  const related = issue.reporterId === uid
    || idList(issue.assigneeId).includes(uid)
    || idList(issue.assigneeIds).includes(uid);
  if (!related) return false;
  if (project && project.confidential) return onProjectTeam || (action === "edit" && issue.reporterId === uid);
  return true;
}

const canEdit = (issue, editor, project) => canModify(issue, editor, project, "edit");
const canDelete = (issue, editor, project) => canModify(issue, editor, project, "delete");

// A view-only user may still watch or unwatch: a patch that touches nothing but watcherIds and
// changes the list by exactly the caller's own id.
function isSelfWatchToggle(oldIssue, patch, userId) {
  if (!patch || !userId) return false;
  const keys = Object.keys(patch).filter(k => k !== "projectId" || patch.projectId !== oldIssue.projectId);
  if (keys.length !== 1 || keys[0] !== "watcherIds" || !Array.isArray(patch.watcherIds)) return false;
  const before = new Set(idList(oldIssue.watcherIds));
  const after = new Set(patch.watcherIds.filter(Boolean));
  const changed = [...before].filter(x => !after.has(x)).concat([...after].filter(x => !before.has(x)));
  return changed.length === 1 && changed[0] === userId;
}

// Throws 403 when the caller may not edit the issue — or 404 when they may not even see it, so
// that a denied write does not confirm a hidden confidential issue exists.
async function assertCanEdit(req, issue, action = "edit") {
  if (!issue) return;
  const editor = buildEditor(req);
  if (editor.isManager) return;
  const svc = require("./issueManagerService"); // lazy: issueManagerService is heavy and imports widely
  const project = await svc.getProject(issue.projectId);
  if (canModify(issue, editor, project, action)) return;
  const { t, resolveRequestLocale } = require("../i18n");
  const locale = resolveRequestLocale(req);
  if (project && project.confidential) {
    const viewer = await buildViewer(req);
    if (!canView(issue, viewer, new Set([issue.projectId]))) {
      const e = new Error(t("errors.issue.not_found", locale)); e.statusCode = 404; throw e;
    }
  }
  const e = new Error(t("errors.issue.edit_forbidden", locale));
  e.statusCode = 403; e.errorCode = "ISSUE_EDIT_FORBIDDEN";
  throw e;
}

// Route form for /issues/:projectId/:issueId/*. A missing issue passes through so the handler
// answers its own 404.
function issueGuard(action) {
  return (req, res, next) => {
    const { projectId, issueId } = req.params || {};
    if (!projectId || !issueId) return next();
    require("./issueManagerService").getIssue(projectId, issueId)
      .then(issue => assertCanEdit(req, issue, action))
      .then(() => next())
      .catch(next);
  };
}
const requireIssueEdit = issueGuard("edit");
const requireIssueDelete = issueGuard("delete");

module.exports = { buildViewer, canView, filterIssues, buildEditor, canEdit, canDelete, isSelfWatchToggle, assertCanEdit, requireIssueEdit, requireIssueDelete };
