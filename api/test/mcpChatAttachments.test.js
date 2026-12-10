// IST-53 — quick-chat files named on the MCP tools a local runner calls.
//
// The bytes stay on the user's computer, so the server's half of the contract is: check the ids'
// shape and count before anything is created, and hand the relay app a marker line naming the
// issue they belong to. Whether an id is this conversation's is checked by the app (Rust tests).

const test = require("node:test");
const assert = require("node:assert");

process.env.AWS_REGION = process.env.AWS_REGION || "ap-northeast-2";
process.env.DYNAMODB_TABLE_NAME = process.env.DYNAMODB_TABLE_NAME || "test-users";

const { TOOLS, callTool, CHAT_ATTACHMENTS_MARKER } = require("../src/mcp/tools");

function fakeClient() {
  const calls = [];
  return {
    calls,
    async get(path) {
      calls.push(["GET", path]);
      if (path.startsWith("/api/projects/")) return { id: "p_dev", prefix: "DEV" };
      if (path.startsWith("/api/issues/")) return { id: "i_7", projectId: "p_dev", code: "DEV-7", title: "기존" };
      return null;
    },
    async post(path, body) {
      calls.push(["POST", path, body]);
      return { id: "i_1", projectId: body.projectId, code: "DEV-1", title: body.title };
    },
    async postForm() { throw new Error("no file upload expected"); },
  };
}

const textOf = (res) => res.content.map((c) => c.text).join("\n");
const pendingOf = (res) => {
  const line = textOf(res).split("\n").find((l) => l.startsWith(CHAT_ATTACHMENTS_MARKER));
  return line ? JSON.parse(line.slice(CHAT_ATTACHMENTS_MARKER.length)) : null;
};

test("create_issue, create_ticket and attach_file take chat attachment ids", () => {
  for (const name of ["create_issue", "create_ticket", "attach_file"]) {
    const tool = TOOLS.find((x) => x.name === name);
    assert.equal(tool.inputSchema.properties.attachments.type, "array", name);
  }
  assert.deepEqual(TOOLS.find((x) => x.name === "attach_file").inputSchema.required, ["code"]);
});

test("create_issue answers the pending files for the created issue, paths reduced to ids", async () => {
  const client = fakeClient();
  const res = await callTool(client, "create_issue", {
    projectPrefix: "DEV",
    title: "스크린숏 버그",
    attachments: ["/tmp/x/att_abc", "att_def", "att_abc"],
  });
  assert.ok(!res.isError, textOf(res));
  assert.match(textOf(res), /이슈 생성 완료 \(code=DEV-1, id=i_1\)/);
  assert.deepEqual(pendingOf(res), { issueId: "i_1", projectId: "p_dev", code: "DEV-1", attachments: ["att_abc", "att_def"] });
  // The ids never reach the issue body — the app uploads the bytes.
  assert.equal(client.calls.find((c) => c[0] === "POST")[2].attachments, undefined);
});

test("without attachments the answer is unchanged", async () => {
  const res = await callTool(fakeClient(), "create_issue", { projectPrefix: "DEV", title: "t" });
  assert.equal(textOf(res), "이슈 생성 완료 (code=DEV-1, id=i_1)");
});

test("a malformed id or too many ids refuse before the issue is created", async () => {
  for (const attachments of [["../../etc/passwd"], ["att_ok", "nope"], Array.from({ length: 11 }, (_, i) => `att_${i}`)]) {
    const client = fakeClient();
    const res = await callTool(client, "create_issue", { projectPrefix: "DEV", title: "t", attachments });
    assert.equal(res.isError, true, JSON.stringify(attachments));
    assert.equal(client.calls.length, 0);
  }
});

test("create_ticket carries the pending files too", async () => {
  const res = await callTool(fakeClient(), "create_ticket", {
    projectPrefix: "CS", title: "문의", accountId: "acc_1", attachments: ["att_q"],
  });
  assert.deepEqual(pendingOf(res)?.attachments, ["att_q"]);
  assert.equal(pendingOf(res)?.code, "DEV-1");
});

test("attach_file with only attachments queues them on the existing issue", async () => {
  const res = await callTool(fakeClient(), "attach_file", { code: "DEV-7", attachments: ["att_z"] });
  assert.ok(!res.isError, textOf(res));
  assert.deepEqual(pendingOf(res), { issueId: "i_7", projectId: "p_dev", code: "DEV-7", attachments: ["att_z"] });
});

test("attach_file needs a filePath or attachments", async () => {
  const res = await callTool(fakeClient(), "attach_file", { code: "DEV-7" });
  assert.equal(res.isError, true);
});
