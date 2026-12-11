// Intent catalog + dispatcher
//
// Scans the intentExecutors/ directory on startup and registers modules.
// Each executor module must export:
//   intent: string
//   scope: string | string[]
//   costClass: "cheap" | "medium" | "expensive"
//   dryRunSupported: boolean
//   writes?: true            — see isWriteIntent
//   description: { what, when, returns, pitfalls? }
//   validate(params): cleaned params (or throw)
//   run({ params, req, dryRun }): result

const fs = require("fs");
const path = require("path");
const { t } = require("../i18n");

const REGISTRY = new Map();

function loadAll() {
  if (REGISTRY.size > 0) return REGISTRY;
  const dir = path.join(__dirname, "intentExecutors");
  if (!fs.existsSync(dir)) return REGISTRY;
  for (const file of fs.readdirSync(dir)) {
    if (!file.endsWith(".js")) continue;
    try {
      const mod = require(path.join(dir, file));
      if (mod && mod.intent && typeof mod.run === "function") {
        REGISTRY.set(mod.intent, mod);
      }
    } catch (err) {
      console.error(`intent executor 로드 실패 (${file}):`, err?.message || err);
    }
  }
  return REGISTRY;
}

function getCatalog() {
  loadAll();
  return [...REGISTRY.values()].map(m => ({
    intent: m.intent,
    scope: m.scope || null,
    costClass: m.costClass || "medium",
    dryRunSupported: !!m.dryRunSupported,
    writes: isWriteIntent(m.intent),
    description: m.description || null,
    inputSchema: m.inputSchema || null,
  }));
}

// The same registry rendered as model tool definitions.
//
// AIW-2-2: this is what keeps one definition instead of three. The MCP tool list and the web
// agent's tool list are both built from here, so a new executor shows up in both without being
// written down twice — and without the two drifting apart, which is the failure that made the
// original plan want a third registry.
//
// A tool description is a contract, and the model decides whether to call something from it, so
// the `when` line is folded in rather than dropped: "call this when…" is what drives the choice.
function getToolDefinitions({ scopes = null } = {}) {
  loadAll();
  return [...REGISTRY.values()]
    .filter(m => m.inputSchema)
    .filter(m => {
      if (!scopes) return true;
      const required = Array.isArray(m.scope) ? m.scope : (m.scope ? [m.scope] : []);
      return !required.length || required.some(s => scopes.includes(s));
    })
    .map(m => {
      const d = m.description || {};
      const parts = [d.what, d.when ? `사용 시점: ${d.when}` : null].filter(Boolean);
      return {
        name: m.intent,
        description: parts.join("\n") || m.intent,
        input_schema: m.inputSchema,
      };
    });
}

// Whether an intent changes something, and so must stop at a proposal wherever one is required
// (agentAskService, agentController.runIntent with a run id) and show as a change on the
// permissions screen (toolScopeService).
//
// The scope used to be the only signal — "…:write" — which holds for the issue surface. The
// operations-setup writes carry `triggers:me`, the personal-trigger scope their REST routes
// require, and that name says nothing about writing; reading it as a read would have let the chat
// install agent triggers without asking. So an executor may also declare `writes: true`. The flag
// can only make an intent stricter: a `:write` scope is a write whatever the module says.
function isWriteIntent(intentName) {
  loadAll();
  const m = REGISTRY.get(intentName);
  if (!m) return false;
  const scopes = Array.isArray(m.scope) ? m.scope : (m.scope ? [m.scope] : []);
  return m.writes === true || scopes.some(s => String(s).includes(":write"));
}

// Whether an intent exists — lets callers reject a hallucinated tool name before dispatch.
function has(intentName) {
  loadAll();
  return REGISTRY.has(intentName);
}

function checkScope(req, executor) {
  // Check API tokens only — JWT (authType unset) passes through
  if (req.user?.authType !== "api_token") return true;
  const required = Array.isArray(executor.scope) ? executor.scope : (executor.scope ? [executor.scope] : []);
  if (!required.length) return true;
  const granted = req.tokenScopes || [];
  return required.some(s => granted.includes(s));
}

// The system prompt tells the model to write "@me" for the requester. Read executors resolved it
// themselves; write executors did not, so an approved proposal stored the literal "@me" as a user
// id. Resolving here covers every executor. Callers that store a proposal resolve first too, so the
// stored input, the dry-run preview and the applied change all carry the same id — at approval,
// req.user is the approver, not whoever asked. Without req.user the value is left for validation.
const USER_REF_FIELDS = ["assigneeId", "assigneeIds", "reporterId", "watcherIds"];

function resolveSelfRefs(params, req) {
  const me = req?.user?.sub;
  if (!me || !params || typeof params !== "object") return params;
  const swap = (obj) => {
    let out = obj;
    for (const k of USER_REF_FIELDS) {
      const v = obj[k];
      const next = v === "@me" ? me
        : Array.isArray(v) && v.includes("@me") ? v.map(x => (x === "@me" ? me : x))
        : v;
      if (next !== v) { if (out === obj) out = { ...obj }; out[k] = next; }
    }
    return out;
  };
  let out = swap(params);
  // update_issue_fields nests its user fields under `patch`.
  if (out.patch && typeof out.patch === "object") {
    const patch = swap(out.patch);
    if (patch !== out.patch) out = { ...out, patch };
  }
  return out;
}

async function dispatch(intentName, params, { req, dryRun = false } = {}) {
  loadAll();
  const exec = REGISTRY.get(intentName);
  if (!exec) {
    const e = new Error(`unknown intent: ${intentName}`);
    e.statusCode = 400; e.errorCode = "UNKNOWN_INTENT";
    throw e;
  }
  if (!checkScope(req, exec)) {
    const e = new Error(t("errors.intentRunner.insufficient_scope", undefined, { scopes: [].concat(exec.scope).join(",") }));
    e.statusCode = 403; e.errorCode = "INSUFFICIENT_SCOPE";
    e.requiredScopes = [].concat(exec.scope);
    throw e;
  }
  if (dryRun && !exec.dryRunSupported) {
    const e = new Error(t("errors.intentRunner.dry_run_not_supported", undefined, { intent: intentName }));
    e.statusCode = 400; e.errorCode = "DRYRUN_UNSUPPORTED";
    throw e;
  }
  return exec.run({ params: resolveSelfRefs(params || {}, req), req, dryRun });
}

module.exports = { loadAll, getCatalog, getToolDefinitions, has, isWriteIntent, dispatch, resolveSelfRefs };
