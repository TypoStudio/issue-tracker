// IST-123 — every /api/mcp tool is offered by the Simple Issue Tracker app.
//
// The app (Ari Base) gives a conversation a server's tools through its tool gate, and the gate
// leaves out any tool whose inputSchema is outside its JSON Schema subset
// (app/src-tauri/src/base/runtime/toolhost/schema.rs `Schema::load`, types.rs `ToolSpec::admit`).
// All 45 tools once used `default` or an object without `additionalProperties: false`, so a
// Standalone conversation got no tools at all. `admits` below is a port of those two functions;
// the first test holds it to the gate's own conformance cases (protocol/schema-cases.json).

const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");

process.env.AWS_REGION = process.env.AWS_REGION || "ap-northeast-2";
process.env.DYNAMODB_TABLE_NAME = process.env.DYNAMODB_TABLE_NAME || "test-users";

const { TOOLS, callTool } = require("../src/mcp/tools");
const intentRunner = require("../src/services/intentRunner");

const KEYWORDS = new Set([
  "type", "properties", "required", "additionalProperties", "enum", "minLength", "maxLength",
  "minimum", "maximum", "items", "maxItems", "description", "title",
]);
const TYPES = new Set(["object", "array", "string", "integer", "number", "boolean", "null"]);
// toolhost/limits.rs
const TOOLS_OFFERED = 64;
const DESCRIPTION_BYTES = 2 * 1024;
const SCHEMA_BYTES = 16 * 1024;

const isMap = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/** `Schema::load`: the first thing outside the subset, or null. */
function schemaProblem(raw, at = "schema") {
  if (!isMap(raw)) return `${at}: a schema must be an object`;
  const unknown = Object.keys(raw).find((k) => !KEYWORDS.has(k));
  if (unknown) return `${at}: unsupported schema keyword ${unknown}`;
  const named = raw.type === undefined ? [] : [].concat(raw.type);
  const badType = named.find((n) => typeof n !== "string" || !TYPES.has(n));
  if (badType !== undefined) return `${at}: unknown type ${badType}`;
  if (raw.type === "object" && !("additionalProperties" in raw)) return `${at}: objects must set additionalProperties: false`;
  if ("additionalProperties" in raw && raw.additionalProperties !== false) return `${at}: objects must set additionalProperties: false`;
  for (const w of ["description", "title"]) if (w in raw && typeof raw[w] !== "string") return `${at}: ${w} must be a string`;
  for (const w of ["minLength", "maxLength", "maxItems"]) {
    if (w in raw && !(typeof raw[w] === "number" && Number.isInteger(raw[w]) && raw[w] >= 0)) return `${at}: ${w} must be a non-negative integer`;
  }
  for (const w of ["minimum", "maximum"]) if (w in raw && typeof raw[w] !== "number") return `${at}: ${w} must be a number`;
  if ("required" in raw && !(Array.isArray(raw.required) && raw.required.every((x) => typeof x === "string"))) return `${at}: required must be a list of names`;
  if ("enum" in raw && !(Array.isArray(raw.enum) && raw.enum.every((x) => x === null || typeof x !== "object"))) return `${at}: enum must be a list of scalars`;
  if ("properties" in raw) {
    if (!isMap(raw.properties)) return `${at}: properties must be an object`;
    for (const [name, sub] of Object.entries(raw.properties)) {
      const problem = schemaProblem(sub, `${at}.${name}`);
      if (problem) return problem;
    }
  }
  if ("items" in raw) return schemaProblem(raw.items, `${at}[]`);
  return null;
}

/** `ToolSpec::admit`: why the gate would leave this tool out, or null. */
function admitProblem(tool) {
  if (!/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(tool.name)) return "bad name";
  if (Buffer.byteLength(JSON.stringify(tool.inputSchema)) > SCHEMA_BYTES) return "schema over 16 KiB";
  const problem = schemaProblem(tool.inputSchema);
  if (problem) return problem;
  if (tool.inputSchema.type !== "object") return "root is not an object";
  return null;
}

