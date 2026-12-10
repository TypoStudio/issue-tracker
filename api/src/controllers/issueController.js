const svc = require("../services/issueManagerService");
const historySvc = require("../services/issueHistoryService");
const visSvc = require("../services/issueVisibility");
const notiSvc = require("../services/notificationService");
const authSvc = require("../services/authService");
const linkSvc = require("../services/issueLinkService");
const crmEscalateSvc = require("../services/crmEscalateService");
const customFieldSvc = require("../services/customFieldService");
const writeGuard = require("../services/issueWriteGuard");
const privacy = require("../services/privacyAudit");
const { notifyPersonalCard } = require("../services/googleChatService");
const { stripHtml } = require("../utils/stripHtml");
const { decodeEscapedHtml } = require("../utils/decodeEscapedHtml");
const { formatWorkTime } = require("../utils/workTime");
const { getUserScope, assertProjectAccess, assertProjectInActiveOrg } = require("../middleware/roleMiddleware");
const { josa } = require("es-hangul");
const { t, resolveRequestLocale } = require("../i18n");

// The set of project ids reachable from the active org (req.activeOrgId) — member projects plus legacy global ones.
// Without req.activeOrgId (unknown org, or single-tenant) it returns null and no org scope applies.
async function getActiveOrgAllowedIds(req) {
  if (!req.activeOrgId) return null;
  return await svc.getActiveOrgProjectIds(req.activeOrgId);
}

// Returns the allowed projectIds, ANDing the user's permission scope with the active-org scope.
// The org scope applies even to unrestricted users (master/leader).
// Returns the array of allowed ids — empty means nothing is reachable — or null when both org and permissions are unrestricted, meaning everything.
async function combinedAllowedProjectIds(req) {
  // Multi-tenant with an unresolved active org (softOrgContext.noActiveOrg): deny rather than falling through to legacy global access.
  if (req.noActiveOrg) return [];
  const scope = getUserScope(req);
  const orgIds = await getActiveOrgAllowedIds(req);
  const userIds = scope.unrestricted ? null : new Set(scope.projectIds || []);
  if (orgIds === null && userIds === null) return null; // both unrestricted
  if (orgIds === null) return [...userIds];             // org unrestricted, permissions restricted
  if (userIds === null) return orgIds;                  // permissions unrestricted, org restricted
  return orgIds.filter(id => userIds.has(id));           // both restricted — intersect
}

// Regular users can only query their own projectIds. master/leader: unrestricted.
// If projectId is specified in the query, only the intersection with user.projectIds passes.
// Also ANDed with the active-org scope.
async function applyProjectScope(req, projectIdQuery) {
  const allowed = await combinedAllowedProjectIds(req);
  if (allowed === null) return projectIdQuery; // unrestricted — pass through
  const allowSet = new Set(allowed);
  if (!allowSet.size) return "__deny__"; // no reachable project
  if (!projectIdQuery) return allowed.join(",");
  const requested = String(projectIdQuery).split(",").map(s => s.trim()).filter(Boolean);
  const intersect = requested.filter(id => allowSet.has(id));
  return intersect.length ? intersect.join(",") : "__deny__";
}

// assertProjectInActiveOrg moved to roleMiddleware, shared with the requireProjectInActiveOrg route middleware.
// The controller still calls it directly to re-validate actualProjectId and newProjectId on moves and fallbacks.

// Row-level visibility for confidential projects, enforced server-side. Builds the post-processing filter used by array-returning paths.
// Managers, and anyone when there are no confidential projects, get a passthrough at zero cost. Returns { viewer, filter }.
async function visibilityGate(req) {
  const viewer = await visSvc.buildViewer(req);
  if (viewer.isManager) return { viewer, filter: (a) => a };
  const conf = await svc.confidentialProjectIdSet(req.activeOrgId);
  if (!conf.size) return { viewer, filter: (a) => a };
  return { viewer, filter: (issues) => visSvc.filterIssues(issues, viewer, conf) };
}

// Whether a single issue is visible to the caller. If not, it answers 404 like a missing issue, hiding its existence.
async function ensureIssueVisible(req, issue) {
  if (!issue) return;
  const viewer = await visSvc.buildViewer(req);
  if (viewer.isManager) return;
  const conf = await svc.confidentialProjectIdSet(req.activeOrgId);
  if (!visSvc.canView(issue, viewer, conf)) {
    const e = new Error(t("errors.issue.not_found", resolveRequestLocale(req))); e.statusCode = 404; throw e;
  }
}

exports.getAllIssues = async (req, res, next) => {
  try {
    let issues = await svc.getAllIssues(req.activeOrgId);
    const allowed = await combinedAllowedProjectIds(req);
    if (allowed !== null) {
      const ids = new Set(allowed);
      issues = issues.filter(i => ids.has(i.projectId));
    }
    const { filter } = await visibilityGate(req);
    res.json({ success: true, data: filter(issues) });
  } catch (e) { next(e); }
};

exports.getIssuesByProject = async (req, res, next) => {
  try {
    const { all, limit, cursor, page, pageSize, keyword, assigneeId, type, priority, status, resolution, tag, releaseId, startAfter, startBefore, endAfter, endBefore, createdAfter, createdBefore, periodFrom, periodTo, parentId, includeSubIssues, sortBy, sortOrder, since, updatedBefore, reporterId, accountId, channel, receptionType, serviceType, resolutionMethod, categoryMajor, misjudged, q } = req.query;

    const { viewer, filter } = await visibilityGate(req);

    // return full array (bulk load for dashboard/gantt/calendar etc.)
    if (all === "true" || all === "1") {
      const issues = await svc.getIssuesByProject(req.params.projectId);
      return res.json({ success: true, data: filter(issues) });
    }

    // cursor-based (backwards compatible)
    if (limit || cursor) {
      const result = await svc.getIssuesByProjectPaged(req.params.projectId, parseInt(limit) || 20, cursor || null, { slim: true });
      return res.json({ success: true, data: filter(result.items), nextCursor: result.nextKey });
    }

    // default: page-based (same filters/sorting as frontend issue list)
    let filters = {
      page, pageSize, keyword, assigneeId, type, priority, status, resolution, tag, releaseId, startAfter, startBefore, endAfter, endBefore, createdAfter, createdBefore, periodFrom, periodTo, parentId, includeSubIssues, sortBy, sortOrder, since, updatedBefore, reporterId, accountId, channel, receptionType, serviceType, resolutionMethod, categoryMajor, misjudged,
    };
    // Phase 6-3: q DSL → merge into explicit filters (q takes priority).
    if (q) {
      const { parseQ } = require("../services/queryDslParser");
      filters = { ...filters, ...parseQ(q, { currentUserId: req.user?.sub }) };
    }
    // Confidential-project visibility: the service filters before paging, with the viewer injected, so pagination stays consistent.
    filters.viewer = viewer;
    filters.orgId = req.activeOrgId;
    const result = await svc.getFilteredIssuesByProject(req.params.projectId, filters);
    return res.json({ success: true, data: result });
  } catch (e) { next(e); }
};

exports.searchIssues = async (req, res, next) => {
  try {
    const { page, pageSize, keyword, issueNumber, assigneeId, type, priority, status, resolution, tag, projectId, releaseId, startAfter, startBefore, endAfter, endBefore, createdAfter, createdBefore, periodFrom, periodTo, parentId, includeSubIssues, sortBy, sortOrder, since, updatedBefore, q, activityUserName, full, reporterId, participantId, accountId, channel, receptionType, serviceType, resolutionMethod, categoryMajor, misjudged } = req.query;
    let opts = { page, pageSize, cursor: req.query.cursor, keyword, issueNumber, assigneeId, type, priority, status, resolution, tag, projectId, releaseId, startAfter, startBefore, endAfter, endBefore, createdAfter, createdBefore, periodFrom, periodTo, parentId, includeSubIssues, sortBy, sortOrder, since, updatedBefore, activityUserName, full, reporterId, participantId, accountId, channel, receptionType, serviceType, resolutionMethod, categoryMajor, misjudged };
    // Phase 6-3: q DSL → merge into explicit filters (q takes priority; falls back to individual fields)
    if (q) {
      const { parseQ } = require("../services/queryDslParser");
      const parsed = parseQ(q, { currentUserId: req.user?.sub });
      opts = { ...opts, ...parsed };
    }
    // auto-apply the user permission scope ANDed with the active-org scope
    const scoped = await applyProjectScope(req, opts.projectId);
    if (scoped === "__deny__") {
      return res.json({ success: true, data: { items: [], page: 1, pageSize: opts.pageSize || 20, total: 0, totalPages: 0 } });
    }
    opts.projectId = scoped;
    opts.orgId = req.activeOrgId;
    opts.viewer = await visSvc.buildViewer(req); // confidential-project visibility, filtered before paging
    const result = await svc.searchIssues(opts);
    return res.json({ success: true, data: result });
  } catch (e) { next(e); }
};

