// IST-86-5: the first-user seed filed every "done" guide issue without a resolution, and
// createIssue rejects that (RESOLUTION_REQUIRED) whenever the org has resolution options — 7 of
// the 23 guide issues were silently dropped on every fresh install.
const test = require("node:test");
const assert = require("node:assert");

const issueSvc = require("../src/services/issueManagerService");
const guideDocs = require("../src/services/seedGuideDocs");
const { seedSampleProject } = require("../src/services/seedFirstUserService");

// Replaces the service calls seedSampleProject makes. createIssue applies the same rule as the
// real one: with options configured, a done issue needs a resolution that is one of them.
function stubService(resolutionOptions) {
  const saved = {};
  const created = [];
  const stubs = {
    createProject: async (p) => ({ id: "proj1", ...p }),
    createRelease: async (projectId, r) => ({ id: `rel-${r.code}`, ...r }),
    getResolutionOptions: async () => resolutionOptions,
    resolveOrgLang: async () => "ko",
    createIssue: async (projectId, payload) => {
      const keys = resolutionOptions.map((r) => r.key);
      if (payload.resolution && !keys.includes(payload.resolution)) throw new Error("INVALID_RESOLUTION");
      if (keys.length && payload.status === "done" && !payload.resolution) throw new Error("RESOLUTION_REQUIRED");
      created.push(payload);
      return { id: `i${created.length}`, ...payload };
    },
  };
  for (const [k, fn] of Object.entries(stubs)) { saved[k] = issueSvc[k]; issueSvc[k] = fn; }
  const savedDocs = guideDocs.seedGuideDocs;
  guideDocs.seedGuideDocs = async () => 0;
  const restore = () => {
    for (const [k, fn] of Object.entries(saved)) issueSvc[k] = fn;
    guideDocs.seedGuideDocs = savedDocs;
  };
  return { created, restore };
}

async function quiet(fn) {
  const { log, warn } = console;
  const warnings = [];
  console.log = () => {};
  console.warn = (...a) => warnings.push(a.join(" "));
  try { await fn(); } finally { console.log = log; console.warn = warn; }
  return warnings;
}

test("every guide issue is created when the org has the default resolution options", async () => {
  const { created, restore } = stubService([{ key: "fixed" }, { key: "done" }, { key: "duplicate" }]);
  try {
    const warnings = await quiet(() => seedSampleProject({ orgId: "org1", userId: "u1", displayName: "U" }));
    assert.deepStrictEqual(warnings, []);
    const done = created.filter((p) => p.status === "done");
    assert.ok(done.length > 0, "the guide has done issues");
    assert.ok(done.every((p) => p.resolution === "done"));
    assert.ok(created.filter((p) => p.status !== "done").every((p) => p.resolution === undefined));
    assert.strictEqual(created.length, 23);
  } finally { restore(); }
});

test("an org without a 'done' resolution gets its first option", async () => {
  const { created, restore } = stubService([{ key: "shipped" }, { key: "dropped" }]);
  try {
    await quiet(() => seedSampleProject({ orgId: "org1", userId: "u1" }));
    assert.strictEqual(created.length, 23);
    assert.ok(created.filter((p) => p.status === "done").every((p) => p.resolution === "shipped"));
  } finally { restore(); }
});

test("an org with no resolution options seeds without one", async () => {
  const { created, restore } = stubService([]);
  try {
    await quiet(() => seedSampleProject({ orgId: "org1", userId: "u1" }));
    assert.strictEqual(created.length, 23);
    assert.ok(created.every((p) => p.resolution === undefined));
  } finally { restore(); }
});
