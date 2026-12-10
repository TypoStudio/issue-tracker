// Agent run lifecycle — the state machine and its event log.
//
// A run is what the user watches while the agent works: what was asked, which tools were called,
// what is waiting on their approval, what finally changed. Every state transition and every tool
// call lands here, which is what makes "show me exactly what it did before I approve" answerable
// and what makes the §12 metrics computable at all.
//
// Transitions are enforced rather than advisory. An illegal one is a bug in the caller, and a run
// that silently jumps from planning to completed is indistinguishable from one that skipped its
// approval step — which is the single thing this whole design exists to prevent.

const crypto = require("crypto");
// Resolved per call rather than destructured at import: the repository bundle is chosen by
// DB_BACKEND at first use, and holding a reference from module load pins whichever backend
// happened to be configured then.
const repositories = require("../repositories");
const getRepos = () => repositories.getRepos();

const STATUS = Object.freeze({
  REQUESTED: "requested",
  PLANNING: "planning",
  AWAITING_APPROVAL: "awaiting_approval",
  RUNNING: "running",
  VERIFYING: "verifying",
  COMPLETED: "completed",
  CANCELLED: "cancelled",
  FAILED: "failed",
});

const TERMINAL = new Set([STATUS.COMPLETED, STATUS.CANCELLED, STATUS.FAILED]);

// requested → planning → awaiting_approval → running → verifying → completed
//                                       └──────→ cancelled / failed
//
// Cancellation and failure are reachable from every live state: the user can always stop, and
// anything can throw.
const TRANSITIONS = Object.freeze({
  [STATUS.REQUESTED]: [STATUS.PLANNING, STATUS.RUNNING, STATUS.CANCELLED, STATUS.FAILED],
  [STATUS.PLANNING]: [
    STATUS.AWAITING_APPROVAL,
    STATUS.RUNNING,
    STATUS.COMPLETED, // a read-only turn plans, answers, and is done
    STATUS.CANCELLED,
    STATUS.FAILED,
  ],
  [STATUS.AWAITING_APPROVAL]: [STATUS.RUNNING, STATUS.CANCELLED, STATUS.FAILED],
  [STATUS.RUNNING]: [STATUS.VERIFYING, STATUS.COMPLETED, STATUS.CANCELLED, STATUS.FAILED],
  [STATUS.VERIFYING]: [STATUS.COMPLETED, STATUS.FAILED],
  [STATUS.COMPLETED]: [],
  [STATUS.CANCELLED]: [],
  [STATUS.FAILED]: [],
});

const EVENT = Object.freeze({
  TOOL_CALL: "tool_call",
  APPROVAL: "approval",
  RESULT: "result",
  ERROR: "error",
  STATUS: "status",
});

function newRunId() {
  return `run_${crypto.randomBytes(12).toString("hex")}`;
}

function badTransition(from, to) {
  const e = new Error(`illegal run transition: ${from} → ${to}`);
  e.statusCode = 409;
  e.errorCode = "RUN_ILLEGAL_TRANSITION";
  return e;
}

function notFound(runId) {
  const e = new Error(`run ${runId} 미존재`);
  e.statusCode = 404;
  e.errorCode = "NOT_FOUND";
  return e;
}

function requireOrg(orgId) {
  if (orgId) return orgId;
  const e = new Error("활성 조직이 없습니다 (X-Org-Id)");
  e.statusCode = 400;
  e.errorCode = "ORG_REQUIRED";
  return e;
}

// ── Lifecycle ──────────────────────────────────────────────────────────────

/**
 * Open a run. Returns the domain object; the caller keeps runId for subsequent calls.
 */
// How much of a conversation's content the run record keeps.
//
//   minimal (default) — names, counts, status, tokens, and the arguments of anything that
//                       changes data. No question text, no answer summary, no arguments for
//                       read-only calls.
//   full              — everything, as before.
//
// The run exists to answer "what is about to change, and what changed" — the approval gate and
// the audit trail hang off it. Neither needs the sentence the user typed. Keeping that turns a
// change log into a transcript of every question anyone asked their agent, readable by whoever
// can read runs, held forever (these records have no TTL). The arguments of a write are a
// different matter: they *are* the change, and dropping them would leave an approval nobody can
// check afterwards.
const CONTENT_MODE = String(process.env.AGENT_RUN_CONTENT || "minimal").toLowerCase();
const KEEPS_CONTENT = CONTENT_MODE === "full";

