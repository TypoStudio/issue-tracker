const crypto = require("crypto");
const webhookSvc = require("./webhookService");
const { t, contentLang } = require("../i18n");
const { normalizeWorkMinutes, formatWorkTime, DEFAULT_WORK_MINUTES } = require("../utils/workTime");
const { getRepos } = require("../repositories");
const { stripHtml } = require("../utils/stripHtml");
// CRM SLA facts (issue.sla) and their evaluation — pure functions, no I/O.
const crmSla = require("./crmSla");

// Teams/projects metadata CRUD is delegated to orgRepo (backend abstraction) — DB_BACKEND picks dynamo/postgres.
//   dynamo: TEAM#/PROJECT# metadata plus a TEAMS/PROJECTS collection dual-write (same keys as before)
//   postgres: a single row in teams / projects
const orgRepo = () => getRepos().orgRepo;

// Release and activity data access is delegated to repos as well — DB_BACKEND picks dynamo/postgres.
//   dynamo: stored under org-scoped keys (PK=ORG#<orgId>#PROJECT#<projectId>), migrated from the legacy non-org keys.
//   postgres: a single row in releases / activity (org_id column).
// The signatures take only projectId, so each function derives orgId via getProjectOrgId and threads it to the repo.
const releaseRepo = () => getRepos().releaseRepo;
const activityRepo = () => getRepos().activityRepo;
// Data access for issue bodies, assignee references and project moves (Phase 3.5 Slice A). Org-scoped keys live inside the repo.
// Issue-body writes go through a wrapper that drops the project's cached stats list (IST-120), so a
// write made through this module is never followed by a stale dashboard/sidebar count in this process.
let _issueRepoBase = null;
let _issueRepoWrapped = null;
const issueRepo = () => {
  const base = getRepos().issueRepo;
  if (base !== _issueRepoBase) { _issueRepoBase = base; _issueRepoWrapped = withStatsInvalidation(base); }
  return _issueRepoWrapped;
};
// A Proxy rather than a copy, so every other method is read live from the repo.
const STATS_WRITES = new Set(["create", "update", "updateWithActivity", "delete", "deleteByProjectBatch"]); // (orgId, projectId, ...)
function withStatsInvalidation(repo) {
  return new Proxy(repo, {
    get(target, name) {
      const fn = target[name];
      if (typeof fn !== "function") return fn;
      if (STATS_WRITES.has(name)) {
        return async (orgId, projectId, ...rest) => {
          try { return await fn.call(target, orgId, projectId, ...rest); } finally { invalidateStatsIssues(projectId); }
        };
      }
      if (name === "move") {
        return async (orgId, oldProjectId, newProjectId, ...rest) => {
          try { return await fn.call(target, orgId, oldProjectId, newProjectId, ...rest); } finally {
            invalidateStatsIssues(oldProjectId);
            invalidateStatsIssues(newProjectId);
          }
        };
      }
      return fn;
    },
  });
}
// CRM account/contact data access (company-name mapping and so on). Org-scoped keys live inside the repo.
const accountRepo = () => getRepos().accountRepo;

// Lambda gets env vars from serverless.yml environment; local uses .env.
// Falls back to local dynamodb-local default names when not set.
const RELEASES_TABLE = process.env.DYNAMODB_RELEASES_TABLE || "IssueReleases";
const CONFIG_TABLE   = process.env.DYNAMODB_CONFIG_TABLE   || "IssueConfig";

// ─── Helpers ───
const uuid = () => crypto.randomUUID();
const now = () => new Date().toISOString();

// Project template — 'default' (regular issues) | 'crm' (customer-support ticket mode). Defaults to 'default'.
const PROJECT_TEMPLATES = ["default", "crm"];
function normalizeProjectTemplate(v) {
  if (v === undefined || v === null || v === "") return "default";
  if (!PROJECT_TEMPLATES.includes(v)) {
    const e = new Error(t("errors.project.template_invalid")); e.statusCode = 400; throw e;
  }
  return v;
}

// Whitelist of CRM ticket extension fields (the issue.crm object). Unknown keys yield 400.
const CRM_FIELD_KEYS = new Set([
  "receivedAt", "channel", "serviceType", "category", "receptionType",
  "cause", "resolutionMethod", "resolutionNote", "handlerName", "misjudgedFault",
  "contactPhone",
]);
function validateCrmFields(crm) {
  if (crm === undefined || crm === null) return;
  if (typeof crm !== "object" || Array.isArray(crm)) {
    const e = new Error(t("errors.issue.crm_invalid")); e.statusCode = 400; throw e;
  }
  for (const k of Object.keys(crm)) {
    if (!CRM_FIELD_KEYS.has(k)) {
      const e = new Error(t("errors.issue.crm_invalid")); e.statusCode = 400; throw e;
    }
  }
}

// Tickets in a CRM project (template='crm') cannot be created without an accountId.
// Unregistered company ids are rejected too. accountService is required lazily to avoid a circular import.
async function assertCrmAccount(projectId, orgId, accountId) {
  const project = await getProject(projectId);
  if (project?.template !== "crm") return;
  const bad = () => { const e = new Error(t("errors.issue.account_required")); e.statusCode = 400; return e; };
  if (!accountId) throw bad();
  if (!orgId) return; // legacy paths with no resolvable org skip the existence check and only enforce presence
  const account = await require("./accountService").getAccount(orgId, accountId);
  if (!account) throw bad();
}

// Status label → category fallback (same rule as the dashboard's getCategory), for options with no status.category.
const LABEL_CATEGORY = {
  "백로그": "todo", "정책확정": "todo", "정책재확인": "todo", "계획됨": "todo",
  "작업설계": "doing", "진행 중": "doing", "진행중": "doing",
  "개발배포준비": "doing", "QA요청": "doing", "QA완료": "doing", "QA실패": "doing",
  "리뷰 중": "doing", "블로커": "doing",
  "배포준비": "done", "배포완료": "done", "완료": "done", "연기": "done", "폐기": "done",
};
// Status key → category (todo/doing/done). status.category wins; otherwise fall back to the label.
// Used for automatic resolvedAt recording — handles CRM statuses (crm_resolved/crm_closed, category:'done') and regular ones alike.
function deriveCategory(statusKey, statusOpts) {
  if (!statusKey) return null;
  const opt = (statusOpts || []).find((s) => s && s.key === statusKey);
  if (opt && opt.category) return opt.category;
  const label = opt ? (opt.label || statusKey) : statusKey;
  return LABEL_CATEGORY[label] || null;
}

// Resolution (해결상태) rules, shared by createIssue and updateIssue.
//   - the value must be a key the org has configured; "" / null clears it
//   - it is required when an issue lands in a done-category status, so no issue is completed blank
//   - it is cleared automatically when an issue is reopened out of done (same rule as resolvedAt)
// An org with no configured options is exempt — there is nothing to pick, so requiring one would
// deadlock every completion. That keeps orgs predating this field working until they seed defaults.
function assertResolutionValue(value, resolutionOpts) {
  if (value === undefined || value === null || value === "") return;
  if (!(resolutionOpts || []).some((r) => r && r.key === value)) {
    const e = new Error(t("errors.issue.resolution_invalid"));
    e.statusCode = 400; e.errorCode = "INVALID_RESOLUTION";
    throw e;
  }
}

// CRM projects are exempt from the resolution rules: their crm_resolved / crm_closed statuses plus
// crm.resolutionMethod / crm.cause already carry the outcome, so a third axis would only duplicate it.
// A stored value is still validated — only the required-on-done rule is skipped.
async function isCrmProjectTemplate(projectId) {
  try {
    const project = await getProject(projectId);
    return project?.template === "crm";
  } catch { return false; }
}

function requireResolution(resolutionOpts) {
  const e = new Error(t("errors.issue.resolution_required"));
  e.statusCode = 400; e.errorCode = "RESOLUTION_REQUIRED";
  e.resolutionOptions = (resolutionOpts || []).map((r) => r.key);
  return e;
}

// ─── Activity Log (Phase 2-2) ───
// Data access is delegated to activityRepo; the service keeps only event payload construction and actor normalization.
// The signature is unchanged (projectId only) — orgId is derived internally and threaded to the repo.
// Cursor pagination is encapsulated by the repo (opaque token), so the service no longer decodes/encodes it.
// Builds the activity-log event domain object (no I/O).
// Shared by recordActivity (single write) and updateIssue's atomic transaction path (issueRepo.updateWithActivity).
function buildActivityEvent(projectId, { issueId, eventType, actor, before, after, comment, createdAt } = {}) {
  return {
    type: "ACTIVITY",
    eventId: uuid(),
    projectId,
    issueId: issueId || null,
    eventType,
    actorId: actor?.userId || null,
    actorType: actor?.type || "human",
    actorTokenId: actor?.tokenId || null,
    actorRunId: actor?.runId || null,
    actorParentRunId: actor?.parentRunId || null,
    actorPluginId: actor?.pluginId || null,
    before: before || null,
    after: after || null,
    comment: comment || null,
    createdAt: createdAt || now(),
  };
}

async function recordActivity(projectId, opts = {}) {
  if (!projectId || !opts.eventType) return null;
  const event = buildActivityEvent(projectId, opts);
  try {
    // Activity is always written under a valid orgId; legacy projects fall back to the default org so nothing is silently dropped.
    const orgId = await getActivityOrgId(projectId);
    return await activityRepo().record(orgId, projectId, event);
  } catch (err) {
    console.error("recordActivity 실패(무시):", err?.message || err);
    return null;
  }
}

// ─── Agent rows in an issue's history (IST-50) ───
// Written straight to the issue record, never through updateIssue: that path fires issue.updated
// webhooks, triggers and notifications, and a trigger's own log line must not wake triggers again.
const AGENT_ACTIVITY_TYPES = new Set([
  "agent_session_started", "agent_session_restarted", "agent_session_ended",
  "agent_job_created", "agent_job_started", "agent_job_session", "agent_job_waiting", "agent_job_closed",
]);
// Rows that open a span a session end is measured from, and rows after which a session counts as over.
const SESSION_OPENERS = new Set(["agent_session_started", "agent_session_restarted"]);
const SESSION_CLOSERS = new Set(["agent_session_ended", "agent_job_closed"]);
const AGENT_END_REASONS = new Set(["exited", "failed", "stopped"]);

const shortId = (id) => String(id || "").slice(0, 8);

function formatDuration(msTotal, lang) {
  const sec = Math.max(0, Math.round((Number(msTotal) || 0) / 1000));
  if (sec < 60) return t("activity.duration.s", lang, { s: sec });
  if (sec < 3600) return t("activity.duration.ms", lang, { m: Math.floor(sec / 60), s: sec % 60 });
  return t("activity.duration.hm", lang, { h: Math.floor(sec / 3600), m: Math.floor((sec % 3600) / 60) });
}

function agentActivityVars(type, p, lang) {
  switch (type) {
    case "agent_session_started":
      return { detail: [p.runner, p.model, p.permissionMode].filter(Boolean).join(" · ") || "-", session: shortId(p.sessionId) };
    case "agent_session_restarted":
      return { session: shortId(p.sessionId) };
    case "agent_session_ended":
      return { reason: t(`activity.agent_end.${p.reason}`, lang), duration: formatDuration(p.durationMs, lang), session: shortId(p.sessionId) };
    case "agent_job_created":
      return { trigger: p.triggerName || "-", event: p.eventType || "-", job: shortId(p.jobId) };
    case "agent_job_started":
    case "agent_job_waiting":
      return { trigger: p.triggerName || "-", job: shortId(p.jobId) };
    case "agent_job_session":
      return { trigger: p.triggerName || "-", job: shortId(p.jobId), session: shortId(p.sessionId) };
    case "agent_job_closed":
      return { result: t(`activity.agent_job_result.${p.result}`, lang), trigger: p.triggerName || "-", job: shortId(p.jobId) };
    default:
      return {};
  }
}

// Agent rows for one issue are written one after another. The append is a read-modify-write of the
// whole array, and a single event can fire several personal triggers at once — without this, the
// last of them to write would drop the others' lines.
const _agentActivityChains = new Map();

// Returns the appended row, or null when nothing was written (unknown issue, a duplicate report, or a
// row the session's or job's history does not allow next). Every open browser window sees the same
// session change, and a retried report must not add a second line.
function recordAgentActivity(projectId, issueId, opts = {}) {
  const key = `${projectId}/${issueId}`;
  const run = (_agentActivityChains.get(key) || Promise.resolve()).then(() => appendAgentActivity(projectId, issueId, opts));
  const tail = run.catch(() => {});
  _agentActivityChains.set(key, tail);
  tail.then(() => { if (_agentActivityChains.get(key) === tail) _agentActivityChains.delete(key); });
  return run;
}

async function appendAgentActivity(projectId, issueId, { type, params = {}, userId = null, userName = "", actorType = "human", at } = {}) {
  if (!AGENT_ACTIVITY_TYPES.has(type) || !projectId || !issueId) return null;
  const orgId = await getProjectOrgId(projectId);
  const issue = await issueRepo().getById(orgId, projectId, issueId);
  if (!issue) return null;
  const activities = Array.isArray(issue.activities) ? issue.activities.slice() : [];
  const isJob = type.startsWith("agent_job");
  if (isJob ? !params.jobId : !params.sessionId) return null;
  // The rows already written for this job / this session, oldest first.
  const ofJob = activities.filter((a) => a && String(a.type).startsWith("agent_job") && a.params?.jobId === params.jobId);
  const ofSession = activities.filter((a) => a && params.sessionId && a.params?.sessionId === params.sessionId);
  const lastOfSession = ofSession[ofSession.length - 1];
  switch (type) {
    // Once per job.
    case "agent_job_created":
    case "agent_job_started":
    case "agent_job_closed":
      if (ofJob.some((a) => a.type === type)) return null;
      break;
    // Once per session the job ran in.
    case "agent_job_session":
      if (ofJob.some((a) => a.type === type && a.params?.sessionId === params.sessionId)) return null;
      break;
    // Each time the job starts waiting, but not twice in a row.
    case "agent_job_waiting":
      if (ofJob.length && ofJob[ofJob.length - 1].type === type) return null;
      break;
    // A session's own rows follow its life: started once, restarted only after it ended, ended
    // only while it is open. Every window that sees the same change reports it; the rest are dropped.
    case "agent_session_started":
      if (ofSession.some((a) => a.type === type)) return null;
      break;
    case "agent_session_restarted":
      if (!lastOfSession || !SESSION_CLOSERS.has(lastOfSession.type)) return null;
      break;
    case "agent_session_ended":
      if (!lastOfSession || !SESSION_OPENERS.has(lastOfSession.type)) return null;
      break;
  }

  const nowMs = Date.now();
  let timestamp = now();
  const rowParams = { ...params };
  if (type === "agent_session_ended") {
    // The duration runs from the start or restart that opened this span, as written here rather
    // than by a client clock.
    if (!AGENT_END_REASONS.has(rowParams.reason)) rowParams.reason = "exited";
    const startMs = new Date(lastOfSession.timestamp).getTime() || nowMs;
    // A window that was closed when the session ended reports it later with the session's last
    // activity time; clamp so a skewed clock cannot place the end before the start or in the future.
    const endMs = Math.min(nowMs, Math.max(startMs, Number(at) || nowMs));
    rowParams.durationMs = endMs - startMs;
    timestamp = new Date(endMs).toISOString();
  }

  const lang = await resolveOrgLang(orgId);
  const row = {
    id: uuid(), type,
    description: t(type === "agent_job_session" ? `activity.agent_job_session_${rowParams.resumed ? "resumed" : "new"}` : `activity.${type}`, lang, agentActivityVars(type, rowParams, lang)),
    params: rowParams, timestamp, user: userName || "", userId: userId || null,
  };
  activities.push(row);
  await issueRepo().update(orgId, projectId, issueId, { activities });
  await recordActivity(projectId, { issueId, eventType: type, actor: { userId, type: actorType }, after: rowParams, createdAt: timestamp });
  return row;
}

async function getIssueActivity(projectId, issueId, { limit = 50, cursor } = {}) {
  const orgId = await getActivityOrgId(projectId);
  return activityRepo().listByIssue(orgId, projectId, issueId, { limit, cursor });
}

async function getProjectActivity(projectId, { since, limit = 50, cursor } = {}) {
  const orgId = await getActivityOrgId(projectId);
  return activityRepo().listByProject(orgId, projectId, { since, limit, cursor });
}

// ─── Teams ───
// Data access is delegated to orgRepo (metadata + collection dual-write, or a single row, encapsulated per backend). The service keeps only org visibility and resolution orchestration.
// orgId: the single org the team belongs to, fixed to the active org at creation. Empty string when unset (global/single-tenant).
async function createTeam({ name, color, orgId }) {
  return orgRepo().createTeam({ id: uuid(), name, color: color || "", orgId: orgId || "", createdAt: now() });
}

// With orgId, returns that org's teams plus teams with no orgId (global / pre-backfill). Without it, returns everything.
async function getTeams(orgId) {
  return orgRepo().getTeams(orgId);
}

// Fetches a single team's metadata — used to read the team's orgId when a project inherits orgIds.
async function getTeam(id) {
  return orgRepo().getTeam(id);
}

// Teams belonging directly to this org. Used by the org-delete cascade.
async function getTeamsByOrgId(orgId) {
  return orgRepo().getTeamsByOrgId(orgId);
}

async function updateTeam(id, updates) {
  return orgRepo().updateTeam(id, updates);
}

async function deleteTeam(id) {
  return orgRepo().deleteTeam(id);
}

// ─── Projects ───
// Derives a project's orgIds (a single org): inherit the team's orgId when there is a team, otherwise
// use the active org at create/update time. With neither, an empty array means global (legacy).
async function resolveProjectOrgIds({ teamId, activeOrgId }) {
  if (teamId) {
    const team = await getTeam(teamId);
    const teamOrgId = team && team.orgId;
    if (teamOrgId) return [teamOrgId];
  }
  return activeOrgId ? [activeOrgId] : [];
}

// orgIds: the single org the project belongs to, inherited from the team or derived from the active org (resolveProjectOrgIds).
// isPublicReadable: whether anonymous (logged-out) read-only access is allowed. Defaults to false (private).
async function createProject({ id, name, prefix, color, teamId, webhookUrl, maxFileSizeMb, orgId, createdBy, createdByName, isPublicReadable, confidential, template }) {
  const tmpl = normalizeProjectTemplate(template);
  const orgIds = await resolveProjectOrgIds({ teamId, activeOrgId: orgId });
  const created = await orgRepo().createProject({
    id: id || uuid(), name, prefix, color, teamId: teamId || "", webhookUrl: webhookUrl || "",
    maxFileSizeMb: maxFileSizeMb || 3 /* default 3MB */, isPublicReadable: isPublicReadable === true,
    confidential: confidential === true,
    template: tmpl,
    orgIds, createdBy: createdBy || null, createdByName: createdByName || null, createdAt: now(),
  });
  // A caller that chose the id may have looked it up first (org import does), caching "no such project".
  invalidateProjectCache(created.id);
  // For the CRM template, seed the taxonomy and CRM status set into the org (only what is missing). Best-effort.
  if (tmpl === "crm" && orgId) {
    await seedCrmDefaults(orgId).catch((e) => console.error("CRM 기본값 시딩 실패(무시):", e?.message || e));
  }
  return created;
}

// One creator of a prefix at a time, whether the project comes from the form or from a file. After
// success the reservation is left to run out, so a list that lags behind the write cannot let a second
// creator through. Returns the function that gives it back on failure.
const PREFIX_HOLD_MS = 15000;
const PREFIX_RESERVATION = "__prefix__";
async function reserveProjectPrefix(orgId, prefix, busyError, holderId) {
  if (!orgId) return async () => {};
  const repo = getRepos().itkImportRepo;
  // A holder may ask again for what it already has.
  if (holderId) await repo.unlockExport(orgId, { projectId: PREFIX_RESERVATION, exportId: String(prefix).toUpperCase(), importId: holderId });
  const claim = { projectId: PREFIX_RESERVATION, exportId: String(prefix).toUpperCase(), importId: holderId || uuid(), now: now(), lockedUntil: new Date(Date.now() + PREFIX_HOLD_MS).toISOString() };
  if (!(await repo.lockExport(orgId, claim))) throw busyError();
  return () => repo.unlockExport(orgId, claim).catch(() => {});
}

