// Anonymous, read-only public endpoints.
// Only projects with project.isPublicReadable === true are exposed. Private and missing projects both answer 404,
// hiding whether the project exists at all. These routes bypass the auth middleware, so every response passes through
// the sanitizers below, which strip internal identifiers (S3 keys, DynamoDB keys) and anything email-like.
const crypto = require("crypto");
const svc = require("../services/issueManagerService");
const fileSvc = require("../services/fileService");
const authSvc = require("../services/authService");
const linkSvc = require("../services/issueLinkService");
const orgSvc = require("../services/orgService");
const docSvc = require("../services/documentService");
const systemOrgSvc = require("../services/systemOrgService");
const { POLICY_DEFAULTS } = require("../services/policyDefaults");
const { t, resolveRequestLocale, contentLang } = require("../i18n");

function notFound(req) {
  const e = new Error(t("errors.project.not_found", resolveRequestLocale(req)));
  e.statusCode = 404;
  e.errorCode = "NOT_FOUND";
  return e;
}

// The public path calls svc.getProjects() — a full scan — several times per request, which unbounded traffic turns
// into a scan-amplification DoS (#10). Caching the anonymous project list briefly decouples scan frequency from request volume.
// The TTL is short, so a newly published project or prefix may lag by at most that long — acceptable for anonymous reads.
const PUBLIC_PROJECTS_TTL_MS = 30 * 1000;
let _publicProjCache = { at: 0, data: null };
async function cachedAllProjects() {
  const now = Date.now();
  if (_publicProjCache.data && now - _publicProjCache.at < PUBLIC_PROJECTS_TTL_MS) {
    return _publicProjCache.data;
  }
  const data = await svc.getProjects(); // no orgId = every project, archived ones excluded
  _publicProjCache = { at: now, data };
  return data;
}

// Looks a project up by prefix among those with the public toggle on. Being anonymous there is no org scope, so the
// match spans everything but only isPublicReadable projects are returned. Prefixes may collide across orgs, yet only public projects are ever exposed.
// orgSlug (the ?org= query, sent when the page address carries the org) narrows the match to that org's projects,
// so another org's public project with the same prefix cannot shadow it.
async function loadPublicProject(prefix, orgSlug) {
  if (!prefix) return null;
  const target = String(prefix).toUpperCase();
  let orgId = null;
  if (orgSlug) {
    const found = await orgSvc.getOrgBySlug(String(orgSlug).toLowerCase());
    if (!found || !found.orgId) return null;
    orgId = found.orgId;
  }
  const all = await cachedAllProjects(); // no orgId = every project, archived ones excluded; briefly cached
  return all.find(p => String(p.prefix || "").toUpperCase() === target && p.isPublicReadable === true
    && (!orgId || (Array.isArray(p.orgIds) && p.orgIds.includes(orgId)))) || null;
}

const orgQuery = (req) => (req.query && typeof req.query.org === "string" ? req.query.org : "");

// Org slug → that org's public (isPublicReadable) projects, following slug redirects.
// With no public projects it returns null, which becomes a 404 and hides whether the org exists.
async function loadPublicOrg(slug) {
  if (!slug) return null;
  const found = await orgSvc.getOrgBySlug(String(slug).toLowerCase());
  if (!found || !found.orgId) return null;
  const orgId = found.orgId;
  const all = await svc.getProjects(orgId);
  const projects = (all || []).filter(p => p.isPublicReadable === true);
  if (!projects.length) return null;
  return { orgId, projects };
}

async function findPublicIssueByCode(code) {
  const raw = String(code || "").trim();
  const dash = raw.indexOf("-");
  if (dash <= 0) return null;
  const matchIn = async (project) => {
    if (!project) return null;
    const issues = await svc.getIssuesByProject(project.id);
    const issue = issues.find(i => String(i.code) === raw);
    return issue ? { project, issue } : null;
  };
  // Fast path: the code's prefix matches a public project's current prefix.
  const hinted = await loadPublicProject(raw.slice(0, dash));
  const fast = await matchIn(hinted);
  if (fast) return fast;
  // Fallback: prefixes are mutable, so a code carrying an old prefix may match no current one.
  // Look the stored code up across every public project; private ones are never exposed.
  const all = await cachedAllProjects();
  const publics = (all || []).filter(p => p.isPublicReadable === true && (!hinted || p.id !== hinted.id));
  const found = await Promise.all(publics.map(matchIn));
  return found.find(Boolean) || null;
}

