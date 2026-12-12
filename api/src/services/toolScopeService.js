// AIW-7-6 / AIW-7-1 — what each agent tool can actually reach, in terms a person can act on.
//
// A scope name like `issues:write` tells a developer what an endpoint checks. It does not tell the
// person deciding whether to hand an API token to an outside agent whether that agent can email a
// customer. This service answers the second question: for every tool, what it reads, what it
// changes, and whether anything leaves the building.
//
// The third column is the one that matters and the one a scope string cannot express. An external
// send is not "a bigger write" — it is a different kind of act, because it is the only one that
// cannot be undone from inside this product.

const intentRunner = require("./intentRunner");
const { SUPPORTED_SCOPES } = require("./manifestService");

const ACCESS = Object.freeze({ READ: "read", WRITE: "write", EXTERNAL: "external" });

// Scope → what it actually permits. Derived from the scope, not declared per tool, so a new tool
// cannot quietly claim a gentler classification than its scope allows.
const SCOPE_ACCESS = {
  "issues:read": [ACCESS.READ],
  "issues:write": [ACCESS.READ, ACCESS.WRITE],
  "issues:delete": [ACCESS.READ, ACCESS.WRITE],
  "comments:write": [ACCESS.READ, ACCESS.WRITE],
  // Admin scopes reach configuration that decides where data goes. A webhook is a standing
  // instruction to send issue contents somewhere else, which is why this one is external.
  "webhooks:admin": [ACCESS.READ, ACCESS.WRITE, ACCESS.EXTERNAL],
  "agents:admin": [ACCESS.READ, ACCESS.WRITE],
  "config:admin": [ACCESS.READ, ACCESS.WRITE],
};

// AIW-7-3: tools whose effect leaves this product regardless of their scope. Listed by name
// because the scope cannot express it — `comments:write` covers both an internal note and a
// comment that a configured trigger fans out to Slack.
//
// An external send is not "a bigger write". It is the one act that cannot be undone from inside
// this product, so it is classified separately and always requires explicit approval, never a
// blanket "the agent may write" grant.
const EXTERNAL_TOOLS = new Set([
  // Posts a comment, and a project with a comment.added trigger turns that into a message in a
  // channel the agent never sees.
  "attach_run_result",
]);

// Human-readable consequence, shown next to the tool in the permissions screen. Absent for tools
// where the description already says it plainly.
const CONSEQUENCE = {
  "issues:delete": "삭제한 이슈는 복구할 수 없습니다",
  "comments:write": "작성된 댓글은 되돌리기로 취소되지 않습니다",
  "webhooks:admin": "웹훅은 이슈 내용을 외부 주소로 계속 전송합니다",
};

// AIW-2-9 — what a revert can actually put back.
//
// Distinct from scope and from `external`. `update_issue_fields` writes and can be undone, because
// the activity log holds the previous value and revert re-applies it. Everything below writes
// something revert has no inverse for. The distinction matters at the moment of approval: a user
// who approves believing they can undo it, and then finds the comment still posted, was misled by
// the interface rather than by the agent.
const IRREVERSIBLE_TOOLS = {
  // A link can be deleted and nothing else changes, so it is deliberately absent here.
  add_comment: "댓글은 되돌리기로 취소되지 않습니다 — 직접 삭제해야 합니다",
  attach_run_result: "댓글은 되돌리기로 취소되지 않습니다 — 직접 삭제해야 합니다",
  create_issue_with_setup: "생성된 이슈는 되돌리기로 사라지지 않습니다 — 직접 삭제해야 합니다",
  propose_breakdown: "생성된 하위 이슈는 되돌리기로 사라지지 않습니다 — 직접 삭제해야 합니다",
  create_ticket: "생성된 티켓은 되돌리기로 사라지지 않습니다 — 직접 삭제해야 합니다",
  create_account: "등록된 고객사는 되돌리기로 사라지지 않습니다 — 고객사 관리에서 직접 삭제해야 합니다",
  create_contact: "등록된 담당자는 되돌리기로 사라지지 않습니다 — 고객사 관리에서 직접 삭제해야 합니다",
  // Nothing in the tracker changes, so a revert has nothing to put back — but by the time anyone
  // reads this the agent it started is editing a checkout. Stopping it is done in the session.
  start_issue_work: "시작된 에이전트 작업은 되돌리기로 멈추지 않습니다 — 세션에서 직접 중단해야 합니다",
  start_issues_work: "시작된 에이전트 작업은 되돌리기로 멈추지 않습니다 — 세션에서 직접 중단해야 합니다",
};