test("the port refuses exactly what the gate's conformance cases refuse", () => {
  const cases = require(path.join(__dirname, "../../protocol/schema-cases.json"));
  assert.ok(cases.schemas.length >= 50);
  for (const c of cases.schemas) {
    assert.equal(schemaProblem(c.schema) === null, c.ok, `case ${JSON.stringify(c.name)}`);
  }
  for (const c of cases.values) assert.equal(schemaProblem(c.schema), null, `value case ${JSON.stringify(c.name)}`);
});

test("every MCP tool passes the app's tool gate", () => {
  const refused = TOOLS.map((t) => [t.name, admitProblem(t)]).filter(([, why]) => why);
  assert.deepEqual(refused, []);
  assert.ok(TOOLS.length <= TOOLS_OFFERED, `the gate offers at most ${TOOLS_OFFERED} tools`);
  assert.equal(new Set(TOOLS.map((t) => t.name)).size, TOOLS.length, "a name listed twice is refused both times");
});

test("no tool description is cut by the gate", () => {
  const long = TOOLS.filter((t) => Buffer.byteLength(t.description) > DESCRIPTION_BYTES).map((t) => t.name);
  assert.deepEqual(long, []);
});

test("every intent's schema is inside the subset, and apply_intent's params take each intent's fields", () => {
  const params = TOOLS.find((t) => t.name === "apply_intent").inputSchema.properties.params.properties;
  for (const { name, input_schema: schema } of intentRunner.getToolDefinitions()) {
    assert.equal(schemaProblem(schema), null, name);
    for (const field of Object.keys(schema.properties || {})) {
      assert.ok(params[field], `${name}.${field} is not in apply_intent params`);
      assert.ok(params[field].description.split(", ").includes(name), `${name}.${field}: intent not named`);
    }
  }
});

test("update_issue_fields' patch types every allowed field", () => {
  const exec = require("../src/services/intentExecutors/updateIssueFields");
  const patch = exec.inputSchema.properties.patch.properties;
  const cleaned = exec.validate({ issueCode: "DEV-1", patch: Object.fromEntries(Object.keys(patch).map((k) => [k, null])) });
  assert.deepEqual(Object.keys(cleaned.patch).sort(), Object.keys(patch).sort(), "patch lists exactly the allowed fields");
  for (const [k, spec] of Object.entries(patch)) assert.ok(spec && spec.type, k);
});

function pluginClient() {
  const calls = [];
  const answer = { id: "demo", version: "1", status: "pending", manifest: { name: "Demo", version: "1", permissions: [] } };
  return {
    calls,
    async post(p, body) { calls.push(["POST", p, body]); return answer; },
    async put(p, body) { calls.push(["PUT", p, body]); return answer; },
  };
}

test("plugin pages listed as [{ file, html }] reach the API as its { file: html } map; a map passes as it was", async () => {
  const manifest = { id: "demo", name: "Demo", version: "1", pages: [{ key: "main", title: "Main", file: "main.html" }] };
  for (const name of ["install_plugin", "update_plugin_bundle", "save_plugin_draft"]) {
    const client = pluginClient();
    await callTool(client, name, { manifest, pages: [{ file: "main.html", html: "<p>hi</p>" }] });
    await callTool(client, name, { manifest, pages: { "main.html": "<p>hi</p>" } });
    assert.equal(client.calls.length, 2, name);
    for (const [, , body] of client.calls) assert.deepEqual(body.pages, { "main.html": "<p>hi</p>" }, name);
  }
});

test("find_my_overdue_issues reads the caller from /api/auth/me's { user }", async () => {
  const calls = [];
  const client = {
    async get(p) {
      calls.push(p);
      if (p === "/api/auth/me") return { user: { userId: "u_me", name: "Me" } };
      return { items: [{ code: "DEV-1", title: "late", endDate: "2000-01-01", status: "planned" }], total: 1 };
    },
  };
  const res = await callTool(client, "find_my_overdue_issues", {});
  assert.ok(!res.isError, res.content[0].text);
  assert.match(calls[1], /assigneeId=u_me/);
  assert.equal(JSON.parse(res.content[0].text).items[0].code, "DEV-1");
});