// userId → display name map, used to show assignee names. It never carries emails or anything else sensitive.
async function buildNameMap() {
  try {
    const users = await authSvc.getAllUsers();
    const m = {};
    for (const u of users || []) if (u.userId) m[u.userId] = u.name || null;
    return m;
  } catch { return {}; }
}

// ── Sanitizers ──
const INTERNAL_KEYS = ["PK", "SK", "GSI1PK", "GSI1SK", "GSI2PK", "GSI2SK"];
const PUBLIC_PROJECT_FIELDS = ["id", "name", "prefix", "color", "maxFileSizeMb", "autoTriage", "isPublicReadable"];

// A deterministic pseudo-id for anonymous exposure. The real userId is an email and must never leak, yet the
// member directory, issue assignees and dashboard keys must still line up (avatars, team borders), so a stable hash is used.
function publicUserId(realId) {
  if (!realId) return null;
  return "u_" + crypto.createHash("sha256").update(String(realId)).digest("hex").slice(0, 16);
}

function toPublicProject(p) {
  if (!p) return null;
  const o = {};
  for (const k of PUBLIC_PROJECT_FIELDS) if (p[k] !== undefined) o[k] = p[k];
  return o;
}

// Strips the S3 key from attachment metadata so the internal storage path stays hidden. Downloads go only through the attachmentId-based public URL endpoint.
function stripAttachmentKeys(list) {
  if (!Array.isArray(list)) return list;
  return list.map(a => { const { s3Key, ...rest } = a; return rest; });
}

function stripInternal(obj) {
  const o = { ...obj };
  for (const k of INTERNAL_KEYS) delete o[k];
  return o;
}

// What an anonymous viewer gets of an issue. An allowlist, because a field added to issues later must
// have to be opted in here: imported records, for one, carry the original people's e-mail addresses.
const PUBLIC_ISSUE_FIELDS = [
  "id", "code", "title", "description", "resolutionNote", "resolution", "startDate", "endDate",
  "assigneeId", "assigneeIds", "reporterId", "type", "priority", "status", "progress", "estimatePoints",
  "workMinutes", "scheduleDelay", "tags", "projectId", "releaseId", "parentId", "activities", "comments",
  "attachments", "createdAt", "updatedAt", "subIssueCount", "commentCount", "resolvedAt", "deferredAt",
  "deferredUntil", "deferReason", "customFields", "version", "isBlocked", "blockedByCount", "blocksCount",
  "createdByName",
];

const PUBLIC_COMMENT_FIELDS = ["id", "userName", "content", "attachments", "parentCommentId", "createdAt", "updatedAt", "importedMarker"];

const PUBLIC_LINK_FIELDS = ["id", "projectId", "issueId", "relation", "targetProjectId", "targetIssueId", "targetCode", "targetTitle", "targetStatus", "targetReleaseId", "externalRef", "resolvedAt", "createdAt"];
const PUBLIC_DOC_FIELDS = ["id", "spaceId", "parentId", "code", "title", "summary", "bodyHtml", "bodyFormat", "tags", "visibility", "order", "createdAt", "updatedAt", "createdByName", "updatedByName", "likeCount", "dislikeCount"];

function pick(source, fields) {
  const out = {};
  for (const k of fields) if (source[k] !== undefined) out[k] = source[k];
  return out;
}

