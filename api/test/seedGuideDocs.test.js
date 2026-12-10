// IST-92 — the agent install section of the seeded "AI 에이전트" guide page.
//
// The agent settings page points here through a docs search, and docs search matches the title and
// body text only, so the section's words have to be in the body.

const test = require("node:test");
const assert = require("node:assert");

const { GUIDE_DOCS } = require("../src/services/seedGuideDocs");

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
