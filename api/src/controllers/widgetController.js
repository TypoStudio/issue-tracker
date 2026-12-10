// Site widget endpoints — the surface the embedded panel talks to.
//
// Two rules shape this file:
//
// 1. Issue creation and commenting go through the EXISTING issue controller handlers rather than
//    calling the services directly. Those handlers own code generation, auto-triage, the whole
//    notification fan-out (in-app, mail, personal cards), mention parsing and activity logging.
//    Re-implementing any of it here would produce issues that quietly notify nobody. `runHandler`
//    below lends them a tiny `res`/`next` so their result can be post-processed.
//
// 2. Nothing the browser says about who it is counts. The org comes from the integration record,
//    membership is re-checked against the session, and the page origin is matched against the
//    integration's allowlist on every call.

const crypto = require("crypto");
const widgetSvc = require("../services/widgetService");
const issueCtrl = require("./issueController");
const fileCtrl = require("./fileController");
const svc = require("../services/issueManagerService");
const fileSvc = require("../services/fileService");
const authSvc = require("../services/authService");
const orgSvc = require("../services/orgService");
const visSvc = require("../services/issueVisibility");
const { assertProjectAccess } = require("../middleware/roleMiddleware");
const { findActiveMembership } = require("../utils/authz");
const auditSvc = require("../services/auditService");
const { t, resolveRequestLocale } = require("../i18n");

// Thin wrapper mirroring authController's: the audit subject is the acting user.
const audit = (req, eventType, opts) => auditSvc.recordFromReq(req, eventType, opts);

// Scopes a widget token gets: the working surface minus deletion. It files issues and comments as
// its owner and can do nothing else.
const WIDGET_TOKEN_SCOPES = ["issues:read", "issues:write", "comments:write"];
const WIDGET_TOKEN_DAYS = 30;
// Per-file cap for what a widget may attach. Deliberately below the project's own limit: this is a
// report form on someone else's page, not a file manager.
const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;

function appError(key, status, code, req, params) {
  const e = new Error(t(key, resolveRequestLocale(req), params));
  e.statusCode = status;
  e.errorCode = code;
  return e;
}

// Runs an existing issue-controller handler with a stand-in response, returning whatever it would
// have sent as `data`. Errors it hands to `next` are rethrown so the caller's try/catch sees them.
async function runHandler(handler, req) {
  let captured;
  const res = {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(payload) { captured = payload && payload.data; return this; },
  };
  await handler(req, res, (err) => { throw err; });
  return captured;
}

// ── shared request resolution ──

// The origin of the page hosting the widget. The panel forwards it; it is only ever compared
// against the allowlist, never trusted as an identity.
function requestOrigin(req) {
  return req.query.origin || req.body?.origin || req.get("X-Widget-Origin") || "";
}

// Resolves the integration for an authenticated widget request and pins the request to its org.
// The caller must hold an active membership there — the widget cannot be used to reach an org the
// signed-in user is not a member of, whatever X-Org-Id says.
async function resolveContext(req, { key } = {}) {
  const widgetKey = key || req.query.key || req.body?.key;
  const integration = await widgetSvc.getByKeyForOrigin(widgetKey, requestOrigin(req));

  if (req.currentUser?.platformRole !== "platform_admin") {
    if (!findActiveMembership(req.currentUser, integration.orgId)) {
      throw appError("errors.org.no_membership", 403, "NO_MEMBERSHIP", req);
    }
  }
  // Pin the org from the record, overriding any X-Org-Id the page may have sent.
  req.activeOrgId = integration.orgId;
  req.activeMembership = findActiveMembership(req.currentUser, integration.orgId) || req.activeMembership;

  assertProjectAccess(req, integration.projectId);
  return integration;
}

// ── public config ──

