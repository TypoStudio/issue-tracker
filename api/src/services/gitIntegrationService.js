// Git integration domain logic (multi-provider, bidirectional).
//
// Storage scheme — DYNAMODB_ISSUES_TABLE (falling back to IssueItems), org-scoped, mirroring issueLinkRepo:
//   PK = ORG#<orgId>#PROJECT#<projectId>
//   GITREF      : SK = ISSUE#<issueId>#GITREF#<refId>          (project partition)
//   INTEGRATION : PK = ORG#<orgId>#GITINTEGRATION, SK = INTEGRATION#<id>  (org partition, mirroring global triggers)
//   → both sit under the ORG#<orgId># prefix, so the org hard-delete cascade clears them too.
//
// An integration record is an org-level, multi-project integration, mirroring how triggers use projectIds[]:
//   { id, provider, repo, secret, token, projectIds:[], statusMap:{prOpened,prMerged,prClosed,commit}, enabled, createdAt, updatedAt }
//   webhooks arrive with only an integrationId, so a reverse lookup without an orgId is needed → GSI1PK=GITINTEGRATION#<id>
//   (the same reverse-index pattern as LINKTARGET# on issue links). GSI1PK is a uuid, so it is globally unique.
//
// GITREF contract: { id, provider, kind:'pr'|'commit'|'branch', number, sha, branch, url, title, state, repo, createdAt }
// Activity: type:'git_linked', params:{ provider, kind, ref, url }, where ref is the PR number or a short sha.

const crypto = require("crypto");
const {
  PutCommand,
  GetCommand,
  QueryCommand,
  DeleteCommand,
} = require("@aws-sdk/lib-dynamodb");
const docClient = require("../config/dynamodb");
const issueSvc = require("./issueManagerService");
const { getProvider } = require("./gitIntegration");
const { extractIssueCodes } = require("./gitIntegration/keywords");
const { encrypt, decrypt } = require("../utils/secretCrypto");

const TABLE = process.env.DYNAMODB_ISSUES_TABLE || "IssueItems";
const GSI1 = "GSI1";

const uuid = () => crypto.randomUUID();
const nowIso = () => new Date().toISOString();

// ── Key helpers ──
const pk = (orgId, projectId) => `ORG#${orgId}#PROJECT#${projectId}`;
const refSK = (issueId, refId) => `ISSUE#${issueId}#GITREF#${refId}`;
const integPK = (orgId) => `ORG#${orgId}#GITINTEGRATION`;
const integSK = (id) => `INTEGRATION#${id}`;
const integGsiPK = (id) => `GITINTEGRATION#${id}`;

const getProjectOrgId = (projectId) => issueSvc.getProjectOrgId(projectId);

function signatureInvalid() {
  const e = new Error("webhook signature verification failed");
  e.statusCode = 401;
  e.errorCode = "WEBHOOK_SIGNATURE_INVALID";
  return e;
}

// ── GITREF ──

function buildPublicRef(item) {
  if (!item) return null;
  return {
    id: item.id,
    provider: item.provider,
    kind: item.kind,
    number: item.number ?? null,
    sha: item.sha || null,
    branch: item.branch || null,
    url: item.url || null,
    title: item.title || null,
    state: item.state || null,
    repo: item.repo || null,
    createdAt: item.createdAt,
  };
}

async function _listRawRefs(orgId, projectId, issueId) {
  const { Items } = await docClient.send(new QueryCommand({
    TableName: TABLE,
    KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
    ExpressionAttributeValues: {
      ":pk": pk(orgId, projectId),
      ":sk": `ISSUE#${issueId}#GITREF#`,
    },
  }));
  return Items || [];
}

async function listGitRefs(projectId, issueId) {
  const orgId = await getProjectOrgId(projectId);
  const items = await _listRawRefs(orgId, projectId, issueId);
  return items.map(buildPublicRef);
}

