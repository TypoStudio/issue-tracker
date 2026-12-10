// AIW-4-1 — the natural-language path.
//
// Two layers, deliberately separated:
//   1. Wiring, against the mock provider. Deterministic, runs everywhere, is what CI gates on.
//   2. Tool selection, against the real model. Gated on ANTHROPIC_API_KEY because it costs money
//      and is not deterministic — it measures accuracy, so it reports a rate rather than passing
//      or failing on a single query.

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

process.env.AI_PROVIDER = "mock";

const provider = require("../src/services/modelProvider");
const mock = require("../src/services/modelProvider/mockProvider");
const intentRunner = require("../src/services/intentRunner");
const agentAsk = require("../src/services/agentAskService");
const fakeRunRepo = require("./helpers/fakeRunRepo");

// Every ask opens a run, so the repository has to be stubbed even for tests that only care
// about tool wiring.
let repo = null;

function fakeReq(over = {}) {
  return {
    user: { sub: "user_1" },
    actor: { userId: "user_1", type: "human" },
    activeOrgId: "org_1",
    ...over,
  };
}

function reset() {
  mock.reset();
  provider.resetProvider();
  if (repo) repo.restore();
  repo = fakeRunRepo.install();
}

test("a plain question comes back as an answer", async () => {
  reset();
  mock.pushText("현재 진행 중인 이슈는 3건입니다");

  const res = await agentAsk.ask({ question: "진행 중인 이슈 몇 개야?", req: fakeReq() });

  assert.equal(res.answer, "현재 진행 중인 이슈는 3건입니다");
  assert.equal(res.stopReason, "end_turn");
  assert.deepEqual(res.toolCalls, []);
});

test("an empty question is rejected before any model call", async () => {
  reset();
  await assert.rejects(
    () => agentAsk.ask({ question: "   ", req: fakeReq() }),
    (e) => e.statusCode === 400
  );
  assert.equal(mock.calls.length, 0, "the model must not be called for an empty question");
});

test("read-only by default — write tools are not offered to the model", async () => {
  reset();
  mock.pushText("ok");

  await agentAsk.ask({ question: "아무거나", req: fakeReq() });

  const offered = mock.calls[0].tools.map(t => t.name);
  assert.ok(offered.includes("search_issues"), "read tools must be available");
  assert.ok(
    !offered.includes("update_issue_fields"),
    "a write tool reaching the model without an approval path in front of it is the failure this guards"
  );
  assert.ok(!offered.includes("create_issue_with_setup"));
});

test("allowWrites opts the write tools in", async () => {
  reset();
  mock.pushText("ok");

  await agentAsk.ask({ question: "아무거나", req: fakeReq(), allowWrites: true });

  const offered = mock.calls[0].tools.map(t => t.name);
  assert.ok(offered.includes("update_issue_fields"));
});

test("a hallucinated tool name is handed back instead of aborting the turn", async () => {
  reset();
  mock.pushToolCall("no_such_tool", {});
  mock.pushText("죄송합니다, 다시 시도했습니다");

  const res = await agentAsk.ask({ question: "x", req: fakeReq() });

  assert.equal(res.answer, "죄송합니다, 다시 시도했습니다");
  assert.deepEqual(res.toolCalls, [], "a rejected call must not be recorded as executed");
});

test("navigate_to is lifted out of the transcript for the client", async () => {
  reset();
  mock.pushToolCall("navigate_to", {
    target: "issues",
    reason: "미완료 업무 목록을 보여드립니다",
    filters: { assigneeId: "@me", status: "backlog,planned,in_progress,review" },
  });
  mock.pushText("이슈관리 화면으로 이동했습니다");

  const res = await agentAsk.ask({ question: "내 미완료 업무", req: fakeReq() });

  assert.ok(res.navigation, "navigation must be returned separately, not buried in the answer");
  assert.equal(res.navigation.target, "issues");
  assert.equal(res.navigation.route, "issues");
  // The reason travels with it: the client shows the destination before moving so the user can
  // decline, which is the whole point of not navigating server-side.
  assert.equal(res.navigation.reason, "미완료 업무 목록을 보여드립니다");
  assert.deepEqual(res.navigation.filters, {
    assigneeId: "@me",
    status: "backlog,planned,in_progress,review",
  });
});