// Unauthenticated: the panel needs to know which org/project it belongs to before there is a
// session. Deliberately thin — a name, the defaults and the origin verdict. No issue data.
exports.getConfig = async (req, res, next) => {
  try {
    const origin = requestOrigin(req);
    const integration = await widgetSvc.getByKey(req.query.key);
    const originOk = widgetSvc.originAllowed(integration, origin);
    // Types, statuses and resolutions are all per-organisation config. The panel needs the labels
    // and colours or it ends up printing raw keys like `wont_fix`.
    const [org, projects, typeOptions, statusOptions, resolutionOptions] = await Promise.all([
      orgSvc.getOrgById(integration.orgId).catch(() => null),
      svc.getProjects().catch(() => []),
      svc.getTypeOptions(integration.orgId).catch(() => []),
      svc.getStatusOptions(integration.orgId).catch(() => []),
      svc.getResolutionOptions(integration.orgId).catch(() => []),
    ]);
    const byOrder = (list) => (list || [])
      .slice()
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
      .map(o => ({ key: o.key, label: o.label || o.key, color: o.color || null }));
    const project = (projects || []).find(p => p.id === integration.projectId) || null;
    return res.json({
      success: true,
      data: {
        orgId: integration.orgId,
        orgName: org?.name || null,
        // The tracker's shareable issue route is /:orgSlug/issue/:code — without the slug a link
        // lands on whatever org the viewer happens to have active.
        orgSlug: org?.slug || null,
        projectName: project?.name || null,
        name: integration.name || null,
        defaults: integration.defaults || { type: null, priority: null, tags: [] },
        types: byOrder(typeOptions),
        statuses: byOrder(statusOptions),
        resolutions: byOrder(resolutionOptions),
        locale: org?.emailLang || "ko",
        originAllowed: originOk,
      },
    });
  } catch (e) { next(e); }
};

// ── consent + token ──

// Called by the consent popup, which runs on the tracker origin with a normal browser session.
// API tokens may not call this (scopePolicy DENYs the path as well): a token that mints tokens
// would make revoking it meaningless.
exports.createSession = async (req, res, next) => {
  try {
    if (req.user?.authType === "api_token") {
      throw appError("errors.auth.token_origin_forbidden", 403, "TOKEN_ORIGIN_FORBIDDEN", req);
    }
    const origin = widgetSvc.normalizeOrigin(req.body?.origin);
    if (!origin) throw appError("errors.widget.origin_invalid", 400, "WIDGET_INVALID", req, { origin: String(req.body?.origin || "") });
    const integration = await widgetSvc.getByKeyForOrigin(req.body?.key, origin);

    const membership = findActiveMembership(req.currentUser, integration.orgId);
    if (req.currentUser?.platformRole !== "platform_admin" && !membership) {
      throw appError("errors.org.no_membership", 403, "NO_MEMBERSHIP", req);
    }

    const expiresAt = new Date(Date.now() + WIDGET_TOKEN_DAYS * 24 * 60 * 60 * 1000).toISOString();
    const host = new URL(origin).host;
    const { token, info } = await authSvc.createApiToken(req.user.sub, {
      name: `${t("widget.token_name", resolveRequestLocale(req))} · ${host}`,
      expiresAt,
      scopes: WIDGET_TOKEN_SCOPES,
    });
    audit(req, "user.token_create", {
      meta: { tokenId: info?.id, name: info?.name, expiresAt, scopes: info?.scopes || null, widget: integration.id, origin },
    });
    return res.status(201).json({
      success: true,
      data: {
        token,
        orgId: integration.orgId,
        expiresAt,
        scopes: WIDGET_TOKEN_SCOPES,
        // So the panel can say whose account it is holding. On a shared admin machine the answer is
        // not obvious, and signing out of the wrong one is worse than not knowing. Name and photo
        // follow the organisation's profile when the member set one, as they do everywhere else.
        userName: membership?.displayName || req.currentUser?.name || "",
        userAvatar: await avatarFor(req.currentUser, membership),
        // The colour behind the initial, and the team ring around it — the same two marks the
        // tracker's avatars carry. Without them the same person reads as a different one here.
        userColor: membership?.color || req.currentUser?.color || null,
        teamColor: await teamColorFor(req.currentUser, membership),
      },
    });
  } catch (e) { next(e); }
};

