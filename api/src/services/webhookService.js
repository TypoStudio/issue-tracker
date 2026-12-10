// Phase 3.5: Webhooks — data access rewired to webhookRepo (dynamo/postgres via DB_BACKEND).
// dispatch is best-effort async (mutations succeed even on delivery failure). 3 backoff retries.

const crypto = require("crypto");
const { t } = require("../i18n");
const { getRepos } = require("../repositories");
const { assertSafeOutboundUrl, safeFetch } = require("../utils/outboundGuard");

// webhookRepo resolves to the dynamo or postgres implementation depending on DB_BACKEND.
const webhookRepo = () => getRepos().webhookRepo;

// getProjectOrgId is exported by issueManagerService, which requires webhookService at the top
// of its own file. A top-level require here would be circular, so this must stay a lazy require
// inside the function.
function getProjectOrgId(projectId) {
  return require("./issueManagerService").getProjectOrgId(projectId);
}

const SUPPORTED_EVENTS = [
  "issue.created", "issue.updated", "issue.deleted",
  "comment.added", "release.completed",
  "issue.linked", "issue.unlinked", "issue.unblocked",
];

function uuid() { return crypto.randomUUID(); }
function nowIso() { return new Date().toISOString(); }

function buildPublic(record) {
  if (!record) return null;
  return {
    id: record.id,
    projectId: record.projectId,
    url: record.url,
    events: record.events || [],
    enabled: record.enabled !== false,
    createdAt: record.createdAt,
    createdBy: record.createdBy || null,
    lastDeliveryAt: record.lastDeliveryAt || null,
    lastStatus: record.lastStatus || null,
  };
}

async function createWebhook(projectId, { url, events, secret }, createdBy) {
  if (!projectId) { const e = new Error(t("errors.webhook.project_id_required")); e.statusCode = 400; throw e; }
  if (!url || !/^https?:\/\//.test(url)) { const e = new Error(t("errors.webhook.url_invalid")); e.statusCode = 400; throw e; }
  await assertSafeOutboundUrl(url); // SSRF: block internal-network targets at creation time
  const evList = Array.isArray(events) ? events : [];
  const invalid = evList.filter(ev => !SUPPORTED_EVENTS.includes(ev));
  if (!evList.length) { const e = new Error(t("errors.webhook.events_required")); e.statusCode = 400; throw e; }
  if (invalid.length) { const e = new Error(t("errors.webhook.events_invalid", undefined, { events: invalid.join(", ") })); e.statusCode = 400; throw e; }

  const orgId = await getProjectOrgId(projectId);
  const id = uuid();
  const finalSecret = secret && String(secret).length >= 8 ? String(secret) : crypto.randomBytes(24).toString("hex");
  const domain = {
    id, projectId, url, events: evList, secret: finalSecret,
    enabled: true,
    createdAt: nowIso(),
    createdBy: createdBy || null,
    type: "WEBHOOK",
  };
  const saved = await webhookRepo().create(orgId, projectId, domain);
  // secret is exposed in the create response only
  return { ...buildPublic(saved), secret: finalSecret };
}

async function listWebhooks(projectId) {
  const orgId = await getProjectOrgId(projectId);
  const items = await webhookRepo().listByProject(orgId, projectId);
  return items.map(buildPublic);
}

async function deleteWebhook(projectId, id) {
  const orgId = await getProjectOrgId(projectId);
  await webhookRepo().delete(orgId, projectId, id);
}

// dispatch needs the secret to sign the HTTP request, so this returns the raw domain object
// rather than going through buildPublic. The repo returns a domain object with PK/SK stripped
// but the secret intact.
async function getWebhooksForEvent(projectId, eventType) {
  const orgId = await getProjectOrgId(projectId);
  const items = await webhookRepo().listByProject(orgId, projectId);
  return items.filter(w => w.enabled !== false && Array.isArray(w.events) && w.events.includes(eventType));
}

function sign(secret, body) {
  return "sha256=" + crypto.createHmac("sha256", secret).update(body).digest("hex");
}

async function deliverOnce(webhook, payloadBody) {
  const headers = {
    "Content-Type": "application/json",
    "X-Signature": sign(webhook.secret, payloadBody),
    "X-Webhook-Id": webhook.id,
    "X-Event-Type": payloadBody && JSON.parse(payloadBody).type || "",
  };
  // Uses Node 18+ global fetch. timeout 5s.
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 5000);
  try {
    // SSRF: validate the URL and follow redirects manually (re-validating every hop)
    const res = await safeFetch(webhook.url, { method: "POST", headers, body: payloadBody, signal: ac.signal });
    return { ok: res.ok, status: res.status };
  } finally {
    clearTimeout(timer);
  }
}

async function dispatch(projectId, eventType, data, actor) {
  if (!projectId || !eventType) return;
  // Also forward the same event to the org-scoped multi-project trigger service (separate path, fire-and-forget)
  require("./issueManagerService").getProjectOrgId(projectId)
    .then(orgId => orgId && require("./triggerService").dispatch(orgId, projectId, eventType, data, actor))
    .catch(err => console.error("trigger dispatch 실패(무시):", err?.message || err));
  // Option to disable legacy project webhook dispatch — prevents duplicate chat notifications etc. in local dev.
  if (String(process.env.DISABLE_LEGACY_WEBHOOK_DISPATCH || "").toLowerCase() === "true") {
    return;
  }
  let webhooks;
  try {
    webhooks = await getWebhooksForEvent(projectId, eventType);
  } catch (err) {
    console.error("webhook lookup 실패(무시):", err?.message || err);
    return;
  }
  if (!webhooks.length) return;

  const payload = {
    id: uuid(),
    type: eventType,
    occurredAt: nowIso(),
    projectId,
    actor: actor || null,
    data: data || null,
  };
  const body = JSON.stringify(payload);

  for (const wh of webhooks) {
    // Async fire-and-forget. Callers need not await.
    (async () => {
      const delays = [0, 1000, 2000, 4000];
      let attempt = 0;
      let lastError = null;
      let lastStatus = null;
      while (attempt < delays.length) {
        if (delays[attempt] > 0) await new Promise(r => setTimeout(r, delays[attempt]));
        try {
          const result = await deliverOnce(wh, body);
          lastStatus = result.status;
          if (result.ok) break;
        } catch (err) {
          lastError = err?.message || String(err);
        }
        attempt++;
      }
      // Record last delivery status (best effort). wh.orgId is set by the repo on all backends.
      try {
        await webhookRepo().update(wh.orgId, projectId, wh.id, {
          lastDeliveryAt: nowIso(),
          lastStatus: lastError ? `error:${lastError}` : `${lastStatus || "?"}`,
        });
      } catch { /* ignore */ }
    })().catch(err => console.error("webhook dispatch 실패(무시):", err?.message || err));
  }
}

module.exports = {
  SUPPORTED_EVENTS,
  createWebhook,
  listWebhooks,
  deleteWebhook,
  dispatch,
  sign, // for tests
};
