// Org plugins (IST-60, docs/design-org-plugins.md).
// A plugin is one manifest plus N single-file HTML pages, installed per org. Pages run in a locked
// iframe in the browser; this service owns the install record, the page bundle in S3, the role
// rules (audience / operator) and the plugin's per-issue data. A plugin keeps no data of
// its own outside issues — it is an extension over the tracker's existing data.
"use strict";

const crypto = require("crypto");
const { PutObjectCommand, GetObjectCommand } = require("@aws-sdk/client-s3");
const s3Client = require("../config/s3");
const fileSvc = require("./fileService");
const issueSvc = require("./issueManagerService");
const { getRepos } = require("../repositories");
const { findActiveMembership } = require("../utils/authz");
// Lazy: authService pulls in most of the app, and only the calendar needs the member list.
const authService = () => require("./authService");

const pluginRepo = () => getRepos().pluginRepo;
const userRepo = () => getRepos().userRepo;

// ── limits (design §5, §6) ──
const MAX_PAGE_BYTES = 2 * 1024 * 1024;
const MAX_PAGES = 20;
const MAX_ISSUE_DATA_BYTES = 8 * 1024;

const PERMISSIONS = ["issues:read", "issues:create", "issues:assign", "comments:write", "pluginData"];
// Fields a plugin may declare for direct `issues.update`. Assignees are never here — they go
// through `issues:assign` (operators only).
const UPDATABLE_FIELDS = ["title", "description", "startDate", "endDate", "status", "priority", "tags", "type"];

const ID_RE = /^[a-z0-9][a-z0-9-]{1,63}$/;
const PAGE_KEY_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/;

function appError(message, statusCode, errorCode, vars) {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.errorCode = errorCode;
  if (vars) err.messageVars = vars;
  return err;
}

const bad = (detail) => appError("errors.plugin.invalid_manifest", 400, "PLUGIN_INVALID_MANIFEST", { detail });

// ── manifest + bundle validation ──
function validateManifest(manifest, pages) {
  if (!manifest || typeof manifest !== "object") throw bad("manifest");
  const { id, name, version } = manifest;
  // "drafts" would shadow the /api/plugins/drafts routes.
  if (typeof id !== "string" || !ID_RE.test(id) || id === "drafts") throw bad("id");
  if (typeof name !== "string" || !name.trim() || name.length > 100) throw bad("name");
  if (typeof version !== "string" || !version.trim() || version.length > 40) throw bad("version");
  if (!Array.isArray(manifest.pages) || !manifest.pages.length || manifest.pages.length > MAX_PAGES) throw bad("pages");
  const keys = new Set();
  const outPages = manifest.pages.map((p) => {
    if (!p || typeof p.key !== "string" || !PAGE_KEY_RE.test(p.key) || keys.has(p.key)) throw bad("pages.key");
    keys.add(p.key);
    if (typeof p.title !== "string" || !p.title.trim() || p.title.length > 60) throw bad("pages.title");
    if (typeof p.file !== "string" || !p.file) throw bad("pages.file");
    const html = pages && pages[p.file];
    if (typeof html !== "string" || !html.trim()) throw appError("errors.plugin.page_missing", 400, "PLUGIN_PAGE_MISSING", { file: p.file });
    if (Buffer.byteLength(html, "utf8") > MAX_PAGE_BYTES) throw appError("errors.plugin.page_too_large", 400, "PLUGIN_PAGE_TOO_LARGE", { file: p.file });
    return { key: p.key, title: p.title.trim(), file: p.file, menu: p.menu !== false };
  });
  const permissions = Array.isArray(manifest.permissions) ? [...new Set(manifest.permissions)] : [];
  const unknown = permissions.filter((x) => !PERMISSIONS.includes(x));
  if (unknown.length) throw bad(`permissions: ${unknown.join(",")}`);
  const updateFields = Array.isArray(manifest.updateFields) ? [...new Set(manifest.updateFields)] : [];
  const badFields = updateFields.filter((x) => !UPDATABLE_FIELDS.includes(x));
  if (badFields.length) throw bad(`updateFields: ${badFields.join(",")}`);
  const issueBadges = normIssueBadges(manifest.issueBadges);
  return { id, name: name.trim(), version: version.trim(), pages: outPages, permissions, updateFields, ...(issueBadges.length ? { issueBadges } : {}) };
}

