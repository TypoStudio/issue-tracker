// The approval gate on the desktop path.
//
// There, the model runs in a CLI on the user's machine and the loop runs in the client, which
// calls /agent/intents itself. That client is the same one running the model — so a gate that
// depended on it sending `dryRun: true` would hold only while the loop behaved. The server
// decides instead: a write carrying a run id is executed as a dry run whatever the body says.
//
// This is the test for the sentence the whole design rests on: on the local path too, nothing
// changes before a person approves it.

const test = require('node:test')
const assert = require('node:assert')

process.env.AI_PROVIDER = 'mock'
process.env.AWS_REGION = process.env.AWS_REGION || 'ap-northeast-2'
process.env.DYNAMODB_TABLE_NAME = process.env.DYNAMODB_TABLE_NAME || 'test-users'

const fakeRunRepo = require('./helpers/fakeRunRepo')
const runSvc = require('../src/services/agentRunService')
const intentRunner = require('../src/services/intentRunner')
const ctrl = require('../src/controllers/agentController')

const ORG = 'org_1'

function req(body) {
  return {
    body,
    params: {},
    activeOrgId: ORG,
    user: { sub: 'user_1' },
    actor: { userId: 'user_1', type: 'human' },
  }
}
function res() {
  return { body: null, json(v) { this.body = v; return this } }
}

test('a write from the client loop is forced to a dry run and stored as a proposal', async () => {
  const repo = fakeRunRepo.install()
  const dispatched = []
  const original = intentRunner.dispatch
  intentRunner.dispatch = async (name, params, opts = {}) => {
    dispatched.push({ name, dryRun: !!opts.dryRun })
    return { dryRun: !!opts.dryRun, wouldApply: params.patch }
  }

  try {
    const run = await runSvc.start({ orgId: ORG, actor: { userId: 'user_1' }, question: 'q' })
    const r = res()

    // The client asks for a real write. It does not get one.
    await ctrl.runIntent(
      req({
        intent: 'update_issue_fields',
        params: { issueCode: 'FON-1', patch: { priority: 'urgent' } },
        dryRun: false,
        runId: run.runId,
      }),
      r,
      (e) => { throw e },
    )

    assert.equal(dispatched[0].dryRun, true, 'the server must not take dryRun from the caller')
    assert.equal(r.body.data.dryRun, true)
    assert.equal(r.body.data.awaitingApproval, true)

    const stored = await repo.fake.getRun(ORG, run.runId)
    assert.equal(stored.proposals.length, 1)
    assert.equal(stored.proposals[0].tool, 'update_issue_fields')
    // Stored server-side so approval applies what was previewed, not what a later request says.
    assert.deepEqual(stored.proposals[0].input, { issueCode: 'FON-1', patch: { priority: 'urgent' } })
  } finally {
    intentRunner.dispatch = original
    repo.restore()
  }
})

test('a read from the client loop runs normally', async () => {
  const repo = fakeRunRepo.install()
  const dispatched = []
  const original = intentRunner.dispatch
  intentRunner.dispatch = async (name, _p, opts = {}) => {
    dispatched.push({ name, dryRun: !!opts.dryRun })
    return { items: [] }
  }
  try {
    const run = await runSvc.start({ orgId: ORG, actor: { userId: 'user_1' } })
    const r = res()
    await ctrl.runIntent(req({ intent: 'search_issues', params: {}, runId: run.runId }), r, (e) => { throw e })

    // The gate is for writes. Forcing every tool to a dry run would leave the model unable to read.
    assert.equal(dispatched[0].dryRun, false)
    assert.equal(r.body.data.awaitingApproval, false)
    const stored = await repo.fake.getRun(ORG, run.runId)
    assert.equal((stored.proposals || []).length, 0)
  } finally {
    intentRunner.dispatch = original
    repo.restore()
  }
})

test('several writes in one turn all queue for the same approval', async () => {
  const repo = fakeRunRepo.install()
  const original = intentRunner.dispatch
  intentRunner.dispatch = async () => ({ dryRun: true })
  try {
    const run = await runSvc.start({ orgId: ORG, actor: { userId: 'user_1' } })
    for (const patch of [{ priority: 'high' }, { status: 'done' }]) {
      await ctrl.runIntent(
        req({ intent: 'update_issue_fields', params: { issueCode: 'FON-1', patch }, runId: run.runId }),
        res(),
        (e) => { throw e },
      )
    }
    const stored = await repo.fake.getRun(ORG, run.runId)
    // Appended, not replaced: a turn that proposes twice must present both, or approving would
    // silently apply only the last one.
    assert.equal(stored.proposals.length, 2)
  } finally {
    intentRunner.dispatch = original
    repo.restore()
  }
})

test('the write tools are offered to the client loop at all', async () => {
  // Without this the gate above is untested in practice — the model would never be handed a write
  // tool, and "creating an issue from the conversation" would stay impossible rather than gated.
  const writes = intentRunner
    .getToolDefinitions()
    .map((t) => t.name)
  assert.ok(writes.includes('create_issue_with_setup'))
  assert.ok(writes.includes('update_issue_fields'))
})