// Upserts a GITREF. A duplicate provider+kind plus number (for PRs) or sha (for commits) updates the existing record.
async function attachGitRef(projectId, issueId, ref) {
  const orgId = await getProjectOrgId(projectId);
  const existing = await _listRawRefs(orgId, projectId, issueId);
  const match = existing.find((r) =>
    r.provider === ref.provider && r.kind === ref.kind &&
    (ref.kind === "commit" ? r.sha === ref.sha : String(r.number) === String(ref.number)));

  const id = match ? match.id : uuid();
  const createdAt = match ? match.createdAt : nowIso();
  const item = {
    PK: pk(orgId, projectId),
    SK: refSK(issueId, id),
    type: "GITREF",
    orgId,
    projectId,
    issueId,
    id,
    provider: ref.provider,
    kind: ref.kind,
    number: ref.number ?? null,
    sha: ref.sha || null,
    branch: ref.branch || null,
    url: ref.url || null,
    title: ref.title || null,
    state: ref.state || null,
    repo: ref.repo || null,
    createdAt,
  };
  await docClient.send(new PutCommand({ TableName: TABLE, Item: item }));
  return buildPublicRef(item);
}

async function deleteGitRef(projectId, issueId, refId) {
  const orgId = await getProjectOrgId(projectId);
  await docClient.send(new DeleteCommand({
    TableName: TABLE,
    Key: { PK: pk(orgId, projectId), SK: refSK(issueId, refId) },
  }));
}

// ── Org-level git integrations (multi-project) ──

function assertProvider(provider) {
  const p = String(provider || "").toLowerCase();
  if (!getProvider(p)) {
    const e = new Error(`unknown provider: ${provider}`);
    e.statusCode = 400; e.errorCode = "PROVIDER_UNKNOWN"; throw e;
  }
  return p;
}

function normProjectIds(v) {
  return Array.isArray(v) ? v.map((x) => String(x)).filter(Boolean) : [];
}

// Per-event status map, in the style of Linear. Each value is a status key, or null for off.
const STATUS_MAP_KEYS = ["prOpened", "prMerged", "prClosed", "commit"];
function normStatusMap(v) {
  const src = v && typeof v === "object" ? v : {};
  const out = {};
  for (const k of STATUS_MAP_KEYS) {
    const val = src[k];
    out[k] = typeof val === "string" && val.trim() !== "" ? val : null;
  }
  return out;
}

// Maps a parsed ref's kind and state to a statusMap event key. Pure function.
//   a merged PR → prMerged, a closed but unmerged PR → prClosed, any other PR → prOpened, a commit → commit.
function eventKeyForRef(ref) {
  if (!ref) return null;
  if (ref.kind === "commit") return "commit";
  if (ref.kind === "pr") {
    if (ref.state === "merged") return "prMerged";
    if (ref.state === "closed") return "prClosed";
    return "prOpened";
  }
  return null;
}

// The public shape — the raw secret and token are never exposed, only the hasSecret/hasToken booleans.
function buildPublic(item) {
  if (!item) return null;
  return {
    id: item.id,
    provider: item.provider,
    repo: item.repo || null,
    baseUrl: item.baseUrl || null,
    baseBranch: item.baseBranch || null,
    branchTemplate: item.branchTemplate || null,
    projectIds: Array.isArray(item.projectIds) ? item.projectIds : [],
    statusMap: normStatusMap(item.statusMap),
    autoBranchStatus: typeof item.autoBranchStatus === "string" && item.autoBranchStatus.trim() !== "" ? item.autoBranchStatus : null,
    enabled: item.enabled !== false,
    hasSecret: !!item.secret,
    hasToken: !!item.token,
    createdAt: item.createdAt || null,
    updatedAt: item.updatedAt || null,
  };
}

// Normalizes autoBranchStatus to a status key or null for off. Not an encrypted field.
function normAutoBranchStatus(v) {
  return typeof v === "string" && v.trim() !== "" ? v : null;
}