/**
 * Whether approving this tool's change can be undone from inside the product.
 *
 * Read-only tools are trivially reversible — they changed nothing. An external send never is:
 * that is the one act this product cannot reach back into.
 */
function toolReversibility(toolName, access = []) {
  if (!access.includes(ACCESS.WRITE)) return { reversible: true, reason: null };
  if (access.includes(ACCESS.EXTERNAL)) {
    return { reversible: false, reason: "외부로 나간 것은 취소할 수 없습니다" };
  }
  const reason = IRREVERSIBLE_TOOLS[toolName];
  return reason ? { reversible: false, reason } : { reversible: true, reason: null };
}

// Whether an agent's call may run without a person approving it first, in the desktop app's
// "자동 판단" conversations (the app reads this from the MCP listing, src/mcp/tools.js). This server is
// the only place that decides it: the app trusts the level listed here and never one a caller
// supplies.
//
// `low` is routine everyday tracker work, named on purpose below: changing issue fields, linking,
// commenting, creating issues, starting agent work. Being undoable is NOT the test — a comment or a
// new issue is not undone by 되돌리기 and is still low. What is never low is decided first, by
// NEVER_LOW and by anything external: deletes, accounts and contacts, agent accounts, the
// operations setup, settings, taxonomy, statuses, permissions, password resets, anything that
// leaves the product. Those are `high`, and so is a name this server does not know — even one
// added to the list below by mistake.
const RISK = Object.freeze({ LOW: "low", HIGH: "high" });

// Never low, whatever else says so. Checked before the list, so a mistaken entry in
// LOW_RISK_WRITES still comes out high. Covers both intent names and direct MCP tool names.
const NEVER_LOW = new Set([
  // Leaves the product (also caught by EXTERNAL_TOOLS / the webhooks scope).
  "attach_run_result", "create_ticket",
  // Accounts, contacts, agent accounts.
  "create_account", "create_contact", "create_ops_agents",
  // Operations setup.
  "apply_ops_setup", "remove_ops_setup",
  // Deletes.
  "delete_issue", "delete_comment", "delete_doc", "delete_account", "delete_contact",
  // Settings, taxonomy, statuses, permissions, credentials, plugins, docs.
  "create_taxonomy", "create_status", "update_settings", "set_desktop_app", "set_permissions",
  "get_password_reset_link", "reset_password",
  "install_plugin", "update_plugin_bundle", "save_plugin_draft",
  "create_doc", "update_doc", "add_doc_comment",
]);

// The writes that count as routine everyday tracker work (each executor checks the edit right).
// `highIf` lists parameter values that widen a call beyond that — update_issue_fields with
// workloadConfirm "apply" also moves other people's issues to make room, a plan the person is meant
// to see first — so such a call is high whatever its intent's level.
const LOW_RISK_WRITES = {
  update_issue_fields: { highIf: { workloadConfirm: ["apply"] } },
  link_issues: {},
  add_comment: {},
  create_issue_with_setup: {},
  propose_breakdown: {},
  start_issue_work: {},
  start_issues_work: {},
};

// Direct MCP write tools (not apply_intent) that are routine issue work. Same guard applies.
const LOW_RISK_TOOLS = new Set(["create_issue", "add_comment"]);

function neverLow(name, access = []) {
  return NEVER_LOW.has(name) || EXTERNAL_TOOLS.has(name) || access.includes(ACCESS.EXTERNAL);
}

/**
 * Risk of a direct MCP write tool (anything that is not an intent): low only when named in
 * LOW_RISK_TOOLS and not caught by the never-low guard.
 */
function toolRisk(toolName, scope = null) {
  if (!LOW_RISK_TOOLS.has(toolName)) return { level: RISK.HIGH };
  if (neverLow(toolName, accessOf(scope, toolName))) return { level: RISK.HIGH };
  return { level: RISK.LOW };
}

/**
 * One intent's risk: `{ level, highIf? }`. Reads are low (they change nothing); a write is low only
 * as described above; an intent this server does not know is high.
 */
