// Site widget domain logic — the floating issue-tracker button a customer embeds on their own
// admin pages with one <script> tag.
//
// Storage scheme — DYNAMODB_ISSUES_TABLE (falling back to IssueItems), org-scoped, mirroring
// gitIntegrationService:
//   INTEGRATION : PK = ORG#<orgId>#WIDGET,                SK = INTEGRATION#<id>
//                 GSI1PK = WIDGET#<key>                  (a widget request arrives with only the
//                 public key and no orgId, so a reverse lookup is required — the same pattern as
//                 GITINTEGRATION#<id> and LINKTARGET#<id>)
//   PAGE INDEX  : PK = ORG#<orgId>#WIDGET#<integrationId>, SK = PAGE#<pageKey>#ISSUE#<issueId>
//   → both sit under the ORG#<orgId># prefix, so the org hard-delete cascade clears them too.
//
// The page index holds pointers only ({ issueId, projectId, reporterId, pageUrl, hostOrigin }).
// Issue state is read live at query time, so no hook has to be added to the issue update path to
// keep a denormalized status in sync.

const crypto = require("crypto");
const {
  PutCommand,
  QueryCommand,
  DeleteCommand,
  UpdateCommand,
} = require("@aws-sdk/lib-dynamodb");
const docClient = require("../config/dynamodb");
const issueSvc = require("./issueManagerService");
const { t } = require("../i18n");

const TABLE = process.env.DYNAMODB_ISSUES_TABLE || "IssueItems";
const GSI1 = "GSI1";

const uuid = () => crypto.randomUUID();
const nowIso = () => new Date().toISOString();

// ── Key helpers ──
const integPK = (orgId) => `ORG#${orgId}#WIDGET`;
const integSK = (id) => `INTEGRATION#${id}`;
const integGsiPK = (key) => `WIDGET#${key}`;
const pagePK = (orgId, integrationId) => `ORG#${orgId}#WIDGET#${integrationId}`;
const pageSK = (pageKey, issueId) => `PAGE#${pageKey}#ISSUE#${issueId}`;

function badRequest(key, params) {
  const e = new Error(t(key, undefined, params));
  e.statusCode = 400;
  e.errorCode = "WIDGET_INVALID";
  return e;
}