// ISS-23: exports the issue list to xlsx under the current search filters, using the same filters and scope as searchIssues.
exports.exportIssues = async (req, res, next) => {
  try {
    // The workbook carries assignee and reporter names, and for support projects a whole customer
    // ticket history, so the download needs a reason on record before a single row is built.
    const exportReason = privacy.requireReason(req.query.reason, resolveRequestLocale(req));
    const { keyword, assigneeId, type, priority, status, resolution, tag, projectId, releaseId, startAfter, startBefore, endAfter, endBefore, createdAfter, createdBefore, periodFrom, periodTo, parentId, includeSubIssues, sortBy, sortOrder, since, updatedBefore, q, reporterId, participantId, accountId, channel, receptionType, serviceType, resolutionMethod, categoryMajor, misjudged } = req.query;
    let opts = { keyword, assigneeId, type, priority, status, resolution, tag, projectId, releaseId, startAfter, startBefore, endAfter, endBefore, createdAfter, createdBefore, periodFrom, periodTo, parentId, includeSubIssues, sortBy, sortOrder, since, updatedBefore, reporterId, participantId, accountId, channel, receptionType, serviceType, resolutionMethod, categoryMajor, misjudged };
    if (q) {
      const { parseQ } = require("../services/queryDslParser");
      opts = { ...opts, ...parseQ(q, { currentUserId: req.user?.sub }) };
    }
    const scoped = await applyProjectScope(req, opts.projectId);
    opts.orgId = req.activeOrgId;
    opts.viewer = await visSvc.buildViewer(req); // confidential-project visibility, so the export cannot leak

    // Collect the whole result set in pages of 500, with a safety ceiling of 100,000 rows.
    const items = [];
    if (scoped !== "__deny__") {
      opts.projectId = scoped;
      let page = 1, totalPages = 1;
      do {
        const r = await svc.searchIssues({ ...opts, page, pageSize: 500 });
        items.push(...r.items);
        totalPages = r.totalPages;
        page++;
      } while (page <= totalPages && page <= 200);
    }

    // Label and name resolvers, so the export shows human-readable values rather than raw keys.
    const orgId = req.activeOrgId;
    const locale = resolveRequestLocale(req);
    const [projects, statusOpts, typeOpts, users, releases] = await Promise.all([
      svc.getProjects(orgId).catch(() => []),
      svc.getStatusOptions(orgId).catch(() => []),
      svc.getTypeOptions(orgId).catch(() => []),
      authSvc.getAllUsers(orgId).catch(() => []),
      svc.getAllReleases(orgId).catch(() => []),
    ]);
    const projName = new Map((projects || []).map(p => [p.id, p.name]));
    const statusLabel = new Map((statusOpts || []).map(s => [s.key, s.label || s.key]));
    const typeLabel = new Map((typeOpts || []).map(x => [x.key, x.label || x.key]));
    const releaseName = new Map((releases || []).map(r => [r.id, r.code || r.title || r.id]));
    const userName = new Map();
    for (const u of (users || [])) { const uid = u.userId || u.id; if (uid) userName.set(uid, u.name || uid); }
    // Priority is an enum rather than an org setting, so it resolves through the request locale's priority.* strings, falling back to the raw key.
    const prioLabel = (p) => {
      if (!p) return "";
      const l = t(`priority.${p}`, locale);
      return l === `priority.${p}` ? p : l;
    };
    const nm = (id) => (id ? (userName.get(id) || id) : "");
    const assigneesOf = (it) => {
      const ids = (Array.isArray(it.assigneeIds) && it.assigneeIds.length) ? it.assigneeIds : (it.assigneeId ? [it.assigneeId] : []);
      return ids.map(nm).filter(Boolean).join(", ");
    };
    const dt = (v) => (v ? String(v).slice(0, 16).replace("T", " ") : "");

    const ExcelJS = require("exceljs");
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("issues");
    ws.columns = [
      { header: "코드", key: "code", width: 14 },
      { header: "제목", key: "title", width: 50 },
      { header: "유형", key: "type", width: 12 },
      { header: "상태", key: "status", width: 14 },
      { header: "우선순위", key: "priority", width: 10 },
      { header: "담당자", key: "assignee", width: 22 },
      { header: "보고자", key: "reporter", width: 16 },
      { header: "시작일", key: "start", width: 12 },
      { header: "마감일", key: "end", width: 12 },
      { header: "생성일", key: "created", width: 18 },
      { header: "수정일", key: "updated", width: 18 },
      { header: "태그", key: "tags", width: 20 },
      { header: "프로젝트", key: "project", width: 16 },
      { header: "배포", key: "release", width: 16 },
    ];
    ws.getRow(1).font = { bold: true };
    for (const it of items) {
      ws.addRow({
        code: it.code || "",
        title: it.title || "",
        type: typeLabel.get(it.type) || it.type || "",
        status: statusLabel.get(it.status) || it.status || "",
        priority: prioLabel(it.priority),
        assignee: assigneesOf(it),
        reporter: nm(it.reporterId),
        start: it.startDate || "",
        end: it.endDate || "",
        created: dt(it.createdAt),
        updated: dt(it.updatedAt),
        tags: Array.isArray(it.tags) ? it.tags.join(", ") : "",
        project: projName.get(it.projectId) || "",
        release: it.releaseId ? (releaseName.get(it.releaseId) || it.releaseId) : "",
      });
    }

    privacy.recordAccess(req, "privacy.exported", {
      reason: exportReason, scope: "issues_xlsx", rowCount: items.length,
      filters: { projectId: req.query.projectId || null, accountId: req.query.accountId || null, q: req.query.q || null },
    });

    const buf = await wb.xlsx.writeBuffer();
    const fname = `issues_${new Date().toISOString().slice(0, 10)}.xlsx`;
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", `attachment; filename="${fname}"`);
    return res.end(Buffer.from(buf));
  } catch (e) { next(e); }
};

exports.getAllTags = async (req, res, next) => {
  try {
    const allowed = await combinedAllowedProjectIds(req);
    const tags = await svc.getAllTags(allowed, await visSvc.buildViewer(req));
    return res.json({ success: true, data: tags });
  } catch (e) { next(e); }
};

exports.getTagsWithCount = async (req, res, next) => {
  try {
    const allowed = await combinedAllowedProjectIds(req);
    const tags = await svc.getTagsWithCount(allowed, await visSvc.buildViewer(req));
    return res.json({ success: true, data: tags });
  } catch (e) { next(e); }
};

exports.deleteTag = async (req, res, next) => {
  try {
    const { name } = req.params;
    if (!name) return res.status(400).json({ success: false, message: t("errors.issue.tag_name_required", resolveRequestLocale(req)) });
    const allowed = await combinedAllowedProjectIds(req);
    const updated = await svc.deleteTag(decodeURIComponent(name), allowed);
    return res.json({ success: true, data: { updated } });
  } catch (e) { next(e); }
};

exports.getDashboardStats = async (req, res, next) => {
  try {
    const { teamId, periodFrom, periodTo } = req.query;
    // Allowed projects, ANDing permissions with the org scope (null means everything)
    const projectIdScope = await combinedAllowedProjectIds(req);
    const stats = await svc.getDashboardStats({ teamId, projectIdScope, orgId: req.activeOrgId, periodFrom, periodTo, viewer: await visSvc.buildViewer(req) });
    return res.json({ success: true, data: stats });
  } catch (e) { next(e); }
};

