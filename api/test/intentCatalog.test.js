// AIW-2-1 / AIW-2-8 — invariants every intent executor must hold.
//
// These walk the registry rather than naming executors, so a new one is covered the moment it is
// added. That is the point: the failure this guards against is someone adding a write intent and
// forgetting the parts that make it safe to expose to a model.

const test = require("node:test");
const assert = require("node:assert");

process.env.AI_PROVIDER = "mock";

const runner = require("../src/services/intentRunner");

const catalog = runner.getCatalog();

test("the registry is not empty", () => {
  assert.ok(catalog.length > 0, "no intents loaded — check intentExecutors/");
});

test("every intent declares an input schema", () => {
  const missing = catalog.filter(c => !c.inputSchema).map(c => c.intent);
  assert.deepEqual(missing, [], `missing inputSchema: ${missing.join(", ")}`);
});

test("every schema is a closed object", () => {
  for (const c of catalog) {
    assert.equal(c.inputSchema.type, "object", `${c.intent}: schema must be an object`);
    // additionalProperties:false is what makes a hallucinated parameter fail loudly instead of
    // being silently dropped, which is how a filter ends up matching the wrong thing.
    assert.equal(
      c.inputSchema.additionalProperties,
      false,
      `${c.intent}: schema must set additionalProperties:false`
    );
  }
});

test("every required property is actually declared", () => {
  for (const c of catalog) {
    for (const req of c.inputSchema.required || []) {
      assert.ok(
        c.inputSchema.properties?.[req],
        `${c.intent}: required '${req}' is not in properties`
      );
    }
  }
});

test("every property carries a description or an enum", () => {
  for (const c of catalog) {
    for (const [name, spec] of Object.entries(c.inputSchema.properties || {})) {
      const documented = spec.description || spec.enum || spec.items;
      assert.ok(documented, `${c.intent}.${name}: needs a description the model can act on`);
    }
  }
});

test("every intent declares a scope", () => {
  const missing = catalog.filter(c => !c.scope).map(c => c.intent);
  assert.deepEqual(missing, [], `missing scope: ${missing.join(", ")}`);
});

test("every write intent supports dry-run", () => {
  // This is the load-bearing one. "Nothing changes before approval" is only provable if every
  // intent that can change something can also be asked what it *would* change.
  // `writes` is intentRunner.isWriteIntent: a ":write" scope or an executor's `writes: true` (the
  // operations setup writes under `triggers:me`), so neither kind can slip past this.
  const writeIntents = catalog.filter(c => c.writes);
  const noDryRun = writeIntents.filter(c => !c.dryRunSupported).map(c => c.intent);
  assert.deepEqual(noDryRun, [], `write intents without dryRun: ${noDryRun.join(", ")}`);
});

test("tool definitions expose the same names as the catalog", () => {
  // AIW-2-2: one definition, two surfaces. If these drift, the web agent and MCP disagree about
  // what exists.
  const tools = runner.getToolDefinitions();
  assert.deepEqual(
    tools.map(t => t.name).sort(),
    catalog.filter(c => c.inputSchema).map(c => c.intent).sort()
  );
  for (const t of tools) {
    assert.ok(t.description && t.description.length > 10, `${t.name}: description too thin`);
    assert.ok(t.input_schema, `${t.name}: no input_schema`);
  }
});

test("scope filtering drops tools the caller may not use", () => {
  const readOnly = runner.getToolDefinitions({ scopes: ["issues:read"] });
  const names = readOnly.map(t => t.name);
  assert.ok(names.includes("search_issues"));
  assert.ok(!names.includes("update_issue_fields"), "a read-only caller must not see write tools");
});

test("has() rejects a name that is not registered", () => {
  assert.equal(runner.has("search_issues"), true);
  assert.equal(runner.has("definitely_not_a_tool"), false);
});
