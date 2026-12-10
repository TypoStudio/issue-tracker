// AIW-1-5 — the run token budget and the tool loop around it.
//
// These are the tests that matter for the self-host release: with no credit balance to run out,
// the budget and the step cap are the only things standing between a bad prompt and a large bill
// on the customer's own API key.

const test = require("node:test");
const assert = require("node:assert");

process.env.AI_PROVIDER = "mock";

const provider = require("../src/services/modelProvider");
const mock = require("../src/services/modelProvider/mockProvider");
const aiService = require("../src/services/aiService");

function reset() {
  mock.reset();
  provider.resetProvider();
}

test("returns the final text when the model stops calling tools", async () => {
  reset();
  mock.pushText("완료했습니다");

  const res = await aiService.runToolLoop({
    system: "test",
    messages: [{ role: "user", content: "안녕" }],
    executeTool: async () => "unused",
  });

  assert.equal(res.text, "완료했습니다");
  assert.equal(res.stopReason, "end_turn");
  assert.equal(res.steps.length, 1);
});

test("executes a tool call and feeds the result back", async () => {
  reset();
  mock.pushToolCall("search_issues", { status: "in_progress" });
  mock.pushText("3건 찾았습니다");

  const executed = [];
  const res = await aiService.runToolLoop({
    messages: [{ role: "user", content: "진행 중 이슈" }],
    tools: [{ name: "search_issues", description: "", input_schema: {} }],
    executeTool: async (call) => {
      executed.push(call);
      return { total: 3 };
    },
  });

  assert.equal(executed.length, 1);
  assert.equal(executed[0].name, "search_issues");
  assert.deepEqual(executed[0].input, { status: "in_progress" });
  assert.equal(res.text, "3건 찾았습니다");
  assert.equal(res.steps.length, 2);
});

test("a tool that throws is reported to the model, not to the caller", async () => {
  reset();
  mock.pushToolCall("broken_tool", {});
  mock.pushText("도구 실패를 확인했습니다");

  const res = await aiService.runToolLoop({
    messages: [{ role: "user", content: "x" }],
    executeTool: async () => {
      throw new Error("boom");
    },
  });

  // The turn survives: the model got an is_error tool_result and answered anyway.
  assert.equal(res.text, "도구 실패를 확인했습니다");
});

test("a runaway tool loop stops at the token budget", async () => {
  reset();
  mock.repeatToolCall("never_satisfied", {});

  // mockProvider bills 15 tokens per call, so a 40-token budget trips on the third.
  await assert.rejects(
    () =>
      aiService.runToolLoop({
        messages: [{ role: "user", content: "x" }],
        executeTool: async () => "still nothing",
        tokenBudget: 40,
        maxSteps: 100,
      }),
    (err) => {
      assert.equal(err.errorCode, "AI_BUDGET_EXCEEDED");
      assert.equal(err.statusCode, 429);
      return true;
    }
  );
});

test("a loop of cheap calls stops at the step cap", async () => {
  reset();
  mock.repeatToolCall("never_satisfied", {});

  const res = await aiService.runToolLoop({
    messages: [{ role: "user", content: "x" }],
    executeTool: async () => "still nothing",
    tokenBudget: 10_000_000, // deliberately out of reach so only the step cap can stop this
    maxSteps: 4,
  });

  assert.equal(res.stopReason, "max_steps");
  assert.equal(res.steps.length, 4);
});

test("a refusal is returned instead of read as content", async () => {
  reset();
  mock.pushRefusal("cyber");

  const res = await aiService.runToolLoop({
    messages: [{ role: "user", content: "x" }],
    executeTool: async () => "unused",
  });

  assert.equal(res.stopReason, "refusal");
  assert.equal(res.refusalCategory, "cyber");
  assert.equal(res.text, "");
});

test("usage accumulates across the loop", async () => {
  reset();
  mock.pushToolCall("t", {});
  mock.pushToolCall("t", {});
  mock.pushText("done");

  const res = await aiService.runToolLoop({
    messages: [{ role: "user", content: "x" }],
    executeTool: async () => "ok",
  });

  // 3 calls × (10 in + 5 out)
  assert.equal(res.usage.inputTokens, 30);
  assert.equal(res.usage.outputTokens, 15);
  assert.equal(res.spentTokens, 45);
});