function toPublicIssue(issue, nameMap) {
  if (!issue) return null;
  const o = pick(issue, PUBLIC_ISSUE_FIELDS);
  // Assignees: resolve the display name from the real id first, then replace the exposed id with the anonymous pseudo-id so no email leaks.
  const ids = Array.isArray(o.assigneeIds) && o.assigneeIds.length
    ? o.assigneeIds
    : (o.assigneeId ? [o.assigneeId] : []);
  o.assigneeNames = ids.map(id => nameMap[id] || null).filter(Boolean);
  o.assigneeIds = ids.map(publicUserId);
  o.assigneeId = o.assigneeId ? publicUserId(o.assigneeId) : o.assigneeId;
  // Reporters: same as assignees — resolve the display name, then substitute the anonymous pseudo-id.
  o.reporterName = o.reporterId ? (nameMap[o.reporterId] || null) : null;
  o.reporterId = o.reporterId ? publicUserId(o.reporterId) : o.reporterId;
  // Drop the internal fields carrying an email (userId), keeping only the display-name fields such as createdByName.
  delete o.createdBy; delete o.actorId;
  // Activity log: remove the actor's userId (an email), the before/after field diffs and any comment bodies.
  // before/after can hold assignees and reporters (emails), custom fields and codes from other, private projects,
  // so they are dropped wholesale from the anonymous view. Only eventType, the display name and the timestamp remain.
  if (Array.isArray(o.activities)) {
    o.activities = o.activities.map(a => {
      const { userId, before, after, comment, ...rest } = a;
      return rest;
    });
  }
  if (Array.isArray(o.attachments)) o.attachments = stripAttachmentKeys(o.attachments);
  if (Array.isArray(o.comments)) {
    // Comments: remove the author's userId (an email) and mentions (an array of emails), keeping only userName.
    o.comments = o.comments.map(c => {
      const rest = pick(c, PUBLIC_COMMENT_FIELDS);
      return { ...rest, attachments: stripAttachmentKeys(rest.attachments) };
    });
  }
  return o;
}

// Dashboard byAssignee: the keys are userIds (emails), so they are remapped to anonymous pseudo-ids and the nested issue arrays are sanitized too.
function sanitizeByAssignee(byAssignee, nameMap) {
  if (!byAssignee) return byAssignee;
  const out = {};
  for (const k of Object.keys(byAssignee)) {
    const a = byAssignee[k];
    if (a && Array.isArray(a.inProgress)) a.inProgress = a.inProgress.map(i => toPublicIssue(i, nameMap));
    out[publicUserId(k) || k] = a;
  }
  return out;
}

// ── Handlers ──

// Just the org details the public sidebar needs (name, slug, avatar). Internal information such as the member roster or plan tier is excluded.
async function buildPublicOrg(orgId) {
  if (!orgId) return null;
  try {
    const org = await orgSvc.getOrgById(orgId);
    if (!org) return null;
    return { id: orgId, name: org.name || null, slug: org.slug || null, avatarUrl: org.avatarUrl || null, avatarColor: org.avatarColor || null };
  } catch { return null; }
}

// A display-only member directory carrying the minimum needed to render assignee and author names: id, name and color.
// Emails, roles, project permissions and other sensitive or internal data are never included. Device and bot records are excluded.
// Anonymous exposure covers users of the project's org who are either:
//  - members of the team assigned to the project, when there is one, or
//  - actually assigned to one of the project's issues, so their name renders even without a team.
// With neither — no team and no assignees — nobody is exposed.
async function buildPublicMembers(project) {
  try {
    const orgId = (Array.isArray(project.orgIds) && project.orgIds[0]) || null;
    const teamId = project && project.teamId;
    const users = await authSvc.getAllUsers(orgId);
    const valid = (users || []).filter(u => u && u.userId && !String(u.userId).startsWith("DEVICE#") && u.name);
    // Collect the ids actually assigned to the project's issues.
    const assigneeIds = new Set();
    try {
      const issues = await svc.getIssuesByProject(project.id);
      for (const i of issues || []) {
        if (Array.isArray(i.assigneeIds)) i.assigneeIds.forEach(id => id && assigneeIds.add(id));
        if (i.assigneeId) assigneeIds.add(i.assigneeId);
      }
    } catch { /* if the issue lookup fails, team members only */ }
    return valid
      .filter(u => (teamId && u.teamId === teamId) || assigneeIds.has(u.userId))
      // userId is an email, so it becomes an anonymous pseudo-id. teamId is an internal UUID and not sensitive; it drives the avatar's team border color.
      .map(u => ({ userId: publicUserId(u.userId), name: u.name, color: u.color || null, teamId: u.teamId || null }));
  } catch { return []; }
}