// Internal: one raw integration including secret and token, fetched directly by orgId and id.
async function _getRawIntegration(orgId, id) {
  const { Item } = await docClient.send(new GetCommand({
    TableName: TABLE,
    Key: { PK: integPK(orgId), SK: integSK(id) },
  }));
  return Item || null;
}

// Internal: the reverse lookup used when a webhook arrives with only an integrationId and no orgId, via GSI1PK=GITINTEGRATION#<id>.
async function _getRawIntegrationById(id) {
  if (!id) return null;
  const { Items } = await docClient.send(new QueryCommand({
    TableName: TABLE,
    IndexName: GSI1,
    KeyConditionExpression: "GSI1PK = :pk",
    ExpressionAttributeValues: { ":pk": integGsiPK(id) },
    Limit: 1,
  }));
  return (Items && Items[0]) || null;
}

async function listIntegrations(orgId) {
  const { Items } = await docClient.send(new QueryCommand({
    TableName: TABLE,
    KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
    ExpressionAttributeValues: {
      ":pk": integPK(orgId),
      ":sk": "INTEGRATION#",
    },
  }));
  return (Items || []).map(buildPublic);
}

async function getIntegration(orgId, id) {
  const item = await _getRawIntegration(orgId, id);
  return buildPublic(item);
}

async function createIntegration(orgId, input = {}) {
  const provider = assertProvider(input.provider);
  const id = uuid();
  const ts = nowIso();
  const item = {
    PK: integPK(orgId),
    SK: integSK(id),
    GSI1PK: integGsiPK(id),
    GSI1SK: integSK(id),
    type: "GITINTEGRATION",
    orgId,
    id,
    provider,
    repo: input.repo || null,
    baseUrl: input.baseUrl || null,
    baseBranch: input.baseBranch || null,
    branchTemplate: normBranchTemplate(input.branchTemplate),
    secret: encrypt(input.secret || null),
    token: encrypt(input.token || null),
    projectIds: normProjectIds(input.projectIds),
    statusMap: normStatusMap(input.statusMap),
    autoBranchStatus: normAutoBranchStatus(input.autoBranchStatus),
    enabled: input.enabled !== false,
    createdAt: ts,
    updatedAt: ts,
  };
  await docClient.send(new PutCommand({ TableName: TABLE, Item: item }));
  return buildPublic(item);
}

// Partial patch. An omitted (undefined) secret or token keeps the existing value; an empty string clears it.
async function updateIntegration(orgId, id, patch = {}) {
  const existing = await _getRawIntegration(orgId, id);
  if (!existing) {
    const e = new Error("git integration not found");
    e.statusCode = 404; e.errorCode = "NOT_FOUND"; throw e;
  }
  const item = { ...existing };
  if (patch.provider !== undefined) item.provider = assertProvider(patch.provider);
  if (patch.repo !== undefined) item.repo = patch.repo || null;
  if (patch.baseUrl !== undefined) item.baseUrl = patch.baseUrl || null;
  if (patch.baseBranch !== undefined) item.baseBranch = patch.baseBranch || null;
  if (patch.branchTemplate !== undefined) item.branchTemplate = normBranchTemplate(patch.branchTemplate);
  if (patch.projectIds !== undefined) item.projectIds = normProjectIds(patch.projectIds);
  if (patch.statusMap !== undefined) item.statusMap = normStatusMap(patch.statusMap);
  if (patch.autoBranchStatus !== undefined) item.autoBranchStatus = normAutoBranchStatus(patch.autoBranchStatus);
  if (patch.enabled !== undefined) item.enabled = !!patch.enabled;
  if (patch.secret !== undefined) item.secret = encrypt(patch.secret || null);
  if (patch.token !== undefined) item.token = encrypt(patch.token || null);
  // Index keys are always kept as derived values, which also repairs legacy records.
  item.PK = integPK(orgId);
  item.SK = integSK(id);
  item.GSI1PK = integGsiPK(id);
  item.GSI1SK = integSK(id);
  delete item.autoTransitionStatus; // drop the legacy single-value field, superseded by statusMap
  item.updatedAt = nowIso();
  await docClient.send(new PutCommand({ TableName: TABLE, Item: item }));
  return buildPublic(item);
}

