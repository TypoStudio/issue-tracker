// AIW-0-5 — the natural-language fixtures, scored.
//
// Two layers, because they fail for different reasons and one of them cannot run in CI.
//
//   1. Always on: every fixture's expected output is checked against the LIVE tool schemas. This
//      catches fixture rot — a filter key that no longer exists, a priority value the UI dropped
//      (`normal` is the recurring one), a tool that was renamed. No model, no cost, no flake.
//   2. Key-gated: the actual conversion accuracy, which needs a real model call. Skipped without
//      ANTHROPIC_API_KEY so the suite stays runnable offline.
//
// Layer 1 is not a weaker version of layer 2. A fixture whose expectation is itself invalid makes
// layer 2 unfalsifiable: the model can never match it, and the accuracy number silently caps below
// the gate for a reason that has nothing to do with the model.

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

process.env.AI_PROVIDER = process.env.ANTHROPIC_API_KEY ? "cloud" : "mock";

const runner = require("../src/services/intentRunner");

const FIXTURES = JSON.parse(
  fs.readFileSync(path.join(__dirname, "fixtures", "nl-queries.json"), "utf8")
);

// The plan's gate. Kept as a named constant so lowering it is a visible edit, not a quiet one.
const MIN_CORRECT = 18;

const catalog = new Map(runner.getCatalog().map((c) => [c.intent, c]));

// The catalog exposes the declarative half (schema, scope, cost); validate() lives on the module.
// Loaded here so a fixture can be checked against the same function dispatch will run.
const EXECUTORS = new Map();
for (const file of fs.readdirSync(path.join(__dirname, "..", "src", "services", "intentExecutors"))) {
  if (!file.endsWith(".js")) continue;
  const mod = require(path.join("..", "src", "services", "intentExecutors", file));
  if (mod.intent) EXECUTORS.set(mod.intent, mod);
}

// ── Layer 1 — the fixtures agree with the schemas ──────────────────────────────

test("fixtures exist and meet the sample size the gate assumes", () => {
  assert.ok(
    FIXTURES.length >= MIN_CORRECT,
    `${FIXTURES.length} fixtures cannot satisfy a ${MIN_CORRECT}-correct gate`
  );
});

test("every fixture names a tool that exists", () => {
  const unknown = FIXTURES.filter((f) => !catalog.has(f.expect.tool)).map((f) => f.expect.tool);
  assert.deepEqual([...new Set(unknown)], [], "fixture references an intent that is not registered");
});

test("every expected parameter is one the tool's schema declares", () => {
  const bad = [];
  for (const f of FIXTURES) {
    const schema = catalog.get(f.expect.tool)?.inputSchema;
    if (!schema) continue;
    for (const key of Object.keys(f.expect.params || {})) {
      if (!schema.properties?.[key]) bad.push(`${f.expect.tool}.${key} (${f.input})`);
    }
  }
  // Schemas are closed (additionalProperties:false), so an undeclared key would be rejected at
  // dispatch — the fixture would be asking for something the model is not allowed to produce.
  assert.deepEqual(bad, [], `expected params absent from the schema:\n  ${bad.join("\n  ")}`);
});

test("every fixture's expected params survive the executor's own validate()", () => {
  // The schema alone cannot express these: `status` and `priority` are comma-separated lists, so
  // a JSON Schema `enum` (which matches the whole string) does not fit. The executor checks them
  // with assertEnumList at validate time instead — which means the only way to know a fixture is
  // legal is to run that. Schema-shape checks pass right over `priority: "normal"`.
  const bad = [];
  for (const f of FIXTURES) {
    const mod = EXECUTORS.get(f.expect.tool);
    if (!mod?.validate) continue;
    try {
      mod.validate({ ...(f.expect.params || {}) });
    } catch (e) {
      bad.push(`${f.input} → ${e.message}`);
    }
  }
  assert.deepEqual(bad, [], `fixture rejected by its own executor:\n  ${bad.join("\n  ")}`);
});

