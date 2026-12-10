// IST-86-5: concurrent issue creates pick the same max+1 code. Postgres refused the second insert
// on issues_org_code_unique and the request ended in a 500; DynamoDB stored both with one code.
// Now both repos report ISSUE_CODE_TAKEN and createIssue retries with the next free number.
const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");

const SRC = path.join(__dirname, "..", "src");

// Loads `rel` fresh with some of its dependencies replaced; returns [module, restore].
function loadWith(rel, stubs) {
  const target = require.resolve(path.join(SRC, rel));
  const saved = new Map();
  for (const [dep, exports] of Object.entries(stubs)) {
    const p = require.resolve(path.join(SRC, dep));
    saved.set(p, require.cache[p]);
    require.cache[p] = { id: p, filename: p, loaded: true, exports };
  }
  saved.set(target, require.cache[target]);
  delete require.cache[target];
  const mod = require(target);
  const restore = () => {
    for (const [p, m] of saved) { if (m) require.cache[p] = m; else delete require.cache[p]; }
  };
  return [mod, restore];
}

function takenError(code) {
  return Object.assign(new Error("taken"), { statusCode: 409, errorCode: "ISSUE_CODE_TAKEN", issueCode: code });
}

// ── Repos ──────────────────────────────────────────────────────────────────

test("postgres issueRepo.create maps the code unique violation to ISSUE_CODE_TAKEN", async () => {
  const unique = Object.assign(new Error("duplicate key"), { code: "23505", constraint: "issues_org_code_unique" });
  const other = Object.assign(new Error("other unique"), { code: "23505", constraint: "issues_pkey" });
  let fail = unique;
  const knex = () => ({ insert: () => ({ returning: async () => { throw fail; } }) });
  const [repo, restore] = loadWith("repositories/postgres/issueRepo.js", { "repositories/postgres/pool.js": knex });
  try {
    await assert.rejects(repo.create("org1", "p1", { id: "i1", code: "PFX-3", title: "t" }),
      (e) => e.errorCode === "ISSUE_CODE_TAKEN" && e.issueCode === "PFX-3" && e.statusCode === 409);
    fail = other;
    await assert.rejects(repo.create("org1", "p1", { id: "i2", code: "PFX-4", title: "t" }), (e) => e === other);
  } finally { restore(); }
});

test("dynamo issueRepo.create treats a TransactionConflict as the same retryable race", async () => {
  const docClient = {
    send: async () => {
      throw Object.assign(new Error("cancelled"), {
        name: "TransactionCanceledException",
        CancellationReasons: [{ Code: "None" }, { Code: "TransactionConflict" }],
      });
    },
  };
  const [repo, restore] = loadWith("repositories/dynamo/issueRepo.js", { "config/dynamodb.js": docClient });
  try {
    await assert.rejects(repo.create("org1", "p1", { id: "i1", code: "PFX-3", createdAt: "2026-11-09T00:00:00Z" }),
      (e) => e.errorCode === "ISSUE_CODE_TAKEN" && e.issueCode === "PFX-3");
  } finally { restore(); }
});

test("dynamo issueRepo.create claims the code in the same transaction as the body", async () => {
  const sent = [];
  let claimTaken = false;
  const docClient = {
    send: async (cmd) => {
      sent.push(cmd);
      if (cmd.constructor.name === "TransactWriteCommand" && claimTaken) {
        throw Object.assign(new Error("cancelled"), {
          name: "TransactionCanceledException",
          CancellationReasons: [{ Code: "None" }, { Code: "ConditionalCheckFailed" }],
        });
      }
      return {};
    },
  };
  const [repo, restore] = loadWith("repositories/dynamo/issueRepo.js", { "config/dynamodb.js": docClient });
  try {
    const out = await repo.create("org1", "p1", { id: "i1", code: "PFX-3", createdAt: "2026-11-09T00:00:00Z" });
    assert.strictEqual(out.code, "PFX-3");
    const tx = sent[0].input.TransactItems;
    assert.strictEqual(tx.length, 2);
    assert.strictEqual(tx[0].Put.Item.SK, "ISSUE#i1");
    const claim = tx[1].Put;
    assert.strictEqual(claim.Item.PK, "ORG#org1#ISSUECODE");
    assert.strictEqual(claim.Item.SK, "CODE#PFX-3");
    assert.strictEqual(claim.Item.orgId, undefined, "claims stay out of the sparse OrgAggIndex");
    assert.match(claim.ConditionExpression, /attribute_not_exists\(PK\) OR expiresAt <= :now/);

    claimTaken = true;
    await assert.rejects(repo.create("org1", "p1", { id: "i2", code: "PFX-3", createdAt: "2026-11-09T00:00:01Z" }),
      (e) => e.errorCode === "ISSUE_CODE_TAKEN" && e.issueCode === "PFX-3");

    // An issue without a code (legacy import shape) is a plain put, as before.
    sent.length = 0;
    await repo.create("org1", "p1", { id: "i3", createdAt: "2026-11-09T00:00:02Z" });
    assert.strictEqual(sent[0].constructor.name, "PutCommand");
  } finally { restore(); }
});