// ── Origin handling ──
//
// The widget key is pasted into a public <script> tag, so it is not a secret. What keeps a copied
// key from working on someone else's site is this allowlist: exact origins, no wildcards. A
// wildcard here would be a wildcard on "which sites may mint tokens for your organisation".
function normalizeOrigin(value) {
  const raw = String(value || "").trim();
  if (!raw) return null;
  let u;
  try { u = new URL(raw); } catch { return null; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  if (u.pathname !== "/" && u.pathname !== "") return null;
  if (u.search || u.hash) return null;
  return u.origin;
}

function normalizeOrigins(list) {
  if (list === undefined) return undefined;
  if (!Array.isArray(list)) throw badRequest("errors.widget.origins_invalid");
  const out = [];
  for (const entry of list) {
    const origin = normalizeOrigin(entry);
    if (!origin) throw badRequest("errors.widget.origin_invalid", { origin: String(entry) });
    if (!out.includes(origin)) out.push(origin);
  }
  if (!out.length) throw badRequest("errors.widget.origins_required");
  return out;
}

function originAllowed(integration, origin) {
  const normalized = normalizeOrigin(origin);
  if (!normalized) return false;
  return (integration.allowedOrigins || []).includes(normalized);
}

// ── pageKey ──
//
// Two keys are written per issue: the exact path and, when collapseIds is on, a folded one where
// numeric and uuid path segments become '*'. Lookups read both, so "/users/1234/edit" finds issues
// filed from "/users/9/edit" without the caller having to know the site's routing scheme.
const ID_SEGMENT = /^(\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{16,})$/i;

function pageKeysFor(url, urlRule = {}) {
  let u;
  try { u = new URL(String(url || "")); } catch { throw badRequest("errors.widget.page_url_invalid"); }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw badRequest("errors.widget.page_url_invalid");

  const path = u.pathname.replace(/\/+$/, "") || "/";
  const query = urlRule.stripQuery === false ? u.search : "";
  const exact = `${u.origin}${path}${query}`;

  const keys = [exact];
  if (urlRule.collapseIds !== false) {
    const folded = path.split("/").map(seg => (ID_SEGMENT.test(seg) ? "*" : seg)).join("/") || "/";
    const collapsed = `${u.origin}${folded}${query}`;
    if (collapsed !== exact) keys.push(collapsed);
  }
  return keys;
}

// ── Integration records ──

const PRIORITIES = ["urgent", "critical", "high", "medium", "low"];

function normDefaults(input) {
  if (input === undefined) return undefined;
  if (input === null) return { type: null, priority: null, tags: [] };
  if (typeof input !== "object" || Array.isArray(input)) throw badRequest("errors.widget.defaults_invalid");
  const priority = input.priority ? String(input.priority) : null;
  if (priority && !PRIORITIES.includes(priority)) throw badRequest("errors.widget.priority_invalid");
  return {
    type: input.type ? String(input.type) : null,
    priority,
    tags: Array.isArray(input.tags) ? input.tags.map(String).filter(Boolean).slice(0, 20) : [],
  };
}

function normUrlRule(input) {
  if (input === undefined) return undefined;
  const rule = (input && typeof input === "object" && !Array.isArray(input)) ? input : {};
  return {
    stripQuery: rule.stripQuery !== false,
    collapseIds: rule.collapseIds !== false,
  };
}

// A public identifier, not a credential: it travels in the page source. Length is for collision
// resistance in the GSI, not for secrecy.
const mintKey = () => `wk_${crypto.randomBytes(18).toString("base64url")}`;

function buildPublic(item) {
  if (!item) return null;
  return {
    id: item.id,
    name: item.name || null,
    key: item.key,
    projectId: item.projectId,
    allowedOrigins: Array.isArray(item.allowedOrigins) ? item.allowedOrigins : [],
    defaults: item.defaults || { type: null, priority: null, tags: [] },
    urlRule: normUrlRule(item.urlRule),
    enabled: item.enabled !== false,
    issueCount: item.issueCount || 0,
    createdAt: item.createdAt || null,
    updatedAt: item.updatedAt || null,
  };
}

async function listIntegrations(orgId) {
  const { Items } = await docClient.send(new QueryCommand({
    TableName: TABLE,
    KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
    ExpressionAttributeValues: { ":pk": integPK(orgId), ":sk": "INTEGRATION#" },
  }));
  return (Items || []).map(buildPublic);
}

async function _getRaw(orgId, id) {
  const { Items } = await docClient.send(new QueryCommand({
    TableName: TABLE,
    KeyConditionExpression: "PK = :pk AND SK = :sk",
    ExpressionAttributeValues: { ":pk": integPK(orgId), ":sk": integSK(id) },
  }));
  return (Items || [])[0] || null;
}

// Reverse lookup for requests that carry only the public key.
async function _getRawByKey(key) {
  if (!key || typeof key !== "string") return null;
  const { Items } = await docClient.send(new QueryCommand({
    TableName: TABLE,
    IndexName: GSI1,
    KeyConditionExpression: "GSI1PK = :pk",
    ExpressionAttributeValues: { ":pk": integGsiPK(key) },
    Limit: 1,
  }));
  return (Items || [])[0] || null;
}

async function getIntegration(orgId, id) {
  return buildPublic(await _getRaw(orgId, id));
}

// Resolves the integration behind a public key. Throws 404 when unknown and 403 when disabled, so
// a wrong key and a switched-off widget are told apart in the panel.
async function getByKey(key) {
  const item = await _getRawByKey(key);
  if (!item) {
    const e = new Error(t("errors.widget.not_found"));
    e.statusCode = 404; e.errorCode = "WIDGET_NOT_FOUND";
    throw e;
  }
  if (item.enabled === false) {
    const e = new Error(t("errors.widget.disabled"));
    e.statusCode = 403; e.errorCode = "WIDGET_DISABLED";
    throw e;
  }
  return item;
}

// Same resolution plus the origin check every widget request needs.
async function getByKeyForOrigin(key, origin) {
  const item = await getByKey(key);
  if (!originAllowed(item, origin)) {
    const e = new Error(t("errors.widget.origin_not_allowed"));
    e.statusCode = 403; e.errorCode = "WIDGET_ORIGIN_NOT_ALLOWED";
    throw e;
  }
  return item;
}

async function createIntegration(orgId, input = {}, createdBy) {
  const projectId = String(input.projectId || "").trim();
  if (!projectId) throw badRequest("errors.widget.project_required");
  const allowedOrigins = normalizeOrigins(input.allowedOrigins);
  const ts = nowIso();
  const id = uuid();
  const key = mintKey();
  const item = {
    PK: integPK(orgId),
    SK: integSK(id),
    GSI1PK: integGsiPK(key),
    GSI1SK: integSK(id),
    type: "WIDGET",
    orgId,
    id,
    key,
    name: input.name ? String(input.name).trim() : null,
    projectId,
    allowedOrigins,
    defaults: normDefaults(input.defaults) || { type: null, priority: null, tags: [] },
    urlRule: normUrlRule(input.urlRule) || { stripQuery: true, collapseIds: true },
    enabled: input.enabled !== false,
    issueCount: 0,
    createdBy: createdBy || null,
    createdAt: ts,
    updatedAt: ts,
  };
  await docClient.send(new PutCommand({ TableName: TABLE, Item: item }));
  return buildPublic(item);
}

async function updateIntegration(orgId, id, patch = {}) {
  const existing = await _getRaw(orgId, id);
  if (!existing) {
    const e = new Error(t("errors.widget.not_found"));
    e.statusCode = 404; e.errorCode = "WIDGET_NOT_FOUND";
    throw e;
  }
  const next = { ...existing, updatedAt: nowIso() };
  if (patch.name !== undefined) next.name = patch.name ? String(patch.name).trim() : null;
  if (patch.projectId !== undefined) {
    const projectId = String(patch.projectId || "").trim();
    if (!projectId) throw badRequest("errors.widget.project_required");
    next.projectId = projectId;
  }
  if (patch.allowedOrigins !== undefined) next.allowedOrigins = normalizeOrigins(patch.allowedOrigins);
  if (patch.defaults !== undefined) next.defaults = normDefaults(patch.defaults);
  if (patch.urlRule !== undefined) next.urlRule = normUrlRule(patch.urlRule);
  if (patch.enabled !== undefined) next.enabled = patch.enabled !== false;
  await docClient.send(new PutCommand({ TableName: TABLE, Item: next }));
  return buildPublic(next);
}

// A new key with the same record: the old <script> tag stops working, everything already filed
// stays attached to this integration.
async function rotateKey(orgId, id) {
  const existing = await _getRaw(orgId, id);
  if (!existing) {
    const e = new Error(t("errors.widget.not_found"));
    e.statusCode = 404; e.errorCode = "WIDGET_NOT_FOUND";
    throw e;
  }
  const key = mintKey();
  const next = { ...existing, key, GSI1PK: integGsiPK(key), updatedAt: nowIso() };
  await docClient.send(new PutCommand({ TableName: TABLE, Item: next }));
  return buildPublic(next);
}

// Deleting an integration removes its page index but never the issues it filed — those are ordinary
// issues that happen to have been reported from a browser.
async function deleteIntegration(orgId, id) {
  const existing = await _getRaw(orgId, id);
  if (!existing) return false;
  let lastKey;
  do {
    const page = await docClient.send(new QueryCommand({
      TableName: TABLE,
      KeyConditionExpression: "PK = :pk",
      ExpressionAttributeValues: { ":pk": pagePK(orgId, id) },
      ExclusiveStartKey: lastKey,
    }));
    for (const item of page.Items || []) {
      await docClient.send(new DeleteCommand({ TableName: TABLE, Key: { PK: item.PK, SK: item.SK } }));
    }
    lastKey = page.LastEvaluatedKey;
  } while (lastKey);
  await docClient.send(new DeleteCommand({ TableName: TABLE, Key: { PK: integPK(orgId), SK: integSK(id) } }));
  return true;
}

// ── Page index ──

async function indexIssue(orgId, integration, issue, pageKeys, context = {}) {
  const ts = nowIso();
  for (const pageKey of pageKeys) {
    await docClient.send(new PutCommand({
      TableName: TABLE,
      Item: {
        PK: pagePK(orgId, integration.id),
        SK: pageSK(pageKey, issue.id),
        type: "WIDGETPAGE",
        orgId,
        integrationId: integration.id,
        issueId: issue.id,
        projectId: issue.projectId,
        reporterId: issue.reporterId || null,
        pageKey,
        pageUrl: context.pageUrl || null,
        hostOrigin: context.hostOrigin || null,
        createdAt: ts,
      },
    }));
  }
  await docClient.send(new UpdateCommand({
    TableName: TABLE,
    Key: { PK: integPK(orgId), SK: integSK(integration.id) },
    UpdateExpression: "SET issueCount = if_not_exists(issueCount, :zero) + :one",
    ExpressionAttributeValues: { ":zero": 0, ":one": 1 },
  })).catch(err => console.error("위젯 이슈 카운트 갱신 실패(무시):", err?.message || err));
}

async function listPagePointers(orgId, integrationId, pageKeys) {
  const seen = new Map();
  for (const pageKey of pageKeys) {
    const { Items } = await docClient.send(new QueryCommand({
      TableName: TABLE,
      KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
      ExpressionAttributeValues: {
        ":pk": pagePK(orgId, integrationId),
        ":sk": `PAGE#${pageKey}#ISSUE#`,
      },
    }));
    for (const item of Items || []) if (!seen.has(item.issueId)) seen.set(item.issueId, item);
  }
  return [...seen.values()];
}

// Every pointer this integration ever wrote for one issue. Used to authorize a detail/comment
// request: an issue is reachable through the widget only if the widget filed it.
async function issueBelongsToIntegration(orgId, integrationId, issueId) {
  let lastKey;
  do {
    const page = await docClient.send(new QueryCommand({
      TableName: TABLE,
      KeyConditionExpression: "PK = :pk",
      FilterExpression: "issueId = :iid",
      ExpressionAttributeValues: { ":pk": pagePK(orgId, integrationId), ":iid": issueId },
      ExclusiveStartKey: lastKey,
    }));
    if ((page.Items || []).length) return true;
    lastKey = page.LastEvaluatedKey;
  } while (lastKey);
  return false;
}

// ── Viewer relation ──
//
// The widget shows an issue only to someone already connected to it. Not "issues on this page" —
// "my issues on this page". An admin page can be open in front of anyone, and a title alone leaks.
function relationFor(issue, userId) {
  if (!issue || !userId) return [];
  const relation = [];
  if (issue.reporterId === userId) relation.push("reporter");
  const assignees = Array.isArray(issue.assigneeIds) && issue.assigneeIds.length
    ? issue.assigneeIds
    : (issue.assigneeId ? [issue.assigneeId] : []);
  if (assignees.includes(userId)) relation.push("assignee");
  if (Array.isArray(issue.watcherIds) && issue.watcherIds.includes(userId)) relation.push("watcher");
  return relation;
}

module.exports = {
  // integrations
  listIntegrations,
  getIntegration,
  getByKey,
  getByKeyForOrigin,
  createIntegration,
  updateIntegration,
  rotateKey,
  deleteIntegration,
  // page index
  pageKeysFor,
  indexIssue,
  listPagePointers,
  issueBelongsToIntegration,
  // helpers shared with the controller
  normalizeOrigin,
  originAllowed,
  relationFor,
  getProjectOrgId: (projectId) => issueSvc.getProjectOrgId(projectId),
};