// For a holder whose project is gone again, so the same prefix can be used straight away.
function releaseProjectPrefix(orgId, prefix, holderId) {
  return getRepos().itkImportRepo.unlockExport(orgId, { projectId: PREFIX_RESERVATION, exportId: String(prefix).toUpperCase(), importId: holderId }).catch(() => {});
}

// Legacy (global) test: missing or empty orgIds means visible from every org, and treated as belonging to none during the org-delete cascade.
function isLegacyGlobalProject(p) {
  return !Array.isArray(p.orgIds) || p.orgIds.length === 0;
}

// Active-org visibility filter: visible when orgIds contains orgId, or when the project is legacy (global).
// When orgId is falsy (single-tenant, or no org context) nothing is filtered and everything passes.
function projectVisibleInOrg(p, orgId) {
  if (!orgId) return true;
  if (isLegacyGlobalProject(p)) return true;
  return p.orgIds.includes(orgId);
}

// Set of project ids reachable from the active org (member + legacy). The single source of truth for cross-project query scope.
async function getActiveOrgProjectIds(orgId) {
  const all = await getProjects();
  return all.filter(p => projectVisibleInOrg(p, orgId)).map(p => p.id);
}

// The normal project list — archived (archived=true) projects are excluded.
// Sidebar, issue list, dashboard and the project dropdown all go through this function,
// so filtering once here makes archived projects disappear from every ordinary screen.
// With orgId, an extra active-org visibility filter (member + legacy) applies. Without it, everything as before.
// orgRepo.getProjects already applies the org visibility filter (member + legacy/global); the service only drops archived ones.
async function getProjects(orgId) {
  const all = await orgRepo().getProjects(orgId);
  return all.filter(p => p.archived !== true);
}

// Archived projects only — used by the dedicated section of the project management (settings) screen.
async function getArchivedProjects(orgId) {
  const all = await orgRepo().getProjects(orgId);
  return all.filter(p => p.archived === true);
}

// Projects that carry this orgId in orgIds directly (legacy excluded). Used by the org-delete cascade.
async function getProjectsByOrgId(orgId) {
  return orgRepo().getProjectsByOrgId(orgId);
}

// Short-lived read cache for project records. getProjectOrgId (called from 33 places), the IDOR guard and
// per-project org resolution in search all read the same project repeatedly, so this caches the rarely-changing
// project metadata briefly to cut duplicate GetItems. Mutations (update/archive/delete) invalidate it immediately to avoid a stale org scope.
const _projectCache = new Map(); // id -> { at, data }
const PROJECT_CACHE_TTL_MS = 30 * 1000;
function invalidateProjectCache(id) { if (id) _projectCache.delete(id); }

async function getProject(id) {
  if (!id) return null;
  const nowMs = Date.now();
  const hit = _projectCache.get(id);
  if (hit && nowMs - hit.at < PROJECT_CACHE_TTL_MS) return hit.data;
  const data = await orgRepo().getProject(id);
  _projectCache.set(id, { at: nowMs, data });
  return data;
}

// When teamId changes, orgIds is re-derived from the team's org (or the active org when there is no team) and saved along with it.
async function updateProject(id, updates, activeOrgId) {
  const next = { ...updates };
  if ("template" in next) next.template = normalizeProjectTemplate(next.template);
  if ("teamId" in next) {
    next.orgIds = await resolveProjectOrgIds({ teamId: next.teamId, activeOrgId });
  }
  const saved = await orgRepo().updateProject(id, next);
  invalidateProjectCache(id); // so org / public flag / prefix changes take effect immediately
  return saved;
}

// Archive/unarchive a project (soft, reversible). The archived flag is synced to both metadata and collection (encapsulated by orgRepo).
// Hard deletion (purgeProject) is allowed only for archived projects.
async function archiveProject(id, archived) {
  const isArchived = archived !== false; // defaults to true
  const saved = await orgRepo().updateProject(id, {
    archived: isArchived,
    archivedAt: isArchived ? now() : null,
  });
  invalidateProjectCache(id);
  return saved;
}

// Deletes only the project metadata, leaving child data untouched. Used as the final step of purgeProject.
async function deleteProjectMeta(id) {
  const r = await orgRepo().deleteProject(id);
  invalidateProjectCache(id);
  return r;
}

// ── Project hard delete (cascade) ──
// Safety rail: only archived (archived=true) projects may be purged. The controller checks this before calling.
//
// All data access goes through repos (backend abstraction); the service only resolves orgId and orchestrates the steps.
// Project-scoped data:
//  - issueRepo: issue bodies, ASSIGN#/LINK#/SUGGESTION#/WEBHOOK# records, and mentions (forward/reverse, sourced from this project)
//  - releaseRepo / activityRepo: per-project releases and activity logs
//  - S3 prefix upload/projects/<id>/ (fileService)

// Counts activity-log entries. activityRepo exposes no count, so listByProject is walked at the
// maximum page size (200) and accumulated using the opaque cursor. Backend-agnostic.
async function countActivity(projectId) {
  const orgId = await getProjectOrgId(projectId);
  let count = 0, cursor;
  do {
    const { items, nextCursor } = await activityRepo().listByProject(orgId, projectId, { limit: 200, cursor });
    count += (items || []).length;
    cursor = nextCursor;
  } while (cursor);
  return count;
}

// Per-project counts for org usage reporting. Issues, links, suggestions, webhooks, sub-issues, comments,
// attachments and tag breakdowns come from issueRepo.countsByProject (backend-encapsulated); releases and activity are counted separately and cheaply.
async function getProjectCounts(projectId) {
  const orgId = await getProjectOrgId(projectId);
  const [counts, releases, activity] = await Promise.all([
    issueRepo().countsByProject(orgId, projectId),
    releaseRepo().listByProject(orgId, projectId),
    countActivity(projectId),
  ]);
  return {
    issues: counts.issues,
    links: counts.links,
    suggestions: counts.suggestions,
    webhooks: counts.webhooks,
    subIssues: counts.subIssues,
    comments: counts.comments,
    attCount: counts.attCount,
    attBytes: counts.attBytes,
    tags: counts.tags,
    releases: releases.length,
    activity,
  };
}

// Preview of how much a hard delete would remove. The frontend shows this in the confirmation dialog.
async function getProjectPurgePreview(id) {
  const fileSvc = require("./fileService");
  const orgId = await getProjectOrgId(id);
  const [counts, releases, activity, attachments] = await Promise.all([
    issueRepo().countsByProject(orgId, id),
    releaseRepo().listByProject(orgId, id),
    countActivity(id),
    fileSvc.countByPrefix(`upload/projects/${id}/`),
  ]);
  return {
    issues: counts.issues,
    links: counts.links,
    suggestions: counts.suggestions,
    webhooks: counts.webhooks,
    assignRefs: counts.assignRefs,
    releases: releases.length,
    activity,
    mentions: counts.mentions,
    attachments,
  };
}

// Runs one hard-delete batch: deletes part of a step and returns progress.
// The frontend keeps calling while done=false and shows deleted/total as a percentage.
//
// Step order: issue partition → mentions (forward + reverse) → releases → activity → docs (S3 + rows) → S3 → metadata.
// Each call handles one batch (at most BATCH items) of one step.
const PURGE_BATCH = 200;

async function purgeProjectBatch(id, cursor) {
  const fileSvc = require("./fileService");
  const orgId = await getProjectOrgId(id);

  // total is computed on the first call, carried in the cursor and reused afterwards.
  let state = cursor || null;
  if (!state) {
    const preview = await getProjectPurgePreview(id);
    const total =
      preview.issues + preview.links + preview.suggestions + preview.webhooks + preview.assignRefs +
      preview.releases + preview.activity + preview.mentions + preview.attachments + 1; // +1 for the metadata
    state = { step: "issues", deleted: 0, total };
  }

  let processed = 0;

  if (state.step === "issues") {
    const { deleted, done } = await issueRepo().deleteByProjectBatch(orgId, id, { limit: PURGE_BATCH });
    processed = deleted;
    if (done) state.step = "mentions";
  } else if (state.step === "mentions") {
    const { deleted, done } = await issueRepo().deleteMentionsByProjectBatch(orgId, id, { limit: PURGE_BATCH });
    processed = deleted;
    if (done) state.step = "releases";
  } else if (state.step === "releases") {
    const { deleted, done } = await releaseRepo().deleteByProjectBatch(orgId, id, { limit: PURGE_BATCH });
    processed = deleted;
    if (done) state.step = "activity";
  } else if (state.step === "activity") {
    const { deleted, done } = await activityRepo().deleteByProjectBatch(orgId, id, { limit: PURGE_BATCH });
    processed = deleted;
    if (done) state.step = "docFiles";
  } else if (state.step === "docFiles") {
    // Doc attachments (doc + comment files) live under upload/docs/<orgId>/<spaceId>/<docId>/,
    // outside the upload/projects/<id>/ prefix the "files" step clears. Deleted per doc id
    // collected before the rows go away, so docs that were moved out of this space keep theirs.
    // Not counted toward the total — see the "docs" step.
    const docs = await getRepos().documentRepo.listBySpace(orgId, id);
    for (const d of docs) await fileSvc.deleteByPrefix(fileSvc.docFilePrefix(orgId, id, d.id));
    state.step = "docs";
  } else if (state.step === "docs") {
    // Docs of the project space (spaceId = projectId). Not counted in the
    // preview total — doc counts are small, the progress bar deviation is negligible.
    const { deleted, done } = await getRepos().documentRepo.deleteBySpaceBatch(orgId, id, { limit: PURGE_BATCH });
    processed = deleted;
    if (done) state.step = "files";
  } else if (state.step === "files") {
    // S3 clears the whole prefix in one go with ListObjectsV2 + DeleteObjects (1000 per batch internally).
    processed = await fileSvc.deleteByPrefix(`upload/projects/${id}/`);
    state.step = "meta";
  } else if (state.step === "meta") {
    await deleteProjectMeta(id);
    processed = 1;
    state.step = "done";
  }

  state.deleted = Math.min((state.deleted || 0) + processed, state.total);
  const done = state.step === "done";
  if (done) state.deleted = state.total;

  return { deleted: state.deleted, total: state.total, done, cursor: done ? null : state };
}

// Runs the project hard delete to completion synchronously (no progress reporting). Reused by the org-delete cascade.
// Calls purgeProjectBatch repeatedly until done.
async function purgeProjectFull(id) {
  let cursor = null;
  let result;
  do {
    result = await purgeProjectBatch(id, cursor);
    cursor = result.cursor;
  } while (!result.done);
  return { deleted: result.total };
}

// ─── Issues ───
// List-valued issue fields. MCP/API clients occasionally send these as a JSON-encoded string
// (e.g. watcherIds: '["a@x.com"]'); persisting that scalar breaks every reader that calls
// .filter/.includes on it, so it is coerced back to an array on the way in.
const LIST_FIELDS = ["assigneeIds", "watcherIds", "tags"];
function coerceList(value) {
  if (Array.isArray(value)) return value.filter(Boolean).map(String);
  if (typeof value !== "string") return [];
  const s = value.trim();
  if (!s) return [];
  if (s.startsWith("[")) {
    try {
      const parsed = JSON.parse(s);
      if (Array.isArray(parsed)) return parsed.filter(Boolean).map(v => String(v).trim());
    } catch (e) { /* not JSON — fall through to comma split */ }
  }
  return s.split(",").map(v => v.trim()).filter(Boolean);
}
function normalizeListFields(data) {
  for (const k of LIST_FIELDS) {
    if (data[k] !== undefined && data[k] !== null) data[k] = coerceList(data[k]);
  }
  return data;
}

// Leading "[prefix]" markers in a title ("[버그][긴급] 로그인 실패") become tags (IST-15). Only the
// leading run is taken; a title that would be left empty keeps its brackets, since it has nothing else.
const TITLE_PREFIX_RE = /^\s*\[([^\[\]]*)\]/;
function splitTitlePrefixTags(title) {
  if (typeof title !== "string") return { title, tags: [] };
  let rest = title;
  const tags = [];
  let m;
  while ((m = rest.match(TITLE_PREFIX_RE))) {
    const tag = m[1].trim();
    if (tag) tags.push(tag);
    rest = rest.slice(m[0].length);
  }
  rest = rest.trim();
  if (!tags.length || !rest) return { title, tags: [] };
  return { title: rest, tags };
}
// Moves title prefixes into data.tags, merged onto baseTags (the tags already on the issue when the
// request does not send its own), without duplicates. Runs after normalizeListFields.
function applyTitlePrefixTags(data, baseTags) {
  const { title, tags } = splitTitlePrefixTags(data.title);
  if (!tags.length) return data;
  data.title = title;
  const current = Array.isArray(data.tags) ? data.tags : (Array.isArray(baseTags) ? baseTags : []);
  data.tags = [...new Set([...current, ...tags])];
  return data;
}

// Assignee normalization: assigneeIds takes precedence, falls back to [assigneeId]. assigneeId always syncs to the first element.
function normalizeAssignees(data) {
  const ids = Array.isArray(data.assigneeIds) ? data.assigneeIds.filter(Boolean) : null;
  if (ids && ids.length) {
    data.assigneeIds = [...new Set(ids)];
    data.assigneeId = data.assigneeIds[0];
  } else if (data.assigneeId) {
    data.assigneeIds = [data.assigneeId];
  } else {
    data.assigneeIds = [];
    data.assigneeId = "";
  }
  return data;
}

function assigneeIdsOf(item) {
  if (Array.isArray(item.assigneeIds) && item.assigneeIds.length) return item.assigneeIds;
  return item.assigneeId ? [item.assigneeId] : [];
}

// Create/delete mapping records for secondary assignees (assigneeIds[1..]). Primary assignee is
// handled via the main item (repo derives the assignee index). slice(1) skips the primary; the
// The repo diffs prev→next. orgId is derived internally so the signature stays unchanged.
async function syncAssigneeRefs(projectId, issueId, prevIds, nextIds) {
  const orgId = await getProjectOrgId(projectId);
  await issueRepo().syncAssigneeRefs(
    orgId, projectId, issueId,
    (prevIds || []).slice(1),
    (nextIds || []).slice(1),
  );
}

// Callers allocate the code as max+1 from a read of the org's codes, so creates that race pick the
// same one; the repo then refuses all but one (ISSUE_CODE_TAKEN). The losers walk up to the next
// free number under the same base ("PFX" or the parent code). The org's codes are re-read once, on
// the first conflict, so codes the repo cannot see as taken (DynamoDB only guards codes claimed in
// the last hour) are still skipped; after that each step is one insert attempt, and N racing
// creates settle in at most N steps.
const CODE_RETRY_LIMIT = 100;
async function createWithFreeCode(orgId, issue) {
  let taken = null;
  for (let attempt = 0; ; attempt++) {
    try {
      return await issueRepo().create(orgId, issue.projectId, issue);
    } catch (err) {
      if (err?.errorCode !== "ISSUE_CODE_TAKEN" || !issue.code) throw err;
      const cut = issue.code.lastIndexOf("-");
      const n = parseInt(issue.code.slice(cut + 1), 10);
      if (attempt + 1 >= CODE_RETRY_LIMIT || cut < 0 || isNaN(n)) {
        const e = new Error(t("errors.issue.code_conflict"));
        e.statusCode = 409; e.errorCode = "ISSUE_CODE_CONFLICT";
        throw e;
      }
      if (!taken) taken = await getOrgIssueCodeSet(orgId);
      taken.add(issue.code);
      issue.code = nextUniqueCode(taken, issue.code.slice(0, cut), n + 1);
    }
  }
}

async function createIssue(projectId, issueData, createdBy, actor, opts = {}) {
  const id = uuid();
  const byText = createdBy ? ` (${createdBy})` : "";
  normalizeListFields(issueData);
  applyTitlePrefixTags(issueData);
  normalizeAssignees(issueData);
  // Work time (IST-64): accepts minutes or "1d 4h"; a new issue without one starts at 1d.
  normalizeWorkMinutes(issueData);
  if (issueData.workMinutes == null) issueData.workMinutes = DEFAULT_WORK_MINUTES;
  // Validate CRM extension fields; resolvedAt may not come from the client (the server records it on status transitions only — import scripts bypass this by calling the repo directly).
  validateCrmFields(issueData.crm);
  if ("resolvedAt" in issueData) delete issueData.resolvedAt;
  // issue.sla is server-owned for the same reason: it is the record of what the statuses actually
  // did, so a client that could write it could claim any handling time it liked.
  if ("sla" in issueData) delete issueData.sla;
  // pluginData (IST-60) is written only through the plugin data endpoint, which keeps one plugin
  // from overwriting another plugin's entry.
  if ("pluginData" in issueData) delete issueData.pluginData;
  // Force a default when status is missing: an empty status matches neither the list's exact-match status filter
  // nor any category (todo/doing/done), so the issue vanishes from the UI (detail only shows a display-level 'backlog' fallback).
  if (!issueData.status) issueData.status = "backlog";
  const createdAt = issueData.createdAt || now();
  const orgId = await getProjectOrgId(projectId);
  // resolution (해결상태): same rule as updateIssue — validated against the org options and required
  // when the issue is created straight into a done-category status. Import scripts that need to
  // bypass this write through issueRepo directly, as they already do for resolvedAt.
  if (issueData.resolution === "" || issueData.resolution === null) delete issueData.resolution;
  let crmTemplate = false;
  {
    let resolutionOpts = [];
    try { resolutionOpts = (await getResolutionOptions(orgId)) || []; } catch { /* treat as unconfigured */ }
    assertResolutionValue(issueData.resolution, resolutionOpts);
    crmTemplate = await isCrmProjectTemplate(projectId);
    if (crmTemplate) resolutionOpts = [];  // exempt: required-on-done is off for CRM
    if (resolutionOpts.length && !issueData.resolution) {
      let statusOpts = [];
      try { statusOpts = (await getStatusOptions(orgId)) || []; } catch { /* fall back to label mapping */ }
      if (deriveCategory(issueData.status, statusOpts) === "done") throw requireResolution(resolutionOpts);
    }
  }
  // CRM SLA facts start at intake: a ticket filed straight into a working status has already had
  // its first response, and one filed into a pausing status starts with its clock paused.
  if (crmTemplate) {
    let statusOpts = [];
    try { statusOpts = (await getStatusOptions(orgId)) || []; } catch { /* fall back to label mapping */ }
    issueData.sla = crmSla.applyStatusTransition(null, {
      newStatus: issueData.status,
      statusOptions: statusOpts,
      categoryOf: (key) => deriveCategory(key, statusOpts),
      at: createdAt,
    });
  }
  // Activity descriptions are persisted, so they are written in the org language.
  const createLang = await resolveOrgLang(orgId);
  // CRM projects require an accountId — enforced identically across the web, MCP and API paths.
  await assertCrmAccount(projectId, orgId, issueData.accountId);
  // Build the domain object only; the repo derives PK/SK/GSI as org-scoped keys.
  const issue = {
    id, ...issueData, projectId, createdAt, updatedAt: now(),
    activities: [{ id: uuid(), type: "created", description: t(issueData.parentId ? "activity.sub_issue_created" : "activity.issue_created", createLang, { by: byText }), params: { isSub: !!issueData.parentId }, timestamp: createdAt, user: createdBy, userId: actor?.userId || null }],
  };
  const item = await createWithFreeCode(orgId, issue);
  await syncAssigneeRefs(projectId, id, [], issueData.assigneeIds);
  // Participant index: register the reporter as involved (skipped when they are an assignee). Best-effort.
  if (issueData.reporterId) {
    await addInvolved(projectId, id, [issueData.reporterId], issueData.assigneeIds)
      .catch(err => console.error("addInvolved(create) 실패(무시):", err?.message || err));
  }
  // Activity log (Phase 2-2)
  // The create event's `after` snapshots every restorable field, anchoring the baseline for version-history reconstruction.
  // System metadata and heavy fields (activities, comments, version, keys, timestamps) are excluded.
  const CREATE_SNAPSHOT_OMIT = new Set([
    "activities", "comments", "version", "createdAt", "updatedAt",
    "PK", "SK", "GSI1PK", "GSI1SK", "GSI2PK", "GSI2SK",
  ]);
  const createdSnapshot = {};
  for (const [k, v] of Object.entries(item)) {
    if (CREATE_SNAPSHOT_OMIT.has(k)) continue;
    createdSnapshot[k] = v;
  }
  await recordActivity(projectId, {
    issueId: id,
    eventType: "created",
    actor: actor || { userId: createdBy, type: "human" },
    after: createdSnapshot,
  });
  // For sub-issues, record sub_issue_added in both the parent's inline activities and the separate ACTIVITY_TABLE.
  // Both are updated so the event appears in the parent assignee's activity card and profile activity history.
  if (issueData.parentId) {
    try {
      const parent = await getIssue(projectId, issueData.parentId);
      if (parent) {
        const parentActs = Array.isArray(parent.activities) ? parent.activities.slice() : [];
        parentActs.push({
          id: uuid(),
          type: "sub_issue_added",
          description: t("activity.sub_issue_added", createLang, { code: item.code, title: item.title, by: byText }),
          params: { code: item.code, title: item.title },
          timestamp: now(),
          user: createdBy,
          subIssueId: id,
          subIssueCode: item.code,
          subIssueTitle: item.title,
        });
        await issueRepo().update(orgId, projectId, issueData.parentId, { activities: parentActs });
        await recordActivity(projectId, {
          issueId: issueData.parentId,
          eventType: "sub_issue_added",
          actor: actor || { userId: createdBy, type: "human" },
          after: { subIssueId: id, subIssueCode: item.code, subIssueTitle: item.title },
        });
      }
    } catch (err) {
      console.error("부모 이슈 sub_issue_added 갱신 실패(무시):", err?.message || err);
    }
  }
  // Webhook dispatch (Phase 3-1)
  // `silent` is for an `.itk` import: its issues come from a file, not from someone filing work here.
  if (!opts.silent) webhookSvc.dispatch(projectId, "issue.created", { issueId: id, code: item.code, title: item.title, status: item.status }, actor || { userId: createdBy, type: "human" });
  // Sync [[CODE]] mentions (failure ignored — secondary index). An import does this itself, once its
  // issues have their final codes.
  if (issueData.description && !opts.skipMentionSync) {
    require("./mentionService").syncMentions({
      sourceProjectId: projectId, sourceIssueId: id, sourceCode: item.code,
      scope: "desc", text: String(issueData.description),
    }).catch(err => console.error("mention sync 실패(무시):", err?.message || err));
  }
  return item;
}

