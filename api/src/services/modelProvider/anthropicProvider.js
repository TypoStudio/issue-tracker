// Anthropic provider — the `cloud` mode of the model provider contract.
//
// The API key comes from the environment, which is what lets one code path serve both deployments:
// a self-host customer puts their own key in api/.env and pays their own bill, while our SaaS puts
// ours there and turns on credit deduction. Nothing else differs.
//
// Model-specific constraints this file must respect (Claude Opus 5):
//   - temperature / top_p / top_k are rejected with a 400. Steer with the prompt instead.
//   - thinking is adaptive-only; budget_tokens is a 400.
//   - max_tokens caps thinking AND response text together, so it is sized generously here.
//   - safety classifiers can decline with HTTP 200 + stop_reason "refusal" and an EMPTY content
//     array — reading content[0] before checking stop_reason throws.

const Anthropic = require("@anthropic-ai/sdk");

const DEFAULT_MODEL = process.env.AI_MODEL || "claude-opus-5";
// Non-streaming ceiling. Requests above ~16k risk the SDK's HTTP timeout; the agent loop makes
// many small calls rather than one huge one, so this is comfortable.
const DEFAULT_MAX_TOKENS = Number(process.env.AI_MAX_TOKENS || 16000);
const DEFAULT_EFFORT = process.env.AI_EFFORT || "medium";

let client = null;
function getClient() {
  // Constructed lazily so that importing this module never throws on a deployment that has no
  // model configured — isConfigured() is what callers check.
  if (!client) client = new Anthropic();
  return client;
}

// Anthropic prompt caching is a prefix match over `tools` → `system` → `messages`. Putting the
// breakpoint on the last system block therefore caches the tool catalog and the agent guide
// together, which is the bulk of every request and is byte-identical across users.
//
// The caller must keep volatile values (current time, user id, active project) OUT of `system`
// and put them in `messages` instead — anything interpolated here splits the cache per user and
// silently costs full price on every call.
function buildSystem(system) {
  if (!system) return undefined;
  if (Array.isArray(system)) return system; // caller placed its own breakpoints
  return [{ type: "text", text: system, cache_control: { type: "ephemeral" } }];
}

// Tool definitions render at position 0 of the cached prefix, so their serialization has to be
// deterministic. Sorting by name means a catalog rebuilt in a different order still hits cache.
function buildTools(tools) {
  if (!tools || !tools.length) return undefined;
  return [...tools]
    .sort((a, b) => String(a.name).localeCompare(String(b.name)))
    .map((t) => ({
      name: t.name,
      description: t.description,
      input_schema: t.input_schema || t.inputSchema,
    }));
}

function readUsage(res) {
  const u = res?.usage || {};
  return {
    inputTokens: u.input_tokens || 0,
    outputTokens: u.output_tokens || 0,
    cacheReadTokens: u.cache_read_input_tokens || 0,
    cacheWriteTokens: u.cache_creation_input_tokens || 0,
    model: res?.model || DEFAULT_MODEL,
  };
}

function normalize(res) {
  const usage = readUsage(res);

  // Check the stop reason before touching content: on a refusal the array can be empty, and on a
  // mid-stream refusal it holds a partial that must be discarded rather than shown.
  if (res.stop_reason === "refusal") {
    return {
      text: "",
      toolCalls: [],
      stopReason: "refusal",
      refusalCategory: res.stop_details?.category || null,
      usage,
    };
  }

  const text = (res.content || [])
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("");

  const toolCalls = (res.content || [])
    .filter((b) => b.type === "tool_use")
    .map((b) => ({ id: b.id, name: b.name, input: b.input }));

  return {
    text,
    toolCalls,
    stopReason: res.stop_reason || "end_turn",
    refusalCategory: null,
    usage,
  };
}

async function complete({
  system,
  messages,
  tools,
  effort = DEFAULT_EFFORT,
  maxTokens = DEFAULT_MAX_TOKENS,
} = {}) {
  const req = {
    model: DEFAULT_MODEL,
    max_tokens: maxTokens,
    thinking: { type: "adaptive" },
    output_config: { effort },
    messages,
  };
  const sys = buildSystem(system);
  if (sys) req.system = sys;
  const tl = buildTools(tools);
  if (tl) req.tools = tl;

  const res = await getClient().messages.create(req);
  return normalize(res);
}

// Token counting must go through the API — a local approximation (tiktoken and friends) is a
// different tokenizer and undercounts Claude by a wide margin on code and Korean text alike.
async function countTokens({ system, messages, tools } = {}) {
  const req = { model: DEFAULT_MODEL, messages };
  const sys = buildSystem(system);
  if (sys) req.system = sys;
  const tl = buildTools(tools);
  if (tl) req.tools = tl;

  const res = await getClient().messages.countTokens(req);
  return res.input_tokens || 0;
}

module.exports = {
  name: "cloud",
  model: DEFAULT_MODEL,
  complete,
  countTokens,
  // exported for unit tests that must not hit the network
  _internals: { normalize, buildSystem, buildTools },
};