/** Tool names that change or send data — their arguments are kept whatever the mode. */
let _mutatingTools = null;
function mutates(name) {
  if (!name) return true; // unknown: keep it rather than lose an unexplained change
  if (!_mutatingTools) {
    try {
      const { describeTools } = require("./toolScopeService");
      _mutatingTools = new Set(
        describeTools()
          .filter((t) => t.changesData || t.sendsExternally)
          .map((t) => t.tool),
      );
    } catch {
      _mutatingTools = null;
      return true;
    }
  }
  return _mutatingTools.has(name);
}

async function start({ orgId, actor, intent = null, question = null, meta = {} } = {}) {
  if (!orgId) throw requireOrg(orgId);
  const now = new Date().toISOString();
  const run = {
    runId: newRunId(),
    orgId,
    actorId: actor?.userId || null,
    actorType: actor?.type || "human",
    status: STATUS.REQUESTED,
    intent,
    // Recorded only in `full` mode. `questionLength` is what usage reporting actually needs —
    // it distinguishes a one-line ask from a pasted wall of text without keeping either.
    question: KEEPS_CONTENT ? question : null,
    questionLength: question ? String(question).length : 0,
    createdAt: now,
    updatedAt: now,
    finishedAt: null,
    seq: 0,
    toolCalls: [],
    tokenUsage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
    ...meta,
  };
  return getRepos().runRepo.createRun(run);
}

async function get(orgId, runId) {
  const run = await getRepos().runRepo.getRun(orgId, runId);
  if (!run) throw notFound(runId);
  return run;
}

/**
 * Move a run to a new state. Records a `status` event so the panel can show how it got there,
 * not just where it ended up.
 */
async function transition(orgId, runId, to, { reason = null, actorId = null } = {}) {
  const run = await get(orgId, runId);
  const allowed = TRANSITIONS[run.status] || [];
  if (run.status === to) return run; // idempotent — a retried transition is not an error
  if (!allowed.includes(to)) throw badTransition(run.status, to);

  const patch = { status: to, updatedAt: new Date().toISOString() };
  if (TERMINAL.has(to)) patch.finishedAt = patch.updatedAt;

  const updated = await getRepos().runRepo.updateRun(orgId, runId, patch);
  await appendEvent(orgId, run, EVENT.STATUS, { from: run.status, to, reason, actorId });
  return updated;
}

// ── Events ─────────────────────────────────────────────────────────────────

// seq is carried on the run rather than derived from a count so two events written in the same
// millisecond still order deterministically.
async function appendEvent(orgId, run, type, payload = {}) {
  const seq = (run.seq || 0) + 1;
  const event = { seq, type, createdAt: new Date().toISOString(), ...payload };
  await getRepos().runRepo.appendEvent(orgId, run.runId, event);
  await getRepos().runRepo.updateRun(orgId, run.runId, { seq });
  run.seq = seq;
  return event;
}

// How many tool calls one run may make.
//
// When the model runs on the server this is redundant — aiService's step cap already bounds the
// loop. It exists for the desktop path, where the loop runs in the client: a client-side ceiling
// is a suggestion, because the client is the thing that might be looping. This is the server's
// own count, and it is the only ceiling that holds when the loop is not ours to run.
const MAX_TOOL_CALLS_PER_RUN = Number(process.env.AI_RUN_MAX_TOOL_CALLS || 40);

function toolCallLimitReached(runId, n) {
  const e = new Error(`run ${runId} 의 도구 호출 한도(${n})를 초과했습니다`);
  e.statusCode = 429;
  e.errorCode = "RUN_TOOL_LIMIT";
  return e;
}