// Team directory — only what the avatar's team border color needs (id, name, color). The member roster is not included.
async function buildPublicTeams(orgId) {
  if (!orgId) return [];
  try {
    const teams = await svc.getTeams(orgId);
    return (teams || []).map(tm => ({ id: tm.id, name: tm.name || "", color: tm.color || null }));
  } catch { return []; }
}

// GET /api/public/projects/:prefix — bootstrap: project metadata, status/type options and the member directory
exports.getProject = async (req, res, next) => {
  try {
    const project = await loadPublicProject(req.params.prefix, orgQuery(req));
    if (!project) throw notFound(req);
    const orgId = (Array.isArray(project.orgIds) && project.orgIds[0]) || null;
    const [statusOptions, typeOptions, members, org, teams] = await Promise.all([
      svc.getStatusOptions(orgId).catch(() => []),
      svc.getTypeOptions(orgId).catch(() => []),
      buildPublicMembers(project),
      buildPublicOrg(orgId),
      buildPublicTeams(orgId),
    ]);
    res.json({ success: true, data: { project: toPublicProject(project), statusOptions: statusOptions.map(stripInternal), typeOptions: typeOptions.map(stripInternal), members, teams, org } });
  } catch (e) { next(e); }
};

// GET /api/public/projects/:prefix/issues — paged list, using the same filters as the authenticated route
exports.getIssues = async (req, res, next) => {
  try {
    const project = await loadPublicProject(req.params.prefix, orgQuery(req));
    if (!project) throw notFound(req);
    // The public, unauthenticated view offers no assignee or reporter filter.
    // Since userIds are emails, allowing assigneeId or reporterId queries would turn this into an email-enumeration oracle (#12).
    const { page, pageSize, keyword, type, priority, status, tag, releaseId, startBefore, endAfter, endBefore, createdAfter, parentId, includeSubIssues, sortBy, sortOrder, since } = req.query;
    const result = await svc.getFilteredIssuesByProject(project.id, {
      page, pageSize, keyword, type, priority, status, tag, releaseId, startBefore, endAfter, endBefore, createdAfter, parentId, includeSubIssues, sortBy, sortOrder, since,
    });
    const nameMap = await buildNameMap();
    result.items = (result.items || []).map(i => toPublicIssue(i, nameMap));
    res.json({ success: true, data: result });
  } catch (e) { next(e); }
};

// GET /api/public/issues/:code — a single issue, including comments, activity log and links
exports.getIssueByCode = async (req, res, next) => {
  try {
    const found = await findPublicIssueByCode(req.params.code);
    if (!found) throw notFound(req);
    const { project, issue } = found;
    const allLinks = await linkSvc.listLinks(project.id, issue.id);
    // Links whose target is not a public project are dropped entirely, so a private issue's existence, code and id stay hidden (#11).
    const publicProjectIds = new Set((await cachedAllProjects()).filter(p => p.isPublicReadable === true).map(p => p.id));
    const links = allLinks.filter(l => !l.targetProjectId || publicProjectIds.has(l.targetProjectId)).map(l => pick(l, PUBLIC_LINK_FIELDS));
    // isBlocked likewise reflects public targets only, closing the oracle on a private blocker's state (#11).
    const isBlocked = await linkSvc.computeIsBlocked(project.id, issue.id, svc.getIssue, publicProjectIds);
    const counts = linkSvc.summarizeCounts(links);
    const nameMap = await buildNameMap();
    const data = { ...toPublicIssue(issue, nameMap), links, isBlocked, blockedByCount: counts.blockedBy, blocksCount: counts.blocks };
    res.json({ success: true, data });
  } catch (e) { next(e); }
};