// Signing out. The panel's session is a real API token, so dropping it from the browser alone would
// leave a working credential behind — the shared-machine case this exists for. Only the token the
// caller presented is revoked, so it cannot sign anyone else out.
exports.endSession = async (req, res, next) => {
  try {
    const tokenId = req.user?.tokenId;
    if (!tokenId) throw appError("errors.auth.token_not_found", 400, "TOKEN_NOT_FOUND", req);
    await authSvc.deleteApiToken(req.user.sub, tokenId);
    audit(req, "user.token_delete", { meta: { tokenId, widget: true } });
    return res.json({ success: true, data: { revoked: true } });
  } catch (e) { next(e); }
};

// The member's photo as a URL the panel can render. The org profile's photo wins, exactly as the
// tracker's own avatars do. The URL is presigned and outlives neither the widget session nor much
// else, so the panel falls back to the initial when it stops loading.
async function avatarFor(user, membership) {
  const orgPhotoKey = membership?.photoKey;
  if (orgPhotoKey) return authSvc.buildAvatarUrl(orgPhotoKey, null);
  return authSvc.buildAvatarUrl(user?.photoKey, user);
}

// The team's colour, drawn as a ring around the avatar. Absent when the member is on no team.
async function teamColorFor(user, membership) {
  const teamId = membership?.teamId || user?.teamId || "";
  if (!teamId) return null;
  const team = await svc.getTeam(teamId).catch(() => null);
  return team?.color || null;
}

// ── page issues ──

// Only issues the viewer reported, is assigned to, or watches. Everything else — including how many
// there are — stays invisible: an admin page can be open in front of anyone.
exports.pageIssues = async (req, res, next) => {
  try {
    const integration = await resolveContext(req);
    const userId = req.user?.sub;
    const pageKeys = widgetSvc.pageKeysFor(req.query.url, integration.urlRule);
    const pointers = await widgetSvc.listPagePointers(integration.orgId, integration.id, pageKeys);
    if (!pointers.length) return res.json({ success: true, data: { items: [] } });

    const issues = (await Promise.all(
      pointers.map(p => svc.getIssue(p.projectId, p.issueId).catch(() => null))
    )).filter(Boolean);

    const viewer = await visSvc.buildViewer(req);
    const conf = await svc.confidentialProjectIdSet(integration.orgId);

    const items = [];
    for (const issue of issues) {
      const relation = widgetSvc.relationFor(issue, userId);
      if (!relation.length) continue;
      if (!viewer.isManager && !visSvc.canView(issue, viewer, conf)) continue;
      items.push({
        id: issue.id,
        code: issue.code,
        title: issue.title,
        status: issue.status || null,
        resolution: issue.resolution || null,
        priority: issue.priority || null,
        type: issue.type || null,
        createdAt: issue.createdAt || null,
        updatedAt: issue.updatedAt || issue.createdAt || null,
        relation,
      });
    }
    items.sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")));
    return res.json({ success: true, data: { items } });
  } catch (e) { next(e); }
};

// ── issue detail ──

// Resolves a code to an issue this widget actually filed, visible to this viewer, and related to
// them. Shared by the detail and comment endpoints so all three enforce the same boundary.
async function loadWidgetIssue(req, integration, code) {
  const found = await svc.findIssueByCode(code, integration.orgId);
  const issue = found?.issue;
  const notFound = () => appError("errors.issue.not_found", 404, "NOT_FOUND", req);
  if (!issue) throw notFound();

  const viewer = await visSvc.buildViewer(req);
  if (!viewer.isManager) {
    const conf = await svc.confidentialProjectIdSet(integration.orgId);
    if (!visSvc.canView(issue, viewer, conf)) throw notFound();
  }
  if (!widgetSvc.relationFor(issue, req.user?.sub).length) throw notFound();
  if (!await widgetSvc.issueBelongsToIntegration(integration.orgId, integration.id, issue.id)) throw notFound();
  return issue;
}

