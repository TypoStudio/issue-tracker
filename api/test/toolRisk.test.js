// The risk level the desktop app reads to let a write run unasked in its "자동 판단" conversations
// (toolScopeService.intentRisk, `_meta.risk` in the MCP listing). Low is the exception that has to
// be earned; these tests hold every intent's level, so a new intent or a changed reversibility shows
// up here before it reaches anyone's conversation.

const test = require('node:test')
const assert = require('node:assert')

process.env.AI_PROVIDER = 'mock'

const intentRunner = require('../src/services/intentRunner')
const toolScope = require('../src/services/toolScopeService')
const { TOOLS } = require('../src/mcp/tools')

// Every write intent and its level. Adding a write intent means classifying it here.
const WRITE_LEVELS = {
  update_issue_fields: 'low',
  link_issues: 'low',
  add_comment: 'high', // a comment is not undone by 되돌리기
  attach_run_result: 'high', // external: a comment.added trigger can carry it out of the product
  create_issue_with_setup: 'high', // a created issue is not undone by 되돌리기
  propose_breakdown: 'high', // creates sub-issues
  create_ticket: 'high',
  create_account: 'high',
  create_contact: 'high',
  start_issue_work: 'high', // starts an agent on a checkout
  start_issues_work: 'high',
  apply_ops_setup: 'high',
  remove_ops_setup: 'high',
  create_ops_agents: 'high', // creates agent accounts
}

test('every intent has a level, and every write is classified on purpose', () => {
  const catalog = intentRunner.getCatalog()
  assert.ok(catalog.length > 0)
  const writes = catalog.filter((c) => c.writes).map((c) => c.intent).sort()
  assert.deepEqual(writes, Object.keys(WRITE_LEVELS).sort(), 'a new write intent needs a level in WRITE_LEVELS')
  for (const c of catalog) {
    const { level } = toolScope.intentRisk(c.intent)
    assert.ok(level === 'low' || level === 'high', `${c.intent}: ${level}`)
    if (c.writes) assert.equal(level, WRITE_LEVELS[c.intent], c.intent)
    else assert.equal(level, 'low', `${c.intent} changes nothing`)
  }
})

test('an intent this server does not know is high', () => {
  for (const name of ['delete_issue', 'update_issue_fields ', 'UPDATE_ISSUE_FIELDS', '', '__proto__', 'constructor', 'toString']) {
    assert.deepEqual(toolScope.intentRisk(name), { level: 'high' }, JSON.stringify(name))
  }
})

test('an irreversible or external write is never low', () => {
  for (const t of toolScope.describeTools()) {
    if (!t.changesData) continue
    if (!t.reversible || t.sendsExternally) assert.equal(t.risk, 'high', t.tool)
  }
  // The one external write today: whatever its scope says, it is high.
  assert.equal(toolScope.intentRisk('attach_run_result').level, 'high')
})

test('moving other issues to make room is high even for a low intent', () => {
  assert.deepEqual(toolScope.intentRisk('update_issue_fields'), {
    level: 'low',
    highIf: { workloadConfirm: ['apply'] },
  })
})

test('the MCP listing carries each tool\'s level', () => {
  for (const tool of TOOLS) {
    const risk = tool._meta && tool._meta.risk
    assert.ok(risk, `${tool.name}: no _meta.risk`)
    // A read-only tool is low; every other one is high — apply_intent's call takes its intent's.
    assert.equal(risk.level, tool.annotations && tool.annotations.readOnlyHint ? 'low' : 'high', tool.name)
  }
  const applyIntent = TOOLS.find((t) => t.name === 'apply_intent')
  assert.deepEqual(applyIntent._meta.risk.intents, toolScope.intentRisks())
  // The intent enum the tool offers and the risk map name the same intents: none falls through to
  // the app's "missing means high" by accident.
  assert.deepEqual(Object.keys(applyIntent._meta.risk.intents).sort(), [...applyIntent.inputSchema.properties.intent.enum].sort())
  assert.equal(applyIntent._meta.risk.intents.update_issue_fields.level, 'low')
  assert.equal(applyIntent._meta.risk.intents.add_comment.level, 'high')
  assert.equal(applyIntent._meta.risk.intents.apply_ops_setup.level, 'high')
})
