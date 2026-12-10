// IST-91: custom field values are stored, invalid input is refused, and records holding the old
// validation result read as empty.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

process.env.AWS_REGION = process.env.AWS_REGION || "us-east-1";
process.env.DYNAMODB_TABLE_NAME = process.env.DYNAMODB_TABLE_NAME || "test-users";

const { getRepos } = require("../src/repositories");
const customFieldSvc = require("../src/services/customFieldService");
const svc = require("../src/services/issueManagerService");
const authSvc = require("../src/services/authService");
const visSvc = require("../src/services/issueVisibility");
const workloadSvc = require("../src/services/workloadService");
const ctrl = require("../src/controllers/issueController");
const errorHandler = require("../src/middleware/errorHandler");

const ORG = "org1";
const DEFS = [
  { key: "points", label: "포인트", type: "number" },
  { key: "note", label: "메모", type: "string" },
  { key: "flag", label: "플래그", type: "boolean" },
  { key: "tier", label: "등급", type: "select", options: ["a", "b"] },
  { key: "areas", label: "영역", type: "multiselect", options: ["x", "y"] },
  { key: "due", label: "기한", type: "date" },
  { key: "owner_only", label: "프로젝트용", type: "string", appliesTo: "project" },
];
const REQUIRED = { key: "must", label: "필수값", type: "string", required: true };

let currentDefs = DEFS;
getRepos().configRepo.listCustomFields = async () => currentDefs;

function withDefs(defs, fn) {
  return async () => {
    currentDefs = defs;
    try { await fn(); } finally { currentDefs = DEFS; }
  };
}

const refusedWith = async (promise, fields) => {
  await assert.rejects(promise, (err) => {
    assert.equal(err.statusCode, 400);
    assert.equal(err.errorCode, "CUSTOM_FIELD_INVALID");
    assert.deepEqual(err.data.fields, fields);
    return true;
  });
};

// ── validateValues ──

test("create returns the values to store, with number strings as numbers and blanks left out", async () => {
  const out = await customFieldSvc.validateValues(ORG, {
    points: "3.5", note: "hello", flag: false, tier: "a", areas: ["x", "y"], due: "2026-11-10", blank: "", none: null,
  });
  assert.deepEqual(out, { points: 3.5, note: "hello", flag: false, tier: "a", areas: ["x", "y"], due: "2026-11-10" });
});

test("each wrong type is refused with the field and the reason", async () => {
  const cases = [
    [{ points: "abc" }, "points", "NOT_NUMBER"],
    [{ points: [1] }, "points", "NOT_NUMBER"],
    [{ flag: "true" }, "flag", "NOT_BOOLEAN"],
    [{ tier: "z" }, "tier", "NOT_IN_OPTIONS"],
    [{ areas: "x" }, "areas", "NOT_IN_OPTIONS"],
    [{ areas: ["x", "q"] }, "areas", "NOT_IN_OPTIONS"],
    [{ due: "not a date" }, "due", "INVALID_DATE"],
    [{ due: "foo 1" }, "due", "INVALID_DATE"],
    [{ due: 123 }, "due", "INVALID_DATE"],
    [{ note: { nested: true } }, "note", "NOT_STRING"],
  ];
  for (const [values, key, code] of cases) {
    await refusedWith(customFieldSvc.validateValues(ORG, values), [{ key, code }]);
  }
});

test("every wrong field is reported at once", async () => {
  await refusedWith(customFieldSvc.validateValues(ORG, { points: "abc", tier: "z" }), [
    { key: "points", code: "NOT_NUMBER" },
    { key: "tier", code: "NOT_IN_OPTIONS" },
  ]);
});

test("a key with no definition is refused on create, including one defined for another target", async () => {
  await refusedWith(customFieldSvc.validateValues(ORG, { nope: 1 }), [{ key: "nope", code: "UNKNOWN_FIELD" }]);
  await refusedWith(customFieldSvc.validateValues(ORG, { owner_only: "x" }), [{ key: "owner_only", code: "UNKNOWN_FIELD" }]);
});