// My due-soon issues across every org I actively belong to (IST-112). The rest of the dashboard
// stays scoped to the active org; this list alone spans orgs, one assignee-index query per org.
// Each org is evaluated as if it were the active one — its own role, project scope and confidential
// rules — so nothing becomes visible here that the org's own screens would hide.
const MY_DUE_SOON_LIMIT = 20;
exports.getMyDueSoon = async (req, res, next) => {
  try {
    const userId = req.currentUser && (req.currentUser.UserID || req.currentUser.userId);
    if (!userId) return res.json({ success: true, data: [] });
    // Withdrawn memberships and deleted orgs are already excluded here.
    let orgs = await require("../services/orgService").listOrgsForUser(userId);
    // Single-tenant or membership-less deployments: fall back to the active org alone.
    if (!orgs.length && req.activeOrgId) orgs = [{ orgId: req.activeOrgId, name: "", slug: "" }];
    const isPlatformAdmin = req.currentUser.platformRole === "platform_admin";
    const isGlobalMaster = req.currentUser.userRole === "master";

    const perOrg = await Promise.all(orgs.map(async (o) => {
      try {
        // A request-shaped stand-in for this org, because the role/visibility helpers read one.
        // projectIds is re-expanded with this org's team-owned and team-less projects, mirroring
        // softOrgContext.expandTeamAccess (which only expanded the active org).
        const user = { ...req.currentUser };
        if (!isGlobalMaster && !isPlatformAdmin) {
          const projects = await svc.getProjects(o.orgId);
          const extra = (projects || []).filter(p => !p.teamId || (user.teamId && p.teamId === user.teamId)).map(p => p.id);
          user.projectIds = [...new Set([...(Array.isArray(user.projectIds) ? user.projectIds : []), ...extra])];
        }
        const asReq = { currentUser: user, user: req.user, activeOrgId: o.orgId };
        const projectIdScope = await combinedAllowedProjectIds(asReq);
        const items = await svc.getMyDueSoon({ userId, orgId: o.orgId, projectIdScope, viewer: await visSvc.buildViewer(asReq) });
        return items.map(i => ({ ...i, orgId: o.orgId, orgName: o.name || o.slug || "", orgSlug: o.slug || "" }));
      } catch (err) {
        // One unreachable org must not empty the whole panel.
        console.error(`[my-due-soon] org ${o.orgId} failed:`, err && err.message);
        return [];
      }
    }));
    const data = perOrg.flat()
      .sort((a, b) => String(a.endDate).localeCompare(String(b.endDate)))
      .slice(0, MY_DUE_SOON_LIMIT);
    return res.json({ success: true, data });
  } catch (e) { next(e); }
};

// Per-assignee open workload (IST-59): ?userIds=a,b and/or ?teamId= (or ?teamName=), optional from/to (YYYY-MM-DD) and excludeIssueId.
// A team expands to its active (non-withdrawn) human members. Explicit userIds outside the active org are dropped.
const WORKLOAD_MAX_USERS = 50;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
exports.getWorkload = async (req, res, next) => {
  try {
    const locale = resolveRequestLocale(req);
    const fail = (status, key, vars) => { const e = new Error(t(key, locale, vars)); e.statusCode = status; return e; };
    const { teamId, teamName, from, to, excludeIssueId } = req.query;
    const userIds = String(req.query.userIds || "").split(",").map(s => s.trim()).filter(Boolean);
    if (!userIds.length && !teamId && !teamName) throw fail(400, "errors.workload.target_required");
    if ((from && !ISO_DATE_RE.test(from)) || (to && !ISO_DATE_RE.test(to))) throw fail(400, "errors.workload.invalid_date");

    const directory = await authSvc.getAllUsers(req.activeOrgId);
    const byId = new Map(directory.map(u => [u.userId, u]));
    let team = null;
    const targetIds = userIds.filter(id => byId.has(id));
    if (teamId || teamName) {
      const teams = await svc.getTeams(req.activeOrgId);
      const wanted = String(teamName || "").trim().toLowerCase();
      team = teamId
        ? teams.find(tm => tm.id === teamId)
        : teams.find(tm => String(tm.name || "").trim().toLowerCase() === wanted);
      if (!team) throw fail(404, "errors.team.not_found");
      for (const u of directory) {
        if (u.teamId === team.id && !u.withdrawn && u.actorType === "human") targetIds.push(u.userId);
      }
    }
    const ids = [...new Set(targetIds)];
    if (ids.length > WORKLOAD_MAX_USERS) throw fail(400, "errors.workload.too_many_users", { max: WORKLOAD_MAX_USERS });

    const workloads = await svc.getWorkload({
      userIds: ids,
      orgId: req.activeOrgId,
      projectIdScope: await combinedAllowedProjectIds(req),
      viewer: await visSvc.buildViewer(req),
      from: from || null,
      to: to || null,
      excludeIssueId: excludeIssueId || null,
    });
    const users = workloads.map(w => ({ userId: w.userId, name: byId.get(w.userId)?.name || null, ...w }));
    return res.json({ success: true, data: { team: team ? { id: team.id, name: team.name } : null, users } });
  } catch (e) { next(e); }
};

// CRM KPIs (§3.3): ?projectId=<id>&month=YYYY-MM. Without month it uses the current one.
exports.getCrmStats = async (req, res, next) => {
  try {
    const { projectId, month } = req.query;
    if (!projectId) { const e = new Error(t("errors.link.projectId_required", resolveRequestLocale(req))); e.statusCode = 400; throw e; }
    // Prevents cross-tenant IDOR by restricting to projects the active org can reach (null means no restriction).
    const scope = await combinedAllowedProjectIds(req);
    if (Array.isArray(scope) && !scope.includes(projectId)) { const e = new Error(t("errors.role.project_access_denied", resolveRequestLocale(req))); e.statusCode = 403; throw e; }
    const data = await svc.computeCrmStats(projectId, month, req.activeOrgId, await visSvc.buildViewer(req));
    return res.json({ success: true, data });
  } catch (e) { next(e); }
};

// sidebar-only lightweight stats: my(todo/doing/dueSoon/overdue) + projects[] based on current user
exports.getSidebarStats = async (req, res, next) => {
  try {
    const projectIdScope = await combinedAllowedProjectIds(req);
    const userId = req.actor && req.actor.userId;
    const stats = await svc.getSidebarStats({ userId, projectIdScope, orgId: req.activeOrgId, viewer: await visSvc.buildViewer(req) });
    return res.json({ success: true, data: stats });
  } catch (e) { next(e); }
};

exports.getIssueByCode = async (req, res, next) => {
  try {
    const code = req.params.code;
    const found = await svc.findIssueByCode(code, req.activeOrgId);
    if (!found) { const e = new Error(t("errors.issue.not_found", resolveRequestLocale(req))); e.statusCode = 404; throw e; }
    await ensureIssueVisible(req, found.issue); // blocks reading a confidential issue by guessing its code
    return res.json({ success: true, data: found.issue });
  } catch (e) { next(e); }
};

// `[[CODE]]` back-references — list of places that mention this issue.
exports.getIssueMentions = async (req, res, next) => {
  try {
    const code = req.params.code;
    const mentionSvc = require("../services/mentionService");
    const items = await mentionSvc.listReverseMentions(code);
    return res.json({ success: true, data: items });
  } catch (e) { next(e); }
};

exports.getIssuesByAssignee = async (req, res, next) => {
  try {
    const scope = getUserScope(req);
    const targetId = req.params.assigneeId;
    // only master/leader can query another user's issues
    if (!scope.unrestricted && targetId !== scope.userId) {
      const e = new Error(t("errors.issue.forbidden", resolveRequestLocale(req))); e.statusCode = 403; e.errorCode = "FORBIDDEN"; throw e;
    }
    let issues = await svc.getIssuesByAssignee(targetId, req.activeOrgId);
    const allowed = await combinedAllowedProjectIds(req);
    if (allowed !== null) {
      const ids = new Set(allowed);
      issues = issues.filter(i => ids.has(i.projectId));
    }
    const { filter } = await visibilityGate(req);
    res.json({ success: true, data: filter(issues) });
  } catch (e) { next(e); }
};

