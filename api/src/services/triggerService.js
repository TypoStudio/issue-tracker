// triggerService — multi-tenant, org-scoped triggers.
//
//   - trigger record PK: ORG#<orgId>#GLOBAL#TRIGGER
//   - delivery log PK:   ORG#<orgId>#TRIGGER#<id>
//   - the SK scheme (TRIGGER#<id>, DELIVERY#<ts>#<id>), event matching, filters, adapters and retries.
// orgId is the first argument of every data function.
//
// Storage: the issue-tracker-issues table, the same physical table V1 used.
//   - Trigger record: PK=ORG#<orgId>#GLOBAL#TRIGGER, SK=TRIGGER#<id>
//   - Delivery log:   PK=ORG#<orgId>#TRIGGER#<id>,    SK=DELIVERY#<isoTs>#<deliveryId>  (TTL 7 days)
//
// triggerAdapters and triggerFilter are org-agnostic pure logic with no database access of their own, so they are reused unchanged.

const crypto = require("crypto");
const { getRepos } = require("../repositories");
const adapters = require("./triggerAdapters");
const emailAdapter = require("./triggerAdapters/email");
const { matchesFilter } = require("./triggerFilter");
const { t } = require("../i18n");
const { assertSafeOutboundUrl, safeFetch } = require("../utils/outboundGuard");

// Data access for the TRIGGER and DELIVERY records is delegated to triggerRepo (backend abstraction).
// Resolved per call through the registry rather than captured at load, so swapping the backend —
// and installing an in-memory one under test — is actually observed here.
const triggerRepo = new Proxy({}, {
  get: (_t, method) => (...args) => require("../repositories").getRepos().triggerRepo[method](...args),
});

const CACHE_TTL_MS = 60 * 1000;
const RATE_LIMIT_PER_MIN = Math.max(1, Number(process.env.TRIGGER_RATE_LIMIT_PER_MIN) || 60);

const SUPPORTED_EVENTS = [
  "issue.created", "issue.updated", "issue.deleted",
  "comment.added", "release.created", "release.updated", "release.completed", "release.deleted",
  "issue.linked", "issue.unlinked", "issue.unblocked",
  "attachment.added", "attachment.removed",
  // AIW-6-7: agent findings reuse this machinery rather than growing a second notification path.
  // A risk report and an issue update reach the same channels, with the same filters, configured
  // on the same screen — which is the only way a team ends up actually seeing them.
  //
  // Note what this does NOT provide: nothing here runs on a timer. Firing these periodically
  // needs a scheduler (EventBridge on Lambda, cron against the API on self-host), which is
  // separate infrastructure. This is the seam it plugs into, not the scheduler itself.
  "agent.risk_detected", "agent.report_ready",
];

const SUPPORTED_FORMATS = adapters.listFormats();

// Delivery kinds the settings screen offers. "notification" is a legacy value kept for old records.
// "agent" does not deliver anywhere: it parks a job in its owner's queue for a desktop to take
// (docs/design-personal-triggers.md §3). It is only ever valid on a personal trigger.
const SUPPORTED_KINDS = ["webhook", "email", "agent"];

// The permission modes a personal trigger may run its agent under. The wording of what each one
// actually does lives in the app's own help text — the settings screen shows it verbatim, because
// the earliest version of this design read `dontAsk` as "shell included" and it is not.
const AGENT_PERMISSION_MODES = ["plan", "acceptEdits", "dontAsk", "bypassPermissions"];

// A trigger fires on issue events or on release events, never both: the owner condition differs
// (a release has no assignee to compare against) and the prompt variables differ.
function subjectKindOf(events) {
  const evs = Array.isArray(events) ? events : [];
  return evs.some(e => String(e).startsWith("release.")) ? "release" : "issue";
}

// Loose address check — enough to catch typos without rejecting valid exotic addresses.
const EMAIL_RE = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;
const BODY_FORMATS = ["html", "text"];

function normKind(kind) {
  if (kind === "email") return "email";
  if (kind === "agent") return "agent";
  if (kind === "notification") return "notification";
  return "webhook";
}

function uuid() { return crypto.randomUUID(); }
function nowIso() { return new Date().toISOString(); }

// ── In-memory cache, partitioned per org ──
const cacheByOrg = new Map(); // orgId → { at, items }
function invalidate(orgId) {
  if (orgId) cacheByOrg.delete(orgId);
  else cacheByOrg.clear();
}

// ── Project name lookup cache (for adapter display) ──
let projectNameCache = { at: 0, map: null };
const PROJECT_NAME_CACHE_TTL_MS = 5 * 60 * 1000;
// orgId → slug, so adapters can embed the org slug in shared links. A failure does not stop delivery; it falls back to a slug-less link.
async function resolveOrgSlug(orgId) {
  try {
    const org = await require("./orgService").getOrgById(orgId);
    return org?.slug || null;
  } catch {
    return null;
  }
}

// The org language (org.emailLang). Reuses the cached resolver in issueManagerService.
async function resolveOrgLang(orgId) {
  try {
    return await require("./issueManagerService").resolveOrgLang(orgId);
  } catch {
    return undefined;
  }
}

async function getProjectNameMap(orgId) {
  const now = Date.now();
  if (projectNameCache.map && now - projectNameCache.at < PROJECT_NAME_CACHE_TTL_MS) {
    return projectNameCache.map;
  }
  try {
    const svc = require("./issueManagerService");
    const projects = await svc.getProjects(orgId);
    const map = new Map((projects || []).map(p => [p.id, p.name || ""]));
    projectNameCache = { at: now, map };
    return map;
  } catch (err) {
    console.error("trigger projectName lookup 실패(무시):", err?.message || err);
    return projectNameCache.map || new Map();
  }
}