// Record a tool call. `dryRun` is kept on the event because a preview and a real call look
// identical afterwards otherwise, and the preview is the one the user approves against.
async function recordToolCall(orgId, runId, { name, input, dryRun = false, scope = null }) {
  const run = await get(orgId, runId);

  const used = (run.toolCallCount || 0) + 1;
  if (used > MAX_TOOL_CALLS_PER_RUN) {
    await recordError(orgId, runId, toolCallLimitReached(runId, MAX_TOOL_CALLS_PER_RUN)).catch(() => {});
    await transition(orgId, runId, STATUS.FAILED, { reason: "RUN_TOOL_LIMIT" }).catch(() => {});
    throw toolCallLimitReached(runId, MAX_TOOL_CALLS_PER_RUN);
  }
  await getRepos().runRepo.updateRun(orgId, runId, { toolCallCount: used });

  // A read call's arguments are the question rephrased — a keyword, a project, a date range.
  // Kept for writes because those arguments are the change itself.
  const keepInput = KEEPS_CONTENT || mutates(name);
  return appendEvent(orgId, run, EVENT.TOOL_CALL, {
    name,
    input: keepInput ? input : null,
    inputOmitted: !keepInput,
    dryRun,
    scope,
  });
}

/**
 * Record an approval decision. Both approval paths land here — the server's suggestion flow and
 * the desktop's ACP permission prompt — which is decision D3: the two keep their own UX, and the
 * run is where their histories become one.
 */
async function recordApproval(orgId, runId, { approverId, decision, source = "server", target = null }) {
  const run = await get(orgId, runId);
  return appendEvent(orgId, run, EVENT.APPROVAL, { approverId, decision, source, target });
}

/**
 * Record what actually changed, and whether it can be undone.
 *
 * `summary` is not filtered by the content mode: an apply that half-failed describes itself here,
 * and that sentence is an outcome, not something the user said. The one summary that *is*
 * conversation content — the model's answer — is dropped by its caller (`closeRun`).
 */
async function recordResult(orgId, runId, { summary, changes = [], reversible = null }) {
  const run = await get(orgId, runId);
  return appendEvent(orgId, run, EVENT.RESULT, { summary, changes, reversible });
}

async function recordError(orgId, runId, err) {
  const run = await get(orgId, runId);
  return appendEvent(orgId, run, EVENT.ERROR, {
    message: err?.message || String(err),
    errorCode: err?.errorCode || null,
  });
}

/** Accumulate token spend onto the run so the panel can show a per-run cost. */
async function addUsage(orgId, runId, usage) {
  if (!usage) return null;
  const run = await get(orgId, runId);
  const prev = run.tokenUsage || {};
  const merged = {
    inputTokens: (prev.inputTokens || 0) + (usage.inputTokens || 0),
    outputTokens: (prev.outputTokens || 0) + (usage.outputTokens || 0),
    cacheReadTokens: (prev.cacheReadTokens || 0) + (usage.cacheReadTokens || 0),
    cacheWriteTokens: (prev.cacheWriteTokens || 0) + (usage.cacheWriteTokens || 0),
  };
  return getRepos().runRepo.updateRun(orgId, runId, { tokenUsage: merged });
}

// ── Approval ───────────────────────────────────────────────────────────────

// Store what a write turn *would* do. Held server-side rather than round-tripped through the
// client: a client that can re-send a proposal can also edit it, and then what gets applied is
// not what was shown.
/**
 * Add one proposal to a run.
 *
 * The desktop path executes its loop in the client, so proposals arrive one tool call at a time
 * rather than as a set at the end. Appending keeps the run the single place that knows what is
 * waiting — the client never tells the server what to approve.
 */
async function appendProposal(orgId, runId, proposal) {
  const run = await get(orgId, runId);
  const next = [...(run.proposals || []), proposal];
  await getRepos().runRepo.updateRun(orgId, runId, { proposals: next });
  return next;
}

async function saveProposals(orgId, runId, proposals) {
  return getRepos().runRepo.updateRun(orgId, runId, { proposals });
}

/**
 * Apply a run's stored proposals.
 *
 * `apply` runs the same tool with the same arguments the preview used, with dryRun off. The
 * arguments come from the run, never from the request body — that is what makes "the change you
 * approved is the change that happens" true rather than merely intended.
 */