// ── Service ────────────────────────────────────────────────────────────────

// A repo layer where every method is a harmless no-op except the ones a test supplies.
function fakeRepos(overrides) {
  const noop = async () => [];
  const repo = (name) => new Proxy(overrides[name] || {}, {
    get: (o, k) => (k in o ? o[k] : (k === "then" ? undefined : noop)),
  });
  const repos = new Proxy({}, { get: (_, name) => repo(name) });
  return { getRepos: () => repos };
}

// An in-memory issue store that enforces org-wide code uniqueness like the real repos, after an
// await so that concurrent creates interleave.
function issueStore(failWith) {
  const rows = [];
  const issueRepo = {
    create: async (orgId, projectId, issue) => {
      await new Promise((r) => setImmediate(r));
      if (failWith) throw failWith;
      if (rows.some((r) => r.code === issue.code)) throw takenError(issue.code);
      const row = { ...issue, orgId, projectId };
      rows.push(row);
      return row;
    },
    listAllByProject: async (orgId, projectId) => rows.filter((r) => r.projectId === projectId),
  };
  return { rows, issueRepo };
}

function loadService(store) {
  const repos = fakeRepos({
    issueRepo: store.issueRepo,
    orgRepo: {
      getProject: async (id) => ({ id, prefix: "PFX", orgIds: ["org1"] }),
      getProjects: async () => [{ id: "p1", prefix: "PFX", orgIds: ["org1"] }],
    },
  });
  const [svc, restore] = loadWith("services/issueManagerService.js", { "repositories/index.js": repos });
  svc.getResolutionOptions = async () => [];
  return [svc, restore];
}

const quietErrors = async (fn) => {
  const { error, warn } = console;
  console.error = () => {}; console.warn = () => {};
  try { return await fn(); } finally { console.error = error; console.warn = warn; }
};

test("concurrent creates that picked the same code all succeed with distinct codes", async () => {
  const store = issueStore();
  const [svc, restore] = loadService(store);
  try {
    const made = await quietErrors(() => Promise.all(Array.from({ length: 40 }, (_, i) =>
      svc.createIssue("p1", { code: "PFX-1", title: `race ${i}`, status: "backlog" }, "tester", { userId: "u1" }))));
    const codes = made.map((i) => Number(i.code.split("-")[1])).sort((a, b) => a - b);
    assert.deepStrictEqual(codes, Array.from({ length: 40 }, (_, i) => i + 1), "no duplicates and no gaps");
    assert.strictEqual(new Set(store.rows.map((r) => r.code)).size, 40);
  } finally { restore(); }
});

test("a retry skips codes the repo cannot see as taken (e.g. an old DynamoDB issue without a claim)", async () => {
  const store = issueStore();
  // PFX-2 exists in the org but the repo would accept it again; only the org code read knows.
  store.rows.push({ id: "old", projectId: "p1", code: "PFX-2" });
  const create = store.issueRepo.create;
  store.issueRepo.create = async (orgId, projectId, issue) => {
    if (issue.code === "PFX-1") throw takenError("PFX-1");
    if (issue.code === "PFX-2") throw new Error("would duplicate PFX-2");
    return create(orgId, projectId, issue);
  };
  const [svc, restore] = loadService(store);
  try {
    const made = await quietErrors(() => svc.createIssue("p1", { code: "PFX-1", title: "x" }, "tester"));
    assert.strictEqual(made.code, "PFX-3");
  } finally { restore(); }
});

test("a sub-issue keeps its parent code as the base when it retries", async () => {
  const store = issueStore();
  const [svc, restore] = loadService(store);
  try {
    const made = await quietErrors(() => Promise.all([
      svc.createIssue("p1", { code: "PFX-7-1", title: "a" }, "tester"),
      svc.createIssue("p1", { code: "PFX-7-1", title: "b" }, "tester"),
    ]));
    assert.deepStrictEqual(made.map((i) => i.code).sort(), ["PFX-7-1", "PFX-7-2"]);
  } finally { restore(); }
});

test("other repo errors are not retried", async () => {
  const boom = new Error("connection refused");
  const store = issueStore(boom);
  const [svc, restore] = loadService(store);
  try {
    await assert.rejects(quietErrors(() => svc.createIssue("p1", { code: "PFX-1", title: "x" }, "tester")), (e) => e === boom);
  } finally { restore(); }
});

test("a code that keeps colliding ends in 409, not 500", async () => {
  const store = issueStore();
  store.issueRepo.create = async (orgId, projectId, issue) => { throw takenError(issue.code); };
  const [svc, restore] = loadService(store);
  try {
    await assert.rejects(quietErrors(() => svc.createIssue("p1", { code: "PFX-1", title: "x" }, "tester")),
      (e) => e.statusCode === 409 && e.errorCode === "ISSUE_CODE_CONFLICT");
  } finally { restore(); }
});