exports.getIssue = async (req, res, next) => {
  try {
    const integration = await resolveContext(req);
    const issue = await loadWidgetIssue(req, integration, req.params.code);

    const attachments = await Promise.all((issue.attachments || []).map(async (a) => ({
      id: a.id,
      fileName: a.fileName,
      contentType: a.contentType || null,
      url: (await fileSvc.isIssueFile(a.s3Key, { projectId: issue.projectId, issueId: issue.id })) ? await fileSvc.generateDownloadUrl(a.s3Key, a.fileName).catch(() => null) : null,
    })));

    return res.json({
      success: true,
      data: {
        id: issue.id,
        code: issue.code,
        title: issue.title,
        description: issue.description || "",
        status: issue.status || null,
        resolution: issue.resolution || null,
        priority: issue.priority || null,
        type: issue.type || null,
        assigneeIds: issue.assigneeIds || [],
        updatedAt: issue.updatedAt || null,
        createdAt: issue.createdAt || null,
        widget: issue.widget || null,
        relation: widgetSvc.relationFor(issue, req.user?.sub),
        attachments,
        commentCount: Array.isArray(issue.comments) ? issue.comments.length : 0,
      },
    });
  } catch (e) { next(e); }
};

// ── issue creation ──

// A user agent string is not something anyone reads. Reduce it to the two facts a reporter would
// have said out loud — which browser, which system — and drop the rest.
function describeBrowser(ua) {
  const raw = String(ua || "");
  if (!raw) return null;
  const browser =
    /Edg\/(\d+)/.exec(raw) ? `Edge ${/Edg\/(\d+)/.exec(raw)[1]}` :
    /OPR\/(\d+)/.exec(raw) ? `Opera ${/OPR\/(\d+)/.exec(raw)[1]}` :
    /Firefox\/(\d+)/.exec(raw) ? `Firefox ${/Firefox\/(\d+)/.exec(raw)[1]}` :
    /Chrome\/(\d+)/.exec(raw) ? `Chrome ${/Chrome\/(\d+)/.exec(raw)[1]}` :
    /Version\/(\d+).*Safari/.exec(raw) ? `Safari ${/Version\/(\d+).*Safari/.exec(raw)[1]}` :
    null;
  const os =
    /iPhone|iPad/.test(raw) ? "iOS" :
    /Android/.test(raw) ? "Android" :
    /Mac OS X/.test(raw) ? "macOS" :
    /Windows/.test(raw) ? "Windows" :
    /Linux/.test(raw) ? "Linux" :
    null;
  if (!browser && !os) return raw.slice(0, 80);
  return [browser, os].filter(Boolean).join(" · ");
}

// Matches renderMarkup's own test for "this body is already HTML".
const looksLikeHtml = (text) => /<[a-z!/]/i.test(String(text || ""));

// The page context, appended to the description so it survives outside the widget — in the issue
// list, in mail, in an export.
//
// Written as a Markdown table rather than blockquote lines: the tracker renders descriptions through
// renderMarkup(), which supports GFM, and four `>` lines of raw URL and user-agent is the ugliest
// thing on the screen. A table also keeps the reporter's own text visually separate from the
// machine-collected part.
function contextBlock(body, locale) {
  const rows = [];
  const pageUrl = String(body.pageUrl || "");
  const title = body.pageTitle ? String(body.pageTitle) : "";
  // Markdown pipes would break the row, and the title is host-supplied.
  const cell = (v) => String(v).replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
  rows.push([t("widget.context.page", locale), `[${cell(title || pageUrl)}](${pageUrl})`]);
  if (body.viewport) rows.push([t("widget.context.viewport", locale), cell(String(body.viewport).replace("x", " × "))]);
  const browser = describeBrowser(body.ua);
  if (browser) rows.push([t("widget.context.ua", locale), cell(browser)]);
  if (body.extra) {
    let parsed = null;
    try { parsed = JSON.parse(body.extra); } catch { /* the host sent something unparsable; drop it */ }
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      for (const [k, v] of Object.entries(parsed).slice(0, 10)) {
        rows.push([cell(String(k).slice(0, 40)), cell(String(v).slice(0, 200))]);
      }
    }
  }
  if (looksLikeHtml(body.description)) {
    const esc = (v) => String(v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const link = `<a href="${esc(pageUrl)}">${esc(title || pageUrl)}</a>`;
    const htmlRows = rows.map(([k, v], i) => (
      `<tr><td>${esc(k)}</td><td>${i === 0 ? link : esc(v)}</td></tr>`
    ));
    return `<table><thead><tr><th>${esc(t("widget.context.heading", locale))}</th><th></th></tr></thead><tbody>${htmlRows.join("")}</tbody></table>`;
  }
  return [
    `| ${t("widget.context.heading", locale)} | |`,
    "| --- | --- |",
    ...rows.map(([k, v]) => `| ${k} | ${v} |`),
  ].join("\n");
}