exports.getIssue = async (req, res, next) => {
  try {
    await assertProjectInActiveOrg(req, req.params.projectId);
    const issue = await svc.getIssue(req.params.projectId, req.params.issueId);
    if (!issue) { const e = new Error(t("errors.issue.not_found", resolveRequestLocale(req))); e.statusCode = 404; throw e; }
    await ensureIssueVisible(req, issue); // blocks reading a single confidential issue
    // Phase 5-1: attach links + isBlocked
    const links = await linkSvc.listLinks(req.params.projectId, req.params.issueId);
    const isBlocked = await linkSvc.computeIsBlocked(req.params.projectId, req.params.issueId, svc.getIssue);
    const counts = linkSvc.summarizeCounts(links);
    let comments = issue.comments;
    if (Array.isArray(comments) && req.actor?.type === "agent") {
      comments = comments.filter(c => c.agentVisible !== false);
    }
    res.json({ success: true, data: { ...issue, comments, links, isBlocked, blockedByCount: counts.blockedBy, blocksCount: counts.blocks } });
  } catch (e) { next(e); }
};

// Replaces the body's editorImageKeys with the checked list; the claims are consumed here and never stored.
async function applyEditorImageKeys(req, target, existing) {
  const claims = target.editorImageClaims;
  delete target.editorImageClaims;
  if (!("editorImageKeys" in target)) return;
  target.editorImageKeys = await writeGuard.resolveEditorImageKeys(target.editorImageKeys, existing, claims, { userId: req.user?.sub, orgId: req.activeOrgId });
}

// IST-65 — see workloadService.gateForApi. Shared by create and update.
async function workloadGate(req, draft, changedKeys, confirm, actorName) {
  const allowed = await combinedAllowedProjectIds(req);
  const canSee = Array.isArray(allowed) ? (i) => allowed.includes(i.projectId) : null;
  return require("../services/workloadService").gateForApi({ orgId: req.activeOrgId, actor: req.actor, draft, changedKeys, confirm, canSee, actorName });
}

exports.createIssue = async (req, res, next) => {
  try {
    req.body = writeGuard.pickFields(req.body, writeGuard.CREATE_FIELDS);
    const { projectId, title, assigneeId, parentId } = req.body;
    if (!projectId || !title) { const e = new Error(t("errors.issue.project_and_title_required", resolveRequestLocale(req))); e.statusCode = 400; throw e; }

    // org-wide code set: moved issues / renamed or shared prefixes can hold the same code in other projects
    const [existingIssues, orgCodes] = await Promise.all([
      svc.getIssuesByProject(projectId),
      svc.getOrgIssueCodeSet(req.activeOrgId),
    ]);
    let code;

    if (parentId) {
      // sub-issue: validate parent + generate code
      const parent = existingIssues.find(i => i.id === parentId);
      if (!parent) { const e = new Error(t("errors.issue.parent_not_found", resolveRequestLocale(req))); e.statusCode = 404; throw e; }
      if (parent.parentId) { const e = new Error(t("errors.issue.subtask_cannot_have_subtask", resolveRequestLocale(req))); e.statusCode = 400; throw e; }
      const subCodes = existingIssues.filter(i => i.parentId === parentId).map(i => {
        const parts = i.code.split('-');
        return parseInt(parts[parts.length - 1]) || 0;
      });
      const maxSub = subCodes.length ? Math.max(...subCodes) : 0;
      code = svc.nextUniqueCode(orgCodes, parent.code, maxSub + 1);
    } else {
      // regular issue: max number from existing codes + 1
      const projects = await svc.getProjects();
      const project = projects.find(p => p.id === projectId);
      const prefix = project?.prefix || "OPS";
      const topCodes = existingIssues.filter(i => !i.parentId && i.code?.startsWith(prefix + '-')).map(i => {
        const num = parseInt(i.code.replace(prefix + '-', ''));
        return isNaN(num) ? 0 : num;
      });
      const maxNum = topCodes.length ? Math.max(...topCodes) : 0;
      code = svc.nextUniqueCode(orgCodes, prefix, maxNum + 1);
    }

    const createdBy = req.currentUser?.name || req.user?.name || null;
    const senderId = req.user?.sub || "";
    // req.serverIssueFields carries what another server path (the site widget) records on the issue.
    const issueData = { ...req.body, ...req.serverIssueFields, code };
    await applyEditorImageKeys(req, issueData, []);
    if (!issueData.reporterId) issueData.reporterId = senderId || null;
    if (parentId) { issueData.parentId = parentId; }
    // Phase 5-2: validate customFields
    if (issueData.customFields !== undefined) {
      issueData.customFields = await customFieldSvc.validateValues(req.activeOrgId, issueData.customFields, "issue");
    }

    // Phase 5-3: force status=triage if project.autoTriage=true and assignee is empty
    const noAssignee = !assigneeId && !(Array.isArray(req.body.assigneeIds) && req.body.assigneeIds.length);
    if (noAssignee) {
      const projects = await svc.getProjects();
      const proj = projects.find(p => p.id === projectId);
      if (proj && proj.autoTriage) issueData.status = "triage";
    }
    // IST-65: token callers confirm a daily-quota overflow by sending the request again with workloadConfirm.
    const workloadConfirm = issueData.workloadConfirm;
    delete issueData.workloadConfirm;
    const gate = await workloadGate(req, { ...issueData, projectId, workMinutes: issueData.workMinutes ?? 480 }, null, workloadConfirm, createdBy);
    if (gate?.dates) Object.assign(issueData, gate.dates);
    const issue = await svc.createIssue(projectId, issueData, createdBy, req.actor);
    code = issue.code; // a concurrent create may have taken the number picked above
    await gate?.after({ issueId: issue.id, code: issue.code, title: issue.title });

    // notify stakeholders (assignees + reporter + watchers, exclude self)
    const createRecipients = new Set();
    const newIds = Array.isArray(req.body.assigneeIds) && req.body.assigneeIds.length ? req.body.assigneeIds : (assigneeId ? [assigneeId] : []);
    for (const uid of newIds) createRecipients.add(uid);
    for (const uid of (Array.isArray(req.body.watcherIds) ? req.body.watcherIds : [])) createRecipients.add(uid);
    const allUsersForCreate = await authSvc.getAllUsers(req.activeOrgId);
    if (issueData.reporterId) createRecipients.add(issueData.reporterId);
    createRecipients.delete(senderId);

    const createVars = { by: createdBy, code, title };
    for (const recipientId of createRecipients) {
      const u = allUsersForCreate.find(x => x.userId === recipientId);
      const message = t("notify.center.created", u?.locale, createVars);
      notiSvc.createNotification({
        recipientId,
        type: "assigned",
        message,
        issueId: issue.id, projectId, issueCode: code,
        senderId, senderName: createdBy,
      }).catch(err => console.error("알림 생성 실패:", err));
    }
    await notifyPersonalCard(allUsersForCreate, [...createRecipients], {
      projectId, action: "created", issueCode: code, issueTitle: title, userName: createdBy, type: "assigned",
    }).catch(err => console.error("개인 webhook 실패:", err));

    res.status(201).json({ success: true, data: issue });
  } catch (e) { next(e); }
};