function intentRisk(intentName) {
  if (!intentRunner.has(intentName)) return { level: RISK.HIGH };
  const access = accessOf(intentRunner.getCatalog().find((c) => c.intent === intentName)?.scope || null, intentName);
  if (neverLow(intentName, access)) return { level: RISK.HIGH };
  if (!intentRunner.isWriteIntent(intentName)) return { level: RISK.LOW };
  const low = Object.prototype.hasOwnProperty.call(LOW_RISK_WRITES, intentName) ? LOW_RISK_WRITES[intentName] : null;
  if (!low) return { level: RISK.HIGH };
  return low.highIf ? { level: RISK.LOW, highIf: low.highIf } : { level: RISK.LOW };
}

/** Every known intent's risk, by name — what the MCP listing carries for apply_intent. */
function intentRisks() {
  return Object.fromEntries(intentRunner.getCatalog().map((c) => [c.intent, intentRisk(c.intent)]));
}

function accessOf(scope, toolName) {
  let base = SCOPE_ACCESS[scope] || [ACCESS.READ];
  // A scope whose name does not say "write" can still carry a write (the operations setup under
  // `triggers:me`). The executor's own declaration adds it — never removes it — so the screen
  // cannot show a change as a read, and the approval card's reversibility applies to it.
  if (intentRunner.isWriteIntent(toolName) && !base.includes(ACCESS.WRITE)) {
    base = [...base, ACCESS.WRITE];
  }
  if (EXTERNAL_TOOLS.has(toolName) && !base.includes(ACCESS.EXTERNAL)) {
    return [...base, ACCESS.EXTERNAL];
  }
  return base;
}

/**
 * Every agent tool with its access classification.
 *
 * Includes tools the caller's token cannot use, marked `granted: false`, rather than hiding them.
 * A permissions screen that only lists what is already allowed cannot answer "what would happen
 * if I granted this", which is the question the person is there to settle.
 */
function describeTools({ grantedScopes = null } = {}) {
  return intentRunner.getCatalog().map((c) => {
    const scope = c.scope || null;
    const access = accessOf(scope, c.intent);
    return {
      tool: c.intent,
      scope,
      access,
      readsData: access.includes(ACCESS.READ),
      changesData: access.includes(ACCESS.WRITE),
      sendsExternally: access.includes(ACCESS.EXTERNAL),
      dryRunSupported: !!c.dryRunSupported,
      ...(({ reversible, reason }) => ({ reversible, irreversibleReason: reason }))(
        toolReversibility(c.intent, access),
      ),
      risk: intentRisk(c.intent).level,
      costClass: c.costClass || "medium",
      what: c.description?.what || null,
      consequence: CONSEQUENCE[scope] || null,
      granted: grantedScopes ? !scope || grantedScopes.includes(scope) : true,
    };
  });
}

/** Scope-level summary for the permissions screen's top section. */
function describeScopes({ grantedScopes = null } = {}) {
  const byScope = new Map();
  for (const t of describeTools({ grantedScopes })) {
    if (!t.scope) continue;
    if (!byScope.has(t.scope)) {
      byScope.set(t.scope, {
        scope: t.scope,
        access: t.access,
        consequence: t.consequence,
        granted: t.granted,
        tools: [],
      });
    }
    const entry = byScope.get(t.scope);
    // The scope permits whatever its strongest tool does: `triggers:me` holds reads and writes.
    if (t.changesData && !entry.access.includes(ACCESS.WRITE)) entry.access = [...entry.access, ACCESS.WRITE];
    entry.tools.push(t.tool);
  }
  // Scopes with no tool behind them still appear: a token can carry one, and a screen that omits
  // it makes the token look narrower than it is.
  for (const scope of SUPPORTED_SCOPES) {
    if (byScope.has(scope)) continue;
    byScope.set(scope, {
      scope,
      access: SCOPE_ACCESS[scope] || [ACCESS.READ],
      consequence: CONSEQUENCE[scope] || null,
      granted: grantedScopes ? grantedScopes.includes(scope) : true,
      tools: [],
    });
  }
  return [...byScope.values()].sort((a, b) => a.scope.localeCompare(b.scope));
}

module.exports = { ACCESS, RISK, describeTools, describeScopes, toolReversibility, intentRisk, intentRisks, toolRisk, NEVER_LOW, LOW_RISK_WRITES, LOW_RISK_TOOLS, SCOPE_ACCESS };
