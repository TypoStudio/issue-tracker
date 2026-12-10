// The agent tool loop.
//
// Everything that asks a model to do work goes through runToolLoop: it drives the
// complete → execute tools → feed results back → repeat cycle, meters every call, and stops the
// loop when it exceeds its token budget.
//
// Why the budget is not optional: an agent turn is not one model call, it is however many the
// model decides to make. A tool that keeps looking plausible to call — a search that returns
// nothing, a status check that never changes — produces an unbounded loop. On the self-host
// deployment there is no credit balance to run out and stop it, so this ceiling is the only brake
// between a bad prompt and a large bill on the customer's own API key.

const provider = require("./modelProvider");
const aiUsage = require("./aiUsageService");

// Generous enough that no legitimate turn hits it, small enough that a loop is caught in seconds.
const DEFAULT_TOKEN_BUDGET = Number(process.env.AI_RUN_TOKEN_BUDGET || 200000);
// A second ceiling on the same failure, in a unit the first one misses: a loop of cheap calls can
// churn for a long time before it accumulates enough tokens to trip the budget.
const DEFAULT_MAX_STEPS = Number(process.env.AI_RUN_MAX_STEPS || 12);

function notConfigured() {
  const e = new Error("AI provider is not configured");
  e.statusCode = 503;
  e.errorCode = "AI_NOT_CONFIGURED";
  return e;
}

function budgetExceeded(spent, budget) {
  const e = new Error(`Run token budget exceeded (${spent}/${budget})`);
  e.statusCode = 429;
  e.errorCode = "AI_BUDGET_EXCEEDED";
  return e;
}

/**
 * Drive a tool-using turn to completion.
 *
 * @param {Object}   opts
 * @param {string|Array} opts.system     Stable prefix. Keep volatile values OUT of it — see
 *                                       anthropicProvider.buildSystem for why.
 * @param {Array}    opts.messages       Conversation so far (the volatile context lives here).
 * @param {Array}    opts.tools          Tool definitions ({ name, description, input_schema }).
 * @param {Function} opts.executeTool    async ({ name, input, id }) => any. Return value is
 *                                       JSON-serialized into the tool_result block.
 * @param {string}   [opts.effort]
 * @param {number}   [opts.tokenBudget]
 * @param {number}   [opts.maxSteps]
 * @param {string}   [opts.orgId]        For metering.
 * @param {string}   [opts.userId]       For metering.
 * @param {Function} [opts.onStep]       Called after each model call — the run service uses this
 *                                       to append tool_call events without owning the loop.
 * @returns {Promise<{text, toolCalls, steps, usage, stopReason, refusalCategory}>}
 */
async function runToolLoop({
  system,
  messages,
  tools = [],
  executeTool,
  effort,
  tokenBudget = DEFAULT_TOKEN_BUDGET,
  maxSteps = DEFAULT_MAX_STEPS,
  orgId,
  userId,
  onStep,
} = {}) {
  if (!provider.isConfigured()) throw notConfigured();

  const impl = provider.getProvider();
  const convo = [...messages];
  const steps = [];
  let usage = { ...provider.EMPTY_USAGE };

  for (let step = 0; step < maxSteps; step += 1) {
    const res = await impl.complete({ system, messages: convo, tools, effort });

    usage = provider.addUsage(usage, res.usage);
    // Metered per call, not per loop: a turn that dies mid-loop still cost real tokens, and the
    // customer should see them.
    await aiUsage.recordUsage({ orgId, userId, usage: res.usage });

    const spent = provider.totalTokens(usage);
    steps.push({
      step,
      stopReason: res.stopReason,
      toolCalls: res.toolCalls.map((c) => ({ name: c.name, input: c.input })),
      usage: res.usage,
    });
    if (onStep) await onStep(steps[steps.length - 1]);

    // A declined request arrives as a normal 200 with an empty content array, so this has to be
    // checked before anything reads the result.
    if (res.stopReason === "refusal") {
      return { ...res, steps, usage, spentTokens: spent };
    }

    if (!res.toolCalls.length) {
      return { ...res, steps, usage, spentTokens: spent };
    }

    // Budget is checked after the call that crossed it — the tokens are already spent — but
    // before executing its tools and paying for another round trip.
    if (spent >= tokenBudget) throw budgetExceeded(spent, tokenBudget);

    convo.push({ role: "assistant", content: rebuildAssistantContent(res) });

    const results = [];
    for (const call of res.toolCalls) {
      let content;
      let isError = false;
      try {
        const out = await executeTool(call);
        content = typeof out === "string" ? out : JSON.stringify(out ?? null);
      } catch (err) {
        // Hand the failure back to the model rather than aborting: it can usually recover by
        // trying a different tool, and an aborted turn loses the work already done.
        content = String(err?.message || err);
        isError = true;
      }
      results.push({
        type: "tool_result",
        tool_use_id: call.id,
        content,
        ...(isError ? { is_error: true } : {}),
      });
    }
    // All results for one assistant turn go back in a single user message. Splitting them across
    // messages trains the model out of making parallel calls.
    convo.push({ role: "user", content: results });
  }

  return {
    text: "",
    toolCalls: [],
    stopReason: "max_steps",
    refusalCategory: null,
    steps,
    usage,
    spentTokens: provider.totalTokens(usage),
  };
}

// The assistant turn has to be echoed back verbatim enough that tool_use ids line up with the
// tool_result blocks that follow.
function rebuildAssistantContent(res) {
  const blocks = [];
  if (res.text) blocks.push({ type: "text", text: res.text });
  for (const c of res.toolCalls) {
    blocks.push({ type: "tool_use", id: c.id, name: c.name, input: c.input });
  }
  return blocks;
}

module.exports = {
  runToolLoop,
  DEFAULT_TOKEN_BUDGET,
  DEFAULT_MAX_STEPS,
};