exports.updateIssue = async (req, res, next) => {
  try {
    req.body = writeGuard.pickFields(req.body, writeGuard.UPDATE_FIELDS);
    const { projectId, issueId } = req.params;
    let oldData = await svc.getIssue(projectId, issueId);
    // client may have sent the old projectId, so also try body.projectId
    let actualProjectId = projectId;
    if (!oldData && req.body.projectId && req.body.projectId !== projectId) {
      oldData = await svc.getIssue(req.body.projectId, issueId);
      if (oldData) actualProjectId = req.body.projectId;
    }
    if (!oldData) { const e = new Error(t("errors.issue.not_found", resolveRequestLocale(req))); e.statusCode = 404; throw e; }

    // Re-check the active-org boundary and access (#5): when a fallback swaps actualProjectId for body.projectId,
    // requireProjectAccess only saw params.projectId, so the real target project is validated again here.
    if (actualProjectId !== projectId) assertProjectAccess(req, actualProjectId);
    await assertProjectInActiveOrg(req, actualProjectId);
    // IST-72: only people related to the issue may change it. Watching/unwatching yourself is the
    // one change a view-only user can still make.
    if (!visSvc.isSelfWatchToggle(oldData, req.body, req.user?.sub)) await visSvc.assertCanEdit(req, oldData);

    // check for duplicate code when code changes — org-wide, since codes must be unique across projects
    if ("code" in req.body && req.body.code !== oldData.code) {
      const project = await svc.getProject(actualProjectId);
      if (!writeGuard.isValidIssueCode(req.body.code, project?.prefix)) { const e = new Error(t("errors.issue.code_invalid", resolveRequestLocale(req))); e.statusCode = 400; e.errorCode = "ISSUE_CODE_INVALID"; throw e; }
      const orgCodes = await svc.getOrgIssueCodeSet(req.activeOrgId);
      if (orgCodes.has(String(req.body.code))) { const e = new Error(t("errors.issue.code_duplicate", resolveRequestLocale(req))); e.statusCode = 409; throw e; }
    }

    await applyEditorImageKeys(req, req.body, oldData.editorImageKeys);

    const updatedBy = req.currentUser?.name || req.user?.name || null;
    const senderId = req.user?.sub || "";
    // Phase 5-2: validate customFields
    if (req.body.customFields !== undefined) {
      req.body.customFields = await customFieldSvc.validateValues(req.activeOrgId, req.body.customFields, "issue", oldData.customFields || {});
    }

    // IST-65: token callers confirm a daily-quota overflow by sending the request again with workloadConfirm.
    const workloadConfirm = req.body.workloadConfirm;
    delete req.body.workloadConfirm;
    const gate = await workloadGate(req, { ...oldData, ...req.body, id: issueId, projectId: actualProjectId }, Object.keys(req.body), workloadConfirm, updatedBy);
    if (gate?.dates) Object.assign(req.body, gate.dates);
    const workloadCause = { issueId, code: oldData.code, title: req.body.title || oldData.title };

    // detect project change → move PK + regenerate code
    console.log('[updateIssue] actualProjectId:', actualProjectId, 'body.projectId:', req.body.projectId, 'changed:', req.body.projectId && req.body.projectId !== actualProjectId);
    if (req.body.projectId && req.body.projectId !== actualProjectId) {
      const newProjectId = req.body.projectId;
      // The move destination is checked too (#6): requireProjectAccess only cleared the source from params,
      // so membership in the destination project and its active-org ownership are verified here.
      assertProjectAccess(req, newProjectId);
      await assertProjectInActiveOrg(req, newProjectId);
      await svc.moveIssueToProject(actualProjectId, issueId, newProjectId);
      // also move sub-issues
      const allIssues = await svc.getIssuesByProject(actualProjectId);
      const subIssues = allIssues.filter(i => i.parentId === issueId);
      for (const sub of subIssues) {
        await svc.moveIssueToProject(actualProjectId, sub.id, newProjectId);
      }
      // regenerate code with new project prefix — skip codes already taken anywhere in the org
      // (the org set still holds this issue's own old code; skipping past it just leaves a gap)
      const projects = await svc.getProjects();
      const newProject = projects.find(p => p.id === newProjectId);
      const newPrefix = newProject?.prefix || "OPS";
      const [newIssues, orgCodes] = await Promise.all([
        svc.getIssuesByProject(newProjectId),
        svc.getOrgIssueCodeSet(req.activeOrgId),
      ]);
      const topCodes = newIssues.filter(i => !i.parentId && i.code?.startsWith(newPrefix + '-') && i.id !== issueId).map(i => {
        const num = parseInt(i.code.replace(newPrefix + '-', ''));
        return isNaN(num) ? 0 : num;
      });
      const maxNum = topCodes.length ? Math.max(...topCodes) : 0;
      const newCode = svc.nextUniqueCode(orgCodes, newPrefix, maxNum + 1);
      orgCodes.add(newCode);
      // also update sub-issue codes
      for (const sub of subIssues) {
        const movedSub = await svc.getIssue(newProjectId, sub.id);
        if (movedSub) {
          const oldSubSuffix = parseInt(sub.code.split('-').slice(-1)[0]) || 1;
          const subCode = svc.nextUniqueCode(orgCodes, newCode, oldSubSuffix);
          orgCodes.add(subCode);
          await svc.updateIssueRaw(newProjectId, sub.id, { code: subCode });
        }
      }
      // proceed with update in new project
      const movedData = await svc.getIssue(newProjectId, issueId);
      const { projectId: _pid, ...restBody } = req.body;
      restBody.code = newCode;
      const issue = await svc.updateIssue(newProjectId, issueId, restBody, movedData, updatedBy, req.actor);
      await gate?.after(workloadCause);
      return res.json({ success: true, data: issue });
    }

    const issue = await svc.updateIssue(actualProjectId, issueId, req.body, oldData, updatedBy, req.actor, {
      expectedVersion: typeof req.expectedVersion === "number" ? req.expectedVersion : undefined,
    });
    await gate?.after(workloadCause);

    const code = oldData?.code || "";
    const title = oldData?.title || "";

    // collect notification recipients (assignees + reporter + watchers, deduplicated, exclude self)
    const recipients = new Set();
    const oldAssignIds = Array.isArray(oldData?.assigneeIds) && oldData.assigneeIds.length ? oldData.assigneeIds : (oldData?.assigneeId ? [oldData.assigneeId] : []);
    const newAssignIds = Array.isArray(req.body.assigneeIds) && req.body.assigneeIds.length ? req.body.assigneeIds : (req.body.assigneeId ? [req.body.assigneeId] : []);
    for (const uid of oldAssignIds) recipients.add(uid);
    for (const uid of newAssignIds) recipients.add(uid);
    // watchers (before + after change)
    for (const uid of (Array.isArray(oldData?.watcherIds) ? oldData.watcherIds : [])) recipients.add(uid);
    for (const uid of (Array.isArray(req.body.watcherIds) ? req.body.watcherIds : [])) recipients.add(uid);
    const allUsersForUpdate = await authSvc.getAllUsers(req.activeOrgId);
    if (oldData?.reporterId) recipients.add(oldData.reporterId);
    recipients.delete(senderId);

    // label map (shared for Google Chat and personal notifications)
    const STATUS_KO = { backlog: "백로그", planned: "계획됨", in_progress: "진행 중", review: "리뷰 중", done: "완료", blocked: "블로커" };
    try {
      const dbStatuses = await svc.getStatusOptions(req.activeOrgId);
      for (const s of dbStatuses || []) if (s?.key && s?.label) STATUS_KO[s.key] = s.label;
    } catch (e) { /* fallback to hardcoded map */ }
    const PRIORITY_KO = { urgent: "초긴급", critical: "긴급", high: "높음", medium: "보통", low: "낮음" };
    const TYPE_KO = { bug: "버그", feature: "기능", task: "작업", improvement: "개선", research: "조사" };
    const userNameById = (id) => {
      if (!id) return null;
      const u = (allUsersForUpdate || []).find(x => x.userId === id);
      return u?.name || id;
    };

    // events by change type (immediate = status/assignee/watcher / others bundled / release separate)
    const sortedSame = (a, b) => JSON.stringify([...(a || [])].sort()) === JSON.stringify([...(b || [])].sort());
    const namesOf = (ids) => (ids && ids.length) ? ids.map(uid => userNameById(uid) || uid).join(", ") : "없음";
    const events = [];

    const baseVars = { by: updatedBy, code, title };
    const detailFn = (key, vars) => (locale) => t(key, locale, vars);

    if (req.body.status !== undefined && req.body.status !== oldData?.status) {
      const oldL = STATUS_KO[oldData?.status] || oldData?.status || "-";
      const newL = STATUS_KO[req.body.status] || req.body.status || "-";
      events.push({
        action: "status_changed",
        type: "updated",
        detail: detailFn("notify.detail.status", { oldL, newL }),
        projectDetail: `상태: ${oldL} → ${newL}`,
        notiKey: "notify.center.status_changed",
        notiVars: { ...baseVars, oldStatus: oldL, newStatus: newL, newStatusJosa: josa(newL, "으로/로") },
      });
    }

    const assigneeChanged = (req.body.assigneeId !== undefined && req.body.assigneeId !== oldData?.assigneeId)
      || (Array.isArray(req.body.assigneeIds) && !sortedSame(req.body.assigneeIds, oldData?.assigneeIds));
    if (assigneeChanged) {
      const oldN = namesOf(oldAssignIds);
      const newN = namesOf(newAssignIds);
      events.push({
        action: "assigned",
        type: "assigned",
        detail: detailFn("notify.detail.assignee", { oldN, newN }),
        projectDetail: `담당자: ${oldN} → ${newN}`,
        notiKey: "notify.center.assigned_changed",
        notiVars: { ...baseVars, oldNames: oldN, newNames: newN, newNamesJosa: josa(newN, "으로/로") },
      });
    }

    if (Array.isArray(req.body.watcherIds) && !sortedSame(req.body.watcherIds, oldData?.watcherIds)) {
      const oldIds = Array.isArray(oldData?.watcherIds) ? oldData.watcherIds : [];
      const oldN = namesOf(oldIds);
      const newN = namesOf(req.body.watcherIds);
      events.push({
        action: "updated",
        type: "updated",
        detail: detailFn("notify.detail.watcher", { oldN, newN }),
        projectDetail: `참여자: ${oldN} → ${newN}`,
        notiKey: "notify.center.watcher_changed",
        notiVars: { ...baseVars, oldNames: oldN, newNames: newN, newNamesJosa: josa(newN, "으로/로") },
      });
    }

    // fields bundled together on form save
    const bundledFields = [
      { k: "title", label: "제목" },
      { k: "description", label: "설명" },
      { k: "priority", label: "우선순위", map: PRIORITY_KO },
      { k: "type", label: "유형", map: TYPE_KO },
      { k: "startDate", label: "시작일" },
      { k: "endDate", label: "마감일" },
      { k: "estimatePoints", label: "포인트" },
      { k: "workMinutes", label: "작업시간", fmt: formatWorkTime },
    ];
    const bundledLines = [];
    for (const f of bundledFields) {
      if (req.body[f.k] !== undefined && req.body[f.k] !== oldData?.[f.k]) {
        if (f.k === "description") {
          bundledLines.push("설명: 변경");
        } else {
          const fmt = (v) => (f.fmt && v != null ? f.fmt(v) : v);
          const o = f.map ? (f.map[oldData?.[f.k]] || oldData?.[f.k] || "-") : (fmt(oldData?.[f.k]) ?? "-");
          const n = f.map ? (f.map[req.body[f.k]] || req.body[f.k] || "-") : (fmt(req.body[f.k]) ?? "-");
          bundledLines.push(`${f.label}: ${o} → ${n}`);
        }
      }
    }
    if (bundledLines.length) {
      const labels = bundledLines.map(l => l.split(":")[0]).join(", ");
      const detailText = bundledLines.join("\n");
      events.push({
        action: "updated",
        type: "updated",
        detail: () => detailText,
        projectDetail: detailText,
        notiKey: "notify.center.bundled_updated",
        notiVars: { ...baseVars, labels, labelsJosa: josa(labels, "을/를") },
      });
    }

    // release link/unlink — separate event
    if (req.body.releaseId !== undefined && req.body.releaseId !== oldData?.releaseId) {
      if (req.body.releaseId) {
        const releases = await svc.getReleasesByProject(actualProjectId);
        const release = releases.find(r => r.id === req.body.releaseId);
        const releaseName = release ? `${release.code} ${release.title}` : "";
        const schedDate = release?.scheduledDate || "";
        events.push({
          action: "release_linked",
          type: "assigned",
          detail: detailFn("notify.detail.release_linked", { releaseName, schedDate }),
          projectDetail: `${releaseName} (${schedDate}) 배포에 포함`,
          notiKey: "notify.center.release_linked",
          notiVars: { ...baseVars },
        });
      } else {
        events.push({
          action: "release_unlinked",
          type: "assigned",
          detail: detailFn("notify.detail.release_unlinked", {}),
          projectDetail: "배포 연결 해제",
          notiKey: "notify.center.release_unlinked",
          notiVars: { ...baseVars },
        });
      }
    }

    // send — per event: in-app (recipient locale) + personal card (recipient locale) + project card (Korean fixed)
    for (const ev of events) {
      for (const recipientId of recipients) {
        const u = (allUsersForUpdate || []).find(x => x.userId === recipientId);
        const message = t(ev.notiKey, u?.locale, ev.notiVars);
        // Change detail for the mail body, in the recipient's language — for example "Status: Backlog → In progress".
        const detail = typeof ev.detail === "function" ? ev.detail(u?.locale) : "";
        notiSvc.createNotification({
          recipientId, type: ev.type, message, detail,
          issueId, projectId: actualProjectId, issueCode: code, senderId, senderName: updatedBy,
        }).catch(err => console.error("알림 생성 실패:", err));
      }
      await notifyPersonalCard(allUsersForUpdate, [...recipients], {
        projectId: actualProjectId, action: ev.action, issueCode: code, issueTitle: title, userName: updatedBy, detail: ev.detail, type: ev.type,
      }).catch(err => console.error("개인 webhook 실패:", err));
    }

    res.json({ success: true, data: issue });
  } catch (e) { next(e); }
};