// Heavy fields excluded from list responses. Included when fetching a single issue via `getIssue`.
const HEAVY_LIST_OMIT = ["description", "activities", "comments"];
function omitHeavyForList(item) {
  const out = { ...item };
  // For list badges: drop the comment bodies but keep the comment count.
  out.commentCount = Array.isArray(item.comments) ? item.comments.length : (item.commentCount || 0);
  for (const k of HEAVY_LIST_OMIT) delete out[k];
  return out;
}

async function getIssuesByProject(projectId, { slim = false } = {}) {
  // Data access is delegated to issueRepo, which reads every page to the end (the repo handles the 1MB limit so nothing is dropped).
  // Pure transforms — filtering, sorting, slim projection — stay in service helpers.
  const orgId = await getProjectOrgId(projectId);
  let items = await issueRepo().listAllByProject(orgId, projectId);
  if (slim) items = items.map(omitHeavyForList);
  return items;
}

// ── Per-project issue lists for the aggregation paths (IST-120) ─────────────
// getDashboardStats and getSidebarStats used to read every issue body of every project on each
// request. They now share a 30-second in-memory copy per project holding only the fields they
// aggregate on (no description/comments/activities). The TTL matches the client's STATS_TTL_MS.
// Writes through issueRepo() invalidate the project at once; writes in another process
// (several Lambda instances, scripts) show up within the TTL.
// The cached arrays are shared between requests — callers must not mutate them or their items.
const STATS_ISSUES_TTL_MS = 30 * 1000;
const STATS_ISSUE_FIELDS = [
  "id", "code", "title", "projectId", "parentId", "status", "priority", "type",
  "assigneeId", "assigneeIds", "reporterId", "releaseId",
  "createdAt", "updatedAt", "startDate", "endDate",
];
const _statsIssues = new Map();    // projectId -> { at, items }
const _statsIssuesGen = new Map(); // projectId -> write counter; a read that raced a write is not stored

function invalidateStatsIssues(projectId) {
  if (!projectId) return;
  _statsIssues.delete(projectId);
  _statsIssuesGen.set(projectId, (_statsIssuesGen.get(projectId) || 0) + 1);
}

async function getIssuesForStats(projectId) {
  const hit = _statsIssues.get(projectId);
  if (hit && Date.now() - hit.at < STATS_ISSUES_TTL_MS) return hit.items;
  const gen = _statsIssuesGen.get(projectId) || 0;
  const items = (await getIssuesByProject(projectId)).map((i) => {
    const out = {};
    for (const k of STATS_ISSUE_FIELDS) if (i[k] !== undefined) out[k] = i[k];
    return out;
  });
  if ((_statsIssuesGen.get(projectId) || 0) === gen) _statsIssues.set(projectId, { at: Date.now(), items });
  return items;
}

async function getAllIssues(orgId) {
  // Parallel Query per project (no Scan). With orgId, limited to projects visible from the active org.
  const projects = await getProjects(orgId);
  const results = await Promise.all(projects.map(p => getIssuesByProject(p.id)));
  return results.flat();
}

async function getIssuesByProjectPaged(projectId, limit, lastKey, { slim = false } = {}) {
  // Data access and cursor round-trips are delegated to issueRepo (opaque base64 cursor). The outward nextKey is preserved.
  const orgId = await getProjectOrgId(projectId);
  const { items, nextCursor } = await issueRepo().listByProject(orgId, projectId, {
    limit: limit || undefined,
    cursor: lastKey || undefined,
  });
  return {
    items: slim ? items.map(omitHeavyForList) : items,
    nextKey: nextCursor,
  };
}

// Period-overlap test: an issue's period is [startDate, endDate] when both are set, otherwise [createdAt, updatedAt].
// It is then tested for overlap with [periodFrom, periodTo] (both inclusive YYYY-MM-DD; either bound may be omitted).
function issueInPeriod(i, periodFrom, periodTo) {
  const hasSched = i.startDate && i.endDate;
  const effStart = hasSched ? i.startDate : String(i.createdAt || "").slice(0, 10);
  const effEnd = hasSched ? i.endDate : String(i.updatedAt || i.createdAt || "").slice(0, 10);
  if (!effStart || !effEnd) return false;
  if (periodTo && effStart > periodTo) return false;
  if (periodFrom && effEnd < periodFrom) return false;
  return true;
}

// Filtering + sorting + page-based pagination (same conditions as the frontend issue list view)
function applyIssueFilters(list, { keyword, assigneeId, type, priority, status, resolution, tag, projectId, releaseId, startAfter, startBefore, endAfter, endBefore, createdAfter, createdBefore, periodFrom, periodTo, parentId, includeSubIssues, since, updatedBefore, deferred, activityUserName, reporterId, accountId, channel, receptionType, serviceType, resolutionMethod, categoryMajor, misjudged, _viewer, _confidentialProjectIds }) {
  const kw = keyword ? String(keyword).toLowerCase() : null;
  const toSet = (v) => (v
    ? new Set(String(v).split(",").map(s => s.trim()).filter(Boolean))
    : null);
  const statusSet = toSet(status);
  // assigneeId accepts "__none__" (unassigned), a regular user id, or a comma-mixed combination (union)
  const assigneeRaw = assigneeId ? String(assigneeId).split(",").map(s => s.trim()).filter(Boolean) : [];
  const includeUnassigned = assigneeRaw.includes("__none__");
  const assigneeSet = (() => {
    const ids = assigneeRaw.filter(s => s !== "__none__");
    return ids.length ? new Set(ids) : null;
  })();
  const assigneeFilterActive = includeUnassigned || !!assigneeSet;
  const typeSet = toSet(type);
  const prioritySet = toSet(priority);
  const projectSet = toSet(projectId);
  const reporterSet = toSet(reporterId);
  const accountSet = toSet(accountId);
  const channelSet = toSet(channel);
  const receptionSet = toSet(receptionType);
  const serviceSet = toSet(serviceType);
  const resolutionSet = toSet(resolutionMethod);
  // resolution (해결상태) — accepts "__none__" for issues with none set, mixed with keys for a union.
  const resolutionRaw = resolution ? String(resolution).split(",").map(s => s.trim()).filter(Boolean) : [];
  const includeNoResolution = resolutionRaw.includes("__none__");
  const resolutionKeySet = (() => {
    const keys = resolutionRaw.filter(s => s !== "__none__");
    return keys.length ? new Set(keys) : null;
  })();
  const resolutionFilterActive = includeNoResolution || !!resolutionKeySet;
  const categoryMajorSet = toSet(categoryMajor);
  const misjudgedOnly = misjudged === true || misjudged === "true" || misjudged === "1";
  const includeSubs = includeSubIssues === true || includeSubIssues === "true" || includeSubIssues === "1";
  // Row-level visibility for confidential projects (server-enforced). With a _viewer who is not a manager,
  // only issues with an allowed reporterId (themselves, or a team member if they lead) pass. Non-confidential projects are unaffected.
  const visActive = _viewer && !_viewer.isManager
    && _confidentialProjectIds && _confidentialProjectIds.size > 0;
  return list.filter(i => {
    if (visActive && _confidentialProjectIds.has(i.projectId) && !_viewer.reporterIds.has(i.reporterId)) return false;
    if (parentId) {
      if (i.parentId !== parentId) return false;
    } else if (!includeSubs) {
      if (i.parentId) return false;
    }
    if (kw) {
      const title = String(i.title || "").toLowerCase();
      const code = String(i.code || "").toLowerCase();
      if (!title.includes(kw) && !code.includes(kw)) return false;
    }
    if (projectSet && !projectSet.has(i.projectId)) return false;
    if (releaseId) {
      if (releaseId === "__none__") { if (i.releaseId) return false; }
      else if (i.releaseId !== releaseId) return false;
    }
    if (assigneeFilterActive) {
      const ids = assigneeIdsOf(i);
      const isUnassigned = !ids.length;
      const matched = (includeUnassigned && isUnassigned) || (assigneeSet && ids.some(uid => assigneeSet.has(uid)));
      if (!matched) return false;
    }
    if (typeSet && !typeSet.has(i.type)) return false;
    if (prioritySet && !prioritySet.has(i.priority)) return false;
    // Legacy issues with no status are treated as 'backlog' while filtering — otherwise an empty status matches no option and the issue is dropped.
    if (statusSet && !statusSet.has(i.status || "backlog")) return false;
    if (reporterSet && !reporterSet.has(i.reporterId)) return false;
    if (resolutionFilterActive) {
      const r = i.resolution || "";
      const matched = (includeNoResolution && !r) || (resolutionKeySet && resolutionKeySet.has(r));
      if (!matched) return false;
    }
    // CRM filters (§3.2): company / channel / reception type. These live under the issue.crm object.
    if (accountSet && !accountSet.has(i.accountId)) return false;
    if (channelSet && !channelSet.has(i.crm?.channel)) return false;
    if (receptionSet && !receptionSet.has(i.crm?.receptionType)) return false;
    if (serviceSet && !serviceSet.has(i.crm?.serviceType)) return false;
    if (resolutionSet && !resolutionSet.has(i.crm?.resolutionMethod)) return false;
    if (categoryMajorSet && !categoryMajorSet.has(i.crm?.category?.major)) return false;
    if (misjudgedOnly && i.crm?.misjudgedFault !== true) return false;
    if (tag) {
      const tagSet = new Set(String(tag).split(",").map(s => s.trim()).filter(Boolean));
      const itemTags = i.tags || [];
      if (!itemTags.some(t => tagSet.has(t))) return false;
    }
    if (startAfter && (!i.startDate || i.startDate < startAfter)) return false;
    // An issue with only a due date counts as starting on it — the timeline and calendar draw it as
    // that one day, and dropping it here hid every such issue (a plugin request has no start date).
    if (startBefore) {
      const start = i.startDate || i.endDate;
      if (!start || start > startBefore) return false;
    }
    if (endAfter && (!i.endDate || i.endDate < endAfter)) return false;
    if (endBefore && (!i.endDate || i.endDate >= endBefore)) return false;
    if (createdAfter && (!i.createdAt || i.createdAt < createdAfter)) return false;
    if (createdBefore && (!i.createdAt || i.createdAt >= createdBefore)) return false;
    if ((periodFrom || periodTo) && !issueInPeriod(i, periodFrom, periodTo)) return false;
    // Phase 3-3: incremental sync — updatedAt >= since
    if (since) {
      const u = i.updatedAt || i.createdAt;
      if (!u || u < since) return false;
    }
    if (updatedBefore) {
      const u = i.updatedAt || i.createdAt;
      if (!u || u >= updatedBefore) return false;
    }
    // Phase 6-3: deferred:true|false filter (based on deferredAt presence)
    if (deferred !== undefined && deferred !== null) {
      const isDef = !!i.deferredAt;
      if (deferred === true && !isDef) return false;
      if (deferred === false && isDef) return false;
    }
    // Activity actor filter — passes only issues where the actor appears in inline activities[].user or comments[].userName.
    // Used in profile activity history to surface issues the user acted on even if not the assignee.
    if (activityUserName) {
      const hasAct = Array.isArray(i.activities) && i.activities.some(a => a && a.user === activityUserName);
      const hasComment = Array.isArray(i.comments) && i.comments.some(c => c && (c.userName === activityUserName || c.user === activityUserName));
      if (!hasAct && !hasComment) return false;
    }
    return true;
  });
}

const SORTABLE_FIELDS = new Set([
  "code", "title", "type", "status", "resolution", "priority", "assigneeId",
  "reporterId", "startDate", "endDate", "createdAt", "updatedAt",
  "parentId", "releaseId", "resolvedAt",
]);

const PRIORITY_ORDER = { urgent: 0, critical: 1, high: 2, medium: 3, low: 4 };

function applyIssueSort(list, sortBy, sortOrder, allIssues) {
  if (!sortBy || !SORTABLE_FIELDS.has(sortBy)) return list;
  const dir = sortOrder === "desc" ? -1 : 1;

  // parentId sort: by sub-issue count
  let subCountMap;
  if (sortBy === "parentId" && allIssues) {
    subCountMap = {};
    for (const i of allIssues) {
      if (i.parentId) subCountMap[i.parentId] = (subCountMap[i.parentId] || 0) + 1;
    }
  }

  return [...list].sort((a, b) => {
    if (sortBy === "priority") {
      // A missing priority ranks as medium — the web shows it as medium (normalizeIssue).
      return ((PRIORITY_ORDER[a.priority || "medium"] ?? 9) - (PRIORITY_ORDER[b.priority || "medium"] ?? 9)) * dir;
    }
    if (sortBy === "code") {
      return (a.code || "").localeCompare(b.code || "", undefined, { numeric: true, sensitivity: "base" }) * dir;
    }
    if (sortBy === "parentId" && subCountMap) {
      return ((subCountMap[a.id] || 0) - (subCountMap[b.id] || 0)) * dir;
    }
    const av = a[sortBy];
    const bv = b[sortBy];
    const aEmpty = av == null || av === "";
    const bEmpty = bv == null || bv === "";
    // null/empty values always sort last regardless of asc/desc
    if (aEmpty && bEmpty) return 0;
    if (aEmpty) return 1;
    if (bEmpty) return -1;
    if (typeof av === "string" && typeof bv === "string") return av.localeCompare(bv) * dir;
    return (av < bv ? -1 : av > bv ? 1 : 0) * dir;
  });
}

function buildSubIssueCountMap(allIssues) {
  const map = new Map();
  for (const i of allIssues) {
    if (i.parentId) map.set(i.parentId, (map.get(i.parentId) || 0) + 1);
  }
  return map;
}

function attachSubIssueCount(items, countMap) {
  return items.map(i => ({ ...i, subIssueCount: countMap.get(i.id) || 0 }));
}

// Set of confidential project ids, used by the row-level visibility filter.
async function confidentialProjectIdSet(orgId) {
  const projects = await getProjects(orgId);
  return new Set((projects || []).filter(p => p && p.confidential).map(p => p.id));
}

// For aggregation paths: strips issues in confidential projects the viewer cannot see, applied before any reduce/aggregation.
function filterConfidential(issues, viewer, confSet) {
  if (!viewer || viewer.isManager || !confSet || !confSet.size) return issues;
  return issues.filter(i => !confSet.has(i.projectId) || viewer.reporterIds.has(i.reporterId));
}

// opts.viewer (injected by the controller) enables the confidential-project predicate in applyIssueFilters.
// Managers are unfiltered, and so is everyone when there are no confidential projects at all (zero cost).
async function attachVisibility(opts) {
  if (opts && opts.viewer && !opts.viewer.isManager) {
    const conf = await confidentialProjectIdSet(opts.orgId);
    if (conf.size) { opts._viewer = opts.viewer; opts._confidentialProjectIds = conf; }
  }
  return opts;
}

async function getFilteredIssuesByProject(projectId, opts = {}) {
  await attachVisibility(opts);
  const all = await getIssuesByProject(projectId, { slim: true });
  const filtered = applyIssueFilters(all, opts);
  const sorted = applyIssueSort(filtered, opts.sortBy, opts.sortOrder, all);
  // Phase 6-4: cursor takes precedence over page when present
  let page = Math.max(1, parseInt(opts.page, 10) || 1);
  if (opts.cursor) {
    try { page = Math.max(1, JSON.parse(Buffer.from(opts.cursor, "base64").toString("utf8")).page || 1); } catch { /* ignore */ }
  }
  const pageSize = Math.max(1, Math.min(500, parseInt(opts.pageSize, 10) || 20));
  const total = sorted.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const start = (page - 1) * pageSize;
  const pageItems = sorted.slice(start, start + pageSize);
  const items = attachSubIssueCount(pageItems, buildSubIssueCountMap(all));
  const nextCursor = page < totalPages ? Buffer.from(JSON.stringify({ page: page + 1 })).toString("base64") : null;
  return { items, page, pageSize, total, totalPages, nextCursor };
}

async function getProjectByPrefix(prefix, orgId) {
  if (!prefix) return null;
  const target = String(prefix).toUpperCase();
  const projects = await getProjects(orgId);
  return projects.find(p => String(p.prefix || "").toUpperCase() === target) || null;
}

async function getAllTags(allowedProjectIds, viewer) {
  let projects = await getProjects();
  if (allowedProjectIds) { const s = new Set(allowedProjectIds); projects = projects.filter(p => s.has(p.id)); }
  const confSet = new Set(projects.filter(p => p && p.confidential).map(p => p.id));
  const arrays = await Promise.all(projects.map(p => getIssuesByProject(p.id)));
  const set = new Set();
  for (const i of filterConfidential(arrays.flat(), viewer, confSet)) {
    for (const t of (i.tags || [])) if (t) set.add(String(t));
  }
  return [...set].sort((a, b) => a.localeCompare(b));
}

