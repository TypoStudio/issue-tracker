// Model provider contract + factory.
//
// The provider is the only place in the API that talks to a language model. Everything above it
// (intent executors, the agent run service) deals in tool calls and never in vendor payloads, so
// swapping `cloud` for a self-hosted `local` endpoint later touches this directory only.
//
// Deployment shapes this serves (see docs/ai-work-ops-dev-plan.md §0):
//   self-host : AI_PROVIDER=cloud, ANTHROPIC_API_KEY = the customer's own key, no billing
//   SaaS      : same code path, our key, BILLING_ENABLED=true adds credit deduction
//
// Every call returns usage. Metering is not an optional side channel — the run token budget
// (which is the only brake on a runaway tool loop) reads it on every single call, so a provider
// that omits it is broken rather than merely unmetered.

/**
 * @typedef {Object} ModelUsage
 * @property {number} inputTokens
 * @property {number} outputTokens
 * @property {number} cacheReadTokens
 * @property {number} cacheWriteTokens
 * @property {string} model
 */

/**
 * @typedef {Object} ModelToolCall
 * @property {string} id
 * @property {string} name
 * @property {object} input
 */

/**
 * @typedef {Object} ModelResult
 * @property {string} text                   Assistant text (empty when the turn was tool calls only)
 * @property {ModelToolCall[]} toolCalls
 * @property {string} stopReason             end_turn | tool_use | max_tokens | refusal
 * @property {string|null} refusalCategory   Set only when stopReason === "refusal"
 * @property {ModelUsage} usage
 */

/**
 * @typedef {Object} CompleteParams
 * @property {string|Array} system    String, or content blocks when you need your own cache breakpoint
 * @property {Array} messages
 * @property {Array} [tools]          JSON Schema tool definitions
 * @property {string} [effort]        low | medium | high | xhigh | max
 * @property {number} [maxTokens]
 */

const PROVIDERS = {
  cloud: () => require("./anthropicProvider"),
  mock: () => require("./mockProvider"),
};

let cached = null;

// Returns the configured provider. Singleton — the SDK client inside holds a connection pool.
function getProvider() {
  if (cached) return cached;
  const name = (process.env.AI_PROVIDER || "cloud").toLowerCase();
  const load = PROVIDERS[name];
  if (!load) {
    throw new Error(
      `Unknown AI_PROVIDER="${name}". Use ${Object.keys(PROVIDERS).join(" | ")}`
    );
  }
  cached = load();
  return cached;
}

// Tests swap in a scripted provider; production never calls this.
function setProvider(provider) {
  cached = provider;
}

function resetProvider() {
  cached = null;
}

// True when the deployment has a usable model configuration. The agent UI hides itself when this
// is false rather than failing on first use.
//
// Each provider answers for itself. This used to hard-code `!!ANTHROPIC_API_KEY`, which was wrong
// the moment a second provider existed: a CLI or a local endpoint has no Anthropic key and would
// have been reported as unconfigured while working perfectly. Asking the provider keeps the check
// honest as more are added.
function isConfigured() {
  let impl;
  try {
    impl = getProvider();
  } catch {
    // An unknown AI_PROVIDER value — unconfigured, and the UI should hide rather than throw.
    return false;
  }
  if (typeof impl.isConfigured === "function") return impl.isConfigured();
  // A provider that does not declare one is assumed to need the Anthropic key, which is the
  // conservative reading for anything talking to the first-party API.
  return !!process.env.ANTHROPIC_API_KEY;
}

const EMPTY_USAGE = Object.freeze({
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  model: null,
});

// Adds two usage objects. Used to accumulate a run's total across a tool loop.
function addUsage(a, b) {
  return {
    inputTokens: (a?.inputTokens || 0) + (b?.inputTokens || 0),
    outputTokens: (a?.outputTokens || 0) + (b?.outputTokens || 0),
    cacheReadTokens: (a?.cacheReadTokens || 0) + (b?.cacheReadTokens || 0),
    cacheWriteTokens: (a?.cacheWriteTokens || 0) + (b?.cacheWriteTokens || 0),
    model: b?.model || a?.model || null,
  };
}

// What the run token budget counts. Cache reads are billed at a fraction of the input rate, but
// the budget exists to stop runaway loops rather than to price them, so every token counts once.
function totalTokens(usage) {
  if (!usage) return 0;
  return (
    (usage.inputTokens || 0) +
    (usage.outputTokens || 0) +
    (usage.cacheReadTokens || 0) +
    (usage.cacheWriteTokens || 0)
  );
}

module.exports = {
  getProvider,
  setProvider,
  resetProvider,
  isConfigured,
  addUsage,
  totalTokens,
  EMPTY_USAGE,
};