// IST-50 — the browser reports an agent session it opened on this issue. Sessions live in the relay
// app and the server never sees them, so this report is how the issue's history learns of them.
// The write goes straight to the history: no webhook, trigger or notification follows from it.
exports.recordAgentEvent = async (req, res, next) => {
  try {
    const { projectId, issueId } = req.params;
    await assertProjectInActiveOrg(req, projectId);
    const b = req.body || {};
    const str = (v, n) => (typeof v === "string" ? v.slice(0, n) : "");
    const sessionId = str(b.sessionId, 200);
    if (!sessionId || !["started", "restarted", "ended"].includes(b.event)) {
      const e = new Error(t("errors.validation.required", resolveRequestLocale(req), { field: "event, sessionId" }));
      e.statusCode = 400;
      throw e;
    }
    const params = b.event === "started"
      ? { sessionId, runner: str(b.runner, 100), model: str(b.model, 100), permissionMode: str(b.permissionMode, 40) }
      : b.event === "ended" ? { sessionId, reason: str(b.reason, 20) } : { sessionId };
    const row = await svc.recordAgentActivity(projectId, issueId, {
      type: `agent_session_${b.event}`,
      params,
      userId: req.user?.sub || null,
      userName: req.currentUser?.name || req.user?.name || "",
      at: b.event === "ended" ? Number(b.endedAt) || undefined : undefined,
    });
    res.json({ success: true, data: { recorded: !!row, activity: row } });
  } catch (e) { next(e); }
};