// ── Read-only tools ─────────────────────────────────────────────────────────────────────────────
// The app runs a tool marked `readOnlyHint: true` without asking anyone, so the mark has to be
// earned: every marked handler is run against a client that records each request, with only its
// required arguments and again with every argument, and may only read.

const READ_ONLY = [
  "download_attachment", "find_my_overdue_issues", "get_account", "get_contact", "get_crm_stats",
  "get_dashboard_stats", "get_doc", "get_doc_by_code", "get_issue", "get_plugin_source", "get_workload",
  "list_accounts", "list_blocked_issues", "list_doc_comments", "list_docs", "list_project_issues",
  "list_projects", "list_releases", "list_resolutions", "list_statuses", "list_taxonomies",
  "list_triage_inbox", "propose_status_transition", "search_docs", "search_issues", "summarize_project",
  "triage_inbox",
];

test("exactly the listed tools are marked read-only, and nothing else carries a hint", () => {
  const marked = TOOLS.filter((t) => t.annotations).map((t) => t.name).sort();
  assert.deepEqual(marked, READ_ONLY, "adding a read-only tool means adding it here after checking its handler");
  for (const t of TOOLS.filter((x) => x.annotations)) assert.deepEqual(t.annotations, { readOnlyHint: true }, t.name);
  for (const name of ["apply_intent", "get_password_reset_link"]) assert.ok(!READ_ONLY.includes(name), name);
});

function sample(schema, key) {
  if (schema.enum) return schema.enum[0];
  switch ([].concat(schema.type)[0]) {
    case "integer": case "number": return 1;
    case "boolean": return true;
    case "array": return [];
    case "object": return {};
    default: return key === "code" ? "DEV-1" : "x1";
  }
}

function recordingClient() {
  const calls = [];
  // One answer every read handler can walk: an array (list tools map it) carrying the fields the
  // single-item handlers read.
  const answer = () => Object.assign([], {
    id: "i1", projectId: "p1", code: "DEV-1", status: "planned", attachments: [], items: [], total: 0,
    url: "https://files.invalid/a", user: { userId: "u1" },
  });
  const write = (method) => async (p, body) => { calls.push([method, p, body]); return answer(); };
  return {
    calls,
    async get(p) { calls.push(["GET", p]); return answer(); },
    post: write("POST"), postForm: write("POST"), put: write("PUT"), patch: write("PATCH"), del: write("DELETE"),
    async fetchBinary(url) { calls.push(["GET", url]); return { buf: Buffer.from("x"), contentType: "text/plain" }; },
  };
}

const READ_INTENTS = new Set(intentRunner.getCatalog().filter((c) => c.scope === "issues:read").map((c) => c.intent));

test("every read-only tool only reads: GETs, or a fixed issues:read intent", async () => {
  for (const name of READ_ONLY) {
    const props = TOOLS.find((t) => t.name === name).inputSchema.properties || {};
    const required = TOOLS.find((t) => t.name === name).inputSchema.required || [];
    for (const keys of [required, Object.keys(props)]) {
      const client = recordingClient();
      const args = Object.fromEntries(keys.map((k) => [k, sample(props[k], k)]));
      const res = await callTool(client, name, args);
      assert.ok(!res.isError, `${name}: ${res.content[0].text}`);
      assert.ok(client.calls.length > 0, name);
      for (const [method, p, body] of client.calls) {
        const readIntent = method === "POST" && p === "/api/agent/intents" && READ_INTENTS.has(body.intent);
        assert.ok(method === "GET" || readIntent, `${name} sent ${method} ${p}`);
      }
    }
  }
});

test("the recorder sees a write: a write tool's request is not a GET", async () => {
  const client = recordingClient();
  await callTool(client, "add_comment", { code: "DEV-1", content: "hi" });
  assert.ok(client.calls.some(([m]) => m === "POST"));
});