exports.createIssue = async (req, res, next) => {
  try {
    const integration = await resolveContext(req);
    const locale = resolveRequestLocale(req);
    const title = String(req.body.title || "").trim();
    if (!title) throw appError("errors.issue.project_and_title_required", 400, "VALIDATION_ERROR", req);

    // Throws on a malformed page URL before anything is written.
    const pageKeys = widgetSvc.pageKeysFor(req.body.pageUrl, integration.urlRule);
    const hostOrigin = widgetSvc.normalizeOrigin(requestOrigin(req));

    const description = [String(req.body.description || "").trim(), contextBlock(req.body, locale)]
      .filter(Boolean).join("\n\n");

    // A type the browser named is accepted only if the organisation defines it; otherwise the
    // integration's default stands. The page is untrusted input, and a stray key would produce an
    // issue whose type renders as a raw string everywhere.
    const typeOptions = await svc.getTypeOptions(integration.orgId).catch(() => []);
    const wanted = String(req.body.type || "").trim();
    const type = (typeOptions || []).some(t => t.key === wanted)
      ? wanted
      : (integration.defaults?.type || undefined);

    const widget = {
      integrationId: integration.id,
      pageUrl: String(req.body.pageUrl),
      pageTitle: req.body.pageTitle ? String(req.body.pageTitle).slice(0, 300) : null,
      hostOrigin,
      viewport: req.body.viewport ? String(req.body.viewport).slice(0, 40) : null,
      ua: req.body.ua ? String(req.body.ua).slice(0, 300) : null,
    };
    // Hand the existing create handler a body it recognises; it does the rest (code, triage,
    // notifications, activity, idempotency). `widget` is server-recorded, so it goes beside the
    // body, past the handler's client-field filter.
    req.body = {
      projectId: integration.projectId,
      title,
      description,
      priority: req.body.priority || integration.defaults?.priority || undefined,
      type,
      tags: integration.defaults?.tags || [],
    };
    req.serverIssueFields = { widget };
    const issue = await runHandler(issueCtrl.createIssue, req);

    // Screenshots and the index come after the issue exists. A failure here loses the attachment,
    // not the report — the panel says so rather than the server rolling a filed issue back.
    //
    // The upload goes through the app's own attachment handler, for the same reason issue creation
    // does: it stamps uploadedBy/uploadedAt and fires the attachment.added trigger. Writing the
    // service result straight to the issue skipped both, and an attachment with no uploader is not
    // the same record the rest of the tracker produces.
    let attachmentFailed = false;
    const files = (req.files || []).filter(f => f && f.size <= MAX_ATTACHMENT_BYTES);
    if ((req.files || []).length !== files.length) attachmentFailed = true;
    if (files.length) {
      try {
        // A stand-in carrying only what the handler reads, not a copy of the request. Cloning it
        // assigns the request's own properties onto an object that inherits `ip` as a getter with
        // no setter, which throws under the Lambda adapter — locally it passed, in production every
        // attachment was lost while the issue itself was filed.
        const uploadReq = {
          params: { projectId: integration.projectId, issueId: issue.id },
          files,
          user: req.user,
          currentUser: req.currentUser,
          headers: req.headers,
        };
        await runHandler(fileCtrl.uploadAttachments, uploadReq);
      } catch (err) {
        console.error("위젯 스크린샷 첨부 실패:", err?.message || err);
        attachmentFailed = true;
      }
    }

    await widgetSvc.indexIssue(integration.orgId, integration, issue, pageKeys, {
      pageUrl: widget.pageUrl,
      hostOrigin,
    });

    return res.status(201).json({
      success: true,
      data: { id: issue.id, code: issue.code, attachmentFailed },
    });
  } catch (e) { next(e); }
};

