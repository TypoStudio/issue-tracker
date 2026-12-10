// IST-92 — the agent install section of the seeded "AI 에이전트" guide page.
//
// The agent settings page points here through a docs search, and docs search matches the title and
// body text only, so the section's words have to be in the body.

const test = require("node:test");
const assert = require("node:assert");

const { GUIDE_DOCS, GUIDE_DOCS_EN, AGENT_INSTALL, AGENT_INSTALL_EN } = require("../src/services/seedGuideDocs");

const agentPage = () => GUIDE_DOCS.find((d) => d.key === "agent");
const installSection = () => agentPage().body.split("### 에이전트 설치")[1] || "";

test("the install guide is a section of the existing page, not a new one", () => {
  assert.strictEqual(GUIDE_DOCS.length, 11);
  assert.strictEqual(GUIDE_DOCS.filter((d) => d.title === "AI 에이전트").length, 1);
  assert.match(agentPage().body, /\n### 에이전트 설치\n/);
});

test("it recommends the current agents with https install pages", () => {
  const section = installSection();
  for (const url of [
    "https://code.claude.com/docs/en/setup",
    "https://learn.chatgpt.com/docs/codex/cli",
    "https://antigravity.google/docs/getting-started/",
    "https://ollama.com/download",
  ]) {
    assert.ok(section.includes(`](${url})`), url);
  }
  assert.ok(section.includes("`npm install -g @openai/codex`"));
  assert.doesNotMatch(section, /gemini/i);
  assert.doesNotMatch(section, /\]\(http:/);
});

test("it lists the other supported agents with a description and an https link each", () => {
  const section = installSection();
  const cli = section.split("**CLI 에이전트**")[1].split("**로컬 LLM 서버**")[0];
  const local = section.split("**로컬 LLM 서버**")[1];
  const items = (block) => block.split("\n").filter((l) => l.startsWith("- **"));
  assert.deepStrictEqual(items(cli).map((l) => l.match(/^- \*\*([^*]+)\*\*/)[1]),
    ["Cursor CLI", "Aider", "Kiro CLI", "goose", "gptme", "OpenHands CLI", "Continue CLI"]);
  assert.deepStrictEqual(items(local).map((l) => l.match(/^- \*\*([^*]+)\*\*/)[1]),
    ["LM Studio", "llama.cpp", "Jan", "LocalAI", "vLLM", "llamafile", "KoboldCpp", "MLX LM", "TextGen"]);
  for (const l of [...items(cli), ...items(local)]) {
    assert.match(l, / — .+\[[^\]]+\]\(https:\/\/[^)]+\)$/, l);
  }
  assert.doesNotMatch(section, /Plandex/);
});

// ── The English pages (seedGuideDocsEn.js): the same manual for an English org ─────────────────

test("the English set has the same pages in the same tree, with no Korean left in it", () => {
  assert.deepStrictEqual(GUIDE_DOCS_EN.map((d) => [d.key, d.parent]), GUIDE_DOCS.map((d) => [d.key, d.parent]));
  for (const d of GUIDE_DOCS_EN) {
    assert.ok(d.title && d.summary && d.body && d.tags.length, d.key);
    assert.ok(d.summary.length <= 300, `${d.key}: summary over the 300-character field limit`);
    assert.doesNotMatch(`${d.title}\n${d.summary}\n${d.body}\n${d.tags.join(" ")}`, /[\u3131-\u318E\uAC00-\uD7A3]/, d.key);
  }
  assert.strictEqual(new Set(GUIDE_DOCS_EN.map((d) => d.title)).size, GUIDE_DOCS_EN.length);
});

test("each English page keeps the structure of its Korean page", () => {
  const count = (body, re) => (body.match(re) || []).length;
  for (let i = 0; i < GUIDE_DOCS.length; i++) {
    const [ko, en] = [GUIDE_DOCS[i].body, GUIDE_DOCS_EN[i].body];
    const key = GUIDE_DOCS[i].key;
    assert.strictEqual(count(en, /^#{2,3} /gm), count(ko, /^#{2,3} /gm), `${key}: headings`);
    assert.strictEqual(count(en, /^\|/gm), count(ko, /^\|/gm), `${key}: table rows`);
    assert.strictEqual(count(en, /^\s*(-|\d+\.) /gm), count(ko, /^\s*(-|\d+\.) /gm), `${key}: list items`);
    assert.strictEqual(count(en, /```/g), count(ko, /```/g), `${key}: code fences`);
  }
});

test("the English install section lists the same agents with the same links", () => {
  const agent = GUIDE_DOCS_EN.find((d) => d.key === "agent");
  assert.ok(agent.body.endsWith(AGENT_INSTALL_EN));
  assert.match(AGENT_INSTALL_EN, /^### Installing an agent\n/);
  const names = (text) => text.split("\n").filter((l) => l.startsWith("- **")).map((l) => l.match(/^- \*\*([^*]+)\*\*/)[1]);
  const links = (text) => [...text.matchAll(/\]\((https:[^)]+)\)/g)].map((m) => m[1]);
  assert.deepStrictEqual(names(AGENT_INSTALL_EN), names(AGENT_INSTALL));
  assert.deepStrictEqual(links(AGENT_INSTALL_EN), links(AGENT_INSTALL));
  assert.ok(AGENT_INSTALL_EN.includes("`npm install -g @openai/codex`"));
});