test("expected enum values are legal", () => {
  const bad = [];
  for (const f of FIXTURES) {
    const schema = catalog.get(f.expect.tool)?.inputSchema;
    for (const [key, raw] of Object.entries(f.expect.params || {})) {
      const spec = schema?.properties?.[key];
      if (!Array.isArray(spec?.enum)) continue;
      // Comma lists are how the multi-value filters travel (status: "planned,review").
      for (const v of String(raw).split(",")) {
        if (v && !spec.enum.includes(v)) bad.push(`${f.expect.tool}.${key}=${v} (${f.input})`);
      }
    }
  }
  assert.deepEqual(bad, [], `illegal enum value in a fixture:\n  ${bad.join("\n  ")}`);
});

test("no fixture uses a priority the product does not have", () => {
  // urgent·critical·high·medium·low. `normal` is the one models invent, and a fixture that
  // enshrines it would train the gate to accept it.
  const LEGAL = new Set(["urgent", "critical", "high", "medium", "low"]);
  const bad = [];
  for (const f of FIXTURES) {
    const p = f.expect.params?.priority;
    if (!p) continue;
    for (const v of String(p).split(",")) if (v && !LEGAL.has(v)) bad.push(`${v} (${f.input})`);
  }
  assert.deepEqual(bad, [], `unknown priority in a fixture:\n  ${bad.join("\n  ")}`);
});

// ── Layer 2 — the model actually converts them ────────────────────────────────

test("natural language converts to the expected tool call", { skip: !process.env.ANTHROPIC_API_KEY }, async () => {
  const ai = require("../src/services/aiService");
  const tools = runner.getToolDefinitions();

  let correct = 0;
  const misses = [];

  for (const f of FIXTURES) {
    // Executed with a stub: what is under test is the conversion, not what the tool returns.
    // Returning a fixed shape also keeps the model from following up with a second call.
    const out = await ai.runToolLoop({
      system: "사용자의 문장을 도구 호출 하나로 변환한다. 도구를 호출한 뒤 더 묻지 않는다.",
      messages: [{ role: "user", content: f.input }],
      tools,
      maxSteps: 1,
      executeTool: async () => ({ ok: true }),
    });

    const call = out.steps?.[0]?.toolCalls?.[0];
    if (!call) {
      misses.push(`${f.input} → 도구 호출 없음`);
      continue;
    }
    if (call.name !== f.expect.tool) {
      misses.push(`${f.input} → ${call.name} (기대: ${f.expect.tool})`);
      continue;
    }
    // Params are scored as a subset: the model may add a parameter the fixture did not pin down
    // (a sort order, a page size) without being wrong. Every parameter the fixture DOES name
    // must match — except the ones listed in `fuzzy`, which are free text the model writes
    // (navigate_to's `reason`, a search title). Those are required to be non-empty; scoring them
    // by string equality would be grading prose, not conversion.
    const fuzzy = new Set(f.expect.fuzzy || []);
    const wrong = Object.entries(f.expect.params || {}).filter(([k, v]) =>
      fuzzy.has(k)
        ? !String(call.input?.[k] || "").trim()
        : normalize(call.input?.[k]) !== normalize(v)
    );
    if (wrong.length) {
      misses.push(`${f.input} → ${wrong.map(([k]) => `${k}=${call.input?.[k]}`).join(", ")}`);
      continue;
    }
    correct += 1;
  }

  assert.ok(
    correct >= MIN_CORRECT,
    `정확도 ${correct}/${FIXTURES.length} — 기준 ${MIN_CORRECT}\n실패:\n  ${misses.join("\n  ")}`
  );
});

/** Order within a comma list is not meaningful; `a,b` and `b,a` are the same filter. */
function normalize(v) {
  if (v === undefined || v === null) return "";
  return String(v).split(",").map((s) => s.trim()).filter(Boolean).sort().join(",");
}