// ── editor images ──

// A pasted image in the report body. Delegates to the app's own handler so the key layout, the
// content-type binding and the public URL all stay in one place; the widget's part is only proving
// that this key, on this origin, may write into this organisation.
exports.editorImage = async (req, res, next) => {
  try {
    await resolveContext(req);
    return await runHandler(fileCtrl.getEditorImageUrl, req)
      .then(data => res.json({ success: true, data }));
  } catch (e) { next(e); }
};

// ── comments ──

exports.listComments = async (req, res, next) => {
  try {
    const integration = await resolveContext(req);
    const issue = await loadWidgetIssue(req, integration, req.params.code);
    const items = (issue.comments || []).map(c => ({
      id: c.id,
      userId: c.userId || null,
      userName: c.userName || null,
      content: c.content || "",
      createdAt: c.createdAt || null,
      importedMarker: c.importedMarker === true,
    }));
    return res.json({ success: true, data: { items } });
  } catch (e) { next(e); }
};

exports.addComment = async (req, res, next) => {
  try {
    const integration = await resolveContext(req);
    const issue = await loadWidgetIssue(req, integration, req.params.code);
    const content = String(req.body?.content || "").trim();
    if (!content) throw appError("errors.comment.content_or_attachments_required", 400, "VALIDATION_ERROR", req);

    // Same handler the tracker itself uses: mentions, notifications and personal cards included.
    req.params = { projectId: issue.projectId, issueId: issue.id };
    req.body = { id: crypto.randomUUID(), content };
    const comment = await runHandler(issueCtrl.addComment, req);
    return res.status(201).json({ success: true, data: comment });
  } catch (e) { next(e); }
};

// ── integration administration (org settings screen) ──

exports.listIntegrations = async (req, res, next) => {
  try {
    const integrations = await widgetSvc.listIntegrations(req.activeOrgId);
    return res.json({ success: true, data: { integrations } });
  } catch (e) { next(e); }
};

exports.createIntegration = async (req, res, next) => {
  try {
    const created = await widgetSvc.createIntegration(req.activeOrgId, req.body || {}, req.user?.sub);
    audit(req, "widget.integration_create", { meta: { id: created.id, name: created.name, projectId: created.projectId, allowedOrigins: created.allowedOrigins } });
    return res.status(201).json({ success: true, data: created });
  } catch (e) { next(e); }
};

exports.updateIntegration = async (req, res, next) => {
  try {
    const updated = await widgetSvc.updateIntegration(req.activeOrgId, req.params.id, req.body || {});
    audit(req, "widget.integration_update", { meta: { id: updated.id, name: updated.name, projectId: updated.projectId, allowedOrigins: updated.allowedOrigins, enabled: updated.enabled } });
    return res.json({ success: true, data: updated });
  } catch (e) { next(e); }
};

exports.rotateKey = async (req, res, next) => {
  try {
    const updated = await widgetSvc.rotateKey(req.activeOrgId, req.params.id);
    audit(req, "widget.integration_rotate_key", { meta: { id: updated.id } });
    return res.json({ success: true, data: updated });
  } catch (e) { next(e); }
};

exports.deleteIntegration = async (req, res, next) => {
  try {
    const deleted = await widgetSvc.deleteIntegration(req.activeOrgId, req.params.id);
    audit(req, "widget.integration_delete", { meta: { id: req.params.id } });
    return res.json({ success: true, data: { deleted } });
  } catch (e) { next(e); }
};