exports.addComment = async (req, res, next) => {
  try {
    const { projectId, issueId } = req.params;
    await assertProjectInActiveOrg(req, projectId);
    // Guard against the double-escaping mistake — undo one level, but only when the whole
    // document arrived as entities.
    const content = decodeEscapedHtml(req.body.content);
    const { id, attachments, parentCommentId, agentVisible } = req.body;
    if (!content && !(Array.isArray(attachments) && attachments.length)) { const e = new Error(t("errors.comment.content_or_attachments_required", resolveRequestLocale(req))); e.statusCode = 400; throw e; }
    const userId = req.user?.sub || '';
    const userName = req.currentUser?.name || req.user?.name || '알 수 없음';
    // extract mentions (Phase 4-1b): @username → userId mapping. used for both notifications and persisting comment.mentions.
    const mentionedNames = (content || '').match(/@(\S+)/g) || [];
    let mentionUserIds = [];
    let allUsers = null;
    if (mentionedNames.length) {
      allUsers = await authSvc.getAllUsers(req.activeOrgId);
      mentionUserIds = mentionedNames
        .map(m => m.slice(1))
        .map(name => (allUsers.find(u => u.name === name) || {}).userId)
        .filter(Boolean);
    }
    const comment = await svc.addComment(projectId, issueId, { id, userId, userName, content: content || '', attachments, parentCommentId, mentions: mentionUserIds, agentVisible }, req.actor);

    // fetch issue info then create notifications
    const issue = await svc.getIssue(projectId, issueId);
    const issueCode = issue?.code || "";
    const issueTitle = issue?.title || "";

    // collect stakeholders (assignees + reporter + watchers, exclude self, deduplicated)
    const recipients = new Set();
    const issueAssignIds = Array.isArray(issue?.assigneeIds) && issue.assigneeIds.length ? issue.assigneeIds : (issue?.assigneeId ? [issue.assigneeId] : []);
    for (const uid of issueAssignIds) recipients.add(uid);
    for (const uid of (Array.isArray(issue?.watcherIds) ? issue.watcherIds : [])) recipients.add(uid);
    const allUsersForComment = await authSvc.getAllUsers(req.activeOrgId);
    if (issue?.reporterId) recipients.add(issue.reporterId);
    recipients.delete(userId);

    // send comment notification to all stakeholders (in-app + personal card)
    const commentVars = { by: userName, code: issueCode, title: issueTitle };
    // Comment text for the mail body: HTML tags are stripped, then it is truncated when excessively long.
    const commentDetail = stripHtml(content).slice(0, 800);
    for (const recipientId of recipients) {
      const u = allUsersForComment.find(x => x.userId === recipientId);
      const message = t("notify.center.commented", u?.locale, commentVars);
      notiSvc.createNotification({
        recipientId,
        type: "commented",
        message,
        detail: commentDetail,
        issueId, projectId, issueCode,
        senderId: userId, senderName: userName,
      }).catch(err => console.error("알림 생성 실패:", err));
    }
    await notifyPersonalCard(allUsersForComment, [...recipients], {
      projectId, action: "commented", issueCode, issueTitle, userName, detail: commentDetail, type: "commented",
    }).catch(err => console.error("개인 webhook 실패:", err));

    // @mentions → additional notifications (exclude those already notified)
    if (mentionUserIds.length) {
      const mentionTargets = [];
      const mentionVars = { by: userName, code: issueCode, title: issueTitle };
      for (const targetId of mentionUserIds) {
        if (recipients.has(targetId) || targetId === userId) continue;
        mentionTargets.push(targetId);
        const u = allUsersForComment.find(x => x.userId === targetId);
        const message = t("notify.center.mentioned", u?.locale, mentionVars);
        notiSvc.createNotification({
          recipientId: targetId,
          type: "mentioned",
          message,
          detail: commentDetail,
          issueId, projectId, issueCode,
          senderId: userId, senderName: userName,
        }).catch(err => console.error("알림 생성 실패:", err));
      }
      if (mentionTargets.length) {
        await notifyPersonalCard(allUsersForComment, mentionTargets, {
          projectId, action: "commented", issueCode, issueTitle, userName, detail: commentDetail, type: "mentioned",
        }).catch(err => console.error("개인 webhook 실패:", err));
      }
    }

    res.status(201).json({ success: true, data: comment });
  } catch (e) { next(e); }
};

exports.updateComment = async (req, res, next) => {
  try {
    const { projectId, issueId, commentId } = req.params;
    const { content, attachments } = req.body;
    const userId = req.user?.sub || '';
    const updates = {};
    if (content !== undefined) updates.content = decodeEscapedHtml(content);
    if (Array.isArray(attachments)) updates.attachments = attachments;
    const comment = await svc.updateComment(projectId, issueId, commentId, userId, updates);
    res.json({ success: true, data: comment });
  } catch (e) { next(e); }
};

exports.deleteComment = async (req, res, next) => {
  try {
    const { projectId, issueId, commentId } = req.params;
    const userId = req.user?.sub || '';
    await svc.deleteComment(projectId, issueId, commentId, userId);
    res.json({ success: true, data: null });
  } catch (e) { next(e); }
};

exports.updateIssueRaw = async (req, res, next) => {
  try {
    const { projectId, issueId } = req.params;
    await assertProjectInActiveOrg(req, projectId);
    // This path writes the body straight to the repo, so only client-writable fields may pass.
    // The filter lives in the controller, not in svc.updateIssueRaw, because the import and seed
    // scripts call that function directly and must be able to write server-owned fields.
    const body = writeGuard.pickFields(req.body, writeGuard.DIRECT_FIELDS);
    if (body.customFields !== undefined) {
      const old = await svc.getIssue(projectId, issueId);
      body.customFields = await customFieldSvc.validateValues(req.activeOrgId, body.customFields, "issue", old?.customFields || {});
    }
    const result = await svc.updateIssueRaw(projectId, issueId, body);
    res.json({ success: true, data: result });
  } catch (e) { next(e); }
};

// Phase 6-1: bulk endpoint — processes operations array sequentially, partial failure allowed.
// Side-effects like notifications and Google Chat are intentionally omitted (bulk is a lightweight data change path).
exports.bulkIssues = async (req, res, next) => {
  try {
    const { assertProjectAccess } = require("../middleware/roleMiddleware");
    const { operations } = req.body || {};
    if (!Array.isArray(operations)) { const e = new Error(t("errors.issue.operations_required", resolveRequestLocale(req))); e.statusCode = 400; throw e; }
    if (operations.length > 100) { const e = new Error(t("errors.issue.operations_too_many", resolveRequestLocale(req))); e.statusCode = 400; throw e; }

    const createdBy = req.currentUser?.name || req.user?.name || null;
    const results = [];
    // lazy org-wide code set, shared across ops so codes minted earlier in this batch stay unique
    let orgCodes = null;
    for (let i = 0; i < operations.length; i++) {
      const { op, payload } = operations[i] || {};
      try {
        const pid = payload?.projectId;
        if (!pid) throw new Error(t("errors.issue.payload_project_id_required", resolveRequestLocale(req)));
        assertProjectAccess(req, pid);

        if (op === "create") {
          // code generation: mini version of the createIssue controller logic
          const existingIssues = await svc.getIssuesByProject(pid);
          const projects = await svc.getProjects();
          const proj = projects.find(p => p.id === pid);
          if (!proj) throw new Error(t("errors.project.not_found", resolveRequestLocale(req)));
          if (!orgCodes) orgCodes = await svc.getOrgIssueCodeSet(req.activeOrgId);
          let code;
          if (payload.parentId) {
            const parent = existingIssues.find(x => x.id === payload.parentId);
            if (!parent) throw new Error(t("errors.issue.parent_not_found", resolveRequestLocale(req)));
            const subCodes = existingIssues.filter(x => x.parentId === payload.parentId).map(x => parseInt(String(x.code).split("-").pop()) || 0);
            code = svc.nextUniqueCode(orgCodes, parent.code, (subCodes.length ? Math.max(...subCodes) : 0) + 1);
          } else {
            const topCodes = existingIssues.filter(x => !x.parentId && x.code?.startsWith(proj.prefix + "-")).map(x => parseInt(x.code.replace(proj.prefix + "-", "")) || 0);
            code = svc.nextUniqueCode(orgCodes, proj.prefix, (topCodes.length ? Math.max(...topCodes) : 0) + 1);
          }
          orgCodes.add(code);
          const issueData = { ...writeGuard.pickFields(payload, writeGuard.DIRECT_FIELDS), code };
          if (issueData.customFields !== undefined) {
            issueData.customFields = await customFieldSvc.validateValues(req.activeOrgId, issueData.customFields, "issue");
          }
          const created = await svc.createIssue(pid, issueData, createdBy, req.actor);
          results.push({ index: i, success: true, data: created });
        } else if (op === "update") {
          if (!payload.issueId) throw new Error(t("errors.issue.update_issueId_required", resolveRequestLocale(req)));
          const oldData = await svc.getIssue(pid, payload.issueId);
          if (!oldData) throw new Error(t("errors.issue.not_found", resolveRequestLocale(req)));
          await visSvc.assertCanEdit(req, oldData);
          const { issueId } = payload;
          const updates = writeGuard.pickFields(payload, writeGuard.DIRECT_FIELDS);
          if (updates.customFields !== undefined) {
            updates.customFields = await customFieldSvc.validateValues(req.activeOrgId, updates.customFields, "issue", oldData.customFields || {});
          }
          const updated = await svc.updateIssue(pid, issueId, updates, oldData, createdBy, req.actor);
          results.push({ index: i, success: true, data: updated });
        } else if (op === "delete") {
          if (!payload.issueId) throw new Error(t("errors.issue.delete_issueId_required", resolveRequestLocale(req)));
          await visSvc.assertCanEdit(req, await svc.getIssue(pid, payload.issueId), "delete");
          await svc.deleteIssue(pid, payload.issueId, req.actor);
          results.push({ index: i, success: true });
        } else {
          throw new Error(t("errors.issue.unsupported_op", resolveRequestLocale(req), { op }));
        }
      } catch (err) {
        const locale = resolveRequestLocale(req);
        const error = err.messageKeys?.length ? err.messageKeys.map(k => t(k.key, locale, k.vars)).join(", ") : t(err.message || String(err), locale, err.messageVars);
        results.push({ index: i, success: false, error, code: err.errorCode || null, ...(err.data?.fields ? { fields: err.data.fields } : {}) });
      }
    }
    res.json({ success: true, data: { results } });
  } catch (e) { next(e); }
};

