// Scripted provider for tests.
//
// Model calls are non-deterministic and cost money, so almost every test drives this instead:
// you queue the turns you want and assert on what the agent did with them. The run-budget and
// tool-loop tests in particular need a provider that can return tool calls forever on demand.

const queue = [];
const calls = [];

function usage(over = {}) {
  return {
    inputTokens: 10,
    outputTokens: 5,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    model: "mock",
    ...over,
  };
}

// Queue one turn. `turn` is a partial ModelResult; missing fields get sane defaults.
function push(turn) {
  queue.push(turn);
}

// Queue a turn that asks for one tool call.
function pushToolCall(name, input, { id = `toolu_${queue.length}` } = {}) {
  queue.push({
    text: "",
    toolCalls: [{ id, name, input }],
    stopReason: "tool_use",
  });
}

function pushText(text) {
  queue.push({ text, toolCalls: [], stopReason: "end_turn" });
}

function pushRefusal(category = "cyber") {
  queue.push({ text: "", toolCalls: [], stopReason: "refusal", refusalCategory: category });
}

// When set, every call returns this instead of draining the queue — for runaway-loop tests.
let repeatForever = null;
function repeatToolCall(name, input) {
  repeatForever = { name, input };
}

function reset() {
  queue.length = 0;
  calls.length = 0;
  repeatForever = null;
}

async function complete(params) {
  calls.push(params);

  if (repeatForever) {
    return {
      text: "",
      toolCalls: [
        { id: `toolu_${calls.length}`, name: repeatForever.name, input: repeatForever.input },
      ],
      stopReason: "tool_use",
      refusalCategory: null,
      usage: usage(),
    };
  }

  const turn = queue.shift();
  if (!turn) {
    return {
      text: "",
      toolCalls: [],
      stopReason: "end_turn",
      refusalCategory: null,
      usage: usage(),
    };
  }
  return {
    text: turn.text || "",
    toolCalls: turn.toolCalls || [],
    stopReason: turn.stopReason || "end_turn",
    refusalCategory: turn.refusalCategory || null,
    usage: usage(turn.usage),
  };
}

async function countTokens() {
  return 100;
}

module.exports = {
  name: "mock",
  isConfigured: () => true,
  model: "mock",
  complete,
  countTokens,
  // test control surface
  push,
  pushToolCall,
  pushText,
  pushRefusal,
  repeatToolCall,
  reset,
  calls,
};