// ── In-memory rate limit (sliding window, N requests per trigger per minute) ──
// A per-Lambda-instance counter. A distributed deployment needs this promoted to a DynamoDB-backed counter.
const rateBuckets = new Map();
function takeRateToken(triggerId) {
  const now = Date.now();
  const cutoff = now - 60_000;
  const arr = rateBuckets.get(triggerId) || [];
  while (arr.length && arr[0] < cutoff) arr.shift();
  if (arr.length >= RATE_LIMIT_PER_MIN) {
    rateBuckets.set(triggerId, arr);
    return false;
  }
  arr.push(now);
  rateBuckets.set(triggerId, arr);
  return true;
}

async function loadAllTriggers(orgId) {
  const now = Date.now();
  const cached = cacheByOrg.get(orgId);
  if (cached && cached.items && now - cached.at < CACHE_TTL_MS) return cached.items;
  const items = await triggerRepo.list(orgId);
  cacheByOrg.set(orgId, { at: now, items });
  return items;
}

// ── Definition version (docs/design-browser-desktop-agent.md §7.3) ──

// A relay app pre-approves a (triggerId, definitionVersion) pair on the machine it may run on, so
// the version has to be what the approval is actually about: it is a content hash of the
// definition, not a counter.
//
// A counter is kept by hand and can drift out of step with the record it numbers — one write path
// forgets to bump it and an edited rule keeps running under the old consent. A hash cannot: it is
// derived from the same bytes it describes, and two deployments holding the same rule compute the
// same value, so an approval means "this definition" rather than "the fifth save of this id".
//
// Exactly the fields that decide what will run go in. `name`, `secret`, `retry`, `createdAt`,
// `lastDeliveryAt`/`lastStatus`/`lastError` are deliberately out: renaming a trigger, or its own
// delivery history moving, must not send its owner back to the approval dialog for a rule that
// did not change.
function definitionVersionOf(record) {
  const r = record || {};
  const agent = normKind(r.delivery?.kind) === "agent" ? (r.delivery.agent || {}) : null;
  const canonical = {
    enabled: r.enabled !== false,
    events: (Array.isArray(r.events) ? r.events : []).map(String).slice().sort(),
    filter: r.filter || null,
    ownerUserId: r.ownerUserId || null,
    projectIds: (Array.isArray(r.projectIds) ? r.projectIds : []).map(String).slice().sort(),
    subjectKind: r.subjectKind || subjectKindOf(r.events),
    agent: agent ? {
      continueSession: agent.continueSession !== false,
      cooldownHours: agent.cooldownHours ?? null,
      model: agent.model || null,
      permissionMode: agent.permissionMode || null,
      prompt: agent.prompt || "",
      runnerId: agent.runnerId || null,
      staleAfterHours: agent.staleAfterHours ?? null,
    } : null,
  };
  return crypto.createHash("sha256").update(stableJson(canonical)).digest("hex").slice(0, 16);
}