test("customFields must be an object", async () => {
  for (const bad of ["text", 5, true, ["a"], [{ key: "x" }]]) {
    await refusedWith(customFieldSvc.validateValues(ORG, bad), [{ key: "customFields", code: "NOT_OBJECT" }]);
  }
});

test("required applies to every definition on create, and a blank list counts as empty", withDefs([...DEFS, REQUIRED], async () => {
  await refusedWith(customFieldSvc.validateValues(ORG, { note: "x" }), [{ key: "must", code: "REQUIRED" }]);
  await refusedWith(customFieldSvc.validateValues(ORG, { must: "   " }), [{ key: "must", code: "REQUIRED" }]);
  await refusedWith(customFieldSvc.validateValues(ORG, { must: [] }), [{ key: "must", code: "REQUIRED" }]);
  assert.deepEqual(await customFieldSvc.validateValues(ORG, { must: "v" }), { must: "v" });
}));

test("update merges: a key left out keeps its value and a blank value clears it", async () => {
  const stored = { points: 1, note: "keep", tier: "a" };
  assert.deepEqual(await customFieldSvc.validateValues(ORG, { points: 2, tier: null }, "issue", stored), { points: 2, note: "keep" });
});

test("update does not require a field the request left out, but refuses blanking one", withDefs([...DEFS, REQUIRED], async () => {
  assert.deepEqual(await customFieldSvc.validateValues(ORG, { note: "x" }, "issue", {}), { note: "x" });
  await refusedWith(customFieldSvc.validateValues(ORG, { must: "" }, "issue", { must: "had" }), [{ key: "must", code: "REQUIRED" }]);
  await refusedWith(customFieldSvc.validateValues(ORG, { must: null }, "issue", {}), [{ key: "must", code: "REQUIRED" }]);
}));

test("a deleted field keeps its value, can be echoed back or cleared, but cannot be changed", async () => {
  const stored = { gone: "old", note: "n" };
  assert.deepEqual(await customFieldSvc.validateValues(ORG, { note: "m" }, "issue", stored), { gone: "old", note: "m" });
  assert.deepEqual(await customFieldSvc.validateValues(ORG, { gone: "old" }, "issue", stored), stored);
  assert.deepEqual(await customFieldSvc.validateValues(ORG, { gone: null }, "issue", stored), { note: "n" });
  await refusedWith(customFieldSvc.validateValues(ORG, { gone: "new" }, "issue", stored), [{ key: "gone", code: "UNKNOWN_FIELD" }]);
  await refusedWith(customFieldSvc.validateValues(ORG, { brand_new: 1 }, "issue", stored), [{ key: "brand_new", code: "UNKNOWN_FIELD" }]);
});

test("a stored value is not re-checked when the definition changed after it was saved", async () => {
  const stored = { points: "was text" };
  assert.deepEqual(await customFieldSvc.validateValues(ORG, { points: "was text", note: "x" }, "issue", stored), { points: "was text", note: "x" });
  await refusedWith(customFieldSvc.validateValues(ORG, { points: "other" }, "issue", stored), [{ key: "points", code: "NOT_NUMBER" }]);
});

test("a client echoing a legacy [] or error list changes nothing", withDefs([...DEFS, REQUIRED], async () => {
  for (const legacy of [[], [{ key: "must", code: "REQUIRED" }], null]) {
    assert.deepEqual(await customFieldSvc.validateValues(ORG, legacy), {});
    assert.deepEqual(await customFieldSvc.validateValues(ORG, legacy, "issue", { note: "keep" }), { note: "keep" });
  }
}));

test("a legacy list as the stored value counts as nothing stored", async () => {
  for (const legacy of [[], [{ key: "points", code: "NOT_NUMBER" }]]) {
    assert.deepEqual(await customFieldSvc.validateValues(ORG, { note: "x" }, "issue", legacy), { note: "x" });
  }
});

test("checkValues still reports an error list for the .itk import", () => {
  assert.deepEqual(customFieldSvc.checkValues(DEFS, { points: "abc", note: "ok" }), [{ key: "points", code: "NOT_NUMBER" }]);
  assert.deepEqual(customFieldSvc.checkValues([REQUIRED], {}), [{ key: "must", code: "REQUIRED" }]);
  assert.deepEqual(customFieldSvc.checkValues(DEFS, {}), []);
});

