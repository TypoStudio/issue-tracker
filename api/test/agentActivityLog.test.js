// IST-50 — agent sessions and trigger jobs in an issue's history.
//
// The rows are written straight to the issue record. What matters: one row per session/job however
// many times it is reported, an end only for a session whose start was logged, a duration measured
// from that start, and no trigger or notification following from the write.

const test = require("node:test");
const assert = require("node:assert");

process.env.AWS_REGION = process.env.AWS_REGION || "ap-northeast-2";
process.env.DYNAMODB_TABLE_NAME = process.env.DYNAMODB_TABLE_NAME || "t";
process.env.JWT_SECRET = process.env.JWT_SECRET || "x";

const ORG = "org_1";
const PROJECT = "p_hist";

// issueManagerService destructures getRepos when it is first required, so the registry is patched
// once and every repo call goes through `current`, which each test replaces.
let current = null;
const repos = require("../src/repositories");
repos.getRepos = () => current;
const svc = require("../src/services/issueManagerService");

function setup() {
  const orgService = require("../src/services/orgService");
  const triggerService = require("../src/services/triggerService");
  const issue = { id: "i1", code: "FON-1", projectId: PROJECT, activities: [] };
  const events = [];
  const dispatched = [];
  const savedOrg = orgService.getOrgById;
  const savedDispatch = triggerService.dispatch;
  current = {
    orgRepo: { getProject: async (id) => (id === PROJECT ? { id, orgIds: [ORG] } : null) },
    issueRepo: {
      getById: async (_o, _p, id) => (id === issue.id ? { ...issue, activities: issue.activities.slice() } : null),
      update: async (_o, _p, _id, patch) => { Object.assign(issue, patch); return issue; },
    },
    activityRepo: { record: async (_o, _p, e) => { events.push(e); return e; } },
  };
  orgService.getOrgById = async () => ({ id: ORG, emailLang: "ko" });
  triggerService.dispatch = (...args) => { dispatched.push(args); };
  return {
    svc, issue, events, dispatched,
    restore() {
      orgService.getOrgById = savedOrg;
      triggerService.dispatch = savedDispatch;
    },
  };
}

test("a session start and end each leave one history line, and a repeated report adds nothing", async () => {
  const s = setup();
  try {
    const started = await s.svc.recordAgentActivity(PROJECT, "i1", {
      type: "agent_session_started",
      params: { sessionId: "ses_abcdef123", runner: "Claude", model: "opus", permissionMode: "auto" },
      userId: "u1", userName: "홍길동",
    });
    assert.ok(started);
    assert.match(started.description, /에이전트 세션 시작 \(Claude · opus · auto\) · 세션 ses_abcd/);
    assert.equal(await s.svc.recordAgentActivity(PROJECT, "i1", { type: "agent_session_started", params: { sessionId: "ses_abcdef123" } }), null);

    // Pretend the session started 90 seconds ago.
    s.issue.activities[0].timestamp = new Date(Date.now() - 90_000).toISOString();
    const ended = await s.svc.recordAgentActivity(PROJECT, "i1", { type: "agent_session_ended", params: { sessionId: "ses_abcdef123", reason: "stopped" } });
    assert.ok(ended);
    assert.ok(Math.abs(ended.params.durationMs - 90_000) < 2000);
    assert.match(ended.description, /에이전트 세션 종료: 중단 · 1분 3[01]초/);
    // Two windows saw the same end.
    assert.equal(await s.svc.recordAgentActivity(PROJECT, "i1", { type: "agent_session_ended", params: { sessionId: "ses_abcdef123", reason: "exited" } }), null);

    assert.deepEqual(s.issue.activities.map((a) => a.type), ["agent_session_started", "agent_session_ended"]);
    assert.deepEqual(s.events.map((e) => e.eventType), ["agent_session_started", "agent_session_ended"]);
    // Writing the history wakes nothing.
    assert.equal(s.dispatched.length, 0);
  } finally { s.restore(); }
});

test("a session whose start was never logged gets no end line", async () => {
  const s = setup();
  try {
    assert.equal(await s.svc.recordAgentActivity(PROJECT, "i1", { type: "agent_session_ended", params: { sessionId: "other", reason: "exited" } }), null);
    assert.equal(s.issue.activities.length, 0);
  } finally { s.restore(); }
});

test("an end reported late is placed at the session's last activity, never before its start", async () => {
  const s = setup();
  try {
    await s.svc.recordAgentActivity(PROJECT, "i1", { type: "agent_session_started", params: { sessionId: "s1" } });
    const startMs = Date.now() - 600_000;
    s.issue.activities[0].timestamp = new Date(startMs).toISOString();
    const lastActivity = startMs + 120_000;
    const ended = await s.svc.recordAgentActivity(PROJECT, "i1", { type: "agent_session_ended", params: { sessionId: "s1", reason: "failed" }, at: lastActivity });
    assert.equal(ended.params.durationMs, 120_000);
    assert.equal(ended.timestamp, new Date(lastActivity).toISOString());

    await s.svc.recordAgentActivity(PROJECT, "i1", { type: "agent_session_started", params: { sessionId: "s2" } });
    const skewed = await s.svc.recordAgentActivity(PROJECT, "i1", { type: "agent_session_ended", params: { sessionId: "s2" }, at: 1 });
    assert.equal(skewed.params.durationMs, 0);
    assert.equal(skewed.params.reason, "exited");
  } finally { s.restore(); }
});