// GET /api/public/projects/:prefix/dashboard — dashboard aggregation scoped to the public project
exports.getDashboard = async (req, res, next) => {
  try {
    const project = await loadPublicProject(req.params.prefix, orgQuery(req));
    if (!project) throw notFound(req);
    const orgId = (Array.isArray(project.orgIds) && project.orgIds[0]) || null;
    const stats = await svc.getDashboardStats({ projectIdScope: [project.id], orgId });
    const nameMap = await buildNameMap();
    // The issue arrays embedded in the aggregation are sanitized too: internal and S3 keys removed, assignee names resolved and assignee ids anonymized.
    if (Array.isArray(stats.urgent)) stats.urgent = stats.urgent.map(i => toPublicIssue(i, nameMap));
    if (Array.isArray(stats.recent)) stats.recent = stats.recent.map(i => toPublicIssue(i, nameMap));
    stats.byAssignee = sanitizeByAssignee(stats.byAssignee, nameMap);
    res.json({ success: true, data: stats });
  } catch (e) { next(e); }
};

// GET /api/public/projects/:prefix/releases — the public project's releases
exports.getReleases = async (req, res, next) => {
  try {
    const project = await loadPublicProject(req.params.prefix, orgQuery(req));
    if (!project) throw notFound(req);
    // Anonymous callers see only releases explicitly marked isPublic.
    const releases = await svc.getReleasesByProject(project.id);
    res.json({ success: true, data: (releases || []).filter(r => r.isPublic === true) });
  } catch (e) { next(e); }
};

// ── Documents ──
// Only docs of public projects are exposed, and only those with org visibility (documentService's
// anonymous viewer). The org space itself is never public: it is org-wide internal material with no
// public project behind it. Authors are reduced to display names and attachments are dropped —
// there is no anonymous download path for doc files.
function toPublicDoc(doc) {
  if (!doc) return null;
  return pick(doc, PUBLIC_DOC_FIELDS);
}

async function publicDocsOf(projects) {
  const arrays = await Promise.all(
    projects.map(p => {
      const orgId = (Array.isArray(p.orgIds) && p.orgIds[0]) || null;
      return docSvc.listPublicDocs(orgId, p.id).catch(() => []);
    })
  );
  return arrays.flat().map(toPublicDoc);
}

// GET /api/public/projects/:prefix/docs — the public project's documents (metadata only)
exports.getProjectDocs = async (req, res, next) => {
  try {
    const project = await loadPublicProject(req.params.prefix, orgQuery(req));
    if (!project) throw notFound(req);
    res.json({ success: true, data: await publicDocsOf([project]) });
  } catch (e) { next(e); }
};

// GET /api/public/projects/:prefix/docs/:docId — one document, body included
exports.getProjectDoc = async (req, res, next) => {
  try {
    const project = await loadPublicProject(req.params.prefix, orgQuery(req));
    if (!project) throw notFound(req);
    const orgId = (Array.isArray(project.orgIds) && project.orgIds[0]) || null;
    const doc = await docSvc.getPublicDoc(orgId, project.id, req.params.docId);
    if (!doc) throw notFound(req);
    res.json({ success: true, data: toPublicDoc(doc) });
  } catch (e) { next(e); }
};

// GET /api/public/orgs/:slug/docs — documents across the org's public projects
exports.getOrgDocs = async (req, res, next) => {
  try {
    const found = await loadPublicOrg(req.params.slug);
    if (!found) throw notFound(req);
    res.json({ success: true, data: await publicDocsOf(found.projects) });
  } catch (e) { next(e); }
};