async function deleteIntegration(orgId, id) {
  await docClient.send(new DeleteCommand({
    TableName: TABLE,
    Key: { PK: integPK(orgId), SK: integSK(id) },
  }));
}

// ── Branch creation ──

// Issue code plus title → a branch name such as FON-123-login-fix. Lowercase, hyphens and alphanumerics only,
// with a slug length cap. The template accepts {code}, {slug} and {type}; the default reproduces the original
// "<code>-<title slug>" shape, and a prefix is expressed as e.g. "feature/{code}-{slug}".
const DEFAULT_BRANCH_TEMPLATE = "{code}-{slug}";

// Normalizes branchTemplate to a template string or null for the default. Not an encrypted field.
function normBranchTemplate(v) {
  const t = typeof v === "string" ? v.trim() : "";
  return t !== "" ? t : null;
}

function slugBranchName(code, title, template, type) {
  const c = String(code || "").trim();
  const slug = String(title || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  const t = String(type || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const values = { code: c, slug, type: t };
  // Empty placeholders collapse together with the separator next to them, so a title with no ASCII
  // characters yields "DEV-12" rather than "DEV-12-".
  return String(template || DEFAULT_BRANCH_TEMPLATE)
    .replace(/\{(code|slug|type)\}/g, (_, k) => values[k])
    .replace(/-{2,}/g, "-")
    .replace(/\/{2,}/g, "/")
    .replace(/-*\/-*/g, "/")
    .replace(/^[-/]+|[-/]+$/g, "");
}

// Whether the issue already has a branch-kind GITREF, which prevents duplicate automatic branches.
async function hasBranchRef(orgId, projectId, issueId) {
  const items = await _listRawRefs(orgId, projectId, issueId);
  return items.some((r) => r.kind === "branch");
}

// Manual branch creation: getIntegration (raw) → findIssueByCode → build the name → provider.createBranch
// → store the GITREF (kind:'branch') → record a git_branch_created activity → return { name, url }.
async function createBranchForIssue(orgId, integrationId, issueCode, base) {
  const integ = await _getRawIntegration(orgId, integrationId);
  if (!integ) { const e = new Error("git integration not found"); e.statusCode = 404; e.errorCode = "NOT_FOUND"; throw e; }
  const adapter = getProvider(integ.provider);
  if (!adapter || typeof adapter.createBranch !== "function") {
    const e = new Error("provider does not support branch creation"); e.statusCode = 400; e.errorCode = "NOT_SUPPORTED"; throw e;
  }
  const found = await issueSvc.findIssueByCode(issueCode, orgId);
  if (!found) { const e = new Error("issue not found"); e.statusCode = 404; e.errorCode = "NOT_FOUND"; throw e; }
  const { projectId, id: issueId, code, title, type } = found.issue;
  const name = slugBranchName(code || issueCode, title, integ.branchTemplate, type);
  const cfg = { ...integ, token: decrypt(integ.token) }; // decrypt the token immediately before the outbound call
  const result = await adapter.createBranch(cfg, { name, base });
  const branchName = result?.name || name;
  const url = result?.url || null;
  await attachGitRef(projectId, issueId, {
    provider: integ.provider, kind: "branch", branch: branchName, url, repo: integ.repo || null,
  });
  issueSvc.recordActivity(projectId, {
    issueId, eventType: "git_branch_created",
    actor: { type: "system", name: "git" },
    after: { provider: integ.provider, branch: branchName, url },
  }).catch((err) => console.error("git_branch_created recordActivity 실패(무시):", err?.message || err));
  return { name: branchName, url };
}

// Name preview for the copy button: the same naming rules as createBranchForIssue, but with no
// token and no outbound call.
async function previewBranchName(orgId, integrationId, issueCode) {
  const integ = await _getRawIntegration(orgId, integrationId);
  if (!integ) { const e = new Error("git integration not found"); e.statusCode = 404; e.errorCode = "NOT_FOUND"; throw e; }
  const found = await issueSvc.findIssueByCode(issueCode, orgId);
  if (!found) { const e = new Error("issue not found"); e.statusCode = 404; e.errorCode = "NOT_FOUND"; throw e; }
  const { code, title, type } = found.issue;
  return slugBranchName(code || issueCode, title, integ.branchTemplate, type);
}

// Automatic branch on a status transition (best-effort). Every integration in the org that is enabled, in scope, has
// autoBranchStatus === newStatus and holds a token gets a createBranchForIssue attempt, skipped when a branch GITREF already exists. Everything is wrapped in try/catch and only logged.
// Callers fire-and-forget this so it can never block the updateIssue flow.
async function onIssueStatusChanged(orgId, projectId, issue, newStatus) {
  try {
    if (!orgId || !projectId || !issue || !newStatus) return;
    const integrations = await listIntegrations(orgId); // buildPublic shape, carrying autoBranchStatus/enabled/projectIds/hasToken
    for (const pub of integrations) {
      if (pub.enabled === false) continue;
      if (pub.autoBranchStatus !== newStatus) continue;
      if (!pub.hasToken) continue;
      const scope = normProjectIds(pub.projectIds);
      if (scope.length && !scope.includes(projectId)) continue;
      try {
        if (await hasBranchRef(orgId, projectId, issue.id)) continue; // avoid duplicates
        await createBranchForIssue(orgId, pub.id, issue.code, undefined);
      } catch (err) {
        console.error("auto branch 실패(무시):", pub.id, err?.message || err);
      }
    }
  } catch (err) {
    console.error("onIssueStatusChanged 실패(무시):", err?.message || err);
  }
}

// ── Activity recording ──

async function recordGitLinked(projectId, issueId, provider, ref, actor) {
  const refLabel = ref.kind === "pr" ? `#${ref.number}` : String(ref.sha || "").slice(0, 7);
  const params = { provider, kind: ref.kind, ref: refLabel, url: ref.url || null };

  // event sourcing (the ACTIVITY table)
  issueSvc.recordActivity(projectId, { issueId, eventType: "git_linked", actor: actor || null, after: params })
    .catch((err) => console.error("git_linked recordActivity 실패(무시):", err?.message || err));

  // inline activity, so the modal history updates immediately
  try {
    const issue = await issueSvc.getIssue(projectId, issueId);
    if (!issue) return;
    const acts = Array.isArray(issue.activities) ? [...issue.activities] : [];
    const kindKo = ref.kind === "pr" ? "PR" : (ref.kind === "commit" ? "커밋" : "브랜치");
    acts.push({
      id: `git-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      type: "git_linked",
      description: `${provider} ${kindKo} ${refLabel} 연결`,
      params,
      timestamp: nowIso(),
      user: null,
    });
    await issueSvc.updateIssueRaw(projectId, issueId, { activities: acts });
  } catch (err) {
    console.error("git_linked 인라인 activity 갱신 실패(무시):", err?.message || err);
  }
}

// ── Webhook handling (inbound) ──

// query.integrationId reverse-resolves the org-level integration for signature verification; each integration gets its own webhook URL.
// Issue code → project is resolved by prefix within integration.orgId's scope (findIssueByCode).
// An empty integration.projectIds allows the whole org; otherwise only issues in the listed projects are processed.
async function handleWebhook(providerName, integrationId, headers, rawBody) {
  const adapter = getProvider(providerName);
  if (!adapter) {
    const e = new Error(`unknown provider: ${providerName}`);
    e.statusCode = 400; e.errorCode = "PROVIDER_UNKNOWN"; throw e;
  }
  const provider = String(providerName).toLowerCase();
  // Without an integrationId the target is unknown, so this is treated as a signature failure to avoid leaking information.
  if (!integrationId) throw signatureInvalid();
  const integ = await _getRawIntegrationById(integrationId);
  if (!integ) {
    const e = new Error("git integration not found");
    e.statusCode = 404; e.errorCode = "NOT_FOUND"; throw e;
  }
  if (integ.enabled === false || !integ.secret) throw signatureInvalid();
  const secret = decrypt(integ.secret); // stored encrypted, verified in the clear
  if (!adapter.verifyWebhook(headers, rawBody, secret)) throw signatureInvalid();

  let body;
  try {
    const raw = Buffer.isBuffer(rawBody) ? rawBody.toString("utf8") : String(rawBody || "");
    body = raw ? JSON.parse(raw) : {};
  } catch {
    const e = new Error("invalid webhook body"); e.statusCode = 400; e.errorCode = "WEBHOOK_BODY_INVALID"; throw e;
  }

  const parsed = adapter.parseEvent(body, headers);
  const orgId = integ.orgId;
  const allowed = normProjectIds(integ.projectIds);
  const inScope = (projectId) => allowed.length === 0 || allowed.includes(projectId);
  const actor = { type: "system", name: "git" };
  const results = [];

  // For each ref: pull the issue code out of the text, resolve it by project prefix and, if it falls inside the projectIds scope, upsert a GITREF and record a git_linked activity.
  for (const ref of parsed.refs) {
    const text = [ref.title, ref.message, ref.branch].filter(Boolean).join("\n");
    const codes = extractIssueCodes(text);
    for (const code of codes) {
      let found;
      try { found = await issueSvc.findIssueByCode(code, orgId); } catch { found = null; }
      if (!found || !inScope(found.issue.projectId)) continue;
      const attached = await attachGitRef(found.issue.projectId, found.issue.id, {
        provider, kind: ref.kind, number: ref.number, sha: ref.sha, branch: ref.branch,
        url: ref.url, title: ref.title, state: ref.state, repo: parsed.repo || integ.repo || null,
      });
      await recordGitLinked(found.issue.projectId, found.issue.id, provider, ref, actor);
      results.push({ code, refId: attached.id });
      // Bidirectional: with a token, post the issue link back (best-effort), decrypting it immediately before the outbound call.
      if (integ.token) {
        adapter.postComment({ ...integ, token: decrypt(integ.token) }, ref, `Linked to issue ${code}`)
          .catch((err) => console.error("git postComment 실패(무시):", err?.message || err));
      }
    }
  }

  // Per-event automatic status transitions, in the style of Linear. Each ref's kind and state yield an event key, and
  // when statusMap[key] is set, the issues referenced by a closing keyword (closesIssueCodes) move to that status.
  // Only within the projectIds scope and only when the status actually changes. With several refs every event key is handled, over the union of closesIssueCodes.
  const statusMap = normStatusMap(integ.statusMap);
  const eventKeys = new Set(parsed.refs.map(eventKeyForRef).filter(Boolean));
  const closes = parsed.closesIssueCodes || [];
  for (const key of eventKeys) {
    const targetStatus = statusMap[key];
    if (!targetStatus) continue;
    for (const code of closes) {
      let found;
      try { found = await issueSvc.findIssueByCode(code, orgId); } catch { found = null; }
      if (!found || !inScope(found.issue.projectId)) continue;
      const oldData = await issueSvc.getIssue(found.issue.projectId, found.issue.id);
      if (oldData && oldData.status !== targetStatus) {
        await issueSvc.updateIssue(
          found.issue.projectId, found.issue.id,
          { status: targetStatus }, oldData, "git", actor,
        );
      }
    }
  }

  return { matched: results.length, refs: results };
}

module.exports = {
  listGitRefs,
  attachGitRef,
  deleteGitRef,
  listIntegrations,
  getIntegration,
  createIntegration,
  updateIntegration,
  deleteIntegration,
  handleWebhook,
  normStatusMap,
  eventKeyForRef,
  slugBranchName,
  previewBranchName,
  createBranchForIssue,
  onIssueStatusChanged,
};