test("job lines are keyed by job id, and a job closes once", async () => {
  const s = setup();
  try {
    const created = await s.svc.recordAgentActivity(PROJECT, "i1", {
      type: "agent_job_created", params: { jobId: "job_12345678x", triggerName: "Fixer", eventType: "issue.updated" },
    });
    assert.ok(created);
    const closed = await s.svc.recordAgentActivity(PROJECT, "i1", {
      type: "agent_job_closed", params: { jobId: "job_12345678x", triggerName: "Fixer", result: "done", sessionId: "s9" },
    });
    assert.ok(closed);
    assert.equal(await s.svc.recordAgentActivity(PROJECT, "i1", { type: "agent_job_closed", params: { jobId: "job_12345678x", result: "failed" } }), null);
    assert.equal(s.issue.activities.length, 2);
    assert.equal(closed.params.sessionId, "s9");
  } finally { s.restore(); }
});

test("an unknown type or issue writes nothing", async () => {
  const s = setup();
  try {
    assert.equal(await s.svc.recordAgentActivity(PROJECT, "i1", { type: "status_changed", params: { sessionId: "x" } }), null);
    assert.equal(await s.svc.recordAgentActivity(PROJECT, "nope", { type: "agent_session_started", params: { sessionId: "x" } }), null);
    assert.equal(s.issue.activities.length, 0);
  } finally { s.restore(); }
});

test("job lines fired at the same moment do not overwrite each other", async () => {
  const s = setup();
  try {
    await Promise.all(["a", "b", "c"].map((id) => s.svc.recordAgentActivity(PROJECT, "i1", {
      type: "agent_job_created", params: { jobId: id, triggerName: id, eventType: "issue.updated" },
    })));
    assert.deepEqual(s.issue.activities.map((a) => a.params.jobId).sort(), ["a", "b", "c"]);
  } finally { s.restore(); }
});

test("a late end has the same time in the issue and in the activity table", async () => {
  const s = setup();
  try {
    await s.svc.recordAgentActivity(PROJECT, "i1", { type: "agent_session_started", params: { sessionId: "s1" } });
    s.issue.activities[0].timestamp = new Date(Date.now() - 60_000).toISOString();
    const at = Date.now() - 30_000;
    const row = await s.svc.recordAgentActivity(PROJECT, "i1", { type: "agent_session_ended", params: { sessionId: "s1" }, at });
    assert.equal(s.events.at(-1).createdAt, row.timestamp);
  } finally { s.restore(); }
});

test("a session that ended and was written into again gets a restart line, and its next end is timed from it", async () => {
  const s = setup();
  try {
    const add = (type, params, extra) => s.svc.recordAgentActivity(PROJECT, "i1", { type, params, ...extra });
    // A restart of a session that never ended is not one.
    assert.equal(await add("agent_session_restarted", { sessionId: "s1" }), null);
    await add("agent_session_started", { sessionId: "s1" });
    assert.equal(await add("agent_session_restarted", { sessionId: "s1" }), null);
    s.issue.activities[0].timestamp = new Date(Date.now() - 300_000).toISOString();
    await add("agent_session_ended", { sessionId: "s1", reason: "exited" }, { at: Date.now() - 200_000 });
    const restarted = await add("agent_session_restarted", { sessionId: "s1" });
    assert.ok(restarted);
    assert.match(restarted.description, /에이전트 세션 재시작/);
    // Two windows saw the same restart.
    assert.equal(await add("agent_session_restarted", { sessionId: "s1" }), null);
    restarted.timestamp = new Date(Date.now() - 60_000).toISOString();
    s.issue.activities[s.issue.activities.length - 1].timestamp = restarted.timestamp;
    const second = await add("agent_session_ended", { sessionId: "s1", reason: "stopped" });
    assert.ok(Math.abs(second.params.durationMs - 60_000) < 2000);
    assert.deepEqual(s.issue.activities.map((a) => a.type),
      ["agent_session_started", "agent_session_ended", "agent_session_restarted", "agent_session_ended"]);
  } finally { s.restore(); }
});

test("a person reviving a trigger job's conversation counts as a restart of it", async () => {
  const s = setup();
  try {
    const add = (type, params) => s.svc.recordAgentActivity(PROJECT, "i1", { type, params });
    await add("agent_job_session", { jobId: "j1", sessionId: "conv_9", resumed: false, triggerName: "T" });
    await add("agent_job_closed", { jobId: "j1", sessionId: "conv_9", result: "done", triggerName: "T" });
    assert.ok(await add("agent_session_restarted", { sessionId: "conv_9" }));
    assert.ok(await add("agent_session_ended", { sessionId: "conv_9", reason: "exited" }));
  } finally { s.restore(); }
});

test("a resumed job session reads as a restart in the history text", async () => {
  const s = setup();
  try {
    const row = await s.svc.recordAgentActivity(PROJECT, "i1", { type: "agent_job_session", params: { jobId: "j2", sessionId: "conv_2", resumed: true, triggerName: "작업 완료" } });
    assert.match(row.description, /이전 대화를 이어 세션 재시작: 작업 완료/);
    assert.equal(await s.svc.recordAgentActivity(PROJECT, "i1", { type: "agent_job_session", params: { jobId: "j2", sessionId: "conv_2", resumed: true } }), null);
  } finally { s.restore(); }
});