// Key-sorted JSON. `filter` is arbitrary user-authored JSON, so two records that differ only in the
// order their keys happened to be written must hash alike — otherwise re-saving an unchanged rule
// would revoke its approval. Array order is preserved; the two lists that must not depend on it are
// sorted by the caller.
function stableJson(value) {
  if (value === undefined) return "null";
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  return `{${Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${stableJson(value[k])}`).join(",")}}`;
}

// What a relay app compares its stored approval against. Records written before this field existed
// get one computed on read rather than an "unknown" that would make every one of them un-runnable.
// null means the trigger is gone, which the caller has to tell apart from a version mismatch.
async function getDefinitionVersion(orgId, triggerId) {
  const item = await triggerRepo.get(orgId, triggerId);
  if (!item) return null;
  return item.definitionVersion || definitionVersionOf(item);
}

// ── Public/admin response builder ──
function buildPublic(record) {
  if (!record) return null;
  return {
    id: record.id,
    name: record.name || "",
    enabled: record.enabled !== false,
    projectIds: Array.isArray(record.projectIds) ? record.projectIds : [],
    events: Array.isArray(record.events) ? record.events : [],
    filter: record.filter || null,
    // Which family the trigger belongs to. Fixed at creation: the owner condition and the prompt
    // variables both depend on it, so it is not something a later edit may flip underneath them.
    subjectKind: record.subjectKind || subjectKindOf(record.events),
    ownerUserId: record.ownerUserId || null,
    definitionVersion: record.definitionVersion || definitionVersionOf(record),
    delivery: {
      kind: normKind(record.delivery?.kind),
      url: record.delivery?.url || "",
      method: record.delivery?.method || "POST",
      format: record.delivery?.format || "tracker-v1",
      headers: maskHeaders(record.delivery?.headers || {}),
      template: record.delivery?.template || null,
      roomId: record.delivery?.roomId || null,
      email: buildPublicEmail(record.delivery?.email),
      agent: buildPublicAgent(record.delivery?.agent),
    },
    secretMasked: record.secret ? maskSecret(record.secret) : null,
    retry: record.retry || { maxAttempts: 3, backoffMs: 1000 },
    createdAt: record.createdAt,
    createdBy: record.createdBy || null,
    lastDeliveryAt: record.lastDeliveryAt || null,
    lastStatus: record.lastStatus || null,
    lastError: record.lastError || null,
  };
}

// Email delivery settings are configuration rather than secrets, so they are returned as stored.
// null when the trigger is not an email one.
function buildPublicEmail(email) {
  if (!email) return null;
  return {
    to: Array.isArray(email.to) ? email.to : [],
    cc: Array.isArray(email.cc) ? email.cc : [],
    from: email.from || "",
    subject: email.subject || "",
    bodyFormat: email.bodyFormat === "text" ? "text" : "html",
    body: email.body || "",
  };
}

// The agent block is returned as stored, prompt included. It is only ever reachable through the
// personal routes, which refuse anything the caller does not own — so the reader is the author.
function buildPublicAgent(agent) {
  if (!agent) return null;
  return {
    target: "local",
    prompt: agent.prompt || "",
    runnerId: agent.runnerId || null,
    model: agent.model || null,
    permissionMode: AGENT_PERMISSION_MODES.includes(agent.permissionMode) ? agent.permissionMode : "plan",
    cooldownHours: Number.isFinite(Number(agent.cooldownHours)) ? Number(agent.cooldownHours) : 6,
    staleAfterHours: Number.isFinite(Number(agent.staleAfterHours)) ? Number(agent.staleAfterHours) : 24,
    continueSession: agent.continueSession !== false,
  };
}

function maskSecret(s) {
  if (!s) return null;
  const str = String(s);
  if (str.length <= 6) return "•".repeat(str.length);
  return str.slice(0, 3) + "•".repeat(str.length - 6) + str.slice(-3);
}

function maskHeaders(headers) {
  // Masks sensitive header values such as Authorization.
  const out = {};
  for (const [k, v] of Object.entries(headers || {})) {
    if (/auth|token|secret|key/i.test(k)) out[k] = maskSecret(String(v));
    else out[k] = v;
  }
  return out;
}

// Accepts an array or a comma/semicolon/newline separated string of addresses.
function parseAddressList(v) {
  if (!v) return [];
  const arr = Array.isArray(v) ? v : String(v).split(/[,;\n]/);
  return arr.map(s => String(s).trim()).filter(Boolean);
}

// Email delivery settings. Recipients are required; the sender, subject and body are optional
// (an empty subject/body falls back to the adapter default at send time).
function validateEmailDelivery(email, errors) {
  const to = parseAddressList(email.to);
  const cc = parseAddressList(email.cc);
  const from = String(email.from || "").trim();
  if (!to.length) errors.push({ key: "errors.trigger.email_to_required" });
  for (const addr of [...to, ...cc, ...(from ? [from] : [])]) {
    if (!EMAIL_RE.test(addr)) errors.push({ key: "errors.trigger.invalid_email", vars: { email: addr } });
  }
  const bodyFormat = email.bodyFormat || "html";
  if (!BODY_FORMATS.includes(bodyFormat)) {
    errors.push({ key: "errors.trigger.unsupported_body_format", vars: { format: bodyFormat } });
  }
  return {
    to,
    cc,
    from,
    subject: String(email.subject || "").slice(0, 500),
    bodyFormat: BODY_FORMATS.includes(bodyFormat) ? bodyFormat : "html",
    body: typeof email.body === "string" ? email.body.slice(0, 20000) : "",
  };
}

// Agent delivery settings for a personal trigger. The prompt is bounded before substitution; the
// rendered result is bounded again in agentJobService, since the variables carry other people's text.
function validateAgentDelivery(agent, errors) {
  const prompt = typeof agent.prompt === "string" ? agent.prompt.trim() : "";
  if (!prompt) errors.push({ key: "errors.trigger.agent_prompt_required" });
  if (prompt.length > 8000) errors.push({ key: "errors.trigger.agent_prompt_too_long", vars: { max: 8000 } });
  const runnerId = String(agent.runnerId || "").trim();
  if (!runnerId) errors.push({ key: "errors.trigger.agent_runner_required" });
  const permissionMode = String(agent.permissionMode || "plan");
  if (!AGENT_PERMISSION_MODES.includes(permissionMode)) {
    errors.push({ key: "errors.trigger.agent_mode_invalid", vars: { mode: permissionMode } });
  }
  const clampHours = (v, dflt, max) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return dflt;
    return Math.min(max, Math.max(0, n));
  };
  return {
    target: "local",
    prompt: prompt.slice(0, 8000),
    runnerId,
    model: agent.model ? String(agent.model).slice(0, 200) : null,
    permissionMode: AGENT_PERMISSION_MODES.includes(permissionMode) ? permissionMode : "plan",
    // A local run costs a person's time and a working tree, so the default is deliberately far more
    // conservative than the per-minute cap the server-side deliveries get.
    cooldownHours: clampHours(agent.cooldownHours, 6, 168),
    staleAfterHours: Math.max(1, clampHours(agent.staleAfterHours, 24, 168)),
    // On by default (IST-48): a job for an issue goes into the issue's existing session on the
    // owner's computer, so the agent keeps what it already knew instead of starting over.
    continueSession: agent.continueSession !== false,
  };
}

// ── Validation ──
function validateInput(input, { partial = false } = {}) {
  const errors = [];
  const out = {};
  if (input.name !== undefined || !partial) {
    if (!input.name || typeof input.name !== "string") errors.push({ key: "errors.trigger.name_required" });
    else out.name = String(input.name).trim().slice(0, 200);
  }
  if (input.projectIds !== undefined || !partial) {
    const pids = Array.isArray(input.projectIds) ? input.projectIds : [];
    out.projectIds = pids.map(p => String(p)).filter(Boolean);
  }
  if (input.events !== undefined || !partial) {
    const evs = Array.isArray(input.events) ? input.events : [];
    if (!evs.length) errors.push({ key: "errors.trigger.events_empty" });
    const invalid = evs.filter(ev => !SUPPORTED_EVENTS.includes(ev));
    if (invalid.length) errors.push({ key: "errors.trigger.unsupported_events", vars: { events: invalid.join(", ") } });
    out.events = evs;
  }
  if (input.delivery !== undefined || !partial) {
    const d = input.delivery || {};
    const kind = normKind(d.kind);
    if (kind === "agent") {
      out.delivery = { kind: "agent", agent: validateAgentDelivery(d.agent || {}, errors) };
    } else if (kind === "email") {
      out.delivery = { kind: "email", email: validateEmailDelivery(d.email || {}, errors) };
    } else {
      const url = String(d.url || "").trim();
      if (!/^https?:\/\//.test(url)) errors.push({ key: "errors.trigger.invalid_url" });
      const format = d.format || "tracker-v1";
      if (!SUPPORTED_FORMATS.includes(format)) errors.push({ key: "errors.trigger.unsupported_format", vars: { format } });
      // The chatto format requires a room_id, the target of the ConnectRPC CreateMessage.
      const roomId = typeof d.roomId === "string" ? d.roomId.trim() : "";
      if (format === "chatto" && !roomId) errors.push({ key: "errors.trigger.chatto_room_required" });
      out.delivery = {
        kind,
        url,
        method: d.method === "PUT" ? "PUT" : "POST",
        format,
        headers: d.headers && typeof d.headers === "object" ? d.headers : {},
        template: typeof d.template === "string" ? d.template : null,
        roomId: roomId || null,
      };
    }
  }
  if (input.filter !== undefined) out.filter = input.filter || null;
  if (input.enabled !== undefined) out.enabled = !!input.enabled;
  if (input.retry !== undefined) {
    const r = input.retry || {};
    out.retry = {
      maxAttempts: Math.min(10, Math.max(1, Number(r.maxAttempts) || 3)),
      backoffMs: Math.min(60000, Math.max(0, Number(r.backoffMs) || 1000)),
    };
  }

  if (errors.length) {
    const e = new Error("errors.trigger.validation_failed");
    e.messageKeys = errors;
    e.statusCode = 400;
    e.errorCode = "TRIGGER_VALIDATION_FAILED";
    throw e;
  }
  return out;
}

// ── Outbound host validation ──
// The baseline is the SSRF guard, which blocks internal networks and fails closed. When TRIGGER_ALLOWED_HOSTS
// is set it narrows things further through that allowlist, preserving the previous behavior. A parse failure or a blocked range throws.
async function assertHostAllowed(url) {
  await assertSafeOutboundUrl(url); // blocks internal networks, failing closed
  const raw = process.env.TRIGGER_ALLOWED_HOSTS;
  if (!raw) return;
  const host = new URL(url).hostname;
  const allowed = raw.split(/[,\s]+/).map(s => s.trim()).filter(Boolean);
  if (!allowed.some(a => host === a || host.endsWith("." + a))) {
    const e = new Error(t("errors.trigger.host_not_allowed", undefined, { host }));
    e.statusCode = 400;
    throw e;
  }
}

// ── CRUD ──
async function createTrigger(orgId, input, createdBy, { ownerUserId = null } = {}) {
  const v = validateInput(input || {}, { partial: false });
  if (v.delivery.kind === "agent" && !ownerUserId) {
    const e = new Error(t("errors.trigger.agent_requires_owner"));
    e.statusCode = 400; e.errorCode = "TRIGGER_AGENT_REQUIRES_OWNER"; throw e;
  }
  // Email and agent deliveries never leave through an operator-supplied URL, so the outbound guard
  // does not apply to either.
  if (v.delivery.kind === "webhook" || v.delivery.kind === "notification") await assertHostAllowed(v.delivery.url);
  const id = uuid();
  // An agent trigger signs nothing and calls nothing, so it has no secret to leak.
  const finalSecret = v.delivery.kind === "agent"
    ? null
    : (input?.secret && String(input.secret).length >= 8
      ? String(input.secret)
      : crypto.randomBytes(24).toString("hex"));

  const trigger = {
    id,
    name: v.name,
    enabled: input?.enabled !== false,
    projectIds: v.projectIds,
    events: v.events,
    subjectKind: subjectKindOf(v.events),
    ownerUserId: ownerUserId || null,
    filter: v.filter || null,
    delivery: v.delivery,
    secret: finalSecret,
    retry: v.retry || { maxAttempts: 3, backoffMs: 1000 },
    createdAt: nowIso(),
    createdBy: createdBy || null,
  };
  trigger.definitionVersion = definitionVersionOf(trigger);
  const saved = await triggerRepo.create(orgId, trigger);
  invalidate(orgId);
  // secret is exposed in the create response only
  return finalSecret ? { ...buildPublic(saved), secret: finalSecret } : buildPublic(saved);
}

// Personal triggers share the org partition (so dispatch keeps one cache), which means every
// org-facing read has to exclude them explicitly. A personal prompt contains local paths and
// instructions for its owner's machine; a master reviewing the organisation's integrations has no
// business reading one. What is auditable is the delivery history — that a job fired, under which
// mode — not the text.
function isPersonal(record) {
  return !!(record && record.ownerUserId);
}

// The org routes reach records by id (single fetch, /secret, update, delete, /deliveries, /test),
// so filtering the list alone would leave every one of those open. A personal record answers 404
// rather than 403: whether it exists is not the asker's business either.
async function getOrgOwned(orgId, id) {
  const item = await triggerRepo.get(orgId, id);
  if (!item || isPersonal(item)) {
    const e = new Error(t("errors.trigger.not_found")); e.statusCode = 404; e.errorCode = "TRIGGER_NOT_FOUND"; throw e;
  }
  return item;
}

async function getOwned(orgId, id, ownerUserId) {
  const item = await triggerRepo.get(orgId, id);
  if (!item || item.ownerUserId !== ownerUserId) {
    const e = new Error(t("errors.trigger.not_found")); e.statusCode = 404; e.errorCode = "TRIGGER_NOT_FOUND"; throw e;
  }
  return item;
}

async function listTriggers(orgId) {
  const items = await loadAllTriggers(orgId);
  return items.filter(it => !isPersonal(it)).map(buildPublic);
}

async function getTrigger(orgId, id) {
  const item = await triggerRepo.get(orgId, id);
  return item && !isPersonal(item) ? buildPublic(item) : null;
}

async function getTriggerSecret(orgId, id) {
  const item = await getOrgOwned(orgId, id);
  return item.secret || null;
}

async function updateTrigger(orgId, id, input) {
  const existing = await getOrgOwned(orgId, id);
  const v = validateInput(input || {}, { partial: true });
  if (v.delivery?.kind !== "email" && v.delivery?.url) await assertHostAllowed(v.delivery.url);

  // delivery is deep-merged so a partial update keeps the existing values; everything else is a shallow patch.
  const patch = { ...v };
  if (v.delivery) patch.delivery = { ...existing.delivery, ...v.delivery };
  // Computed from the merged record, never from the patch: a patch carries only what was sent, and
  // a version hashed over that alone would change every time a different subset was submitted.
  patch.definitionVersion = definitionVersionOf({ ...existing, ...patch });
  const updated = await triggerRepo.update(orgId, id, patch);
  invalidate(orgId);
  return buildPublic(updated);
}

async function deleteTrigger(orgId, id) {
  await getOrgOwned(orgId, id);
  await triggerRepo.delete(orgId, id);
  invalidate(orgId);
}

// ── Personal triggers (docs/design-personal-triggers.md §1) ──

async function listMyTriggers(orgId, ownerUserId) {
  const items = await loadAllTriggers(orgId);
  return items.filter(it => it.ownerUserId === ownerUserId).map(buildPublic);
}

async function getMyTrigger(orgId, ownerUserId, id) {
  return buildPublic(await getOwned(orgId, id, ownerUserId));
}

async function createMyTrigger(orgId, ownerUserId, input) {
  return createTrigger(orgId, input, ownerUserId, { ownerUserId });
}

async function updateMyTrigger(orgId, ownerUserId, id, input) {
  const existing = await getOwned(orgId, id, ownerUserId);
  const v = validateInput(input || {}, { partial: true });
  if (v.delivery?.kind === "webhook" && v.delivery?.url) await assertHostAllowed(v.delivery.url);
  const patch = { ...v };
  if (v.delivery) patch.delivery = { ...existing.delivery, ...v.delivery };
  // subjectKind is fixed at creation. An issue trigger that quietly became a release trigger would
  // keep an owner condition that can never match, and fail silently for good.
  if (v.events && subjectKindOf(v.events) !== (existing.subjectKind || subjectKindOf(existing.events))) {
    const e = new Error(t("errors.trigger.subject_kind_immutable"));
    e.statusCode = 400; e.errorCode = "TRIGGER_SUBJECT_KIND_IMMUTABLE"; throw e;
  }
  delete patch.ownerUserId;
  // Same as the org path: hashed over the merged record, so the version an app approved changes
  // exactly when the rule it approved changes.
  patch.definitionVersion = definitionVersionOf({ ...existing, ...patch });
  const updated = await triggerRepo.update(orgId, id, patch);
  invalidate(orgId);
  return buildPublic(updated);
}

async function deleteMyTrigger(orgId, ownerUserId, id) {
  await getOwned(orgId, id, ownerUserId);
  await triggerRepo.delete(orgId, id);
  invalidate(orgId);
}

async function listMyDeliveries(orgId, ownerUserId, id, opts) {
  await getOwned(orgId, id, ownerUserId);
  return listDeliveries(orgId, id, opts);
}

// ── Delivery log ──
async function appendDeliveryLog(orgId, triggerId, log) {
  try {
    await triggerRepo.recordDelivery(orgId, triggerId, log);
  } catch (err) {
    console.error("delivery log 기록 실패(무시):", err?.message || err);
  }
}

async function listDeliveries(orgId, triggerId, { limit = 20 } = {}) {
  const items = await triggerRepo.listDeliveries(orgId, triggerId, { limit });
  return items.map(it => ({
    id: it.id,
    triggerId: it.triggerId,
    projectId: it.projectId || null,
    subjectCode: it.subjectCode || null,
    subjectTitle: it.subjectTitle || null,
    eventType: it.eventType || null,
    status: it.status,
    statusCode: it.statusCode || null,
    attempts: it.attempts || 1,
    error: it.error || null,
    responseSnippet: it.responseSnippet || null,
    ts: it.ts,
  }));
}

// ── Dispatch ──
// Delivery-log subject: which issue/release the fire was about. Without it the history only
// shows event type + project, so a row cannot be traced back to the record that caused it.
function subjectOf(payload) {
  const d = (payload && payload.data) || {};
  const code = d.issue?.code || d.code || d.release?.code || d.releaseCode || "";
  const title = d.issue?.title || d.title || d.release?.name || d.release?.title || "";
  return {
    subjectCode: code ? String(code) : null,
    subjectTitle: title ? String(title).slice(0, 200) : null,
  };
}

// Enabled + event + project. Everything that can be decided without the payload, so dispatch can
// skip its lookups when no trigger is in scope.
function matchesScope(trigger, projectId, eventType) {
  if (trigger.enabled === false) return false;
  if (!Array.isArray(trigger.events) || !trigger.events.includes(eventType)) return false;
  const pids = Array.isArray(trigger.projectIds) ? trigger.projectIds : [];
  if (pids.length > 0 && !pids.includes(projectId)) return false;
  return true;
}

function shouldFire(trigger, projectId, eventType, payload) {
  if (!matchesScope(trigger, projectId, eventType)) return false;
  const f = effectiveFilter(trigger);
  if (f) return matchesFilter(payload, f);
  return true;
}

// Trigger event → the org mail template that renders it. Every event has a template keyed by its
// own name; comment.added is the exception, since the comment mail already exists for personal
// notifications and both should look the same.
const ORG_MAIL_TEMPLATE_ALIAS = { "comment.added": "issue.commented" };
function orgMailTemplateKey(eventType) {
  const alias = ORG_MAIL_TEMPLATE_ALIAS[eventType];
  if (alias) return alias;
  const { TEMPLATES } = require("./emailTemplateDefaults");
  return TEMPLATES[eventType] ? eventType : null;
}

// Renders the org's own mail template for this event, or null when the event has no template.
// Its variables are the notification ones ({{issueCode}}, {{message}}, {{detailBlock}}…), filled
// from the trigger payload so one body serves both the personal mail and the trigger mail.
async function renderOrgMailTemplate(orgId, eventType, payload) {
  const key = orgMailTemplateKey(eventType);
  if (!key || !orgId) return null;
  try {
    const x = emailAdapter.extrasOf(eventType, payload);
    // comment.added carries the comment text as contentPreview — the same body the personal mail
    // shows. Other events pass whatever summary text they dispatched, if any.
    const detail = x.contentPreview || x.summary || x.message || "";
    const lang = payload?.orgLang || undefined;
    // Only the two templates shared with the personal notifications use {{message}}; the
    // trigger-only ones say what happened in their subject instead.
    const messageKey = eventType === "comment.added" ? "notify.center.commented"
      : eventType === "issue.updated" ? "notify.trigger.updated" : null;
    const vars = {
      actorName: x.actorName || "",
      issueCode: x.code || "",
      issueTitle: x.title || "",
      issueLink: x.link || "",
      projectName: x.projectName || payload?.projectName || "",
      occurredAt: payload?.occurredAt || "",
      message: messageKey ? t(messageKey, lang, { by: x.actorName || "", code: x.code || "", title: x.title || "" }) : "",
      detail,
      detailBlock: detail
        ? `<div style="white-space:pre-wrap;background:#f6f8fa;border:1px solid #e5e7eb;border-radius:6px;padding:10px 12px;margin:8px 0;color:#374151;">${emailAdapter.escapeHtml(detail)}</div>`
        : "",
    };
    return await require("./emailTemplateService").renderTemplate(orgId, key, lang, vars);
  } catch (err) {
    // A template that fails to resolve must not stop the delivery — fall back to the adapter body.
    console.warn("[trigger] org mail template render 실패(무시):", err?.message || err);
    return null;
  }
}

// Email delivery. Mirrors the webhook return shape so the retry loop and the delivery log stay
// shared: status 200 on a sent mail, and a throw (retried, then logged) when no transport is configured.
async function deliverEmailOnce(orgId, trigger, eventType, payload) {
  const cfg = trigger?.delivery?.email || {};
  // The org template only stands in for the built-in default; a subject or body written on the
  // trigger is more specific and keeps priority.
  const orgTemplate = (!cfg.subject && !cfg.body)
    ? await renderOrgMailTemplate(orgId, eventType, payload)
    : null;
  const mail = emailAdapter.render(eventType, payload, trigger, orgTemplate);
  // No recipients — nothing to send, and retrying will not change that.
  if (!mail) return { skipped: true, reason: "no recipients configured" };
  const { sendMail } = require("./emailService");
  const res = await sendMail(mail);
  if (res.delivered === false) {
    throw new Error("mail transport is not configured");
  }
  return { ok: true, status: 200, snippet: res.messageId ? `messageId ${res.messageId}` : res.transport };
}

async function deliverOnce(orgId, trigger, eventType, payload) {
  if (normKind(trigger?.delivery?.kind) === "email") return deliverEmailOnce(orgId, trigger, eventType, payload);
  const adapter = adapters.getAdapter(trigger?.delivery?.format || "tracker-v1");
  // A null from the adapter means there is nothing to send, so delivery is skipped and it is not retried.
  const rendered = adapter.render(eventType, payload, trigger);
  if (!rendered) return { skipped: true };
  const { body, headers } = rendered;
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), 8000);
  try {
    // SSRF: validate the URL and follow redirects manually, re-validating at every hop
    const res = await safeFetch(trigger.delivery.url, {
      method: trigger.delivery.method || "POST",
      headers,
      body,
      signal: ac.signal,
    });
    // The response body is never stored or exposed, so nothing internal leaks out. Only its size is recorded.
    let snippet = "";
    try {
      const txt = await res.text();
      snippet = txt ? `${Buffer.byteLength(txt)} bytes` : "";
    } catch { /* ignore */ }
    return { ok: res.ok, status: res.status, snippet };
  } finally {
    clearTimeout(t);
  }
}

async function fireTrigger(orgId, trigger, eventType, payload) {
  const subject = subjectOf(payload);
  const retry = trigger.retry || { maxAttempts: 3, backoffMs: 1000 };
  const max = Math.max(1, retry.maxAttempts);
  const base = Math.max(0, retry.backoffMs);
  let attempt = 0;
  let lastStatus = null;
  let lastError = null;
  let lastSnippet = null;
  while (attempt < max) {
    if (attempt > 0) await new Promise(r => setTimeout(r, base * Math.pow(2, attempt - 1)));
    try {
      const res = await deliverOnce(orgId, trigger, eventType, payload);
      if (res.skipped) {
        await appendDeliveryLog(orgId, trigger.id, {
          id: uuid(),
          projectId: payload?.projectId || null,
          ...subject,
          eventType,
          status: "skipped",
          statusCode: null,
          attempts: attempt + 1,
          error: res.reason || "no issue code or title — empty notification suppressed",
        });
        return { ok: true, skipped: true, attempts: attempt + 1 };
      }
      lastStatus = res.status;
      lastSnippet = res.snippet;
      if (res.ok) {
        await appendDeliveryLog(orgId, trigger.id, {
          id: uuid(),
          projectId: payload?.projectId || null,
          ...subject,
          eventType,
          status: "ok",
          statusCode: res.status,
          attempts: attempt + 1,
          responseSnippet: res.snippet || null,
        });
        await touchTrigger(orgId, trigger.id, `${res.status}`, null);
        return { ok: true, attempts: attempt + 1, status: res.status };
      }
    } catch (err) {
      lastError = err?.message || String(err);
    }
    attempt++;
  }
  await appendDeliveryLog(orgId, trigger.id, {
    id: uuid(),
    projectId: payload?.projectId || null,
    ...subject,
    eventType,
    status: "error",
    statusCode: lastStatus,
    attempts: attempt,
    error: lastError,
    responseSnippet: lastSnippet,
  });
  await touchTrigger(orgId, trigger.id, lastError ? `error:${lastError}` : `${lastStatus || "?"}`, lastError);
  return { ok: false, attempts: attempt, status: lastStatus, error: lastError };
}

async function touchTrigger(orgId, id, status, error) {
  try {
    await triggerRepo.touch(orgId, id, { status, error });
    invalidate(orgId);
  } catch { /* ignore */ }
}

// The condition a personal trigger actually runs under, assembled at match time rather than baked
// into the saved filter (docs/design-personal-triggers.md §1.1).
//
// Computing it here rather than storing it wrapped means a hand-written PATCH cannot strip it, and
// the saved filter stays the thing the owner wrote — so the form can round-trip it.
//
// Issue events: the owner must be an assignee. That is the whole condition, and it does not go
// stale. Release events have no assignee to compare against; their guard is the owner's *current*
// project access, which is checked in agentJobService before any subject is read or logged. A
// project list frozen into the filter at save time would silently stop matching the day the owner
// gained a project.
function effectiveFilter(trigger) {
  const own = trigger.filter || null;
  if (!trigger.ownerUserId) return own;
  const kind = trigger.subjectKind || subjectKindOf(trigger.events);
  if (kind === "release") return own;
  const guard = { "issue.assigneeIds": { $contains: trigger.ownerUserId } };
  return own ? { all: [guard, own] } : guard;
}

async function dispatch(orgId, projectId, eventType, data, actor) {
  if (!orgId || !projectId || !eventType) return;
  let triggers;
  try {
    triggers = await loadAllTriggers(orgId);
  } catch (err) {
    console.error("trigger lookup 실패(무시):", err?.message || err);
    return;
  }
  if (!triggers.length) return;
  // Narrow by event and project first — the lookups below are pointless when nothing is in scope.
  const candidates = triggers.filter(t => matchesScope(t, projectId, eventType));
  if (!candidates.length) return;

  // projectName lookup (enrichment for adapter display)
  const projectName = (await getProjectNameMap(orgId)).get(projectId) || "";
  const orgSlug = await resolveOrgSlug(orgId);
  // Triggers go to a channel, so there is no recipient-level personal setting — they render in
  // the org language.
  const orgLang = await resolveOrgLang(orgId);

  // Enrich issue context — ensures adapters can display consistently even when code/title is absent from the dispatch call.
  // If data only contains issueId, fetch the issue via a single GetItem and inject code/title.
  //
  // Filters are the second reason to fetch: dispatchers pass only code/title/status, so a filter on
  // priority, type, tags or assignee has nothing to match against unless the issue is loaded here.
  // The fetch therefore also runs when any in-scope trigger has a filter.
  const anyFilter = candidates.some(t => effectiveFilter(t));
  let issueExtra = null;
  if (data && typeof data === "object") {
    const issueIdHint = data.issueId || data.issue?.id;
    const hasCode = data.code || data.issue?.code;
    const hasTitle = data.title || data.issue?.title;
    if (issueIdHint && (anyFilter || !hasCode || !hasTitle)) {
      try {
        const svc = require("./issueManagerService");
        const issue = await svc.getIssue(projectId, issueIdHint);
        if (issue) {
          issueExtra = {
            id: issueIdHint,
            code: issue.code || null,
            title: issue.title || null,
            projectId,
            // Raw option keys (not display labels) — filters compare against the stored values.
            status: issue.status ?? null,
            priority: issue.priority ?? null,
            type: issue.type ?? null,
            tags: Array.isArray(issue.tags) ? issue.tags : [],
            assigneeId: issue.assigneeId ?? null,
            assigneeIds: Array.isArray(issue.assigneeIds)
              ? issue.assigneeIds
              : (issue.assigneeId ? [issue.assigneeId] : []),
          };
        }
      } catch (err) {
        console.error("trigger issue context 보강 실패(무시):", err?.message || err);
      }
    }
  }

  // Release enrichment (§5). The dispatchers only pass releaseId/code/title, which is not enough to
  // write a condition on ("when this release starts") or a prompt ("deploy these issues"). Loaded
  // only for release events, and only when something in scope actually needs it.
  let releaseExtra = null;
  if (String(eventType).startsWith("release.") && data && typeof data === "object") {
    const releaseId = data.releaseId || data.release?.id;
    if (releaseId) {
      try {
        const svc = require("./issueManagerService");
        const release = await svc.getRelease(projectId, releaseId);
        if (release) {
          // Same approach completeRelease takes: read the project's issues and keep the linked
          // ones. It is a per-project read, but only release events pay it.
          const all = await svc.getIssuesByProject(projectId);
          releaseExtra = {
            id: releaseId,
            code: release.code || null,
            title: release.title || null,
            status: release.status ?? null,
            scheduledDate: release.scheduledDate ?? null,
            isPublic: release.isPublic === true,
            issues: (all || [])
              .filter(i => i.releaseId === releaseId)
              .map(i => ({ id: i.id, code: i.code, title: i.title, status: i.status })),
          };
        }
      } catch (err) {
        console.error("trigger release context 보강 실패(무시):", err?.message || err);
      }
    }
  }

  const enrichedData = data && typeof data === "object"
    ? {
        ...data,
        projectName: data.projectName || projectName,
        ...(issueExtra ? {
          code: data.code || issueExtra.code,
          title: data.title || issueExtra.title,
          issue: { ...issueExtra, ...(data.issue || {}) },
        } : {}),
        ...(releaseExtra ? { release: { ...releaseExtra, ...(data.release || {}) } } : {}),
      }
    : { projectName };

  const payload = {
    id: uuid(),
    type: eventType,
    occurredAt: nowIso(),
    projectId,
    projectName,
    orgSlug,
    orgLang,
    actor: actor || null,
    data: enrichedData,
  };
  const matched = candidates.filter(t => {
    // §2: the loop guard is "not this trigger again", not "no trigger at all". A chain where A's
    // agent moves an issue to review and B picks it up is the design; A re-firing on its own write
    // is not. Depth is capped separately, in agentJobService.
    if (actor && actor.triggerId && actor.triggerId === t.id) return false;
    const f = effectiveFilter(t);
    return !f || matchesFilter(payload, f);
  });
  for (const trig of matched) {
    if (normKind(trig.delivery?.kind) === "agent") {
      enqueueAgentJob(orgId, trig, eventType, payload, actor).catch(err => {
        console.error("agent job enqueue 실패(무시):", err?.message || err);
      });
      continue;
    }
    if (!takeRateToken(trig.id)) {
      // Rate limit exceeded — log only, skip fire
      appendDeliveryLog(orgId, trig.id, {
        id: uuid(),
        projectId,
        ...subjectOf(payload),
        eventType,
        status: "rate_limited",
        attempts: 0,
        error: `Exceeded ${RATE_LIMIT_PER_MIN} requests per minute`,
      }).catch(() => { /* ignore */ });
      continue;
    }
    fireTrigger(orgId, trig, eventType, payload).catch(err => {
      console.error("trigger fire 실패(무시):", err?.message || err);
    });
  }
}

// An agent trigger's "delivery" is a row in its owner's queue. The history it writes is the same
// history a webhook writes, so the settings screen shows both the same way.
//
// The subject (issue/release code and title) is recorded only when the owner's access to it was
// actually confirmed. A refusal that happened before that check — a chain limit, an actor who is
// not the owner — must not write somebody else's issue title into a history the owner reads.
async function enqueueAgentJob(orgId, trigger, eventType, payload, actor) {
  const agentJobs = require("./agentJobService");
  let res;
  try {
    res = await agentJobs.enqueue(orgId, trigger, eventType, payload, actor);
  } catch (err) {
    res = { status: "error", reason: err?.message || String(err), accessVerified: false };
  }
  const subject = res.accessVerified ? subjectOf(payload) : { subjectCode: null, subjectTitle: null };
  const status = res.status === "ok" ? "ok"
    : res.status === "cooldown" ? "cooldown"
    : res.status === "chain_limited" ? "chain_limited"
    : res.status === "error" ? "error"
    : "skipped";
  await appendDeliveryLog(orgId, trigger.id, {
    id: uuid(),
    projectId: payload?.projectId || null,
    ...subject,
    eventType,
    status,
    attempts: 1,
    jobId: res.jobId || null,
    error: status === "ok" ? null : (res.reason || null),
  });
  await touchTrigger(orgId, trigger.id, status, status === "ok" ? null : (res.reason || null));
  return res;
}

// ── Test fire ──
async function testFire(orgId, id, { projectId, eventType, sampleData }) {
  const raw = await getOrgOwned(orgId, id);
  const ev = SUPPORTED_EVENTS.includes(eventType) ? eventType : (raw.events?.[0] || "issue.created");
  const pid = projectId || (raw.projectIds?.[0] || "TEST");
  // Same enrichment dispatch does, so a test fire renders like the real thing.
  const projectName = (await getProjectNameMap(orgId)).get(pid) || "";
  const payload = {
    id: uuid(),
    type: ev,
    occurredAt: nowIso(),
    projectId: pid,
    projectName,
    orgSlug: await resolveOrgSlug(orgId),
    orgLang: await resolveOrgLang(orgId),
    actor: { test: true },
    data: { projectName, ...(sampleData || { issue: { code: `${pid}-0`, title: "Test fire" } }) },
  };
  return fireTrigger(orgId, raw, ev, payload);
}

// The owner's test button. It renders the prompt and gives it back — it never enqueues.
//
// Deliberately not the org test path: that one actually delivers, and an agent trigger delivering
// means an unattended session starting on somebody's laptop because they pressed "test".
async function testMyTrigger(orgId, ownerUserId, id, { projectId, issueId, releaseId } = {}) {
  const raw = await getOwned(orgId, id, ownerUserId);
  if (normKind(raw.delivery?.kind) !== "agent") {
    const e = new Error(t("errors.trigger.test_agent_only"));
    e.statusCode = 400; e.errorCode = "TRIGGER_TEST_AGENT_ONLY"; throw e;
  }
  const agentJobs = require("./agentJobService");
  return agentJobs.renderTestPrompt(orgId, ownerUserId, raw, { projectId, issueId, releaseId });
}

// Delivery history for an org trigger. Guarded so a personal record cannot be read through it.
async function listOrgDeliveries(orgId, id, opts) {
  await getOrgOwned(orgId, id);
  return listDeliveries(orgId, id, opts);
}

// Defaults used when an email trigger leaves subject/body empty (exposed to the settings screen).
const EMAIL_DEFAULTS = {
  subject: emailAdapter.DEFAULT_SUBJECT,
  html: emailAdapter.DEFAULT_HTML,
  text: emailAdapter.DEFAULT_TEXT,
};

module.exports = {
  SUPPORTED_EVENTS,
  SUPPORTED_FORMATS,
  SUPPORTED_KINDS,
  AGENT_PERMISSION_MODES,
  EMAIL_DEFAULTS,
  createTrigger,
  listTriggers,
  getTrigger,
  getTriggerSecret,
  updateTrigger,
  deleteTrigger,
  listDeliveries,
  listOrgDeliveries,
  dispatch,
  testFire,
  invalidate,
  definitionVersionOf,
  getDefinitionVersion,
  // personal triggers
  listMyTriggers,
  getMyTrigger,
  createMyTrigger,
  updateMyTrigger,
  deleteMyTrigger,
  listMyDeliveries,
  testMyTrigger,
  // for tests
  _shouldFire: shouldFire,
  _effectiveFilter: effectiveFilter,
};