// Phase 5-3: Triage Inbox
exports.listTriage = async (req, res, next) => {
  try {
    const { projectId } = req.query;
    if (!projectId) { const e = new Error(t("errors.role.project_id_required", resolveRequestLocale(req))); e.statusCode = 400; throw e; }
    // Precondition: the project-membership and org-scope guards, which close the previously unfiltered cross-project exposure.
    assertProjectAccess(req, projectId);
    await assertProjectInActiveOrg(req, projectId);
    const items = await svc.getTriageIssues(projectId);
    const { filter } = await visibilityGate(req);
    res.json({ success: true, data: filter(items) });
  } catch (e) { next(e); }
};

// Phase 5-5: Defer / Resume / List deferred
exports.deferIssue = async (req, res, next) => {
  try {
    const { projectId, issueId } = req.params;
    const { until, reason } = req.body || {};
    const issue = await svc.deferIssue(projectId, issueId, { until, reason }, req.actor);
    res.json({ success: true, message: t("messages.issue.deferred", resolveRequestLocale(req)), data: issue });
  } catch (e) { next(e); }
};

exports.resumeIssue = async (req, res, next) => {
  try {
    const { projectId, issueId } = req.params;
    const issue = await svc.resumeIssue(projectId, issueId, req.actor);
    res.json({ success: true, message: t("messages.issue.undeferred", resolveRequestLocale(req)), data: issue });
  } catch (e) { next(e); }
};

exports.listDeferred = async (req, res, next) => {
  try {
    const { projectId } = req.query;
    if (!projectId) { const e = new Error(t("errors.role.project_id_required", resolveRequestLocale(req))); e.statusCode = 400; throw e; }
    // Precondition: the project-membership and org-scope guards, which close the previously unfiltered cross-project exposure.
    assertProjectAccess(req, projectId);
    await assertProjectInActiveOrg(req, projectId);
    const items = await svc.getDeferredIssues(projectId);
    const { filter } = await visibilityGate(req);
    res.json({ success: true, data: filter(items) });
  } catch (e) { next(e); }
};

exports.getComments = async (req, res, next) => {
  try {
    const { projectId, issueId } = req.params;
    const threaded = req.query.threaded === "true" || req.query.threaded === "1";
    const data = await svc.getComments(projectId, issueId, { threaded, actor: req.actor });
    res.json({ success: true, data });
  } catch (e) { next(e); }
};

exports.toggleReaction = async (req, res, next) => {
  try {
    const { projectId, issueId, commentId } = req.params;
    const { emoji } = req.body || {};
    const userId = req.user?.sub || '';
    const updated = await svc.toggleReaction(projectId, issueId, commentId, userId, emoji);
    res.json({ success: true, data: updated });
  } catch (e) { next(e); }
};

exports.getIssueActivity = async (req, res, next) => {
  try {
    const { projectId, issueId } = req.params;
    const { limit, cursor } = req.query;
    const result = await svc.getIssueActivity(projectId, issueId, { limit, cursor });
    res.json({ success: true, data: result.items, nextCursor: result.nextCursor });
  } catch (e) { next(e); }
};

exports.getProjectActivity = async (req, res, next) => {
  try {
    const { projectId } = req.params;
    const { since, limit, cursor } = req.query;
    const result = await svc.getProjectActivity(projectId, { since, limit, cursor });
    res.json({ success: true, data: result.items, nextCursor: result.nextCursor });
  } catch (e) { next(e); }
};

// Per-issue change history, including undo metadata. The project-membership guard lives on the route.
exports.getIssueHistory = async (req, res, next) => {
  try {
    const { projectId, issueId } = req.params;
    const { limit } = req.query;
    const data = await historySvc.getHistory(projectId, issueId, { limit: limit ? parseInt(limit, 10) : undefined });
    res.json({ success: true, data });
  } catch (e) { next(e); }
};

// Restores the issue to its state just before the selected event. body: { eventId, dryRun }.
exports.revertIssue = async (req, res, next) => {
  try {
    const { projectId, issueId } = req.params;
    const { eventId, dryRun } = req.body || {};
    if (!eventId) { const e = new Error(t("errors.validation.required", resolveRequestLocale(req), { field: "eventId" })); e.statusCode = 400; throw e; }
    const actor = { ...(req.actor || {}), userName: req.currentUser?.name || req.user?.name || undefined };
    const data = await historySvc.revertToEvent(projectId, issueId, eventId, { dryRun: !!dryRun, actor });
    res.json({ success: true, data });
  } catch (e) { next(e); }
};

// IST-11: hand a CRM ticket to development. The target project is checked with the same guards the
// move path uses (membership + active org) rather than a parallel permission rule, and row-level
// visibility of the ticket itself is re-checked so a confidential ticket cannot be escalated by
// someone who may not see it.
exports.escalateIssue = async (req, res, next) => {
  try {
    const { projectId, issueId } = req.params;
    const { targetProjectId, title, assigneeId, includeDescription } = req.body || {};
    await assertProjectInActiveOrg(req, projectId);
    const ticket = await svc.getIssue(projectId, issueId);
    if (!ticket) { const e = new Error(t("errors.issue.not_found", resolveRequestLocale(req))); e.statusCode = 404; throw e; }
    await ensureIssueVisible(req, ticket);
    if (targetProjectId) {
      assertProjectAccess(req, targetProjectId);
      await assertProjectInActiveOrg(req, targetProjectId);
    }
    const data = await crmEscalateSvc.escalateTicket({
      orgId: req.activeOrgId,
      projectId, issueId, targetProjectId, title, assigneeId,
      includeDescription: includeDescription === true,
      createdBy: req.currentUser?.name || req.user?.name || null,
      actor: req.actor || { userId: req.user?.sub, type: "human" },
      // Errors and warnings are transient text for whoever pressed the button, so they follow the
      // request locale; only the stored issue body follows the org language.
      locale: resolveRequestLocale(req),
    });
    res.status(201).json({ success: true, data });
  } catch (e) { next(e); }
};

exports.deleteIssue = async (req, res, next) => {
  try {
    const { projectId, issueId } = req.params;
    await assertProjectInActiveOrg(req, projectId);
    // also delete sub-issues
    const allIssues = await svc.getIssuesByProject(projectId);
    const subIssues = allIssues.filter(i => i.parentId === issueId);
    for (const sub of subIssues) {
      await svc.deleteIssue(projectId, sub.id, req.actor);
    }
    await svc.deleteIssue(projectId, issueId, req.actor);
    res.json({ success: true, data: null });
  } catch (e) { next(e); }
};

// IST-65 — daily workload cap. POST /manage/workload/plan previews which issues an assignment or a
// date/work-time change would push; POST /manage/workload/apply moves them (the draft itself is saved
// by the normal issue update). body.plan: { issue: <draft>, userIds?, today? }.
exports.planWorkload = async (req, res, next) => {
  try {
    const { issue, userIds, today } = req.body || {};
    const allowed = await combinedAllowedProjectIds(req);
    const canSee = Array.isArray(allowed) ? (i) => allowed.includes(i.projectId) : null;
    const data = await require("../services/workloadService").planForIssue({ orgId: req.activeOrgId, draft: issue, userIds, today, canSee });
    res.json({ success: true, data });
  } catch (e) { next(e); }
};

exports.applyWorkload = async (req, res, next) => {
  try {
    const { moves, cause } = req.body || {};
    const allowed = await combinedAllowedProjectIds(req);
    if (Array.isArray(allowed) && (moves || []).some((m) => m && !allowed.includes(m.projectId))) {
      const e = new Error("errors.workload.invalid_move"); e.statusCode = 403; e.errorCode = "FORBIDDEN"; throw e;
    }
    const data = await require("../services/workloadService").applyMoves({
      orgId: req.activeOrgId, moves, cause, actor: req.actor,
      actorName: req.currentUser?.name || req.user?.name || null,
      actorId: req.currentUser?.UserID || req.user?.sub || null,
    });
    res.json({ success: true, data });
  } catch (e) { next(e); }
};