// GET /api/public/orgs/:slug/docs/:spaceId/:docId — one document of a public project of that org
exports.getOrgDoc = async (req, res, next) => {
  try {
    const found = await loadPublicOrg(req.params.slug);
    if (!found) throw notFound(req);
    // spaceId must be one of the org's public projects — the org space and private projects are out.
    const project = found.projects.find(p => p.id === req.params.spaceId);
    if (!project) throw notFound(req);
    const doc = await docSvc.getPublicDoc(found.orgId, project.id, req.params.docId);
    if (!doc) throw notFound(req);
    res.json({ success: true, data: toPublicDoc(doc) });
  } catch (e) { next(e); }
};

// GET /api/public/issues/:code/attachments/:attachmentId/url — download an issue attachment
exports.getAttachmentUrl = async (req, res, next) => {
  try {
    const found = await findPublicIssueByCode(req.params.code);
    if (!found) throw notFound(req);
    const att = (found.issue.attachments || []).find(a => a.id === req.params.attachmentId);
    if (!att || !(await fileSvc.isIssueFile(att.s3Key, { projectId: found.project.id, issueId: found.issue.id }))) { const e = new Error(t("errors.file.attachment_not_found", resolveRequestLocale(req))); e.statusCode = 404; throw e; }
    const url = fileSvc.publicAttachmentUrl(att.s3Key)
      || await fileSvc.generateDownloadUrl(att.s3Key, att.fileName);
    res.json({ success: true, data: { url } });
  } catch (e) { next(e); }
};

// GET /api/public/issues/:code/comments/:commentId/attachments/:attachmentId/url — download a comment attachment
exports.getCommentAttachmentUrl = async (req, res, next) => {
  try {
    const found = await findPublicIssueByCode(req.params.code);
    if (!found) throw notFound(req);
    const comment = (found.issue.comments || []).find(c => c.id === req.params.commentId);
    if (!comment) { const e = new Error(t("errors.comment.not_found", resolveRequestLocale(req))); e.statusCode = 404; throw e; }
    const att = (comment.attachments || []).find(a => a.id === req.params.attachmentId);
    if (!att || !(await fileSvc.isIssueFile(att.s3Key, { projectId: found.project.id, issueId: found.issue.id, commentId: comment.id }))) { const e = new Error(t("errors.file.attachment_not_found", resolveRequestLocale(req))); e.statusCode = 404; throw e; }
    const url = fileSvc.publicAttachmentUrl(att.s3Key)
      || await fileSvc.generateDownloadUrl(att.s3Key, att.fileName);
    res.json({ success: true, data: { url } });
  } catch (e) { next(e); }
};

// ── Org-level public handlers ──
// /api/public/orgs/:slug[/issues|dashboard|releases] — exposes only that org's public projects, bundled together.
// Private projects, issues and releases are never included — loadPublicOrg lets only public projects through.

// GET /api/public/orgs/:slug — org metadata, the public project list, the union of their members, and status/type options
exports.getOrgMeta = async (req, res, next) => {
  try {
    const found = await loadPublicOrg(req.params.slug);
    if (!found) throw notFound(req);
    const { orgId, projects } = found;
    const [statusOptions, typeOptions, org, memberArrays, teams] = await Promise.all([
      svc.getStatusOptions(orgId).catch(() => []),
      svc.getTypeOptions(orgId).catch(() => []),
      buildPublicOrg(orgId),
      Promise.all(projects.map(p => buildPublicMembers(p))),
      buildPublicTeams(orgId),
    ]);
    // Union the per-project member directories, deduplicated on the anonymous userId.
    const memberMap = new Map();
    for (const arr of memberArrays) for (const m of arr || []) if (!memberMap.has(m.userId)) memberMap.set(m.userId, m);
    res.json({ success: true, data: {
      org,
      projects: projects.map(toPublicProject),
      members: [...memberMap.values()],
      teams,
      statusOptions: statusOptions.map(stripInternal),
      typeOptions: typeOptions.map(stripInternal),
    } });
  } catch (e) { next(e); }
};