// AIW-2-9 — record whether each applied change can be taken back.
//
// Per change, not per run. A run that updated a field and posted a comment is not "reversible",
// but it is not wholly irreversible either, and a single verdict for the whole run is the thing
// that made the old UI promise something revert could not deliver.
//
// The executor's own answer wins when it gives one: it knows what it actually did, while the
// table only knows what the tool generally does.
function undoability(proposal, result) {
  if (result && typeof result === "object" && typeof result.reversible === "boolean") {
    return { reversible: result.reversible, irreversibleReason: result.irreversibleReason || null };
  }
  // Required lazily: toolScopeService walks the intent registry, and loading it at module scope
  // would pull the executors in before this service is ready.
  const toolScope = require("./toolScopeService");
  const tool = toolScope.describeTools().find((t) => t.tool === proposal.tool);
  const { reversible, reason } = toolScope.toolReversibility(proposal.tool, tool?.access || []);
  return { reversible, irreversibleReason: reason };
}

/** A run is reversible only if every change in it is. Nothing changed also counts. */
function allReversible(changes) {
  return changes.every((c) => c.reversible !== false);
}

async function approve(orgId, runId, { approverId, apply } = {}) {
  const run = await get(orgId, runId);
  if (run.status !== STATUS.AWAITING_APPROVAL) {
    const e = new Error(`run ${runId} 은(는) 승인 대기 상태가 아닙니다 (${run.status})`);
    e.statusCode = 409;
    e.errorCode = "RUN_NOT_AWAITING_APPROVAL";
    throw e;
  }
  const proposals = run.proposals || [];
  if (!proposals.length) {
    const e = new Error(`run ${runId} 에 적용할 제안이 없습니다`);
    e.statusCode = 409;
    e.errorCode = "RUN_NO_PROPOSALS";
    throw e;
  }

  await recordApproval(orgId, runId, { approverId, decision: "approved", source: "server" });
  await transition(orgId, runId, STATUS.RUNNING, { actorId: approverId });

  const applied = [];
  try {
    for (const proposal of proposals) {
      const result = await apply(proposal);
      applied.push({ tool: proposal.tool, input: proposal.input, result, ...undoability(proposal, result) });
    }
  } catch (err) {
    // Partial application is recorded rather than hidden: the user needs to know which of the
    // approved changes landed before deciding what to do next.
    await recordError(orgId, runId, err);
    await recordResult(orgId, runId, {
      summary: `${applied.length}/${proposals.length} 적용 후 실패`,
      changes: applied,
      reversible: allReversible(applied),
    });
    await transition(orgId, runId, STATUS.FAILED, { reason: err?.message });
    throw err;
  }

  await recordResult(orgId, runId, {
    summary: `${applied.length}건 적용`,
    changes: applied,
    reversible: allReversible(applied),
  });
  await transition(orgId, runId, STATUS.COMPLETED, { actorId: approverId });
  return { runId, applied };
}

async function reject(orgId, runId, { approverId, reason = null } = {}) {
  const run = await get(orgId, runId);
  if (run.status !== STATUS.AWAITING_APPROVAL) {
    const e = new Error(`run ${runId} 은(는) 승인 대기 상태가 아닙니다 (${run.status})`);
    e.statusCode = 409;
    e.errorCode = "RUN_NOT_AWAITING_APPROVAL";
    throw e;
  }
  await recordApproval(orgId, runId, { approverId, decision: "rejected", source: "server" });
  return transition(orgId, runId, STATUS.CANCELLED, { reason, actorId: approverId });
}

// ── Read ───────────────────────────────────────────────────────────────────

async function getWithEvents(orgId, runId, { limit = 200 } = {}) {
  const run = await get(orgId, runId);
  const events = await getRepos().runRepo.listEvents(orgId, runId, { limit });
  return { ...run, events };
}

async function list(orgId, opts = {}) {
  if (!orgId) throw requireOrg(orgId);
  return getRepos().runRepo.listRuns(orgId, opts);
}

module.exports = {
  STATUS,
  TRANSITIONS,
  MAX_TOOL_CALLS_PER_RUN,
  TERMINAL,
  EVENT,
  start,
  get,
  getWithEvents,
  list,
  transition,
  saveProposals,
  appendProposal,
  approve,
  reject,
  recordToolCall,
  KEEPS_CONTENT,
  recordApproval,
  recordResult,
  recordError,
  addUsage,
};