// ── error response ──

function respond(err, acceptLanguage) {
  const res = { body: null, code: null, set() {}, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
  const realError = console.error;
  console.error = () => {};
  try { errorHandler(err, { headers: { "accept-language": acceptLanguage } }, res, () => {}); } finally { console.error = realError; }
  return res;
}

test("the 400 carries per-field detail and a translated message", async () => {
  const err = await customFieldSvc.validateValues(ORG, { points: "abc", tier: "z", nope: 1 }).catch((e) => e);
  const ko = respond(err, "ko");
  assert.equal(ko.code, 400);
  assert.equal(ko.body.error.code, "CUSTOM_FIELD_INVALID");
  assert.deepEqual(ko.body.data.fields, [
    { key: "nope", code: "UNKNOWN_FIELD" },
    { key: "points", code: "NOT_NUMBER" },
    { key: "tier", code: "NOT_IN_OPTIONS" },
  ]);
  assert.match(ko.body.message, /포인트/);
  assert.match(ko.body.message, /a\/b/);
  assert.doesNotMatch(ko.body.message, /errors\.|\{\w+\}/);
  const en = respond(err, "en");
  assert.match(en.body.message, /must be a number/);
  assert.doesNotMatch(en.body.message, /errors\.|\{\w+\}/);
});

test("a non-object is refused with a translated message too", async () => {
  const err = await customFieldSvc.validateValues(ORG, "text").catch((e) => e);
  const res = respond(err, "en");
  assert.equal(res.code, 400);
  assert.equal(res.body.message, "The custom field values are not valid");
});

test("the type and appliesTo errors on a definition fill in their allowed values", async () => {
  const typeErr = await customFieldSvc.putCustomField(ORG, { key: "ab", label: "x", type: "bad" }).catch((e) => e);
  assert.equal(respond(typeErr, "en").body.message, "type must be one of string/number/boolean/select/multiselect/date.");
  const appliesErr = await customFieldSvc.putCustomField(ORG, { key: "ab", label: "x", type: "string", appliesTo: "bad" }).catch((e) => e);
  assert.equal(respond(appliesErr, "en").body.message, "appliesTo must be one of issue/project/team.");
});

// ── controllers ──

const PID = "p1";
const baseReq = (extra) => ({
  activeOrgId: ORG,
  params: {},
  headers: {},
  user: { sub: "me", name: "Me" },
  currentUser: { userId: "me", name: "Me", userRole: "master", memberships: [{ orgId: ORG, userRole: "master", orgRole: "owner" }], projectIds: [PID] },
  ...extra,
});

async function run(handler, req) {
  const saved = new Map();
  const patch = (target, values) => {
    for (const [k, v] of Object.entries(values)) { saved.set([target, k], target[k]); target[k] = v; }
  };
  const calls = { created: [], updated: [], raw: [] };
  const record = { id: "i1", code: "T-1", title: "t", projectId: PID, customFields: { old: 1 } };
  const old = req.oldRecord === undefined ? { id: "i1", code: "T-1", title: "t", projectId: PID, customFields: { note: "keep" } } : req.oldRecord;
  patch(svc, {
    getIssuesByProject: async () => [],
    getOrgIssueCodeSet: async () => new Set(),
    getProjects: async () => [{ id: PID, prefix: "T", orgIds: [ORG] }],
    getProject: async () => ({ id: PID, prefix: "T", orgIds: [ORG] }),
    getActiveOrgProjectIds: async () => [PID],
    getProjectOrgId: async () => ORG,
    getStatusOptions: async () => [],
    getIssue: async () => old,
    createIssue: async (_p, data) => { calls.created.push(data); return { ...record, ...data }; },
    updateIssue: async (_p, _i, updates) => { calls.updated.push(updates); return { ...record, ...updates }; },
    updateIssueRaw: async (_p, _i, updates) => { calls.raw.push(updates); return { ...record, ...updates }; },
  });
  patch(authSvc, { getAllUsers: async () => [] });
  patch(visSvc, { assertCanEdit: async () => {}, isSelfWatchToggle: () => false });
  patch(workloadSvc, { gateForApi: async () => null });
  const res = { body: null, code: 200, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
  let error = null;
  const realLog = console.log;
  console.log = () => {};
  try {
    await handler(req, res, (e) => { error = e; });
  } finally {
    console.log = realLog;
    for (const [[target, k], v] of saved) target[k] = v;
  }
  return { res, error, calls };
}

test("POST /issues stores the values, not the validator's error list", async () => {
  const { res, error, calls } = await run(ctrl.createIssue, baseReq({ body: { projectId: PID, title: "t", customFields: { points: "2", note: "x" } } }));
  assert.equal(error, null);
  assert.equal(res.code, 201);
  assert.deepEqual(calls.created[0].customFields, { points: 2, note: "x" });
  assert.deepEqual(res.body.data.customFields, { points: 2, note: "x" });
});

test("POST /issues refuses invalid values and writes nothing", async () => {
  const { error, calls } = await run(ctrl.createIssue, baseReq({ body: { projectId: PID, title: "t", customFields: { points: "abc" } } }));
  assert.equal(error.statusCode, 400);
  assert.deepEqual(error.data.fields, [{ key: "points", code: "NOT_NUMBER" }]);
  assert.equal(calls.created.length, 0);
});

test("POST /issues without customFields ignores required fields, since the screens do not send them", withDefs([...DEFS, REQUIRED], async () => {
  const { error, calls } = await run(ctrl.createIssue, baseReq({ body: { projectId: PID, title: "t" } }));
  assert.equal(error, null);
  assert.equal(calls.created.length, 1);
  assert.equal("customFields" in calls.created[0], false);
}));

test("PATCH /issues merges onto the record's values", async () => {
  const req = baseReq({ params: { projectId: PID, issueId: "i1" }, body: { customFields: { points: 7 } } });
  const { error, calls } = await run(ctrl.updateIssue, req);
  assert.equal(error, null);
  assert.deepEqual(calls.updated[0].customFields, { note: "keep", points: 7 });
});

test("PATCH /issues refuses invalid values and writes nothing", async () => {
  const req = baseReq({ params: { projectId: PID, issueId: "i1" }, body: { customFields: { tier: "z" } } });
  const { error, calls } = await run(ctrl.updateIssue, req);
  assert.equal(error.statusCode, 400);
  assert.equal(calls.updated.length, 0);
});

test("PATCH /issues on a record without values stores the request's", async () => {
  const req = baseReq({ params: { projectId: PID, issueId: "i1" }, body: { customFields: { points: 7 } }, oldRecord: { id: "i1", code: "T-1", title: "t", projectId: PID } });
  const { error, calls } = await run(ctrl.updateIssue, req);
  assert.equal(error, null);
  assert.deepEqual(calls.updated[0].customFields, { points: 7 });
});

test("PATCH /issues leaves customFields alone when the request does not mention them", async () => {
  const req = baseReq({ params: { projectId: PID, issueId: "i1" }, body: { title: "new" } });
  const { error, calls } = await run(ctrl.updateIssue, req);
  assert.equal(error, null);
  assert.equal("customFields" in calls.updated[0], false);
});

test("POST /issues/bulk stores values per operation and reports a refused one with its fields", async () => {
  const req = baseReq({
    headers: { "accept-language": "en" },
    body: { operations: [
      { op: "create", payload: { projectId: PID, title: "ok", customFields: { points: 1 } } },
      { op: "create", payload: { projectId: PID, title: "bad", customFields: { points: "x" } } },
      { op: "update", payload: { projectId: PID, issueId: "i1", customFields: { points: 9 } } },
      { op: "update", payload: { projectId: PID, issueId: "i1", customFields: { tier: "z" } } },
    ] },
  });
  const { res, error, calls } = await run(ctrl.bulkIssues, req);
  assert.equal(error, null);
  const results = res.body.data.results;
  assert.deepEqual(results.map((r) => r.success), [true, false, true, false]);
  assert.deepEqual(calls.created.map((c) => c.customFields), [{ points: 1 }]);
  assert.deepEqual(calls.updated.map((u) => u.customFields), [{ note: "keep", points: 9 }]);
  assert.equal(results[1].code, "CUSTOM_FIELD_INVALID");
  assert.deepEqual(results[1].fields, [{ key: "points", code: "NOT_NUMBER" }]);
  assert.equal(results[1].error, "포인트 must be a number");
  assert.deepEqual(results[3].fields, [{ key: "tier", code: "NOT_IN_OPTIONS" }]);
});

test("PUT /issues/.../raw validates customFields the same way", async () => {
  const ok = await run(ctrl.updateIssueRaw, baseReq({ params: { projectId: PID, issueId: "i1" }, body: { customFields: { points: 4 } } }));
  assert.equal(ok.error, null);
  assert.deepEqual(ok.calls.raw[0].customFields, { note: "keep", points: 4 });
  const bad = await run(ctrl.updateIssueRaw, baseReq({ params: { projectId: PID, issueId: "i1" }, body: { customFields: "text" } }));
  assert.equal(bad.error.statusCode, 400);
  assert.equal(bad.calls.raw.length, 0);
});

// ── legacy records on both backends ──

const LEGACY = [[], [{ key: "points", code: "NOT_NUMBER" }], "text", 5];

function freshRepo(file, depFile, depExports) {
  const repoPath = require.resolve(file);
  const depPath = require.resolve(depFile);
  const savedRepo = require.cache[repoPath];
  const savedDep = require.cache[depPath];
  delete require.cache[repoPath];
  require.cache[depPath] = { id: depPath, filename: depPath, loaded: true, exports: depExports };
  const repo = require(repoPath);
  return {
    repo,
    restore() {
      delete require.cache[repoPath];
      if (savedRepo) require.cache[repoPath] = savedRepo;
      if (savedDep) require.cache[depPath] = savedDep; else delete require.cache[depPath];
    },
  };
}

test("dynamo: a legacy customFields reads as empty, real values and an absent attribute are untouched", async () => {
  let item;
  const { repo, restore } = freshRepo(
    path.join(__dirname, "../src/repositories/dynamo/issueRepo.js"),
    path.join(__dirname, "../src/config/dynamodb.js"),
    { send: async () => ({ Item: item }) },
  );
  try {
    for (const legacy of LEGACY) {
      item = { PK: "x", SK: "ISSUE#i", id: "i", customFields: legacy };
      assert.deepEqual((await repo.getById(ORG, PID, "i")).customFields, {});
    }
    item = { PK: "x", SK: "ISSUE#i", id: "i", customFields: { points: 3 } };
    assert.deepEqual((await repo.getById(ORG, PID, "i")).customFields, { points: 3 });
    item = { PK: "x", SK: "ISSUE#i", id: "i" };
    assert.equal("customFields" in (await repo.getById(ORG, PID, "i")), false);
  } finally { restore(); }
});

test("postgres: a legacy custom column reads as empty and real values are untouched", async () => {
  let row;
  const query = { where() { return query; }, first: async () => row };
  const knex = Object.assign(() => query, { fn: { now: () => "now" }, raw: () => "raw" });
  const { repo, restore } = freshRepo(
    path.join(__dirname, "../src/repositories/postgres/issueRepo.js"),
    path.join(__dirname, "../src/repositories/postgres/pool.js"),
    knex,
  );
  try {
    for (const legacy of LEGACY) {
      row = { id: "i", data: {}, custom: legacy };
      assert.deepEqual((await repo.getById(ORG, PID, "i")).customFields, {});
    }
    row = { id: "i", data: {}, custom: { points: 3 } };
    assert.deepEqual((await repo.getById(ORG, PID, "i")).customFields, { points: 3 });
    row = { id: "i", data: {}, custom: null };
    assert.deepEqual((await repo.getById(ORG, PID, "i")).customFields, {});
  } finally { restore(); }
});