// Labels the app shows on an issue from this plugin's own pluginData — "끼워넣기" when
// `mode` is "insert", say — so a list in the app (the calendar's) can say what the plugin knows
// without the app knowing the plugin. Only an equality on one top-level field: data, not code.
const MAX_BADGES = 5;
const BADGE_FIELD_RE = /^[A-Za-z_][A-Za-z0-9_]{0,39}$/;
function normIssueBadges(list) {
  if (list === undefined || list === null) return [];
  if (!Array.isArray(list) || list.length > MAX_BADGES) throw bad("issueBadges");
  return list.map((b) => {
    if (!b || typeof b.field !== "string" || !BADGE_FIELD_RE.test(b.field)) throw bad("issueBadges.field");
    const eq = b.equals;
    const scalar = typeof eq === "boolean" || typeof eq === "number" || (typeof eq === "string" && eq.length <= 60);
    if (!scalar) throw bad("issueBadges.equals");
    if (typeof b.label !== "string" || !b.label.trim() || b.label.length > 20) throw bad("issueBadges.label");
    return { field: b.field, equals: eq, label: b.label.trim() };
  });
}

// Static checks that do not reject the upload but tell the author what the CSP will break (design §9-4).
const WARN_PATTERNS = [
  [/\b(?:src|href)\s*=\s*["']?(?:https?:)?\/\//i, "external_url"],
  [/@import\s+url\(\s*["']?(?:https?:)?\/\//i, "external_url"],
  [/\bfetch\s*\(|XMLHttpRequest|new\s+WebSocket/, "network_call"],
  [/\blocalStorage\b|\bsessionStorage\b|document\.cookie/, "browser_storage"],
];
function lintPages(manifest, pages) {
  const warnings = [];
  for (const p of manifest.pages) {
    const html = pages[p.file];
    for (const [re, code] of WARN_PATTERNS) {
      if (re.test(html)) warnings.push(`${p.file}: ${code}`);
    }
  }
  return [...new Set(warnings)];
}

// ── settings ──
function uniqStrings(v) {
  return Array.isArray(v) ? [...new Set(v.filter((x) => typeof x === "string" && x))] : [];
}

async function normalizeSettings(orgId, input, prev) {
  const base = prev || {
    audience: { all: false, teamIds: [], userIds: [] },
    projectIds: [],
    teamIds: [],
  };
  const s = input || {};
  const audience = s.audience
    ? { all: s.audience.all === true, teamIds: uniqStrings(s.audience.teamIds), userIds: uniqStrings(s.audience.userIds) }
    : base.audience;
  let projectIds = s.projectIds !== undefined ? uniqStrings(s.projectIds) : base.projectIds;
  if (s.projectIds !== undefined) {
    const orgProjects = new Set(await issueSvc.getActiveOrgProjectIds(orgId));
    const foreign = projectIds.filter((id) => !orgProjects.has(id));
    if (foreign.length) throw appError("errors.plugin.project_not_in_org", 400, "PLUGIN_PROJECT_NOT_IN_ORG");
  }
  // Target teams: whose work the plugin's calendar shows, whatever project it is in (see calendarIssues).
  const teamIds = s.teamIds !== undefined ? uniqStrings(s.teamIds) : base.teamIds || [];
  if (s.teamIds !== undefined && teamIds.length) {
    const orgTeams = new Set((await issueSvc.getTeamsByOrgId(orgId)).map((t) => t.id));
    if (teamIds.some((id) => !orgTeams.has(id))) throw appError("errors.plugin.team_not_in_org", 400, "PLUGIN_TEAM_NOT_IN_ORG");
  }
  return { audience, projectIds, teamIds };
}

const audienceEmpty = (a) => !a || (!a.all && !a.teamIds.length && !a.userIds.length);

// ── bundle storage (S3/MinIO). Pages are never served by URL — only as strings through the API,
// so a page cannot run on the app's own origin (design §3-2). ──
const bundlePrefix = (orgId, pluginId) => `upload/plugins/${orgId}/${pluginId}/`;

async function writeBundle(orgId, manifest, pages) {
  const bundleId = crypto.randomUUID();
  for (const p of manifest.pages) {
    await s3Client.send(new PutObjectCommand({
      Bucket: fileSvc.BUCKET,
      Key: `${bundlePrefix(orgId, manifest.id)}${bundleId}/${p.key}.html`,
      Body: pages[p.file],
      ContentType: "application/octet-stream",
    }));
  }
  return bundleId;
}

async function readPage(orgId, pluginId, bundleId, pageKey) {
  const res = await s3Client.send(new GetObjectCommand({
    Bucket: fileSvc.BUCKET, Key: `${bundlePrefix(orgId, pluginId)}${bundleId}/${pageKey}.html`,
  }));
  return res.Body.transformToString("utf8");
}

async function deleteBundle(orgId, pluginId, bundleId) {
  if (!bundleId) return;
  await fileSvc.deleteByPrefix(`${bundlePrefix(orgId, pluginId)}${bundleId}/`)
    .catch((e) => console.error("plugin bundle cleanup failed:", e?.message || e));
}

// ── views ──
function toManageView(p) {
  const approved = new Set(p.approvedPermissions || []);
  return {
    id: p.id,
    name: p.manifest.name,
    version: p.manifest.version,
    bundleId: p.bundleId,
    status: p.status,
    enabled: p.enabled === true,
    manifest: p.manifest,
    approvedPermissions: p.approvedPermissions || [],
    addedPermissions: p.status === "pending" ? p.manifest.permissions.filter((x) => !approved.has(x)) : [],
    settings: p.settings,
    warnings: p.warnings || [],
    installedBy: p.installedBy || null,
    installedAt: p.installedAt || null,
    updatedAt: p.updatedAt || null,
  };
}

const runnable = (p) => p && p.status === "active" && p.enabled === true;

// ── roles (design D5, D8) ──
function isOrgAdmin(user, orgId) {
  if (user?.platformRole === "platform_admin") return true;
  const m = findActiveMembership(user, orgId);
  return !!(m && (m.orgRole === "owner" || m.orgRole === "admin"));
}

async function targetTeamIds(projectIds) {
  const ids = new Set();
  for (const pid of projectIds || []) {
    const proj = await issueSvc.getProject(pid).catch(() => null);
    if (proj?.teamId) ids.add(proj.teamId);
  }
  return ids;
}

async function computeRoles(user, orgId, plugin) {
  const uid = user.UserID || user.userId;
  const admin = isOrgAdmin(user, orgId);
  const a = plugin.settings.audience;
  const audience = admin || a.all || a.userIds.includes(uid) || (!!user.teamId && a.teamIds.includes(user.teamId));
  const teams = await targetTeamIds(plugin.settings.projectIds);
  const operator = admin || (!!user.teamId && teams.has(user.teamId));
  return { audience, operator };
}

// ── admin operations ──
async function listManage(orgId) {
  const all = await pluginRepo().listPlugins(orgId);
  return all.map(toManageView).sort((a, b) => a.name.localeCompare(b.name));
}

// `fromToken`: installs arriving over an API token (MCP `install_plugin`) are always pending —
// a person has to look at the permissions and approve them in the admin screen (design §9-3).
async function install(orgId, { manifest, pages, settings }, actor, { fromToken = false } = {}) {
  const m = validateManifest(manifest, pages);
  if (await pluginRepo().getPlugin(orgId, m.id)) throw appError("errors.plugin.already_installed", 409, "PLUGIN_EXISTS");
  const normSettings = await normalizeSettings(orgId, settings, null);
  if (!fromToken && audienceEmpty(normSettings.audience)) throw appError("errors.plugin.audience_required", 400, "PLUGIN_AUDIENCE_REQUIRED");
  const bundleId = await writeBundle(orgId, m, pages);
  const now = new Date().toISOString();
  const record = {
    id: m.id,
    manifest: m,
    bundleId,
    status: fromToken ? "pending" : "active",
    enabled: !fromToken,
    approvedPermissions: fromToken ? [] : m.permissions,
    settings: normSettings,
    warnings: lintPages(m, pages),
    installedBy: actor?.userId || null,
    installedAt: now,
    updatedAt: now,
  };
  return toManageView(await pluginRepo().putPlugin(orgId, record));
}

async function getOrThrow(orgId, id) {
  const p = await pluginRepo().getPlugin(orgId, id);
  if (!p) throw appError("errors.plugin.not_found", 404, "PLUGIN_NOT_FOUND");
  return p;
}

async function updateSettings(orgId, id, { enabled, settings }) {
  const p = await getOrThrow(orgId, id);
  const next = { ...p, updatedAt: new Date().toISOString() };
  if (settings !== undefined) next.settings = await normalizeSettings(orgId, settings, p.settings);
  if (enabled !== undefined) next.enabled = enabled === true;
  if (next.enabled && audienceEmpty(next.settings.audience)) throw appError("errors.plugin.audience_required", 400, "PLUGIN_AUDIENCE_REQUIRED");
  return toManageView(await pluginRepo().putPlugin(orgId, next));
}

async function replaceBundle(orgId, id, { manifest, pages }, { fromToken = false } = {}) {
  const p = await getOrThrow(orgId, id);
  const m = validateManifest(manifest, pages);
  if (m.id !== id) throw bad("id");
  const bundleId = await writeBundle(orgId, m, pages);
  const approved = new Set(p.approvedPermissions || []);
  const grew = m.permissions.some((x) => !approved.has(x));
  const next = {
    ...p,
    manifest: m,
    bundleId,
    warnings: lintPages(m, pages),
    status: fromToken || grew ? "pending" : p.status,
    updatedAt: new Date().toISOString(),
  };
  const saved = await pluginRepo().putPlugin(orgId, next);
  await deleteBundle(orgId, id, p.bundleId);
  return toManageView(saved);
}

// `bundleId` is the bundle the admin looked at. If an agent replaced it in the meantime, approving
// would enable code nobody reviewed — so the approval is pinned to it (409 when it moved on).
async function approve(orgId, id, bundleId) {
  const p = await getOrThrow(orgId, id);
  if (!bundleId) throw appError("errors.plugin.bundle_id_required", 400, "PLUGIN_BUNDLE_ID_REQUIRED");
  if (bundleId !== p.bundleId) throw appError("errors.plugin.bundle_changed", 409, "PLUGIN_BUNDLE_CHANGED");
  if (audienceEmpty(p.settings.audience)) throw appError("errors.plugin.audience_required", 400, "PLUGIN_AUDIENCE_REQUIRED");
  const next = { ...p, status: "active", enabled: true, approvedPermissions: p.manifest.permissions, updatedAt: new Date().toISOString() };
  return toManageView(await pluginRepo().putPlugin(orgId, next));
}

// Per-issue plugin data stays on the issues (design §5: kept but ignored); the bundle goes.
async function remove(orgId, id) {
  const p = await getOrThrow(orgId, id);
  await pluginRepo().deletePlugin(orgId, id);
  await fileSvc.deleteByPrefix(bundlePrefix(orgId, id)).catch((e) => console.error("plugin bundle cleanup failed:", e?.message || e));
  return { id, name: p.manifest.name };
}

// ── member operations ──
async function listForMe(orgId, user) {
  const all = await pluginRepo().listPlugins(orgId);
  const out = [];
  for (const p of all.filter(runnable)) {
    const roles = await computeRoles(user, orgId, p);
    if (!roles.audience) continue;
    out.push({
      id: p.id, name: p.manifest.name, version: p.manifest.version,
      pages: p.manifest.pages.filter((x) => x.menu).map((x) => ({ key: x.key, title: x.title })),
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

// The badge rules of every running plugin in the org, for any member: they only name labels and the
// pluginData field they read, and the calendar shows them to whoever sees the issue.
async function listBadgeRules(orgId) {
  const all = await pluginRepo().listPlugins(orgId);
  return all
    .filter((p) => runnable(p) && p.manifest.issueBadges && p.manifest.issueBadges.length)
    .map((p) => ({ pluginId: p.id, rules: p.manifest.issueBadges }));
}

// Loads a runnable plugin the user is audience of, or answers 404 — a non-audience member cannot
// even learn that the plugin exists (design §3-1).
async function loadForUser(orgId, id, user) {
  const p = await pluginRepo().getPlugin(orgId, id);
  if (!runnable(p)) throw appError("errors.plugin.not_found", 404, "PLUGIN_NOT_FOUND");
  const roles = await computeRoles(user, orgId, p);
  if (!roles.audience) throw appError("errors.plugin.not_found", 404, "PLUGIN_NOT_FOUND");
  return { plugin: p, roles };
}

// The plugin calendar (it.ui.openCalendar): every issue of the target projects, plus every issue
// assigned to a member of the target teams in any project of the org — dated within [from, to].
// Deliberately not narrowed by the viewer's own project access, confidential projects included: the
// admin chose these targets so requesters can see how busy the team is (2026-11-05 decision).
const CAL_MAX_DAYS = 400;
async function calendarIssues(orgId, id, user, { from, to } = {}) {
  const { plugin } = await loadForUser(orgId, id, user);
  requirePermission(plugin, "issues:read");
  const ymd = /^\d{4}-\d{2}-\d{2}$/;
  if (!ymd.test(String(from || "")) || !ymd.test(String(to || "")) || from > to) throw appError("errors.plugin.invalid_range", 400, "PLUGIN_INVALID_RANGE");
  if ((Date.parse(to) - Date.parse(from)) / 864e5 > CAL_MAX_DAYS) throw appError("errors.plugin.invalid_range", 400, "PLUGIN_INVALID_RANGE");

  const orgProjects = new Set(await issueSvc.getActiveOrgProjectIds(orgId));
  const projectIds = plugin.settings.projectIds.filter((p) => orgProjects.has(p));
  const teamIds = new Set(plugin.settings.teamIds || []);
  const members = teamIds.size
    ? (await authService().getAllUsers(orgId)).filter((u) => !u.withdrawn && u.teamId && teamIds.has(u.teamId)).map((u) => u.userId || u.UserID)
    : [];

  const lists = await Promise.all([
    ...projectIds.map((p) => issueSvc.getIssuesByProject(p)),
    ...members.map((u) => issueSvc.getIssuesByAssignee(u, orgId)),
  ]);
  const byId = new Map();
  for (const i of lists.flat()) {
    if (!i || !i.id || byId.has(i.id) || !orgProjects.has(i.projectId)) continue;
    byId.set(i.id, i);
  }
  // Same window the timeline asks for: due on or after `from`, starting (or, with no start, due) by `to`.
  const inRange = [...byId.values()].filter((i) => i.endDate && i.endDate >= from && (i.startDate || i.endDate) <= to);
  // Only this plugin's own pluginData leaves, as everywhere else a plugin reads issues.
  return inRange.map((i) => {
    const { pluginData, comments, activities, ...rest } = i;
    return { ...rest, pluginData: pluginData && pluginData[id] ? { [id]: pluginData[id] } : {} };
  });
}

async function getContext(orgId, id, user) {
  const { plugin, roles } = await loadForUser(orgId, id, user);
  const projects = [];
  for (const pid of plugin.settings.projectIds) {
    const proj = await issueSvc.getProject(pid).catch(() => null);
    if (proj && !proj.archived) projects.push({ id: proj.id, name: proj.name, prefix: proj.prefix, teamId: proj.teamId || null });
  }
  const m = plugin.manifest;
  return {
    plugin: {
      id: plugin.id, name: m.name, version: m.version,
      pages: m.pages.map((x) => ({ key: x.key, title: x.title, menu: x.menu })),
      // Only approved permissions are usable; a pending bundle is not runnable at all.
      permissions: m.permissions.filter((x) => hasPermission(plugin, x)),
      updateFields: m.updateFields,
    },
    me: { userId: user.UserID || user.userId, name: user.name || null, email: user.email || null },
    roles,
    projects,
    lang: await issueSvc.resolveOrgLang(orgId),
  };
}

async function getPage(orgId, id, pageKey, user) {
  const { plugin } = await loadForUser(orgId, id, user);
  const page = plugin.manifest.pages.find((x) => x.key === pageKey);
  if (!page) throw appError("errors.plugin.page_not_found", 404, "PLUGIN_PAGE_NOT_FOUND");
  const html = await readPage(orgId, id, plugin.bundleId, page.key);
  return { pageKey: page.key, title: page.title, html };
}

// A permission is usable only when the current bundle declares it AND an admin approved it —
// a downgraded bundle must not keep permissions it no longer asks for.
function hasPermission(plugin, perm) {
  return plugin.manifest.permissions.includes(perm) && (plugin.approvedPermissions || []).includes(perm);
}

function requirePermission(plugin, perm) {
  if (!hasPermission(plugin, perm)) {
    throw appError("errors.plugin.permission_denied", 403, "PLUGIN_PERMISSION_DENIED", { permission: perm });
  }
}

// ── per-issue plugin data (design D2, §5) ──
// `assertIssueAccess(projectId)` is the caller's existing project-permission check (controller-supplied),
// so a plugin can never reach an issue its user could not open in the issue screens.
async function loadIssueForData(orgId, id, projectId, issueId, user) {
  const { plugin } = await loadForUser(orgId, id, user);
  requirePermission(plugin, "pluginData");
  if (!plugin.settings.projectIds.includes(projectId)) throw appError("errors.plugin.out_of_scope", 403, "PLUGIN_OUT_OF_SCOPE");
  const issue = await issueSvc.getIssue(projectId, issueId);
  if (!issue) throw appError("errors.issue.not_found", 404, "ISSUE_NOT_FOUND");
  return issue;
}

async function getIssueData(orgId, id, projectId, issueId, user) {
  const issue = await loadIssueForData(orgId, id, projectId, issueId, user);
  return { data: (issue.pluginData && issue.pluginData[id]) || null };
}

async function setIssueData(orgId, id, projectId, issueId, data, user) {
  const issue = await loadIssueForData(orgId, id, projectId, issueId, user);
  if (data !== null && (typeof data !== "object" || Array.isArray(data))) throw appError("errors.plugin.invalid_value", 400, "PLUGIN_INVALID_VALUE");
  if (data && Buffer.byteLength(JSON.stringify(data), "utf8") > MAX_ISSUE_DATA_BYTES) throw appError("errors.plugin.value_too_large", 400, "PLUGIN_VALUE_TOO_LARGE");
  const pluginData = { ...(issue.pluginData || {}) };
  if (data === null) delete pluginData[id];
  else pluginData[id] = data;
  // Written straight to the repo: plugin data is not a user-visible field (D1), so it neither
  // bumps the issue version nor shows up in the activity history or fires webhooks.
  await issueSvc.updateIssueRaw(projectId, issueId, { pluginData });
  return { data: data || null };
}

// ── drafts (built by an agent through MCP save_plugin_draft) ──
// A draft is inert: no route runs it for anyone. An org admin previews its pages from the plugin
// screen and installs it — the install is a person's act, which is why an agent may save drafts with
// a plain issues:write token while install_plugin stays out of its reach.
const draftPrefix = (orgId, id) => `upload/plugins/${orgId}/_drafts/${id}/`;

function assertAdmin(user, orgId) {
  if (!isOrgAdmin(user, orgId)) throw appError("errors.org.settings_owner_only", 403, "FORBIDDEN");
}

function toDraftView(d, installed) {
  const approved = new Set((installed && installed.approvedPermissions) || []);
  return {
    id: d.id,
    name: d.manifest.name,
    version: d.manifest.version,
    manifest: d.manifest,
    warnings: d.warnings || [],
    issueCode: d.issueCode || null,
    updatedBy: d.updatedBy || null,
    updatedAt: d.updatedAt || null,
    installed: !!installed,
    addedPermissions: installed ? d.manifest.permissions.filter((x) => !approved.has(x)) : [],
  };
}

async function saveDraft(orgId, id, { manifest, pages, issueCode }, user) {
  assertAdmin(user, orgId);
  const m = validateManifest(manifest, pages);
  if (m.id !== id) throw bad("id");
  const bundleId = crypto.randomUUID();
  for (const p of m.pages) {
    await s3Client.send(new PutObjectCommand({
      Bucket: fileSvc.BUCKET,
      Key: `${draftPrefix(orgId, id)}${bundleId}/${p.key}.html`,
      Body: pages[p.file],
      ContentType: "application/octet-stream",
    }));
  }
  const prev = await pluginRepo().getDraft(orgId, id);
  const saved = await pluginRepo().putDraft(orgId, {
    id,
    manifest: m,
    bundleId,
    warnings: lintPages(m, pages),
    issueCode: typeof issueCode === "string" && issueCode ? issueCode.slice(0, 40) : (prev && prev.issueCode) || null,
    updatedBy: user.UserID || user.userId || null,
    updatedAt: new Date().toISOString(),
  });
  if (prev && prev.bundleId) {
    await fileSvc.deleteByPrefix(`${draftPrefix(orgId, id)}${prev.bundleId}/`).catch((e) => console.error("draft cleanup failed:", e?.message || e));
  }
  return toDraftView(saved, await pluginRepo().getPlugin(orgId, id));
}

async function listDrafts(orgId, user) {
  assertAdmin(user, orgId);
  const [drafts, plugins] = await Promise.all([pluginRepo().listDrafts(orgId), pluginRepo().listPlugins(orgId)]);
  const byId = new Map(plugins.map((p) => [p.id, p]));
  return drafts
    .map((d) => toDraftView(d, byId.get(d.id)))
    .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
}

async function getDraftOrThrow(orgId, id) {
  const d = await pluginRepo().getDraft(orgId, id);
  if (!d) throw appError("errors.plugin.draft_not_found", 404, "PLUGIN_DRAFT_NOT_FOUND");
  return d;
}

async function readDraftPages(orgId, d) {
  const pages = {};
  for (const p of d.manifest.pages) {
    const res = await s3Client.send(new GetObjectCommand({
      Bucket: fileSvc.BUCKET, Key: `${draftPrefix(orgId, d.id)}${d.bundleId}/${p.key}.html`,
    }));
    pages[p.file] = await res.Body.transformToString("utf8");
  }
  return pages;
}

async function getDraftPage(orgId, id, pageKey, user) {
  assertAdmin(user, orgId);
  const d = await getDraftOrThrow(orgId, id);
  const page = d.manifest.pages.find((x) => x.key === pageKey);
  if (!page) throw appError("errors.plugin.page_not_found", 404, "PLUGIN_PAGE_NOT_FOUND");
  const pages = await readDraftPages(orgId, { ...d, manifest: { ...d.manifest, pages: [page] } });
  return { pageKey: page.key, title: page.title, html: pages[page.file] };
}

// Installs a new plugin, or replaces the installed one's bundle (permission growth → pending, as
// with any new version). The draft goes away once it is installed.
async function installDraft(orgId, id, { settings } = {}, user) {
  assertAdmin(user, orgId);
  const d = await getDraftOrThrow(orgId, id);
  const pages = await readDraftPages(orgId, d);
  const existing = await pluginRepo().getPlugin(orgId, id);
  const out = existing
    ? await replaceBundle(orgId, id, { manifest: d.manifest, pages })
    : await install(orgId, { manifest: d.manifest, pages, settings }, { userId: user.UserID || user.userId });
  await discardDraft(orgId, id);
  return out;
}

async function discardDraft(orgId, id) {
  await pluginRepo().deleteDraft(orgId, id);
  await fileSvc.deleteByPrefix(draftPrefix(orgId, id)).catch((e) => console.error("draft cleanup failed:", e?.message || e));
}

async function deleteDraft(orgId, id, user) {
  assertAdmin(user, orgId);
  await getDraftOrThrow(orgId, id);
  await discardDraft(orgId, id);
  return { id };
}

// The installed files, so an agent asked to change a plugin starts from what is running — or, with
// `draft`, the saved draft's files, so an agent can keep working on a draft that is not installed yet.
async function getSource(orgId, id, user, { draft = false } = {}) {
  assertAdmin(user, orgId);
  if (draft) {
    const d = await getDraftOrThrow(orgId, id);
    return { manifest: d.manifest, pages: await readDraftPages(orgId, d) };
  }
  const p = await getOrThrow(orgId, id);
  const pages = {};
  for (const page of p.manifest.pages) pages[page.file] = await readPage(orgId, id, p.bundleId, page.key);
  return { manifest: p.manifest, pages };
}

module.exports = {
  calendarIssues,
  listBadgeRules,
  saveDraft, listDrafts, getDraftPage, installDraft, deleteDraft, getSource,
  PERMISSIONS, UPDATABLE_FIELDS, MAX_PAGE_BYTES,
  validateManifest, lintPages, normalizeSettings, computeRoles, isOrgAdmin, targetTeamIds,
  listManage, install, updateSettings, replaceBundle, approve, remove,
  listForMe, getContext, getPage, loadForUser, requirePermission,
  getIssueData, setIssueData,
};