// GET /api/public/orgs/:slug/issues — paged search across the org's public projects
exports.getOrgIssues = async (req, res, next) => {
  try {
    const found = await loadPublicOrg(req.params.slug);
    if (!found) throw notFound(req);
    const { orgId, projects } = found;
    const allowIds = projects.map(p => p.id);
    // A projectId in the request is intersected with the public set, so a private project cannot be targeted.
    let scope = allowIds;
    if (req.query.projectId) {
      const want = new Set(String(req.query.projectId).split(",").map(s => s.trim()).filter(Boolean));
      scope = allowIds.filter(id => want.has(id));
      if (!scope.length) { res.json({ success: true, data: { items: [], page: 1, pageSize: 0, total: 0, totalPages: 0 } }); return; }
    }
    // Public view: no assignee or reporter filter, which would be an email-enumeration oracle (#12).
    const { page, pageSize, keyword, type, priority, status, tag, releaseId, startBefore, endAfter, endBefore, createdAfter, parentId, includeSubIssues, sortBy, sortOrder, since } = req.query;
    const result = await svc.searchIssues({
      orgId, projectId: scope.join(","),
      page, pageSize, keyword, type, priority, status, tag, releaseId, startBefore, endAfter, endBefore, createdAfter, parentId, includeSubIssues, sortBy, sortOrder, since,
    });
    const nameMap = await buildNameMap();
    result.items = (result.items || []).map(i => toPublicIssue(i, nameMap));
    res.json({ success: true, data: result });
  } catch (e) { next(e); }
};

// GET /api/public/orgs/:slug/dashboard — dashboard aggregation scoped to the org's public projects
exports.getOrgDashboard = async (req, res, next) => {
  try {
    const found = await loadPublicOrg(req.params.slug);
    if (!found) throw notFound(req);
    const { orgId, projects } = found;
    const stats = await svc.getDashboardStats({ projectIdScope: projects.map(p => p.id), orgId });
    const nameMap = await buildNameMap();
    if (Array.isArray(stats.urgent)) stats.urgent = stats.urgent.map(i => toPublicIssue(i, nameMap));
    if (Array.isArray(stats.recent)) stats.recent = stats.recent.map(i => toPublicIssue(i, nameMap));
    stats.byAssignee = sanitizeByAssignee(stats.byAssignee, nameMap);
    res.json({ success: true, data: stats });
  } catch (e) { next(e); }
};

// GET /api/public/orgs/:slug/releases — only the isPublic releases among the org's public projects
exports.getOrgReleases = async (req, res, next) => {
  try {
    const found = await loadPublicOrg(req.params.slug);
    if (!found) throw notFound(req);
    const { projects } = found;
    const arrays = await Promise.all(projects.map(p => svc.getReleasesByProject(p.id).catch(() => [])));
    res.json({ success: true, data: arrays.flat().filter(r => r.isPublic === true) });
  } catch (e) { next(e); }
};

// GET /api/public/policy/:kind?lang=ko|en — where the privacy policy / terms of service live.
// When the system org has the doc, the client is pointed at it (public docs route); otherwise the
// built-in default text is returned for the client to render.
exports.getPolicy = async (req, res, next) => {
  try {
    const kind = req.params.kind;
    if (!systemOrgSvc.POLICY_KINDS.includes(kind)) {
      const e = new Error(t("errors.policy.not_found", resolveRequestLocale(req)));
      e.statusCode = 404;
      e.errorCode = "NOT_FOUND";
      throw e;
    }
    const q = req.query.lang;
    // Policies exist in ko and en only: a Japanese request reads English.
    const lang = q === "en" || q === "ko" ? q : contentLang(resolveRequestLocale(req));
    const doc = await systemOrgSvc.findPolicyDoc(kind, lang);
    if (doc) {
      res.json({ success: true, data: { redirect: { orgSlug: systemOrgSvc.SYSTEM_ORG_SLUG, ...doc } } });
      return;
    }
    const { title, markdown } = POLICY_DEFAULTS[kind][lang];
    res.json({ success: true, data: { title, markdown } });
  } catch (e) { next(e); }
};