test("navigate_to rejects a target that is not on the allow-list", async () => {
  reset();
  const nav = require("../src/services/intentExecutors/navigateTo");
  assert.throws(
    () => nav.validate({ target: "https://evil.example", reason: "x" }),
    (e) => e.statusCode === 400
  );
});

test("navigate_to requires a reason", async () => {
  reset();
  const nav = require("../src/services/intentExecutors/navigateTo");
  assert.throws(() => nav.validate({ target: "issues" }), (e) => e.statusCode === 400);
});

test("search_issues rejects a status value the UI does not have", async () => {
  const search = require("../src/services/intentExecutors/searchIssues");
  // `normal` is the one a model invents most often, because every other tracker has it.
  assert.throws(() => search.validate({ priority: "normal" }), (e) => {
    assert.match(e.message, /normal/);
    return e.statusCode === 400;
  });
  assert.throws(() => search.validate({ status: "open" }), (e) => e.statusCode === 400);
  // Valid multi-value lists pass through untouched.
  assert.equal(
    search.validate({ status: "backlog,in_progress" }).status,
    "backlog,in_progress"
  );
});

test("the context block carries volatile values, not the system prompt", async () => {
  reset();
  mock.pushText("ok");

  await agentAsk.ask({
    question: "이거 요약해줘",
    req: fakeReq(),
    context: { route: "issue-detail", issueCode: "FON-7" },
  });

  const call = mock.calls[0];
  const systemText = typeof call.system === "string" ? call.system : JSON.stringify(call.system);
  // Anything per-user or per-request in the system prompt splits the prompt cache across every
  // user in the organization and silently costs full price on every call.
  assert.ok(!systemText.includes("FON-7"), "issue code must not reach the cached prefix");
  assert.ok(!systemText.includes("user_1"), "user id must not reach the cached prefix");

  const joined = JSON.stringify(call.messages);
  assert.ok(joined.includes("FON-7"), "the context has to reach the model somewhere");
  assert.ok(joined.includes("현재 시각"));
});

test("the system prompt pins the enum values the UI actually uses", () => {
  // A model that offers `normal` produces a filter matching nothing, which reads to the user as a
  // broken agent rather than a bad enum.
  assert.ok(agentAsk.SYSTEM_PROMPT.includes("urgent, critical, high, medium, low"));
  assert.ok(agentAsk.SYSTEM_PROMPT.includes("backlog,planned,in_progress,review"));
});

// ── Tool-selection accuracy (real model; skipped without a key) ────────────────

const FIXTURES = JSON.parse(
  fs.readFileSync(path.join(__dirname, "fixtures", "nl-queries.json"), "utf8")
);

test("the fixture set covers both languages and only real tools", () => {
  // A floor and a balance, not an exact count. The set is meant to grow as tools are added, and
  // pinning the number turned "we covered a new tool" into a failing test — which teaches people
  // to delete a fixture to make room.
  assert.ok(FIXTURES.length >= 20, `fixture 가 ${FIXTURES.length}건 — 게이트는 20건을 전제한다`);
  const ko = FIXTURES.filter(f => f.lang === "ko").length;
  const en = FIXTURES.filter(f => f.lang === "en").length;
  // Neither language may become a token presence: the product ships in both, and a set that is
  // 90% Korean would pass while saying nothing about the English path.
  assert.ok(ko >= 10 && en >= 10, `언어 균형 ko=${ko} en=${en}`);
  for (const f of FIXTURES) {
    assert.ok(
      intentRunner.has(f.expect.tool),
      `fixture expects '${f.expect.tool}', which is not a registered intent`
    );
  }
});