async function getTagsWithCount(allowedProjectIds, viewer) {
  let projects = await getProjects();
  if (allowedProjectIds) { const s = new Set(allowedProjectIds); projects = projects.filter(p => s.has(p.id)); }
  const confSet = new Set(projects.filter(p => p && p.confidential).map(p => p.id));
  const arrays = await Promise.all(projects.map(p => getIssuesByProject(p.id)));
  const countMap = {};
  for (const i of filterConfidential(arrays.flat(), viewer, confSet)) {
    for (const t of (i.tags || [])) {
      if (t) countMap[String(t)] = (countMap[String(t)] || 0) + 1;
    }
  }
  return Object.entries(countMap)
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

async function deleteTag(tagName, allowedProjectIds) {
  let projects = await getProjects();
  if (allowedProjectIds) { const s = new Set(allowedProjectIds); projects = projects.filter(p => s.has(p.id)); }
  const arrays = await Promise.all(projects.map(p => getIssuesByProject(p.id)));
  let updated = 0;
  for (const issue of arrays.flat()) {
    if (!Array.isArray(issue.tags) || !issue.tags.includes(tagName)) continue;
    const newTags = issue.tags.filter(t => t !== tagName);
    const orgId = await getProjectOrgId(issue.projectId);
    await issueRepo().update(orgId, issue.projectId, issue.id, { tags: newTags });
    updated++;
  }
  return updated;
}

// Whether the filter names exactly one real assignee (multi-assignee and __none__ excluded). Precondition for the GSI1 assignee-index fast path.
function isSingleConcreteAssignee(assigneeId) {
  if (!assigneeId) return false;
  const parts = String(assigneeId).split(",").map(s => s.trim()).filter(Boolean);
  return parts.length === 1 && parts[0] !== "__none__";
}

async function searchIssues(opts = {}) {
  // full=true: keep description/activities/comments (UserProfile activity log etc.). Default is slim.
  const wantFull = opts.full === true || opts.full === "true" || opts.full === "1";
  await attachVisibility(opts); // confidential-project visibility predicate, applied inside applyIssueFilters

  let all;
  // Quick-search fast path: a bare issue number means the top-level code suffix exactly
  // (12 -> FON-12, not FON-120 or FON-12-3). Keep permission and confidential-row filtering in
  // this service, but let each backend avoid materializing every issue into the application.
  const requestedIssueNumber = opts.issueNumber !== undefined && opts.issueNumber !== null && opts.issueNumber !== "";
  const issueNumber = /^\d+$/.test(String(opts.issueNumber || "")) ? String(opts.issueNumber) : null;
  if (requestedIssueNumber && !issueNumber) {
    return { items: [], page: 1, pageSize: Math.max(1, Math.min(500, parseInt(opts.pageSize, 10) || 20)), total: 0, totalPages: 0, nextCursor: null };
  }
  if (issueNumber && !opts.orgId) {
    return { items: [], page: 1, pageSize: Math.max(1, Math.min(500, parseInt(opts.pageSize, 10) || 20)), total: 0, totalPages: 0, nextCursor: null };
  }
  if (issueNumber) {
    let projects = await getProjects(opts.orgId);
    if (opts.projectId) {
      const pset = new Set(String(opts.projectId).split(",").map(s => s.trim()).filter(Boolean));
      if (pset.size) projects = projects.filter(p => pset.has(p.id));
    }
    all = await issueRepo().listByCodeNumber(opts.orgId, projects.map(p => p.id), issueNumber);
  // Fast path (design Part A): a single-assignee query uses the GSI1 assignee index — O(assignments) instead of a full org scan.
  // Preconditions: orgId is present (the GSI is org-scoped) and activityUserName is absent (actors are not indexed and need a scan).
  // getIssuesByAssignee also merges secondary assignees (ASSIGN_REF), and GSI1 Projection=ALL gives the full payload.
  // When projectId is set (including permission scoping), intersecting with it preserves the access restriction.
  } else if (opts.orgId && isSingleConcreteAssignee(opts.participantId)) {
    // Participant fast path: queries the INVOLVED index (reporter, comments, mentions). Backs the profile's "issues I was involved in".
    let base = await getIssuesByParticipant(String(opts.participantId).trim(), opts.orgId);
    if (opts.projectId) {
      const pset = new Set(String(opts.projectId).split(",").map(s => s.trim()).filter(Boolean));
      if (pset.size) base = base.filter(i => pset.has(i.projectId));
    }
    all = wantFull ? base : base.map(omitHeavyForList);
  } else if (opts.orgId && !opts.activityUserName && isSingleConcreteAssignee(opts.assigneeId)) {
    let base = await getIssuesByAssignee(String(opts.assigneeId).trim(), opts.orgId);
    if (opts.projectId) {
      const pset = new Set(String(opts.projectId).split(",").map(s => s.trim()).filter(Boolean));
      if (pset.size) base = base.filter(i => pset.has(i.projectId));
    }
    all = wantFull ? base : base.map(omitHeavyForList);
  } else {
    let projects = await getProjects(opts.orgId);
    if (opts.projectId) {
      const projectIds = new Set(String(opts.projectId).split(",").map(s => s.trim()).filter(Boolean));
      if (projectIds.size) projects = projects.filter(p => projectIds.has(p.id));
    }
    const arrays = await Promise.all(projects.map(p => getIssuesByProject(p.id, { slim: !wantFull })));
    all = arrays.flat();
  }
  let filtered = applyIssueFilters(all, opts);
  // Phase 6-3: blocked filter is async — applied as a post-pass after applyIssueFilters
  if (opts.blocked !== undefined && opts.blocked !== null) {
    const linkSvc = require("./issueLinkService");
    const want = opts.blocked === true;
    const checked = [];
    for (const i of filtered) {
      const isB = await linkSvc.computeIsBlocked(i.projectId, i.id, getIssue);
      if (isB === want) checked.push(i);
    }
    filtered = checked;
  }
  const sorted = applyIssueSort(filtered, opts.sortBy, opts.sortOrder, all);
  let page = Math.max(1, parseInt(opts.page, 10) || 1);
  if (opts.cursor) {
    try { page = Math.max(1, JSON.parse(Buffer.from(opts.cursor, "base64").toString("utf8")).page || 1); } catch { /* ignore */ }
  }
  const pageSize = Math.max(1, Math.min(500, parseInt(opts.pageSize, 10) || 20));
  const total = sorted.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const start = (page - 1) * pageSize;
  const pageItems = sorted.slice(start, start + pageSize);
  const items = attachSubIssueCount(pageItems, buildSubIssueCountMap(all));
  const nextCursor = page < totalPages ? Buffer.from(JSON.stringify({ page: page + 1 })).toString("base64") : null;
  return { items, page, pageSize, total, totalPages, nextCursor };
}

// CRM KPI aggregation (§3.3). Loads all project issues and aggregates in memory (a few hundred per month).
// The classification keys (incident / handover) are read from taxonomy semantic flags rather than hard-coded.
async function computeCrmStats(projectId, month, orgId, viewer) {
  const oid = orgId || (await getProjectOrgId(projectId));
  let [issues, statusOpts, taxonomies, accounts] = await Promise.all([
    getIssuesByProject(projectId),
    getStatusOptions(oid),
    getTaxonomies(oid),
    accountRepo().listAccounts(oid).catch(() => []),
  ]);
  // Confidential-project visibility: non-managers aggregate only their own or their team's tickets.
  issues = filterConfidential(issues, viewer, await confidentialProjectIdSet(oid));

  const ym = month && /^\d{4}-\d{2}$/.test(month) ? month : new Date().toISOString().slice(0, 7);
  const receivedOf = (i) => i.crm?.receivedAt || i.createdAt;
  const inMonth = (iso) => typeof iso === "string" && iso.slice(0, 7) === ym;
  // Sub-issues excluded; only tickets whose receivedAt (falling back to createdAt) lands in the target month.
  const tickets = issues.filter((i) => !i.parentId && inMonth(receivedOf(i)));

  const tax = (key) => (taxonomies || []).find((t) => t.key === key);
  const receptionItems = (tax("reception_type")?.items) || [];
  const faultKeys = new Set(receptionItems.filter((x) => x.isFault).map((x) => x.key));
  const transferKeys = new Set(((tax("resolution_method")?.items) || []).filter((x) => x.isTransfer).map((x) => x.key));
  // SLA targets hang off the reception type, so "장애 30분 / 문의 1일" is configured where the
  // ticket is already classified rather than on a screen of its own.
  const targetsOf = (key) => receptionItems.find((x) => x.key === key) || null;

  const isDone = (s) => deriveCategory(s, statusOpts) === "done";
  const resolved = tickets.filter((i) => isDone(i.status));
  const received = tickets.length;
  const nowIso = now();

  const faultCount = tickets.filter((i) => faultKeys.has(i.crm?.receptionType)).length;
  const misjudgedCount = tickets.filter((i) => i.crm?.misjudgedFault === true).length;

  // Handling time excludes hold: a ticket parked waiting on the customer must not be billed to the
  // support desk. Tickets that predate issue.sla simply have no hold, so their figure is unchanged.
  let sum = 0, n = 0;
  for (const i of resolved) {
    const d = crmSla.evaluate(i, null, nowIso).handlingMinutes;
    if (d != null && i.resolvedAt) { sum += d; n++; }
  }
  const avgResolutionMinutes = n ? Math.round(sum / n) : 0;

  // First response and SLA compliance are counted only where the facts exist. Tickets created
  // before issue.sla have none, and counting them as answered at intake would invent a perfect
  // score; the activity log is not read back to reconstruct them.
  let frSum = 0, frN = 0;
  const slaCounts = { firstResponse: { met: 0, breached: 0 }, resolve: { met: 0, breached: 0 } };
  let reopenCount = 0;
  for (const i of tickets) {
    if ((i.sla?.reopenCount || 0) > 0) reopenCount++;
    if (!i.sla) continue;
    const ev = crmSla.evaluate(i, targetsOf(i.crm?.receptionType), nowIso);
    if (ev.firstResponseMinutes != null) {
      frSum += ev.firstResponseMinutes; frN++;
      // Answered tickets with a target: met, or breached when the answer came too late.
      if (ev.firstResponse) slaCounts.firstResponse[ev.firstResponse.met ? "met" : "breached"]++;
    }
    // Resolution compliance is judged once the clock has stopped, so an open ticket is still pending.
    if (ev.resolved && ev.resolve) slaCounts.resolve[ev.resolve.met ? "met" : "breached"]++;
  }
  const avgFirstResponseMinutes = frN ? Math.round(frSum / frN) : 0;

  // First-call resolution: resolved, not handed to another team, and never reopened.
  const fcrCount = resolved.filter((i) =>
    i.crm?.resolutionMethod && !transferKeys.has(i.crm.resolutionMethod) && (i.sla?.reopenCount || 0) === 0).length;
  const transferredCount = tickets.filter((i) => transferKeys.has(i.crm?.resolutionMethod)).length;

  const rate = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : 0); // percentage with one decimal
  const byKey = (fn) => {
    const m = {};
    for (const i of tickets) { const k = fn(i); if (k != null && k !== "") m[k] = (m[k] || 0) + 1; }
    return m;
  };
  const nameOf = new Map((accounts || []).map((a) => [a.id, a.name]));
  const acctCount = {};
  for (const i of tickets) if (i.accountId) acctCount[i.accountId] = (acctCount[i.accountId] || 0) + 1;
  const byAccount = Object.entries(acctCount)
    .map(([accountId, count]) => ({ accountId, name: nameOf.get(accountId) || accountId, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 10);

  return {
    month: ym,
    projectId,
    totals: { received, resolved: resolved.length, unresolved: received - resolved.length },
    fault: { count: faultCount, rate: rate(faultCount, received), misjudgedCount, misjudgedRate: rate(misjudgedCount, faultCount) },
    avgResolutionMinutes,
    avgFirstResponseMinutes,
    sla: {
      firstResponse: { ...slaCounts.firstResponse, rate: rate(slaCounts.firstResponse.met, slaCounts.firstResponse.met + slaCounts.firstResponse.breached) },
      resolve: { ...slaCounts.resolve, rate: rate(slaCounts.resolve.met, slaCounts.resolve.met + slaCounts.resolve.breached) },
    },
    reopen: { count: reopenCount, rate: rate(reopenCount, received) },
    firstCallResolution: { count: fcrCount, rate: rate(fcrCount, resolved.length) },
    transferredCount,
    byChannel: byKey((i) => i.crm?.channel),
    byServiceType: byKey((i) => i.crm?.serviceType),
    byMajorCategory: byKey((i) => i.crm?.category?.major),
    byAccount,
  };
}

// Status key → category (todo/doing/done) resolver for aggregation: status.category takes precedence,
// falling back to the label-based LABEL_CATEGORY lookup. Shared by the dashboard and workload stats.
function categoryResolver(statusOpts) {
  const keyToCat = {};
  const keyToLabel = {};
  for (const s of statusOpts || []) {
    keyToLabel[s.key] = s.label || s.key;
    if (s.category) keyToCat[s.key] = s.category;
  }
  return (statusKey) => {
    if (!statusKey) return null;
    return keyToCat[statusKey] || LABEL_CATEGORY[keyToLabel[statusKey] || statusKey] || null;
  };
}

async function getDashboardStats({ teamId, projectIdScope, orgId, periodFrom, periodTo, viewer } = {}) {
  const todayStart = new Date();
  todayStart.setUTCHours(0, 0, 0, 0);
  const today = todayStart.toISOString().slice(0, 10);
  const threeDays = new Date(todayStart);
  threeDays.setUTCDate(threeDays.getUTCDate() + 3);
  const threeDaysStr = threeDays.toISOString().slice(0, 10);
  const weekStart = new Date(todayStart);
  weekStart.setUTCDate(weekStart.getUTCDate() - weekStart.getUTCDay());
  const weekStartStr = weekStart.toISOString();

  const [allProjects, statusOpts] = await Promise.all([getProjects(orgId), getStatusOptions(orgId)]);
  // teamId filter: projects with no team (p.teamId === '') are excluded for security
  // projectIdScope: for non-master/leader users, forcibly restrict to their own projectIds (array; null means unlimited)
  let projects = teamId ? allProjects.filter(p => p.teamId === teamId) : allProjects;
  if (Array.isArray(projectIdScope)) {
    const allow = new Set(projectIdScope);
    projects = projects.filter(p => allow.has(p.id));
  }
  const arrays = await Promise.all(projects.map(p => getIssuesForStats(p.id)));
  let issues = arrays.flat();
  // Confidential-project visibility: non-managers aggregate only their own or their team's issues (prevents leaks through counts and charts).
  issues = filterConfidential(issues, viewer, new Set(allProjects.filter(p => p && p.confidential).map(p => p.id)));
  // Team workload period filter: aggregates only issues whose period (start–end, or created–updated when unset) overlaps [periodFrom, periodTo].
  if (periodFrom || periodTo) issues = issues.filter(i => issueInPeriod(i, periodFrom, periodTo));

  const getCategory = categoryResolver(statusOpts);
  const isDone = (statusKey) => getCategory(statusKey) === 'done';
  const isInProgress = (statusKey) => getCategory(statusKey) === 'doing';

  const nonDone = issues.filter(i => !isDone(i.status) && !i.parentId);
  const dueSoon = issues.filter(i => i.endDate && i.endDate >= today && i.endDate <= threeDaysStr && !isDone(i.status)).length;
  const overdue = issues.filter(i => i.endDate && i.endDate < today && !isDone(i.status)).length;
  const createdThisWeek = issues.filter(i => String(i.createdAt || "") >= weekStartStr).length;
  const unassigned = issues.filter(i => !assigneeIdsOf(i).length && !isDone(i.status)).length;

  const byPriority = { urgent: 0, critical: 0, high: 0, medium: 0, low: 0 };
  for (const i of nonDone) {
    if (byPriority[i.priority] !== undefined) byPriority[i.priority]++;
  }

  const byProjectStatus = {};
  for (const i of issues) {
    if (i.parentId) continue;
    if (!byProjectStatus[i.projectId]) byProjectStatus[i.projectId] = {};
    byProjectStatus[i.projectId][i.status] = (byProjectStatus[i.projectId][i.status] || 0) + 1;
  }

  const lightIssue = (i) => ({
    id: i.id, code: i.code, title: i.title, projectId: i.projectId,
    status: i.status, priority: i.priority, type: i.type,
    assigneeId: i.assigneeId, assigneeIds: assigneeIdsOf(i),
    createdAt: i.createdAt, endDate: i.endDate, startDate: i.startDate,
    releaseId: i.releaseId,
  });

  const newAssigneeEntry = () => ({
    total: 0,
    done: 0,
    dueSoon: 0,
    overdue: 0,
    createdThisWeek: 0,
    inProgress: [],
    statusCounts: {},
    byPriority: { urgent: 0, critical: 0, high: 0, medium: 0, low: 0 },
  });

  const byAssignee = {};
  const byReporter = {}; // issue count per reporter (top-level only, period filter applied)
  for (const i of issues) {
    if (i.parentId) continue;
    if (i.reporterId) byReporter[i.reporterId] = (byReporter[i.reporterId] || 0) + 1;
    const ids = assigneeIdsOf(i);
    if (!ids.length) continue;
    for (const uid of ids) {
      if (!byAssignee[uid]) byAssignee[uid] = newAssigneeEntry();
      const entry = byAssignee[uid];
      entry.total++;
      entry.statusCounts[i.status] = (entry.statusCounts[i.status] || 0) + 1;
      if (String(i.createdAt || "") >= weekStartStr) entry.createdThisWeek++;
      if (isDone(i.status)) { entry.done++; continue; }
      if (i.endDate && i.endDate >= today && i.endDate <= threeDaysStr) entry.dueSoon++;
      if (i.endDate && i.endDate < today) entry.overdue++;
      if (entry.byPriority[i.priority] !== undefined) entry.byPriority[i.priority]++;
      if (isInProgress(i.status)) {
        entry.inProgress.push(lightIssue(i));
      }
    }
  }

  const urgent = issues
    .filter(i => !i.parentId && !isDone(i.status) && i.endDate && i.endDate >= today && i.endDate <= threeDaysStr)
    .sort((a, b) => String(a.endDate).localeCompare(String(b.endDate)))
    .slice(0, 10)
    .map(lightIssue);

  const byReleaseCount = {};
  for (const i of issues) {
    if (!i.releaseId) continue;
    byReleaseCount[i.releaseId] = (byReleaseCount[i.releaseId] || 0) + 1;
  }

  const recent = [...issues]
    .filter(i => !i.parentId)
    .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")))
    .slice(0, 10)
    .map(lightIssue);

  return {
    totals: { total: issues.filter(i => !i.parentId).length, dueSoon, overdue, createdThisWeek, unassigned },
    byPriority,
    byProjectStatus,
    byAssignee,
    byReporter,
    byReleaseCount,
    urgent,
    recent,
  };
}

// Due-soon open issues assigned to one user within one org (IST-112). Reads the assignee index
// (getIssuesByAssignee — primary and secondary assignees) instead of scanning the org's projects,
// so a cross-org "my due soon" list costs one light query per org. Same window and filters as
// getDashboardStats' `urgent`: top-level, not done, endDate in [today, today+3].
// projectIdScope (array) and viewer apply the caller's project permissions and confidential-project rules for this org.
async function getMyDueSoon({ userId, orgId, projectIdScope, viewer } = {}) {
  const todayStart = new Date();
  todayStart.setUTCHours(0, 0, 0, 0);
  const today = todayStart.toISOString().slice(0, 10);
  const threeDays = new Date(todayStart);
  threeDays.setUTCDate(threeDays.getUTCDate() + 3);
  const threeDaysStr = threeDays.toISOString().slice(0, 10);

  const [projects, statusOpts, mine] = await Promise.all([
    getProjects(orgId), getStatusOptions(orgId), getIssuesByAssignee(userId, orgId),
  ]);
  const allow = Array.isArray(projectIdScope) ? new Set(projectIdScope) : null;
  const projectById = new Map((projects || []).filter(p => p && (!allow || allow.has(p.id))).map(p => [p.id, p]));
  const confSet = new Set((projects || []).filter(p => p && p.confidential).map(p => p.id));
  const getCategory = categoryResolver(statusOpts);
  const statusLabel = new Map((statusOpts || []).map(s => [s.key, s.label || s.key]));

  return filterConfidential(mine || [], viewer, confSet)
    .filter(i => projectById.has(i.projectId) && !i.parentId && getCategory(i.status) !== 'done'
      && i.endDate && i.endDate >= today && i.endDate <= threeDaysStr)
    .map(i => ({
      id: i.id, code: i.code, title: i.title, projectId: i.projectId,
      projectName: projectById.get(i.projectId).name || '',
      status: i.status, statusLabel: statusLabel.get(i.status) || i.status,
      priority: i.priority, type: i.type,
      assigneeId: i.assigneeId, assigneeIds: assigneeIdsOf(i),
      endDate: i.endDate, startDate: i.startDate,
    }));
}

// Open-work summary per assignee (IST-59). Reads each user's issues through the assignee index
// (getIssuesByAssignee — primary and secondary assignees) instead of scanning the org.
// Counts top-level issues only, limited to the active org's projects (and projectIdScope when it is an array),
// with the same confidential-project filtering and done/in-progress classification as getDashboardStats.
// from/to (YYYY-MM-DD) enable `overlapping`/`overlappingItems` — open issues whose period overlaps [from, to]; null otherwise.
// excludeIssueId drops the issue being edited so it does not count against its own assignees.
async function getWorkload({ userIds, orgId, projectIdScope, viewer, from, to, excludeIssueId } = {}) {
  const todayStart = new Date();
  todayStart.setUTCHours(0, 0, 0, 0);
  const today = todayStart.toISOString().slice(0, 10);
  const threeDays = new Date(todayStart);
  threeDays.setUTCDate(threeDays.getUTCDate() + 3);
  const threeDaysStr = threeDays.toISOString().slice(0, 10);

  const [allProjects, statusOpts] = await Promise.all([getProjects(orgId), getStatusOptions(orgId)]);
  const scope = Array.isArray(projectIdScope) ? new Set(projectIdScope) : null;
  const allowed = new Set(allProjects.map(p => p.id).filter(id => !scope || scope.has(id)));
  const confSet = new Set(allProjects.filter(p => p && p.confidential).map(p => p.id));
  const getCategory = categoryResolver(statusOpts);
  const hasPeriod = !!(from || to);

  const ids = [...new Set((userIds || []).filter(Boolean))];
  const lists = await Promise.all(ids.map(uid => getIssuesByAssignee(uid, orgId)));
  return ids.map((userId, idx) => {
    const open = filterConfidential(lists[idx] || [], viewer, confSet).filter(i => i
      && !i.parentId
      && allowed.has(i.projectId)
      && (!excludeIssueId || i.id !== excludeIssueId)
      && getCategory(i.status) !== 'done');
    const byPriority = { urgent: 0, critical: 0, high: 0, medium: 0, low: 0 };
    let overdue = 0, dueSoon = 0;
    const inProgressItems = [];
    const overlappingItems = [];
    const light = (i) => ({
      id: i.id, code: i.code, title: i.title, projectId: i.projectId,
      status: i.status, priority: i.priority, startDate: i.startDate || null, endDate: i.endDate || null,
    });
    for (const i of open) {
      if (byPriority[i.priority] !== undefined) byPriority[i.priority]++;
      if (i.endDate && i.endDate < today) overdue++;
      if (i.endDate && i.endDate >= today && i.endDate <= threeDaysStr) dueSoon++;
      if (hasPeriod && issueInPeriod(i, from, to)) overlappingItems.push(light(i));
      if (getCategory(i.status) === 'doing') inProgressItems.push(light(i));
    }
    // startDate ascending; issues without one go last.
    overlappingItems.sort((a, b) => {
      if (!a.startDate || !b.startDate) return (a.startDate ? 0 : 1) - (b.startDate ? 0 : 1);
      return String(a.startDate).localeCompare(String(b.startDate));
    });
    // endDate ascending; issues without one go last.
    inProgressItems.sort((a, b) => {
      if (!a.endDate || !b.endDate) return (a.endDate ? 0 : 1) - (b.endDate ? 0 : 1);
      return String(a.endDate).localeCompare(String(b.endDate));
    });
    return {
      userId,
      open: open.length,
      inProgress: inProgressItems.length,
      overdue,
      dueSoon,
      byPriority,
      overlapping: hasPeriod ? overlappingItems.length : null,
      overlappingItems: hasPeriod ? overlappingItems : null,
      inProgressItems,
    };
  });
}

// Lightweight aggregation for the sidebar. Counts top-level issues only, matching dashboard (byProjectStatus/byAssignee).
// (Sub-issues with parentId excluded — keeps counts consistent with project tab / dashboard figures)
// - my: todo/doing/dueSoon/overdue counts for issues where userId is an assignee (assigneeId or assigneeIds).
// - projects: open (todo+doing) count per project (all assignees) accessible to the user.
async function getSidebarStats({ userId, projectIdScope, orgId, viewer } = {}) {
  const safeMy = { todo: 0, doing: 0, dueSoon: 0, overdue: 0 };
  if (!userId) return { my: safeMy, projects: [] };

  const todayStart = new Date();
  todayStart.setUTCHours(0, 0, 0, 0);
  const today = todayStart.toISOString().slice(0, 10);
  const threeDays = new Date(todayStart);
  threeDays.setUTCDate(threeDays.getUTCDate() + 3);
  const threeDaysStr = threeDays.toISOString().slice(0, 10);

  const [allProjects, statusOpts] = await Promise.all([getProjects(orgId), getStatusOptions(orgId)]);
  let projects = allProjects;
  if (Array.isArray(projectIdScope)) {
    const allow = new Set(projectIdScope);
    projects = projects.filter(p => allow.has(p.id));
  }

  // Same category mapping as dashboard (status.category first, then label fallback)
  const LABEL_CATEGORY = {
    '백로그': 'todo', '정책확정': 'todo', '정책재확인': 'todo', '계획됨': 'todo',
    '작업설계': 'doing', '진행 중': 'doing', '진행중': 'doing',
    '개발배포준비': 'doing', 'QA요청': 'doing', 'QA완료': 'doing', 'QA실패': 'doing',
    '리뷰 중': 'doing', '블로커': 'doing',
    '배포준비': 'done', '배포완료': 'done', '완료': 'done', '연기': 'done', '폐기': 'done',
  };
  const KEY_TO_CAT = {};
  const KEY_TO_LABEL = {};
  for (const s of statusOpts) {
    KEY_TO_LABEL[s.key] = s.label || s.key;
    if (s.category) KEY_TO_CAT[s.key] = s.category;
  }
  const getCategory = (statusKey) => {
    if (!statusKey) return null;
    return KEY_TO_CAT[statusKey] || LABEL_CATEGORY[KEY_TO_LABEL[statusKey] || statusKey] || null;
  };
  const isDone = (s) => getCategory(s) === 'done';

  const arrays = await Promise.all(projects.map(p => getIssuesForStats(p.id)));
  let issues = arrays.flat();
  // Confidential-project visibility: non-managers see only their own or their team's issues (prevents leaks through sidebar counts).
  issues = filterConfidential(issues, viewer, new Set(allProjects.filter(p => p && p.confidential).map(p => p.id)));

  const my = { todo: 0, doing: 0, dueSoon: 0, overdue: 0 };
  const projectMap = new Map();
  for (const p of projects) projectMap.set(p.id, { projectId: p.id, open: 0 });

  // Matches the byProjectStatus / byAssignee convention from dashboard: sub-issues (parentId present) excluded from counts.
  // This keeps sidebar project counts consistent with the project tab / dashboard figures.
  for (const i of issues) {
    if (i.parentId) continue;
    const cat = getCategory(i.status);
    const open = cat === 'todo' || cat === 'doing';
    if (open) {
      const slot = projectMap.get(i.projectId);
      if (slot) slot.open++;
    }
    const ids = assigneeIdsOf(i);
    if (ids.includes(userId)) {
      if (cat === 'todo') my.todo++;
      else if (cat === 'doing') my.doing++;
      if (!isDone(i.status)) {
        if (i.endDate && i.endDate >= today && i.endDate <= threeDaysStr) my.dueSoon++;
        if (i.endDate && i.endDate < today) my.overdue++;
      }
    }
  }

  return { my, projects: Array.from(projectMap.values()) };
}

async function findIssueByCode(code, orgId) {
  if (!code) return null;
  const raw = String(code).trim();
  const dash = raw.indexOf("-");
  if (dash <= 0) return null;
  const prefix = raw.slice(0, dash);
  const matchIn = async (project) => {
    if (!project) return null;
    const issues = await getIssuesByProject(project.id);
    const issue = issues.find(i => String(i.code) === raw);
    return issue ? { project, issue } : null;
  };
  // Fast path: the code's prefix matches a current project prefix.
  // The prefix is resolved within the active org, so the same prefix (e.g. GUIDE) in several orgs does not collide.
  const hinted = await getProjectByPrefix(prefix, orgId);
  const fast = await matchIn(hinted);
  if (fast) return fast;
  // Fallback: prefixes are mutable, so an issue's stored code may still carry an old prefix and match
  // no current project prefix (issues created before the project code was changed).
  // Look the stored code up across every project in the org — it is the issue's immutable identifier and unique within the org.
  const projects = (await getProjects(orgId)).filter(p => !hinted || p.id !== hinted.id);
  const found = await Promise.all(projects.map(matchIn));
  return found.find(Boolean) || null;
}

// Every issue code currently in use across the org. Codes are org-wide identifiers (findIssueByCode),
// but prefix renames and cross-project moves can leave same-prefix codes in projects other than the
// target one, so duplicate checks during code generation must span every project.
async function getOrgIssueCodeSet(orgId) {
  const projects = await getProjects(orgId);
  const lists = await Promise.all(projects.map(p => getIssuesByProject(p.id)));
  const codes = new Set();
  for (const list of lists) {
    for (const it of list) { if (it.code) codes.add(String(it.code)); }
  }
  return codes;
}

// First `${base}-<n>` (n >= startNum) not present in takenCodes. Callers pass the max+1 candidate
// as startNum; skipped numbers just become gaps, which are normal for issue codes.
function nextUniqueCode(takenCodes, base, startNum) {
  let n = startNum;
  while (takenCodes.has(`${base}-${n}`)) n++;
  return `${base}-${n}`;
}

// The org-scoped assignee index (listByAssignee) needs an orgId, so it is part of the signature and callers pass the active org.
async function getIssuesByAssignee(assigneeId, orgId) {
  const items = await issueRepo().listByAssignee(orgId, assigneeId);
  // ASSIGN_REF pointers require an additional fetch for the actual issue
  const refs = items.filter(it => it.type === "ASSIGN_REF");
  const direct = items.filter(it => it.type !== "ASSIGN_REF");
  if (!refs.length) return direct;
  const fetched = await Promise.all(refs.map(r => getIssue(r.projectId, r.issueId)));
  const seen = new Set(direct.map(it => it.id));
  for (const it of fetched) {
    if (it && !seen.has(it.id)) { direct.push(it); seen.add(it.id); }
  }
  return direct;
}

// ── Participant (INVOLVED) index ───────────────────────────────────────────
// "Involved" means reporter + comment author + comment mention. Assignees are excluded — the ASSIGNEE# index covers them.
// Computes the set of participant userIds for an issue (for backfill and move re-indexing). Activity such as status changes is deliberately excluded.
function collectInvolvedUserIds(issue) {
  const ids = new Set();
  if (issue.reporterId) ids.add(issue.reporterId);
  for (const c of (issue.comments || [])) {
    if (c && c.userId) ids.add(c.userId);
    for (const m of ((c && c.mentions) || [])) if (m) ids.add(m);
  }
  const assignees = new Set([...(issue.assigneeIds || []), issue.assigneeId].filter(Boolean));
  return [...ids].filter(uid => !assignees.has(uid));
}

// Adds a participant pointer, skipping assignees to avoid double indexing. orgId is derived internally, mirroring syncAssigneeRefs.
async function addInvolved(projectId, issueId, userIds, assigneeIds) {
  const assignees = new Set((assigneeIds || []).filter(Boolean));
  const uids = [...new Set((userIds || []).filter(Boolean))].filter(u => !assignees.has(u));
  if (!uids.length) return;
  const orgId = await getProjectOrgId(projectId);
  if (!orgId) return;
  await issueRepo().addInvolvedRefs(orgId, projectId, issueId, uids);
}

// Looks issues up by participant (INVOLVED index → reference → body resolution). O(participations).
async function getIssuesByParticipant(userId, orgId) {
  const refs = await issueRepo().listByInvolved(orgId, userId);
  const fetched = await Promise.all(refs.map(r => getIssue(r.projectId, r.issueId)));
  const seen = new Set();
  const out = [];
  for (const it of fetched) { if (it && !seen.has(it.id)) { out.push(it); seen.add(it.id); } }
  return out;
}

async function getIssue(projectId, issueId) {
  const orgId = await getProjectOrgId(projectId);
  return issueRepo().getById(orgId, projectId, issueId);
}

async function updateIssue(projectId, issueId, updates, oldData, updatedBy, actor, opts = {}) {
  // `widget` records where a site-widget report came from (page URL, host origin, viewport). It is
  // written once by the widget create path and is server-owned from then on: a client that could
  // rewrite it could make an issue claim it was reported from a page it never touched.
  if ("widget" in updates) delete updates.widget;
  // `sla` (CRM SLA facts) is server-owned for the same reason — it is recorded from the status
  // transitions below, never taken from the request body.
  if ("sla" in updates) delete updates.sla;
  if ("pluginData" in updates) delete updates.pluginData;
  // `scheduleDelay` (IST-65 — how far the daily quota pushed this issue, and by which issue) is
  // server-owned too: only the workload apply path sets it, through opts.scheduleDelay.
  if ("scheduleDelay" in updates) delete updates.scheduleDelay;
  // Coerce list fields first: the caller's object is mutated in place, so the activity diff below
  // and the controller's post-update notification logic both see real arrays.
  normalizeListFields(updates);
  normalizeWorkMinutes(updates);
  if (updates.title !== undefined) applyTitlePrefixTags(updates, oldData?.tags);
  // Build activity log entries
  const activities = oldData?.activities || [];
  const acts = [];
  const ts = now();
  const byText = updatedBy ? ` (${updatedBy})` : "";

  // ── parentId change validation + activity log context ──
  // Policy (ISS-11-1): only parentId is updated; code is not changed
  let parentChangeCtx = null;
  if (updates.parentId !== undefined && (updates.parentId || "") !== (oldData?.parentId || "")) {
    const newParentId = updates.parentId || "";
    if (newParentId && newParentId === issueId) {
      const e = new Error(t("errors.issue.cannot_self_parent"));
      e.statusCode = 400; throw e;
    }
    let newParent = null;
    if (newParentId) {
      const allIssues = await getIssuesByProject(projectId);
      const hasChildren = allIssues.some(i => i.parentId === issueId);
      if (hasChildren) {
        const e = new Error(t("errors.issue.cannot_move_parent_with_children"));
        e.statusCode = 400; throw e;
      }
      newParent = await getIssue(projectId, newParentId);
      if (!newParent) {
        const e = new Error(t("errors.issue.parent_not_found_target"));
        e.statusCode = 400; throw e;
      }
      if (newParent.parentId) {
        const e = new Error(t("errors.issue.cannot_make_subtask_parent"));
        e.statusCode = 400; throw e;
      }
    }
    let oldCode = t("common.top_level", await resolveOrgLang(await getProjectOrgId(projectId)));
    if (oldData?.parentId) {
      const oldParent = await getIssue(projectId, oldData.parentId);
      oldCode = oldParent?.code || oldData.parentId;
    }
    const newCode = newParent?.code || t("common.top_level", await resolveOrgLang(await getProjectOrgId(projectId)));
    parentChangeCtx = { oldCode, newCode };
  }

  // Validate CRM extension fields, when present.
  validateCrmFields(updates.crm);
  // An update that explicitly changes the account re-applies the CRM requirement, blocking a blank save.
  if (updates.accountId !== undefined) {
    await assertCrmAccount(projectId, await getProjectOrgId(projectId), updates.accountId);
  }

  // Activity descriptions land in the DB, so they are rendered in the org language (org.emailLang).
  const orgIdForLabels = await getProjectOrgId(projectId);
  const actLang = await resolveOrgLang(orgIdForLabels);
  const STATUS_LABELS = Object.fromEntries(
    ["backlog", "planned", "in_progress", "review", "done", "blocked"].map(k => [k, t(`status.${k}`, actLang)]));
  let statusOpts = [];
  try {
    statusOpts = (await getStatusOptions(orgIdForLabels)) || [];
    // Org-configured labels are already in the org language and win over the built-in defaults.
    for (const s of statusOpts) if (s?.key && s?.label) STATUS_LABELS[s.key] = s.label;
  } catch { /* ignore, fallback to defaults */ }

  // resolvedAt: the client may set it so the edit screen can correct the completion date directly.
  // An empty value clears it (null); anything else is normalized to ISO, and an unparseable value yields 400.
  const resolvedAtGiven = "resolvedAt" in updates;
  if (resolvedAtGiven) {
    const v = updates.resolvedAt;
    if (v === null || v === "") updates.resolvedAt = null;
    else {
      const d = new Date(v);
      if (isNaN(d.getTime())) { const e = new Error(t("errors.issue.crm_invalid")); e.statusCode = 400; throw e; }
      updates.resolvedAt = d.toISOString();
    }
  }
  // Recorded automatically only when unspecified: set when the status category transitions to done, cleared when reopened from done.
  if (!resolvedAtGiven && updates.status !== undefined && updates.status !== oldData?.status) {
    const newCat = deriveCategory(updates.status, statusOpts);
    const oldCat = deriveCategory(oldData?.status, statusOpts);
    if (newCat === "done" && oldCat !== "done") {
      if (!oldData?.resolvedAt) updates.resolvedAt = ts;
    } else if (newCat !== "done" && oldCat === "done") {
      updates.resolvedAt = null;
    }
  }

  // CRM SLA facts (IST-10): first response, hold spans and reopens, recorded from the transition
  // itself. Only CRM tickets carry them — a regular issue has no SLA to measure.
  if (updates.status !== undefined && updates.status !== oldData?.status && await isCrmProjectTemplate(projectId)) {
    updates.sla = crmSla.applyStatusTransition(oldData?.sla, {
      oldStatus: oldData?.status,
      newStatus: updates.status,
      statusOptions: statusOpts,
      categoryOf: (key) => deriveCategory(key, statusOpts),
      at: ts,
    });
  }

  // resolution (해결상태): validated against the org options, required on the transition into done
  // and cleared on the way back out. Enforced only on the transition itself, so editing an
  // already-done issue that predates this field (an unrelated tag change, say) is never blocked.
  const resolutionGiven = "resolution" in updates;
  if (resolutionGiven && (updates.resolution === null || updates.resolution === "")) updates.resolution = null;
  if (resolutionGiven || updates.status !== undefined) {
    let resolutionOpts = [];
    try { resolutionOpts = (await getResolutionOptions(orgIdForLabels)) || []; } catch { /* treat as unconfigured */ }
    if (resolutionGiven) assertResolutionValue(updates.resolution, resolutionOpts);
    if (await isCrmProjectTemplate(projectId)) resolutionOpts = [];  // exempt: required-on-done is off for CRM
    if (updates.status !== undefined && updates.status !== oldData?.status) {
      const newCat = deriveCategory(updates.status, statusOpts);
      const oldCat = deriveCategory(oldData?.status, statusOpts);
      const effective = resolutionGiven ? updates.resolution : (oldData?.resolution || null);
      if (newCat === "done" && oldCat !== "done") {
        if (resolutionOpts.length && !effective) throw requireResolution(resolutionOpts);
      } else if (newCat !== "done" && oldCat === "done" && !resolutionGiven) {
        updates.resolution = null;
      }
    }
    // An explicit clear is refused while the issue still sits in a done status — otherwise the
    // required-on-done rule could be sidestepped by completing first and blanking it afterwards.
    // The automatic clear above is exempt: it only runs on the way out of done, with no client value.
    if (resolutionGiven && !updates.resolution && resolutionOpts.length) {
      const effStatus = updates.status !== undefined ? updates.status : oldData?.status;
      if (deriveCategory(effStatus, statusOpts) === "done") throw requireResolution(resolutionOpts);
    }
  }
  const PRIORITY_LABELS = Object.fromEntries(
    ["urgent", "critical", "high", "medium", "low"].map(k => [k, t(`priority.${k}`, actLang)]));
  const TYPE_LABELS = Object.fromEntries(
    ["bug", "feature", "task", "improvement", "research"].map(k => [k, t(`type.${k}`, actLang)]));

  if (updates.status && updates.status !== oldData?.status) {
    acts.push({ id: uuid(), type: "status_changed", description: t("activity.status_changed", actLang, { from: STATUS_LABELS[oldData?.status] || oldData?.status, to: STATUS_LABELS[updates.status] || updates.status, by: byText }), params: { from: oldData?.status, to: updates.status }, timestamp: ts, user: updatedBy });
  }
  // Resolution (해결상태) changes — set on completion, edited afterwards, or cleared on the way out of done.
  if ("resolution" in updates && (updates.resolution || null) !== (oldData?.resolution || null)) {
    let resLabels = {};
    try { resLabels = Object.fromEntries(((await getResolutionOptions(orgIdForLabels)) || []).map((r) => [r.key, r.label])); } catch { /* keys only */ }
    const label = (k) => (k ? resLabels[k] || k : t("common.none", actLang));
    acts.push({ id: uuid(), type: "resolution_changed", description: t("activity.resolution_changed", actLang, { from: label(oldData?.resolution), to: label(updates.resolution), by: byText }), params: { from: oldData?.resolution || null, to: updates.resolution || null }, timestamp: ts, user: updatedBy });
  }
  // Normalize assignees (assigneeIds takes precedence)
  const prevIds = assigneeIdsOf(oldData || {});
  if (updates.assigneeIds !== undefined || updates.assigneeId !== undefined) {
    normalizeAssignees(updates);
  }
  // Assignee changes are detected purely by comparing the normalized arrays (prevIds/nextIds).
  // (Comparing the scalar assigneeId '' against an undefined oldData reported a false change on blank saves, so it was removed.)
  const nextIds = updates.assigneeIds !== undefined ? updates.assigneeIds : prevIds;
  if (updates.assigneeIds !== undefined && JSON.stringify(prevIds) !== JSON.stringify(nextIds)) {
    acts.push({ id: uuid(), type: "assigned", description: t("activity.assigned", actLang, { by: byText }), timestamp: ts, user: updatedBy });
  }
  if (updates.releaseId !== undefined && updates.releaseId !== oldData?.releaseId) {
    acts.push({ id: uuid(), type: "release_linked", description: t(updates.releaseId ? "activity.release_linked" : "activity.release_unlinked", actLang, { by: byText }), params: { linked: !!updates.releaseId }, timestamp: ts, user: updatedBy });
    const issueCode = oldData?.code || updates.code || "";
    const issueTitle = updates.title !== undefined ? updates.title : (oldData?.title || "");
    if (oldData?.releaseId) {
      await appendReleaseHistory(projectId, oldData.releaseId, {
        type: "issue_unlinked", user: updatedBy, issueId, issueCode, issueTitle,
      });
    }
    if (updates.releaseId) {
      await appendReleaseHistory(projectId, updates.releaseId, {
        type: "issue_linked", user: updatedBy, issueId, issueCode, issueTitle,
      });
    }
  }
  if (parentChangeCtx) {
    acts.push({ id: uuid(), type: "parent_changed", description: t("activity.parent_changed", actLang, { from: parentChangeCtx.oldCode, to: parentChangeCtx.newCode, by: byText }), params: { fromCode: parentChangeCtx.oldCode, toCode: parentChangeCtx.newCode }, timestamp: ts, user: updatedBy });
  }
  if (updates.reporterId !== undefined && updates.reporterId !== oldData?.reporterId) {
    acts.push({ id: uuid(), type: "updated", description: t("activity.reporter_changed", actLang, { by: byText }), params: { reporter: true }, timestamp: ts, user: updatedBy });
  }
  if (updates.watcherIds !== undefined) {
    const prevWatchers = Array.isArray(oldData?.watcherIds) ? oldData.watcherIds : [];
    const nextWatchers = Array.isArray(updates.watcherIds) ? updates.watcherIds : [];
    const watchersAdded = nextWatchers.filter(id => !prevWatchers.includes(id));
    const watchersRemoved = prevWatchers.filter(id => !nextWatchers.includes(id));
    if (watchersAdded.length) {
      acts.push({ id: uuid(), type: "watcher_added", description: t("activity.watcher_added", actLang, { count: watchersAdded.length, by: byText }), params: { count: watchersAdded.length }, timestamp: ts, user: updatedBy });
    }
    if (watchersRemoved.length) {
      acts.push({ id: uuid(), type: "watcher_removed", description: t("activity.watcher_removed", actLang, { count: watchersRemoved.length, by: byText }), params: { count: watchersRemoved.length }, timestamp: ts, user: updatedBy });
    }
  }

  // IST-65: pushed by the daily quota → remember by how much and why, and say so in the history.
  // A date change made any other way means someone set the schedule by hand, so the marker goes.
  if (opts.scheduleDelay) {
    const d = opts.scheduleDelay;
    updates.scheduleDelay = d;
    acts.push({ id: uuid(), type: "schedule_delayed", description: t("activity.schedule_delayed", actLang, { days: d.days, from: d.from, to: d.to, cause: d.causeCode || d.causeTitle || "-", by: byText }), params: { days: d.days, from: d.from, to: d.to, causeId: d.causeId || null, causeCode: d.causeCode || null }, timestamp: ts, user: updatedBy });
  } else if (oldData?.scheduleDelay
    && ((updates.startDate !== undefined && updates.startDate !== oldData.startDate) || (updates.endDate !== undefined && updates.endDate !== oldData.endDate))) {
    updates.scheduleDelay = null;
  }

  // Detect other field changes
  const fieldChanges = [];
  const checkFields = [
    { key: "title" },
    { key: "priority", map: PRIORITY_LABELS },
    { key: "type", map: TYPE_LABELS },
    { key: "startDate" },
    { key: "endDate" },
    { key: "estimatePoints" },
    { key: "workMinutes", fmt: formatWorkTime },
    { key: "description" },
  ].map(f => ({ ...f, label: t(`field.${f.key}`, actLang) }));
  for (const f of checkFields) {
    if (updates[f.key] !== undefined && updates[f.key] !== oldData?.[f.key]) {
      if (f.key === "description") {
        fieldChanges.push(t("field.description", actLang));
      } else {
        const fmt = (v) => (f.fmt && v != null ? f.fmt(v) : v);
        const oldVal = f.map ? (f.map[oldData?.[f.key]] || oldData?.[f.key]) : fmt(oldData?.[f.key]);
        const newVal = f.map ? (f.map[updates[f.key]] || updates[f.key]) : fmt(updates[f.key]);
        fieldChanges.push(t("activity.field_change", actLang, { label: f.label, from: oldVal || t("common.none", actLang), to: newVal ?? t("common.none", actLang) }));
      }
    }
  }
  if (fieldChanges.length && !acts.length) {
    acts.push({ id: uuid(), type: "updated", description: t("activity.updated", actLang, { changes: fieldChanges.join(", "), by: byText }), timestamp: ts, user: updatedBy });
  } else if (fieldChanges.length) {
    acts.push({ id: uuid(), type: "updated", description: t("activity.updated", actLang, { changes: fieldChanges.join(", "), by: byText }), timestamp: ts, user: updatedBy });
  }

  if (!acts.length) {
    // No changes detected — skip activity entry
  }

  // Embed the actor's userId in the activity entry so the frontend can link to the profile without matching display names.
  for (const a of acts) if (a.userId == null) a.userId = actor?.userId || null;
  updates.activities = [...activities, ...acts];

  // Optimistic version: always incremented, mirroring the legacy updateItem's if_not_exists+1. The repo stores version
  // as an ordinary attribute (dynamo top-level / postgres data jsonb), so the ETag middleware reads it unchanged.
  // On an assigneeId change the repo.update derives the assignee index (formerly GSI1PK) itself, so the service does not set it.
  if (typeof opts.expectedVersion === "number"
      && typeof oldData?.version === "number"
      && oldData.version !== opts.expectedVersion) {
    const err = new Error(t("errors.issue.version_conflict"));
    err.statusCode = 409; err.errorCode = "VERSION_CONFLICT";
    throw err;
  }
  updates.version = (typeof oldData?.version === "number" ? oldData.version : 0) + 1;

  const orgId = await getProjectOrgId(projectId);

  // ── Write the issue body and the activity log atomically in one transaction ──
  // Every changed field (system metadata aside) is recorded as before/after, making this the authoritative event for undo and version history.
  // Both succeed or both roll back, so "issue changed but history lost" cannot happen (the old fire-and-forget is gone).
  // `sla` is here because it is derived, not edited: it rides along with the status change that
  // produced it, and the history/revert paths would only try to write it back through updateIssue,
  // which strips it again.
  const SYSTEM_FIELDS = new Set(["activities", "GSI1PK", "GSI1SK", "PK", "SK", "updatedAt", "version", "sla"]);
  const changedKeys = Object.keys(updates || {}).filter(k => !SYSTEM_FIELDS.has(k) && updates[k] !== oldData?.[k]);
  let result;
  if (changedKeys.length) {
    const beforeDiff = {}; const afterDiff = {};
    for (const k of changedKeys) {
      beforeDiff[k] = oldData?.[k] !== undefined ? oldData[k] : null;
      afterDiff[k] = updates[k];
    }
    // eventType precedence: status_changed > assigned > release_linked > updated (drives human-readable labels and cards).
    const actTypes = acts.map(a => a.type);
    const eventType = actTypes.find(x => x === "status_changed")
      || actTypes.find(x => x === "assigned")
      || actTypes.find(x => x === "release_linked")
      || "updated";
    const event = buildActivityEvent(projectId, {
      issueId, eventType,
      actor: actor || { userId: updatedBy, type: "human" },
      before: beforeDiff, after: afterDiff,
    });
    // Activity-specific orgId (legacy null falls back to the default org). Already resolved above, so no second lookup.
    const activityOrgId = orgId || (await resolveDefaultOrgId());
    result = await issueRepo().updateWithActivity(orgId, projectId, issueId, updates, event, activityOrgId);
  } else {
    // No real field changed (only activities/version) — save the body without emitting an activity event.
    result = await issueRepo().update(orgId, projectId, issueId, updates);
  }

  // Sync secondary assignee GSI mappings
  if (updates.assigneeIds !== undefined) {
    await syncAssigneeRefs(projectId, issueId, prevIds, nextIds);
  }

  // Sync [[CODE]] mentions — only when description changes
  if (updates.description !== undefined && updates.description !== oldData?.description) {
    require("./mentionService").syncMentions({
      sourceProjectId: projectId, sourceIssueId: issueId,
      sourceCode: oldData?.code || result?.code || null,
      scope: "desc", text: String(updates.description || ""),
    }).catch(err => console.error("mention sync 실패(무시):", err?.message || err));
  }

  // ── Sub-issue linkage ──
  // If a sub-issue's end date is later than the parent's, extend the parent's end date
  const parentId = oldData?.parentId || updates.parentId;
  if (updates.endDate && parentId) {
    const parent = await getIssue(projectId, parentId);
    if (parent && (!parent.endDate || updates.endDate > parent.endDate)) {
      await issueRepo().update(orgId, projectId, parentId, { endDate: updates.endDate });
    }
  }

  // Two reactions to a completing issue, sharing one link query — listLinks is a full query plus a
  // getIssue per row, and running it twice for one update doubled that for no new information.
  //   Phase 5-1: re-evaluate whether the issues this one blocks are now unblocked.
  //   IST-11:    tell a CRM ticket that is waiting on this issue that development is done.
  // The two gates differ on purpose: auto-unblock is written against the literal "done" key
  // (computeIsBlocked compares the same way), while the CRM feedback follows the status category so
  // an org whose completion status is 배포완료 still gets it.
  const statusChanged = updates.status !== undefined && updates.status !== oldData?.status;
  const unblockOnDone = updates.status === "done" && oldData?.status !== "done";
  const crmFeedbackOnDone = statusChanged
    && deriveCategory(updates.status, statusOpts) === "done"
    && deriveCategory(oldData?.status, statusOpts) !== "done";
  if (unblockOnDone || crmFeedbackOnDone) {
    const linkSvc = require("./issueLinkService");
    let myLinks = [];
    try {
      myLinks = await linkSvc.listLinks(projectId, issueId);
    } catch (err) {
      console.error("링크 조회 실패(무시):", err?.message || err);
    }

    if (unblockOnDone) {
      try {
        const outgoingBlocks = myLinks.filter(l => l.relation === "blocks" && l.targetIssueId && l.targetProjectId);
        for (const l of outgoingBlocks) {
          const stillBlocked = await linkSvc.computeIsBlocked(l.targetProjectId, l.targetIssueId, getIssue);
          if (!stillBlocked) {
            const target = await getIssue(l.targetProjectId, l.targetIssueId);
            // Record activity + dispatch webhook
            await recordActivity(l.targetProjectId, {
              issueId: l.targetIssueId,
              eventType: "unblocked",
              actor: actor || { userId: updatedBy, type: "human" },
              before: { blockedBy: issueId },
            });
            webhookSvc.dispatch(l.targetProjectId, "issue.unblocked", {
              issueId: l.targetIssueId, code: target?.code, title: target?.title, unblockedBy: { issueId, projectId },
            }, actor || { userId: updatedBy, type: "human" });
          }
        }
      } catch (err) {
        console.error("auto-unblock 실패(무시):", err?.message || err);
      }
    }

    // Awaited rather than detached like the git hook below: on Lambda the execution environment is
    // frozen once the response is sent, so a detached promise can be left mid-flight until some
    // later invocation thaws it. The git hook accepts that (a missed branch is cheap); a support
    // agent never hearing that their ticket's fix shipped is the feature not happening.
    if (crmFeedbackOnDone) {
      await require("./crmEscalateService")
        .notifyLinkedTickets(projectId, issueId, { ...oldData, ...updates, id: issueId }, {
          actor: actor || { userId: updatedBy, type: "human" }, actorName: updatedBy, links: myLinks,
        })
        .catch(err => console.error("CRM 티켓 완료 알림 실패(무시):", err?.message || err));
    }
  }

  // Automatic git branch on status transition (best-effort, fire-and-forget). Loaded lazily to avoid a circular require,
  // and swallowed with .catch and no await so it never blocks updateIssue or propagates a throw.
  if (updates.status && updates.status !== oldData?.status) {
    try {
      require("./gitIntegrationService")
        .onIssueStatusChanged(orgId, projectId, { id: issueId, code: oldData?.code || updates.code }, updates.status)
        .catch(() => {});
    } catch { /* ignore a failed lazy require too */ }
  }

  // Activity log (Phase 2-2): record only when acts detected changes. eventType priority: status_changed > assigned > release_linked > updated
  if (acts.length) {
    const types = acts.map(a => a.type);
    const eventType = types.find(t => t === "status_changed")
      || types.find(t => t === "assigned")
      || types.find(t => t === "release_linked")
      || "updated";
    const before = {};
    const after = {};
    // Assignee changes are judged only by JSON-comparing the normalized arrays (prevIds/nextIds), the same rule
    // the activity log uses. Raw assigneeIds is an array, so a reference comparison (!==) held even when the
    // contents matched, producing false positives like "assignee: X → X". The scalar assigneeId is represented
    // by assigneeIds and is therefore left out of the scalar loop below.
    if (updates.assigneeIds !== undefined && JSON.stringify(prevIds) !== JSON.stringify(nextIds)) {
      before.assigneeIds = prevIds;
      after.assigneeIds = nextIds;
    }
    // The remaining scalar fields, description included so description edits reach cards and history. null and
    // undefined are treated alike, which avoids reporting a change on untouched fields where the form sends null
    // while the stored field is undefined.
    for (const f of ["status", "priority", "type", "title", "description", "releaseId", "startDate", "endDate", "estimatePoints", "workMinutes"]) {
      if (updates[f] !== undefined && (updates[f] ?? null) !== (oldData?.[f] ?? null)) {
        before[f] = oldData?.[f] ?? null;
        after[f] = updates[f];
      }
    }
    const beforePayload = Object.keys(before).length ? before : null;
    const afterPayload = Object.keys(after).length ? after : null;
    // The activity log itself was already written by the atomic transaction above (updateWithActivity); this only builds a display copy for notifications and webhooks.
    // Display copy for notifications and Google Chat: assignee ids become user names, and the description body becomes a marker so long text is not leaked.
    let notifyBefore = beforePayload, notifyAfter = afterPayload;
    const touchesAssignee = (o) => o && ("assigneeId" in o || "assigneeIds" in o);
    if (beforePayload || afterPayload) {
      let nameOf = (id) => id;
      if (touchesAssignee(beforePayload) || touchesAssignee(afterPayload)) {
        try {
          const users = await require("./authService").getAllUsers(orgId);
          nameOf = (id) => (users.find(u => u.userId === id) || {}).name || id;
        } catch { /* if the name can't be resolved, keep the raw ID */ }
      }
      // Release id → "code title", so no UUID appears in notifications
      let releaseNameOf = (id) => id;
      const touchesRelease = (o) => o && ("releaseId" in o);
      if (touchesRelease(beforePayload) || touchesRelease(afterPayload)) {
        try {
          const releases = await releaseRepo().listByProject(orgId, projectId);
          releaseNameOf = (id) => {
            const r = releases.find(x => x.id === id);
            return r ? `${r.code} ${r.title}`.trim() : id;
          };
        } catch { /* if it can't be resolved, keep the raw ID */ }
      }
      const humanize = (v) => Array.isArray(v)
        ? (v.length ? v.map(nameOf).join(", ") : t("common.none", actLang))
        : (v ? nameOf(v) : v);
      const forNotify = (src) => {
        if (!src) return src;
        const out = { ...src };
        for (const k of ["assigneeId", "assigneeIds"]) if (k in out) out[k] = humanize(out[k]);
        if ("description" in out) out.description = t("common.changed", actLang); // a marker instead of the body, for cards and notifications
        // Status, priority and type are shown as their display labels rather than raw keys (e.g. crm_resolved).
        if ("status" in out && out.status != null) out.status = STATUS_LABELS[out.status] || out.status;
        if ("priority" in out && out.priority != null) out.priority = PRIORITY_LABELS[out.priority] || out.priority;
        if ("type" in out && out.type != null) out.type = TYPE_LABELS[out.type] || out.type;
        if ("releaseId" in out && out.releaseId) out.releaseId = releaseNameOf(out.releaseId);
        return out;
      };
      notifyBefore = forNotify(beforePayload);
      notifyAfter = forNotify(afterPayload);
    }
    // Webhook (Phase 3-1) — always dispatched as issue.updated regardless of eventType
    webhookSvc.dispatch(projectId, "issue.updated", {
      issueId, code: oldData?.code, title: oldData?.title, eventSubtype: eventType,
      before: notifyBefore,
      after: notifyAfter,
      // Raw transition, alongside the display copy above. before/after carry humanized labels
      // ("진행 중", a user's name, "변경됨" for a body edit) because cards and mails render them,
      // so a filter can never compare them against a stored option key. `changes` keeps the keys.
      changes: buildChanges(beforePayload, afterPayload),
    }, actor || { userId: updatedBy, type: "human" });
  }

  // Editing a sub-issue also bumps its ancestors' updatedAt. On a parentId change the new parent is used.
  const ancestorPid = updates.parentId !== undefined ? (updates.parentId || null) : (oldData?.parentId || null);
  if (ancestorPid) await touchAncestorsUpdatedAt(orgId, projectId, ancestorPid);

  return result;
}

// { status: { from, to }, ... } for the keys that actually changed, in stored form.
// Personal triggers fire on transitions rather than on the current value: "status became review"
// must not re-fire when the title of an already-reviewing issue is edited. Only the keys present
// in the patch appear here, so an absent key means "not touched" rather than "unchanged".
function buildChanges(before, after) {
  const keys = new Set([...Object.keys(before || {}), ...Object.keys(after || {})]);
  if (!keys.size) return null;
  const out = {};
  for (const k of keys) {
    out[k] = { from: (before || {})[k] ?? null, to: (after || {})[k] ?? null };
  }
  return out;
}

// Activity on a sub-issue (a comment or an edit) bumps the updatedAt of its ancestors as well.
// Lists and dashboards show and sort by top-level issues, so the whole ancestor chain is bumped. Best-effort — failures are ignored.
async function touchAncestorsUpdatedAt(orgId, projectId, parentId) {
  let pid = parentId;
  const seen = new Set();
  while (pid && !seen.has(pid) && seen.size < 16) {
    seen.add(pid);
    try {
      const parent = await getIssue(projectId, pid);
      if (!parent) break;
      await issueRepo().update(orgId, projectId, pid, {}); // empty patch → updates updatedAt only
      pid = parent.parentId || null;
    } catch (err) {
      console.error("상위 이슈 updatedAt 갱신 실패(무시):", err?.message || err);
      break;
    }
  }
}

async function addComment(projectId, issueId, { id, userId, userName, content, attachments, parentCommentId, mentions, agentVisible }, actor) {
  const issue = await getIssue(projectId, issueId);
  if (!issue) throw new Error(t("errors.issue.not_found"));
  const comments = issue.comments || [];
  // Validate parentCommentId — parent must exist on the same issue; one level of nesting only (thread depth limited to 1)
  let parentId = null;
  if (parentCommentId) {
    const parent = comments.find(c => c.id === parentCommentId);
    if (!parent) { const e = new Error(t("errors.comment.parent_not_found")); e.statusCode = 400; throw e; }
    if (parent.parentCommentId) { const e = new Error(t("errors.comment.thread_depth_exceeded")); e.statusCode = 400; throw e; }
    parentId = parentCommentId;
  }
  const commentId = id || uuid();
  const comment = {
    id: commentId, userId, userName, content,
    attachments: Array.isArray(attachments)
      ? await require("./issueWriteGuard").checkCommentAttachments(attachments, { issueId, commentId, uploadedBy: userName })
      : [],
    parentCommentId: parentId,
    mentions: Array.isArray(mentions) ? [...new Set(mentions.filter(Boolean))] : [],
    reactions: {},
    // Comments with agentVisible=false are automatically filtered out for agent token calls (human-only notes)
    agentVisible: agentVisible === false ? false : true,
    createdAt: now(),
  };
  comments.push(comment);
  // Append activity entry as well
  const activities = issue.activities || [];
  const orgId = await getProjectOrgId(projectId);
  // userId as well as the name: the history avatar resolves the person by id, and without it the
  // same author rendered as a plain initial next to their own real avatar on other rows.
  activities.push({ id: uuid(), type: "commented", description: t("activity.commented", await resolveOrgLang(orgId)), params: { commented: true }, timestamp: now(), user: userName, userId: userId || null });
  await issueRepo().update(orgId, projectId, issueId, { comments, activities });
  // Participant index: the comment author plus any mentioned users (assignees skipped). Best-effort.
  addInvolved(projectId, issueId, [userId, ...(comment.mentions || [])], issue.assigneeIds)
    .catch(err => console.error("addInvolved(comment) 실패(무시):", err?.message || err));
  // A comment on a sub-issue also bumps its ancestors' updatedAt.
  if (issue.parentId) await touchAncestorsUpdatedAt(orgId, projectId, issue.parentId);
  await recordActivity(projectId, {
    issueId, eventType: "commented",
    actor: actor || { userId, type: "human" },
    comment: comment.id,
  });
  webhookSvc.dispatch(projectId, "comment.added", { issueId, code: issue.code, title: issue.title, commentId: comment.id, contentPreview: stripHtml(comment.content).slice(0, 280) }, actor || { userId, type: "human" });
  // Sync [[CODE]] mentions
  require("./mentionService").syncMentions({
    sourceProjectId: projectId, sourceIssueId: issueId, sourceCode: issue.code || null,
    scope: `comment#${comment.id}`, text: String(comment.content || ""),
  }).catch(err => console.error("mention sync 실패(무시):", err?.message || err));
  return comment;
}

async function updateComment(projectId, issueId, commentId, userId, updates) {
  const issue = await getIssue(projectId, issueId);
  if (!issue) throw new Error(t("errors.issue.not_found"));
  const comments = issue.comments || [];
  const idx = comments.findIndex(c => c.id === commentId);
  if (idx === -1) throw new Error(t("errors.comment.not_found"));
  if (comments[idx].userId !== userId) { const e = new Error(t("errors.comment.edit_own_only")); e.statusCode = 403; throw e; }
  // Clean up S3 for removed attachments
  const prevAtts = comments[idx].attachments || [];
  if (Array.isArray(updates.attachments)) {
    const fileSvc = require("./fileService");
    const next = await require("./issueWriteGuard").checkCommentAttachments(updates.attachments, {
      issueId, commentId, uploadedBy: comments[idx].userName, previous: prevAtts,
    });
    const nextIds = new Set(next.map(a => a.id));
    const removed = await fileSvc.filterIssueFiles(prevAtts.filter(a => !nextIds.has(a.id)).map(a => a.s3Key), { projectId, issueId, commentId });
    if (removed.length) fileSvc.deleteFiles(removed).catch(err => console.error("S3 삭제 실패:", err));
    comments[idx].attachments = next;
  }
  if (updates.content !== undefined) comments[idx].content = updates.content;
  comments[idx].updatedAt = now();
  const orgId = await getProjectOrgId(projectId);
  await issueRepo().update(orgId, projectId, issueId, { comments });
  if (updates.content !== undefined) {
    require("./mentionService").syncMentions({
      sourceProjectId: projectId, sourceIssueId: issueId, sourceCode: issue.code || null,
      scope: `comment#${commentId}`, text: String(comments[idx].content || ""),
    }).catch(err => console.error("mention sync 실패(무시):", err?.message || err));
  }
  return comments[idx];
}

async function getComments(projectId, issueId, { threaded = false, actor } = {}) {
  const issue = await getIssue(projectId, issueId);
  if (!issue) throw new Error(t("errors.issue.not_found"));
  let comments = issue.comments || [];
  if (actor?.type === "agent") {
    comments = comments.filter(c => c.agentVisible !== false);
  }
  if (!threaded) return comments;
  const byId = new Map();
  comments.forEach(c => byId.set(c.id, { ...c, replies: [] }));
  const roots = [];
  for (const c of byId.values()) {
    if (c.parentCommentId && byId.has(c.parentCommentId)) {
      byId.get(c.parentCommentId).replies.push(c);
    } else {
      roots.push(c);
    }
  }
  return roots;
}

async function toggleReaction(projectId, issueId, commentId, userId, emoji) {
  if (!emoji || typeof emoji !== "string" || emoji.length > 16) {
    const e = new Error(t("errors.comment.emoji_invalid")); e.statusCode = 400; throw e;
  }
  if (!userId) { const e = new Error(t("errors.comment.userId_required")); e.statusCode = 400; throw e; }
  const issue = await getIssue(projectId, issueId);
  if (!issue) throw new Error(t("errors.issue.not_found"));
  const comments = issue.comments || [];
  const idx = comments.findIndex(c => c.id === commentId);
  if (idx === -1) { const e = new Error(t("errors.comment.not_found")); e.statusCode = 404; throw e; }
  const reactions = comments[idx].reactions || {};
  const arr = Array.isArray(reactions[emoji]) ? [...reactions[emoji]] : [];
  const i = arr.indexOf(userId);
  if (i >= 0) arr.splice(i, 1); else arr.push(userId);
  if (arr.length) reactions[emoji] = arr; else delete reactions[emoji];
  comments[idx].reactions = reactions;
  const orgId = await getProjectOrgId(projectId);
  await issueRepo().update(orgId, projectId, issueId, { comments });
  return comments[idx];
}

async function deleteComment(projectId, issueId, commentId, userId) {
  const issue = await getIssue(projectId, issueId);
  if (!issue) throw new Error(t("errors.issue.not_found"));
  const comments = issue.comments || [];
  const idx = comments.findIndex(c => c.id === commentId);
  if (idx === -1) throw new Error(t("errors.comment.not_found"));
  if (comments[idx].userId !== userId) { const e = new Error(t("errors.comment.delete_own_only")); e.statusCode = 403; throw e; }
  // Delete attachment S3 objects
  const atts = comments[idx].attachments || [];
  if (atts.length) {
    const fileSvc = require("./fileService");
    const keys = await fileSvc.filterIssueFiles(atts.map(a => a.s3Key), { projectId, issueId, commentId });
    if (keys.length) fileSvc.deleteFiles(keys).catch(err => console.error("S3 삭제 실패:", err));
  }
  comments.splice(idx, 1);
  const orgId = await getProjectOrgId(projectId);
  await issueRepo().update(orgId, projectId, issueId, { comments });
}

async function moveIssueToProject(oldProjectId, issueId, newProjectId) {
  // Moves the body to the new project partition (the repo recomputes GSI entries and keys). orgId is derived from the original project.
  const orgId = await getProjectOrgId(oldProjectId);
  await issueRepo().move(orgId, oldProjectId, newProjectId, issueId);
  // Participant index: drop the old project's pointers, then re-index under the new project (best-effort).
  try {
    await issueRepo().deleteInvolvedRefs(orgId, oldProjectId, issueId);
    const moved = await getIssue(newProjectId, issueId);
    if (moved) {
      const uids = collectInvolvedUserIds(moved);
      if (uids.length) await issueRepo().addInvolvedRefs(orgId, newProjectId, issueId, uids);
    }
  } catch (err) { console.error("involved reindex(move) 실패(무시):", err?.message || err); }
}

// Directly overwrite fields such as activities (for migrations)
async function updateIssueRaw(projectId, issueId, updates) {
  const orgId = await getProjectOrgId(projectId);
  return issueRepo().update(orgId, projectId, issueId, updates);
}

// Phase 5-5: Defer / Snooze — intentional deferral by a human. Separate from Blocker (external dependency).
// Phase 5-3: Triage Inbox — list of issues with status=triage (sorted by priority then arrival time)
const PRIORITY_RANK = { urgent: 0, critical: 1, high: 2, medium: 3, low: 4 };
async function getTriageIssues(projectId) {
  const all = await getIssuesByProject(projectId);
  const triage = all.filter(i => i.status === "triage");
  triage.sort((a, b) => {
    const pa = PRIORITY_RANK[a.priority] ?? 9;
    const pb = PRIORITY_RANK[b.priority] ?? 9;
    if (pa !== pb) return pa - pb;
    return (a.createdAt || "").localeCompare(b.createdAt || "");
  });
  return triage;
}

async function deferIssue(projectId, issueId, { until, reason }, actor) {
  const issue = await getIssue(projectId, issueId);
  if (!issue) { const e = new Error(t("errors.issue.not_found")); e.statusCode = 404; throw e; }
  if (until) {
    const dt = new Date(until);
    if (Number.isNaN(dt.getTime())) { const e = new Error(t("errors.issue.defer_until_iso_required")); e.statusCode = 400; throw e; }
    if (dt.getTime() <= Date.now()) { const e = new Error(t("errors.issue.defer_until_future")); e.statusCode = 400; throw e; }
  }
  const ts = now();
  const updates = {
    deferredUntil: until || null,
    deferReason: reason || null,
    deferredBy: actor?.userId || null,
    deferredAt: ts,
    updatedAt: ts,
  };
  const orgId = await getProjectOrgId(projectId);
  await issueRepo().update(orgId, projectId, issueId, updates);
  await recordActivity(projectId, {
    issueId, eventType: "deferred",
    actor: actor || { type: "human" },
    after: { deferredUntil: until || null, deferReason: reason || null },
  });
  return { ...issue, ...updates };
}

async function resumeIssue(projectId, issueId, actor) {
  const issue = await getIssue(projectId, issueId);
  if (!issue) { const e = new Error(t("errors.issue.not_found")); e.statusCode = 404; throw e; }
  if (!issue.deferredAt && !issue.deferredUntil) { const e = new Error(t("errors.issue.not_deferred")); e.statusCode = 400; throw e; }
  const ts = now();
  // updateItem helper has no REMOVE clause — overwrite with null instead
  const updates = { deferredUntil: null, deferReason: null, deferredBy: null, deferredAt: null, updatedAt: ts };
  const orgId = await getProjectOrgId(projectId);
  await issueRepo().update(orgId, projectId, issueId, updates);
  await recordActivity(projectId, {
    issueId, eventType: "resumed",
    actor: actor || { type: "human" },
    before: { deferredUntil: issue.deferredUntil, deferReason: issue.deferReason },
  });
  webhookSvc.dispatch(projectId, "issue.updated", {
    issueId, code: issue.code, title: issue.title, eventSubtype: "resumed",
    before: { deferredUntil: issue.deferredUntil },
    after: { deferredUntil: null },
  }, actor || { type: "human" });
  return { ...issue, ...updates };
}

async function getDeferredIssues(projectId) {
  const all = await getIssuesByProject(projectId);
  return all.filter(i => i.deferredAt);
}

// Handler called from EventBridge schedule — auto-resumes items where deferredUntil <= now
async function runDeferredScan() {
  const projects = await getProjects();
  const results = [];
  for (const p of projects) {
    const issues = await getIssuesByProject(p.id);
    const dueNow = issues.filter(i => i.deferredUntil && new Date(i.deferredUntil).getTime() <= Date.now());
    for (const i of dueNow) {
      try {
        await resumeIssue(p.id, i.id, { type: "system", userId: "scheduler" });
        results.push({ projectId: p.id, issueId: i.id, code: i.code });
      } catch (err) {
        console.error(`runDeferredScan: ${i.id} 재개 실패:`, err?.message || err);
      }
    }
  }
  return results;
}

async function deleteIssue(projectId, issueId, actor, opts = {}) {
  const orgId = await getProjectOrgId(projectId);
  // Delete S3 attachments + editor images
  const issue = await getIssue(projectId, issueId);
  if (issue) {
    const fileSvc = require("./fileService");
    // Only keys in this issue's own folder: an older record may name another project's object.
    const s3Keys = [
      ...await fileSvc.filterIssueFiles((issue.attachments || []).map(a => a.s3Key), { projectId, issueId }),
      ...(issue.editorImageKeys || []).filter(k => fileSvc.isEditorImageKey(k)),
    ];
    if (s3Keys.length) fileSvc.deleteFiles(s3Keys).catch(err => console.error("S3 삭제 실패 (무시):", err));
  }
  // Clean up secondary assignee mapping records (formerly ASSIGN# / issue_assignees).
  if (issue) {
    await issueRepo().deleteAssigneeRefs(orgId, projectId, issueId);
    await issueRepo().deleteInvolvedRefs(orgId, projectId, issueId);
  }
  await issueRepo().delete(orgId, projectId, issueId);
  // TODO(later phase): cascading the auxiliary issue-link (ISSUE#<id>#LINK#) and suggestion (SUGGESTION#) records
  // is still unhandled, as before, and belongs to a separate repo slice — these are dynamo-only auxiliary SKs, outside this slice.
  // Activity log (Phase 2-2)
  await recordActivity(projectId, {
    issueId, eventType: "deleted",
    actor: actor || { type: "human" },
    before: issue ? { title: issue.title, status: issue.status, assigneeId: issue.assigneeId } : null,
  });
  // If a sub-issue is deleted, record sub_issue_removed in the parent's activities.
  if (issue && issue.parentId) {
    try {
      const parent = await getIssue(projectId, issue.parentId);
      if (parent) {
        const actorName = actor?.name || actor?.userName || actor?.userId || null;
        const byText = actorName ? ` (${actorName})` : "";
        const parentActs = Array.isArray(parent.activities) ? parent.activities.slice() : [];
        parentActs.push({
          id: uuid(),
          type: "sub_issue_removed",
          description: t("activity.sub_issue_removed", await resolveOrgLang(await getProjectOrgId(projectId)), { code: issue.code, title: issue.title, by: byText }),
          params: { code: issue.code, title: issue.title },
          timestamp: now(),
          user: actorName,
          subIssueId: issueId,
          subIssueCode: issue.code,
          subIssueTitle: issue.title,
        });
        await issueRepo().update(orgId, projectId, issue.parentId, { activities: parentActs });
        await recordActivity(projectId, {
          issueId: issue.parentId,
          eventType: "sub_issue_removed",
          actor: actor || { type: "human" },
          before: { subIssueId: issueId, subIssueCode: issue.code, subIssueTitle: issue.title },
        });
      }
    } catch (err) {
      console.error("부모 이슈 sub_issue_removed 갱신 실패(무시):", err?.message || err);
    }
  }
  // Webhook dispatch (Phase 3-1)
  if (!opts.silent) webhookSvc.dispatch(projectId, "issue.deleted", { issueId, code: issue?.code, title: issue?.title }, actor || { type: "human" });
}

// ─── Releases ───
const RELEASE_CODE_RE = /^[A-Za-z0-9._-]+$/;
const RELEASE_HISTORY_LIMIT = 200;

function actorName(actor) {
  if (!actor) return "";
  return actor.name || actor.userName || actor.userId || "";
}

async function appendReleaseHistory(projectId, releaseId, event) {
  try {
    const orgId = await getProjectOrgId(projectId);
    const release = await releaseRepo().getById(orgId, projectId, releaseId);
    if (!release) return;
    const history = Array.isArray(release.history) ? release.history.slice() : [];
    history.push({ id: uuid(), timestamp: now(), ...event });
    if (history.length > RELEASE_HISTORY_LIMIT) history.splice(0, history.length - RELEASE_HISTORY_LIMIT);
    await releaseRepo().update(orgId, projectId, releaseId, { history });
  } catch (err) {
    console.error("appendReleaseHistory 실패(무시):", err?.message || err);
  }
}

function validateReleaseCode(code) {
  const trimmed = typeof code === "string" ? code.trim() : "";
  if (!trimmed) {
    const e = new Error(t("errors.release.code_required")); e.statusCode = 400; e.errorCode = "RELEASE_CODE_REQUIRED"; throw e;
  }
  if (!RELEASE_CODE_RE.test(trimmed)) {
    const e = new Error(t("errors.release.code_invalid")); e.statusCode = 400; e.errorCode = "RELEASE_CODE_INVALID"; throw e;
  }
  return trimmed;
}

async function assertReleaseCodeUnique(projectId, code, ignoreReleaseId) {
  const existing = await getReleasesByProject(projectId);
  if (existing.some(r => r.code === code && r.id !== ignoreReleaseId)) {
    const e = new Error(t("errors.release.code_duplicate")); e.statusCode = 409; e.errorCode = "RELEASE_CODE_DUPLICATE"; throw e;
  }
}

async function createRelease(projectId, { code, title, scheduledDate, isPublic }, actor, opts = {}) {
  const trimmed = validateReleaseCode(code);
  await assertReleaseCodeUnique(projectId, trimmed);
  const orgId = await getProjectOrgId(projectId);
  const id = uuid();
  const ts = now();
  const userName = actorName(actor);
  const release = {
    id, code: trimmed, title, projectId, scheduledDate, status: "planned", isPublic: isPublic === true, createdAt: ts,
    history: [{ id: uuid(), type: "created", timestamp: ts, user: userName, description: "" }],
  };
  const result = await releaseRepo().create(orgId, projectId, release);
  if (!opts.silent) webhookSvc.dispatch(projectId, "release.created", {
    releaseId: id, releaseCode: trimmed, releaseTitle: title, scheduledDate,
  }, actor || { type: "human" });
  return result;
}

async function getReleasesByProject(projectId) {
  const orgId = await getProjectOrgId(projectId);
  return releaseRepo().listByProject(orgId, projectId);
}

// Fetches a single release including its history, so the history dialog can refresh just that release instead of the whole list.
async function getRelease(projectId, releaseId) {
  const orgId = await getProjectOrgId(projectId);
  return releaseRepo().getById(orgId, projectId, releaseId);
}

async function getAllReleases(orgId) {
  // Parallel Query per project (no Scan). With orgId, only the active org's projects; without it, everything (legacy).
  const projects = await getProjects(orgId);
  const results = await Promise.all(projects.map(p => getReleasesByProject(p.id)));
  return results.flat();
}

async function updateRelease(projectId, releaseId, updates, actor) {
  if (updates && updates.code !== undefined) {
    const trimmed = validateReleaseCode(updates.code);
    await assertReleaseCodeUnique(projectId, trimmed, releaseId);
    updates = { ...updates, code: trimmed };
  }
  const orgId = await getProjectOrgId(projectId);
  let before = null;
  if (updates && actor !== undefined) {
    before = await releaseRepo().getById(orgId, projectId, releaseId);
  }
  const result = await releaseRepo().update(orgId, projectId, releaseId, updates);
  if (before) {
    const userName = actorName(actor);
    const diffs = [];
    if (updates.code !== undefined && updates.code !== before.code) diffs.push({ field: "code", before: before.code, after: updates.code });
    if (updates.title !== undefined && updates.title !== before.title) diffs.push({ field: "title", before: before.title, after: updates.title });
    if (updates.scheduledDate !== undefined && updates.scheduledDate !== before.scheduledDate) diffs.push({ field: "scheduledDate", before: before.scheduledDate, after: updates.scheduledDate });
    if (updates.status !== undefined && updates.status !== before.status) diffs.push({ field: "status", before: before.status, after: updates.status });
    if (diffs.length) {
      await appendReleaseHistory(projectId, releaseId, { type: "updated", user: userName, diffs });
      const changes = {};
      for (const d of diffs) changes[d.field] = { from: d.before ?? null, to: d.after ?? null };
      webhookSvc.dispatch(projectId, "release.updated", {
        releaseId,
        releaseCode: updates.code !== undefined ? updates.code : before.code,
        releaseTitle: updates.title !== undefined ? updates.title : before.title,
        changes,
      }, actor || { type: "human" });
    }
  }
  return result;
}

// planned → in_progress. Unlike completeRelease this only moves the release: the issues it
// bundles keep their own status, because "deployment started" is not "every issue is done".
async function startRelease(projectId, releaseId, actor) {
  const orgId = await getProjectOrgId(projectId);
  const release = await releaseRepo().getById(orgId, projectId, releaseId);
  if (!release) { const e = new Error(t("errors.release.not_found")); e.statusCode = 404; e.errorCode = "RELEASE_NOT_FOUND"; throw e; }
  await updateRelease(projectId, releaseId, { status: "in_progress" }, actor);
  await appendReleaseHistory(projectId, releaseId, { type: "started", user: actorName(actor) });
}

async function deleteRelease(projectId, releaseId, actor) {
  const orgId = await getProjectOrgId(projectId);
  const release = await releaseRepo().getById(orgId, projectId, releaseId);
  await releaseRepo().delete(orgId, projectId, releaseId);
  webhookSvc.dispatch(projectId, "release.deleted", {
    releaseId, releaseCode: release?.code, releaseTitle: release?.title,
  }, actor || { type: "human" });
}

async function completeRelease(projectId, releaseId, actor) {
  const orgId = await getProjectOrgId(projectId);
  const issues = await getIssuesByProject(projectId);
  // Every issue this is about to close needs a resolution first. The bulk close writes straight
  // through the repo, so without this gate it sidesteps the required-on-done rule updateIssue
  // enforces and leaves the issues done with an empty resolution.
  let resolutionOpts = [];
  try { resolutionOpts = (await getResolutionOptions(orgId)) || []; } catch { /* treat as unconfigured */ }
  if (await isCrmProjectTemplate(projectId)) resolutionOpts = [];  // exempt, same as updateIssue
  if (resolutionOpts.length) {
    // Top-level linked issues only. Sub-issues are dragged along by their parent and inherit its
    // resolution below, so demanding one per sub-issue would block the release on rows nobody sees
    // (FON/260922_001 hit this with 32 of them).
    const missing = new Set();
    for (const issue of issues) {
      if (issue.releaseId !== releaseId || issue.parentId) continue;
      if (!issue.resolution) missing.add(issue.code || issue.id);
    }
    if (missing.size) {
      const codes = [...missing];
      const e = new Error(t("errors.release.resolution_required", undefined, {
        n: codes.length,
        codes: codes.slice(0, 5).join(", ") + (codes.length > 5 ? " …" : ""),
      }));
      e.statusCode = 400;
      e.errorCode = "RELEASE_RESOLUTION_REQUIRED";
      e.issueCodes = codes;
      throw e;
    }
  }
  // Mark release as released
  await updateRelease(projectId, releaseId, { status: "released" });
  await appendReleaseHistory(projectId, releaseId, { type: "completed", user: actorName(actor) });
  // Mark all linked issues + sub-issues as done
  const completedIssueIds = [];
  for (const issue of issues) {
    if (issue.releaseId === releaseId) {
      await issueRepo().update(orgId, projectId, issue.id, { status: "done" });
      completedIssueIds.push(issue.id);
      // Also mark sub-issues as done
      const subIssues = issues.filter(i => i.parentId === issue.id);
      for (const sub of subIssues) {
        if (sub.status !== "done") {
          // Closing a sub-issue with an empty resolution would leave exactly the hole the gate
          // above exists to prevent, so it takes its parent's.
          const patch = { status: "done" };
          if (!sub.resolution && issue.resolution) patch.resolution = issue.resolution;
          await issueRepo().update(orgId, projectId, sub.id, patch);
        }
      }
    }
  }
  // Webhook dispatch (Phase 3-1)
  const release = await releaseRepo().getById(orgId, projectId, releaseId);
  webhookSvc.dispatch(projectId, "release.completed", {
    releaseId, releaseCode: release?.code, releaseTitle: release?.title, completedIssueIds,
  }, actor || { type: "human" });
}

// ─── Config (Status Options) ───
// Config options are isolated per org (configService, PK=ORG#<orgId>#CONFIG).
// With an orgId the lookup is org-scoped; without one it falls back to the legacy global PK=CONFIG for backward compatibility (label display and so on).
const _config = () => require("./configService");

// Everything is delegated to configService → configRepo (backend abstraction). When orgId is falsy,
// configRepo falls back to the global scope (legacy PK=CONFIG / postgres org_id NULL).
async function getStatusOptions(orgId) {
  return _config().getStatuses(orgId);
}

// pausesSla stops the SLA clock while an issue sits in this status (CRM 보류). Left undefined, the
// stored value is kept — see configService.putStatus.
async function putStatusOption(key, label, color, order, category, orgId, pausesSla) {
  return _config().putStatus(orgId, { key, label, color, order, category, pausesSla });
}

async function deleteStatusOption(key, orgId) {
  return _config().deleteStatus(orgId, key);
}

// ─── Config (CRM Taxonomies) ───
async function getTaxonomies(orgId) {
  return _config().listTaxonomies(orgId);
}
async function getTaxonomy(orgId, key) {
  return _config().getTaxonomy(orgId, key);
}
async function putTaxonomy(orgId, item) {
  return _config().putTaxonomy(orgId, item);
}
async function deleteTaxonomy(orgId, key) {
  return _config().deleteTaxonomy(orgId, key);
}

// ─── Config (Resolution Options) ───
// The resolution (해결상태) is a separate axis from status: status is the workflow stage, the
// resolution is how the issue ended (fixed / duplicate / cannot reproduce / …).
async function getResolutionOptions(orgId) {
  return _config().getResolutions(orgId);
}

async function putResolutionOption(key, label, color, order, orgId) {
  return _config().putResolution(orgId, { key, label, color, order });
}

async function deleteResolutionOption(key, orgId) {
  return _config().deleteResolution(orgId, key);
}

// ─── Config (Type Options) ───
async function getTypeOptions(orgId) {
  return _config().getTypes(orgId);
}

async function putTypeOption(key, label, color, order, orgId) {
  return _config().putType(orgId, { key, label, color, order });
}

async function deleteTypeOption(key, orgId) {
  return _config().deleteType(orgId, key);
}

// Default status and issue-type options for an org. Seeded once at org creation and reused by the settings screen's "add defaults" button.
// (Keep the keys and colors in sync with the frontend defaults in web/src/stores/issueStore.ts.)
const DEFAULT_STATUS_OPTIONS = [
  { key: "backlog", label: { ko: "백로그", en: "Backlog" }, color: "#8490a5", category: "todo" },
  { key: "planned", label: { ko: "계획됨", en: "Planned" }, color: "#2d8cf0", category: "todo" },
  { key: "in_progress", label: { ko: "진행 중", en: "In Progress" }, color: "#336dfc", category: "doing" },
  { key: "review", label: { ko: "리뷰 중", en: "Review" }, color: "#f5a623", category: "doing" },
  { key: "done", label: { ko: "완료", en: "Done" }, color: "#22a352", category: "done" },
  { key: "blocked", label: { ko: "블로커", en: "Blocked" }, color: "#e53535", category: "doing" },
];

// The category of a status this product seeds, by key: the defaults above, triage, and the source
// install's workflow (seedFirstUserService SOURCE_PROJECT). Fills options stored without one.
const KNOWN_STATUS_CATEGORY = {
  triage: "todo",
  ...Object.fromEntries(DEFAULT_STATUS_OPTIONS.map((d) => [d.key, d.category])),
  agent_work: "doing", share_wait: "doing", shared: "doing", applied: "done",
};

// The category an option stored without one should get: by its key when this product seeded it,
// else by its label (LABEL_CATEGORY). null when it has one already or nothing says which.
function missingStatusCategory(opt) {
  if (!opt || !opt.key || opt.category) return null;
  return KNOWN_STATUS_CATEGORY[opt.key] || LABEL_CATEGORY[opt.label] || null;
}

// Fills the category of the org's status options that have none and whose key or label says which
// (missingStatusCategory). A category that is set, even to something else, is never changed, so
// running it again changes nothing. Answers the keys it filled.
async function fillMissingStatusCategories(orgId) {
  const filled = [];
  for (const opt of await _config().getStatuses(orgId)) {
    const category = missingStatusCategory(opt);
    if (!category) continue;
    await _config().putStatus(orgId, { key: opt.key, label: opt.label, color: opt.color, order: opt.order, category, pausesSla: opt.pausesSla });
    filled.push(opt.key);
  }
  return filled;
}
const DEFAULT_RESOLUTION_OPTIONS = [
  { key: "fixed", label: { ko: "수정완료", en: "Fixed" }, color: "#22a352" },
  { key: "done", label: { ko: "처리완료", en: "Done" }, color: "#2d8cf0" },
  { key: "duplicate", label: { ko: "중복", en: "Duplicate" }, color: "#8490a5" },
  { key: "cannot_reproduce", label: { ko: "재현불가", en: "Cannot Reproduce" }, color: "#f5a623" },
  { key: "wont_fix", label: { ko: "조치안함", en: "Won't Fix" }, color: "#6a748a" },
  { key: "not_a_bug", label: { ko: "결함아님", en: "Not a Bug" }, color: "#8e44ad" },
];
const DEFAULT_TYPE_OPTIONS = [
  { key: "bug", label: { ko: "버그", en: "Bug" }, color: "#e53535" },
  { key: "feature", label: { ko: "기능", en: "Feature" }, color: "#22a352" },
  { key: "task", label: { ko: "작업", en: "Task" }, color: "#336dfc" },
  { key: "improvement", label: { ko: "개선", en: "Improvement" }, color: "#f5a623" },
  { key: "research", label: { ko: "조사", en: "Research" }, color: "#8e44ad" },
];

// Activity-log descriptions are persisted, so they are written once in the organization's
// language (org.emailLang) rather than resolved per viewer. Cached briefly — orgs rarely change
// language and updateIssue/addComment hit this on every write.
// Also exported as the org-level fallback for outgoing messages, where the recipient's own
// locale wins and this is used only when they have none (see googleChatService).
const _orgLangCache = new Map();
const ORG_LANG_TTL_MS = 5 * 60 * 1000;

// { fresh: true } reads the org instead of the cache. For text that is written once and kept (the
// sample project): another instance may have changed the language since this one cached it.
async function resolveOrgLang(orgId, { fresh = false } = {}) {
  if (!orgId) return "ko";
  const hit = fresh ? null : _orgLangCache.get(orgId);
  if (hit && Date.now() - hit.at < ORG_LANG_TTL_MS) return hit.lang;
  let lang = "ko";
  try {
    const org = await require("./orgService").getOrgById(orgId);
    lang = (org && org.emailLang) === "en" ? "en" : "ko";
  } catch { /* keep default */ }
  _orgLangCache.set(orgId, { at: Date.now(), lang });
  return lang;
}

// The org's language was just changed (orgService.updateOrg): the next write uses the new one
// instead of the cached one for the rest of its five minutes.
function forgetOrgLang(orgId) {
  _orgLangCache.delete(orgId);
}

// Seeds the default status and type options into an org. Called automatically only at org creation — never regenerated afterwards.
// When lang is omitted, the label language follows org.emailLang (the org language, ko by default).
async function seedDefaultConfig(orgId, lang, kind = "all") {
  let locale = lang;
  if (!locale) {
    try {
      const org = await require("./orgService").getOrgById(orgId);
      locale = (org && org.emailLang) || "ko";
    } catch { locale = "ko"; }
  }
  const L = contentLang(locale);
  if (kind === "all" || kind === "status") {
    for (let i = 0; i < DEFAULT_STATUS_OPTIONS.length; i++) {
      const d = DEFAULT_STATUS_OPTIONS[i];
      await putStatusOption(d.key, d.label[L], d.color, i, d.category, orgId);
    }
  }
  if (kind === "all" || kind === "type") {
    for (let i = 0; i < DEFAULT_TYPE_OPTIONS.length; i++) {
      const d = DEFAULT_TYPE_OPTIONS[i];
      await putTypeOption(d.key, d.label[L], d.color, i, orgId);
    }
  }
  if (kind === "all" || kind === "resolution") {
    for (let i = 0; i < DEFAULT_RESOLUTION_OPTIONS.length; i++) {
      const d = DEFAULT_RESOLUTION_OPTIONS[i];
      await putResolutionOption(d.key, d.label[L], d.color, i, orgId);
    }
  }
}

// On the first CRM project, seeds the taxonomy and CRM status set — only what is missing, so existing customizations survive.
// Statuses are org-scoped and shared across projects, so the crm_-prefixed statuses are added to the org (duplicate keys are skipped).
// With onlyKey, only that taxonomy is seeded (merging in any missing defaults). Without it, all taxonomies plus the CRM status set are seeded.
async function seedCrmDefaults(orgId, onlyKey) {
  if (!orgId) return;
  const { DEFAULT_CRM_TAXONOMIES, DEFAULT_CRM_STATUS_OPTIONS } = require("./crmDefaults");
  let locale = "ko";
  try {
    const org = await require("./orgService").getOrgById(orgId);
    locale = (org && org.emailLang) || "ko";
  } catch { /* default ko */ }
  const L = contentLang(locale);

  // Taxonomy: created when absent; otherwise only the missing defaults are appended, preserving order and customizations.
  try {
    const existing = await getTaxonomies(orgId);
    const byKey = new Map((existing || []).map((t) => [t.key, t]));
    const targets = onlyKey
      ? DEFAULT_CRM_TAXONOMIES.filter((t) => t.key === onlyKey)
      : DEFAULT_CRM_TAXONOMIES;
    for (const def of targets) {
      const cur = byKey.get(def.key);
      if (!cur) {
        await putTaxonomy(orgId, def);
      } else {
        const haveItems = new Set((cur.items || []).map((i) => i.key));
        const missing = def.items.filter((i) => !haveItems.has(i.key));
        if (missing.length) {
          await putTaxonomy(orgId, {
            key: def.key,
            label: cur.label || def.label,
            levels: cur.levels || def.levels,
            items: [...(cur.items || []), ...missing],
          });
        }
      }
    }
  } catch (e) {
    console.error("CRM taxonomy 시딩 실패(무시):", e?.message || e);
  }

  // Per-taxonomy seeding (onlyKey) leaves the status set alone.
  if (onlyKey) return;

  // CRM status set: existing keys are skipped, and new ones are ordered after the existing regular statuses.
  try {
    const existing = await getStatusOptions(orgId);
    const have = new Set((existing || []).map((s) => s.key));
    let order = (existing || []).length;
    for (const s of DEFAULT_CRM_STATUS_OPTIONS) {
      if (!have.has(s.key)) {
        await putStatusOption(s.key, s.label[L], s.color, order++, s.category, orgId, s.pausesSla);
        continue;
      }
      // Flags added after the first seeding would never reach an existing org, because only
      // missing keys are written. Fill one in exactly once — a flag already set either way
      // (including an explicit false through PUT /api/manage/config/statuses, the only way to set
      // it today) is left alone, and the label/color the org customized is preserved.
      if (s.pausesSla === undefined) continue;
      const cur = (existing || []).find((x) => x.key === s.key);
      if (cur && cur.pausesSla === undefined) {
        await putStatusOption(cur.key, cur.label, cur.color, cur.order, cur.category, orgId, s.pausesSla);
      }
    }
  } catch (e) {
    console.error("CRM 상태셋 시딩 실패(무시):", e?.message || e);
  }
}

// Resolves the owning org (orgId) from a projectId — used for org-scoped routing by the dispatch and notification shims.
async function getProjectOrgId(projectId) {
  if (!projectId) return null;
  const p = await getProject(projectId);
  return (p && Array.isArray(p.orgIds) && p.orgIds[0]) || null;
}

// Default org used so activity logs from legacy projects (empty orgIds) are not silently dropped.
// Precedence: DEFAULT_ORG_ID → DEFAULT_ORG_SLUG (getOrgBySlug) → the sole active org, if there is exactly one.
// (Reuses the convention already used by orgContext and getSignupPolicy. Resolved once and cached.)
let _defaultOrgIdCache;
async function resolveDefaultOrgId() {
  if (_defaultOrgIdCache) return _defaultOrgIdCache;
  if (process.env.DEFAULT_ORG_ID) {
    _defaultOrgIdCache = process.env.DEFAULT_ORG_ID;
    return _defaultOrgIdCache;
  }
  const orgService = require("./orgService");
  const slug = process.env.DEFAULT_ORG_SLUG;
  if (slug) {
    try {
      const r = await orgService.getOrgBySlug(slug);
      // The system org is never a default (listActiveOrgs below excludes it too).
      if (r && r.orgId && !(await orgService.isSystemOrgId(r.orgId))) { _defaultOrgIdCache = r.orgId; return _defaultOrgIdCache; }
    } catch (err) {
      console.error("resolveDefaultOrgId(slug) 실패:", err?.message || err);
    }
  }
  try {
    const orgs = await orgService.listActiveOrgs();
    if (Array.isArray(orgs) && orgs.length === 1) {
      _defaultOrgIdCache = orgs[0].id || orgs[0].orgId || null;
      return _defaultOrgIdCache;
    }
  } catch (err) {
    console.error("resolveDefaultOrgId(auto) 실패:", err?.message || err);
  }
  return null;
}

// The orgId used for activity-log reads and writes, falling back to the default org when it cannot be derived from the project.
// Activity is always written and read with this value so the write and read keys match (the issue body's key is untouched).
async function getActivityOrgId(projectId) {
  return (await getProjectOrgId(projectId)) || (await resolveDefaultOrgId());
}

// Aggregates a user's footprint — decides whether a member may be purged.
// Assignments are counted through the ASSIGNEE# GSI; authored issues and comments by name/userId matching.
// Authors are stored as name strings (createdBy, activities[].user, comments[].userName), so name matching comes first.
// Without orgId the check spans every org, because a purge removes the whole account.
async function getUserFootprint({ userId, name, orgId } = {}) {
  const uid = userId || null;
  const nm = (name || "").trim() || null;
  let assigned = 0, created = 0, comments = 0;
  try {
    if (uid) assigned = (await getIssuesByAssignee(uid, orgId || undefined) || []).length;
  } catch { /* non-fatal */ }
  try {
    const all = await getAllIssues(orgId || undefined);
    for (const i of all || []) {
      if (!i) continue;
      const isCreator = (nm && i.createdBy === nm)
        || (Array.isArray(i.activities) && i.activities.some(ev => ev && ev.type === "created" && ((uid && ev.userId === uid) || (nm && ev.user === nm))));
      if (isCreator) created++;
      const cs = Array.isArray(i.comments) ? i.comments : [];
      if (cs.some(c => c && ((uid && c.userId === uid) || (nm && (c.userName === nm || c.user === nm))))) comments++;
    }
  } catch { /* non-fatal */ }
  return { assigned, created, comments, total: assigned + created + comments };
}

module.exports = {
  createTeam, getTeams, getTeam, getTeamsByOrgId, updateTeam, deleteTeam,
  createProject, reserveProjectPrefix, releaseProjectPrefix, getProjects, getArchivedProjects, getProject, updateProject, archiveProject, deleteProjectMeta, getProjectPurgePreview, getProjectCounts, purgeProjectBatch, purgeProjectFull, getProjectByPrefix,
  getProjectsByOrgId, getActiveOrgProjectIds, isLegacyGlobalProject, projectVisibleInOrg, resolveProjectOrgIds, getProjectOrgId,
  createIssue, splitTitlePrefixTags, getIssuesByProject, getIssuesByProjectPaged, getFilteredIssuesByProject, searchIssues, getDashboardStats, getWorkload, getMyDueSoon, getSidebarStats, getAllTags, getTagsWithCount, deleteTag, getAllIssues, getIssuesByAssignee, getIssuesByParticipant, collectInvolvedUserIds, addInvolved, getUserFootprint, getIssue, updateIssue, updateIssueRaw, moveIssueToProject, addComment, updateComment, deleteComment, deleteIssue, findIssueByCode, getOrgIssueCodeSet, nextUniqueCode,
  recordActivity, recordAgentActivity, getIssueActivity, getProjectActivity,
  getComments, toggleReaction,
  deferIssue, resumeIssue, getDeferredIssues, runDeferredScan,
  getTriageIssues,
  createRelease, getReleasesByProject, getRelease, getAllReleases, updateRelease, deleteRelease, completeRelease, startRelease,
  getStatusOptions, putStatusOption, deleteStatusOption, categoryResolver,
  getTypeOptions, putTypeOption, deleteTypeOption, seedDefaultConfig, missingStatusCategory, fillMissingStatusCategories, resolveOrgLang, forgetOrgLang,
  getResolutionOptions, putResolutionOption, deleteResolutionOption,
  getTaxonomies, getTaxonomy, putTaxonomy, deleteTaxonomy, seedCrmDefaults,
  computeCrmStats,
  confidentialProjectIdSet,
  deriveCategory,
  // Pure filter and sort helpers.
  applyIssueFilters, applyIssueSort, buildSubIssueCountMap, attachSubIssueCount,
};