test(
  "tool selection accuracy on the fixture set",
  { skip: !process.env.ANTHROPIC_API_KEY && "ANTHROPIC_API_KEY not set" },
  async () => {
    // Runs against the real model. The bar is a rate, not per-query correctness: natural language
    // has more than one defensible reading, and a suite that fails on one debatable query gets
    // muted rather than fixed.
    provider.resetProvider();
    process.env.AI_PROVIDER = "cloud";

    const tools = intentRunner.getToolDefinitions({ scopes: ["issues:read"] });
    const impl = provider.getProvider();

    let hit = 0;
    const misses = [];
    for (const f of FIXTURES) {
      const res = await impl.complete({
        system: agentAsk.SYSTEM_PROMPT,
        messages: [{ role: "user", content: f.input }],
        tools,
      });
      const called = res.toolCalls[0]?.name;
      if (called === f.expect.tool) hit += 1;
      else misses.push(`${f.input} → ${called || "(none)"} (expected ${f.expect.tool})`);
    }

    process.env.AI_PROVIDER = "mock";
    provider.resetProvider();

    const rate = hit / FIXTURES.length;
    console.log(`tool selection: ${hit}/${FIXTURES.length} (${(rate * 100).toFixed(0)}%)`);
    for (const m of misses) console.log("  miss:", m);
    assert.ok(rate >= 0.9, `accuracy ${(rate * 100).toFixed(0)}% is below the 90% bar`);
  }
);

test("an ask opens a run and completes it", async () => {
  reset();
  mock.pushToolCall("search_issues", { status: "triage" });
  mock.pushText("2건 있습니다");

  const res = await agentAsk.ask({ question: "트리아지 뭐 있어?", req: fakeReq() });

  assert.ok(res.runId, "every turn must be traceable to a run");
  const run = await repo.fake.getRun("org_1", res.runId);
  assert.equal(run.status, "completed");
  assert.ok(run.tokenUsage.inputTokens > 0, "the run must carry what it cost");

  const events = await repo.fake.listEvents("org_1", res.runId);
  const tool = events.find(e => e.type === "tool_call");
  assert.equal(tool.name, "search_issues");
  // The arguments of a read are conversation content — a keyword is the question rephrased — and
  // the default content mode drops them. What the run keeps is that the call happened.
  assert.equal(tool.input, null);
  assert.equal(tool.inputOmitted, true);
});

test("a failed ask leaves the run in failed, not dangling", async () => {
  reset();
  // An unconfigured provider is the cheapest way to make the loop throw; what is under test is
  // the run's final state, not which failure produced it.
  process.env.AI_PROVIDER = "cloud";
  const savedKey = process.env.ANTHROPIC_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  provider.resetProvider();

  await assert.rejects(
    () => agentAsk.ask({ question: "x", req: fakeReq() }),
    (e) => e.errorCode === "AI_NOT_CONFIGURED"
  );

  process.env.AI_PROVIDER = "mock";
  if (savedKey) process.env.ANTHROPIC_API_KEY = savedKey;
  provider.resetProvider();

  const runs = await repo.fake.listRuns("org_1", {});
  assert.equal(
    runs.items[0].status,
    "failed",
    "a crashed turn must not leave a run stuck mid-flight"
  );
  const events = await repo.fake.listEvents("org_1", runs.items[0].runId);
  assert.ok(events.some(e => e.type === "error"), "the failure has to be recorded, not just the status");
});

test('team and personal instructions travel in the messages, not the system prompt', async () => {
  reset()
  mock.pushText('ok')

  const req = fakeReq()
  req.currentUser = {
    teamAgentInstructions: '우리 팀은 항상 담당자를 먼저 확인한다',
    agentInstructions: '나는 짧은 답을 선호한다',
  }
  await agentAsk.ask({ question: '뭐 해야 해?', req })

  const call = mock.calls[0]
  const systemText = typeof call.system === 'string' ? call.system : JSON.stringify(call.system)
  // Per-team and per-user text in the cached prefix splits the prompt cache along that axis and
  // charges every user full price for an otherwise identical prefix.
  assert.ok(!systemText.includes('우리 팀은'), 'team guidance must not reach the cached prefix')
  assert.ok(!systemText.includes('짧은 답'), 'personal guidance must not reach the cached prefix')

  const joined = JSON.stringify(call.messages)
  assert.ok(joined.includes('team_instructions'))
  assert.ok(joined.includes('personal_instructions'))
  // Team first: the organization speaks before the individual preference narrows it.
  assert.ok(joined.indexOf('team_instructions') < joined.indexOf('personal_instructions'))
})

test('no instructions means no extra message', async () => {
  reset()
  mock.pushText('ok')
  await agentAsk.ask({ question: 'x', req: fakeReq() })
  assert.ok(!JSON.stringify(mock.calls[0].messages).includes('team_instructions'))
})
