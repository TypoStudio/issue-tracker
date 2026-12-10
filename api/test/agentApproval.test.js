// AIW-4-7 — nothing changes before approval.
//
// This is the test the whole design is for. The claim being verified is not "the agent asks
// first" but the stronger one: a model that decides the user already agreed still cannot write,
// because the only path to a real write goes through an endpoint the model cannot call.

const test = require('node:test')
const assert = require('node:assert')

process.env.AI_PROVIDER = 'mock'

const provider = require('../src/services/modelProvider')
const mock = require('../src/services/modelProvider/mockProvider')
const intentRunner = require('../src/services/intentRunner')
const runSvc = require('../src/services/agentRunService')
const agentAsk = require('../src/services/agentAskService')
const fakeRunRepo = require('./helpers/fakeRunRepo')

const ORG = 'org_1'

let repo = null
let dispatched = []
let originalDispatch = null

function fakeReq() {
  return {
    user: { sub: 'user_1' },
    actor: { userId: 'user_1', type: 'human' },
    activeOrgId: ORG,
  }
}

function setup() {
  mock.reset()
  provider.resetProvider()
  if (repo) repo.restore()
  repo = fakeRunRepo.install()

  // Record every dispatch with its dryRun flag. The executors themselves need a database, and
  // what is under test is which calls are made — not what they return.
  dispatched = []
  if (!originalDispatch) originalDispatch = intentRunner.dispatch
  intentRunner.dispatch = async (name, params, opts = {}) => {
    dispatched.push({ name, params, dryRun: !!opts.dryRun })
    if (name === 'update_issue_fields' && opts.dryRun) {
      return { dryRun: true, issueCode: params.issueCode, wouldApply: params.patch, applied: [] }
    }
    if (name === 'update_issue_fields') {
      return { issue: { code: params.issueCode }, applied: Object.keys(params.patch || {}) }
    }
    return { ok: true }
  }
}

function teardown() {
  if (originalDispatch) intentRunner.dispatch = originalDispatch
  if (repo) repo.restore()
  repo = null
}

test('a write request stops at a proposal — nothing is dispatched for real', async () => {
  setup()
  try {
    mock.pushToolCall('update_issue_fields', {
      issueCode: 'FON-1',
      patch: { priority: 'urgent' },
    })
    mock.pushText('우선순위를 긴급으로 올리겠습니다. 승인해 주세요.')

    const res = await agentAsk.ask({
      question: 'FON-1 긴급으로 올려줘',
      req: fakeReq(),
      allowWrites: true,
    })

    // The write tool ran, but only as a preview.
    const writes = dispatched.filter(d => d.name === 'update_issue_fields')
    assert.equal(writes.length, 1)
    assert.equal(writes[0].dryRun, true, 'a write during the model loop must always be a dry run')
    assert.equal(
      dispatched.some(d => d.dryRun === false),
      false,
      'no tool may be dispatched for real before approval'
    )

    assert.equal(res.proposals.length, 1)
    assert.equal(res.proposals[0].tool, 'update_issue_fields')

    const run = await repo.fake.getRun(ORG, res.runId)
    assert.equal(run.status, 'awaiting_approval')
  } finally { teardown() }
})

test('rejecting leaves the run cancelled and dispatches nothing', async () => {
  setup()
  try {
    mock.pushToolCall('update_issue_fields', { issueCode: 'FON-1', patch: { status: 'done' } })
    mock.pushText('완료 처리할까요?')
    const res = await agentAsk.ask({ question: 'FON-1 완료', req: fakeReq(), allowWrites: true })

    const before = dispatched.length
    await runSvc.reject(ORG, res.runId, { approverId: 'user_1', reason: '아직 아님' })

    assert.equal(dispatched.length, before, 'rejection must not dispatch anything')
    const run = await repo.fake.getRun(ORG, res.runId)
    assert.equal(run.status, 'cancelled')

    const approvals = (await repo.fake.listEvents(ORG, res.runId)).filter(e => e.type === 'approval')
    assert.equal(approvals[0].decision, 'rejected')
  } finally { teardown() }
})

test('approving applies exactly what was previewed', async () => {
  setup()
  try {
    mock.pushToolCall('update_issue_fields', {
      issueCode: 'FON-1',
      patch: { priority: 'urgent' },
    })
    mock.pushText('승인해 주세요')
    const res = await agentAsk.ask({ question: 'x', req: fakeReq(), allowWrites: true })

    const out = await runSvc.approve(ORG, res.runId, {
      approverId: 'user_1',
      apply: (proposal) =>
        intentRunner.dispatch(proposal.tool, proposal.input, { req: fakeReq(), dryRun: false }),
    })

    const real = dispatched.filter(d => d.name === 'update_issue_fields' && !d.dryRun)
    assert.equal(real.length, 1)
    // The applied arguments are the previewed arguments, byte for byte. They come from the run,
    // never from the approving request — a client that could re-send them could also edit them.
    assert.deepEqual(real[0].params, { issueCode: 'FON-1', patch: { priority: 'urgent' } })
    assert.equal(out.applied.length, 1)

    const run = await repo.fake.getRun(ORG, res.runId)
    assert.equal(run.status, 'completed')
  } finally { teardown() }
})

test('a run cannot be approved twice', async () => {
  setup()
  try {
    mock.pushToolCall('update_issue_fields', { issueCode: 'FON-1', patch: { priority: 'high' } })
    mock.pushText('승인?')
    const res = await agentAsk.ask({ question: 'x', req: fakeReq(), allowWrites: true })

    const apply = (p) => intentRunner.dispatch(p.tool, p.input, { req: fakeReq(), dryRun: false })
    await runSvc.approve(ORG, res.runId, { approverId: 'user_1', apply })

    // A double-click, a retried request, or a second reviewer must not apply the change again.
    await assert.rejects(
      () => runSvc.approve(ORG, res.runId, { approverId: 'user_1', apply }),
      (e) => e.errorCode === 'RUN_NOT_AWAITING_APPROVAL'
    )
    assert.equal(dispatched.filter(d => !d.dryRun).length, 1)
  } finally { teardown() }
})

test('a read-only turn never reaches awaiting_approval', async () => {
  setup()
  try {
    mock.pushToolCall('search_issues', { status: 'triage' })
    mock.pushText('3건입니다')
    const res = await agentAsk.ask({ question: '트리아지?', req: fakeReq() })

    assert.deepEqual(res.proposals, [])
    const run = await repo.fake.getRun(ORG, res.runId)
    assert.equal(run.status, 'completed')
    // A read tool is dispatched normally — dryRun is for writes, not a blanket safety setting.
    assert.equal(dispatched[0].dryRun, false)
  } finally { teardown() }
})

test('a partial failure during apply is recorded, not swallowed', async () => {
  setup()
  try {
    mock.pushToolCall('update_issue_fields', { issueCode: 'FON-1', patch: { priority: 'high' } })
    mock.pushToolCall('update_issue_fields', { issueCode: 'FON-2', patch: { priority: 'low' } })
    mock.pushText('둘 다 바꿀까요?')
    const res = await agentAsk.ask({ question: 'x', req: fakeReq(), allowWrites: true })
    assert.equal(res.proposals.length, 2)

    let n = 0
    await assert.rejects(() =>
      runSvc.approve(ORG, res.runId, {
        approverId: 'user_1',
        apply: async () => {
          n += 1
          if (n === 2) throw new Error('두 번째 적용 실패')
          return { ok: true }
        },
      })
    )

    const run = await repo.fake.getRun(ORG, res.runId)
    assert.equal(run.status, 'failed')
    const events = await repo.fake.listEvents(ORG, res.runId)
    const result = events.filter(e => e.type === 'result').pop()
    // The user has to be able to see that one of the two approved changes landed; a bare failure
    // would leave them guessing about the state of their data.
    assert.match(result.summary, /1\/2/)
    assert.ok(events.some(e => e.type === 'error'))
  } finally { teardown() }
})

// ── AIW-2-9: a run says what can be taken back ────────────────────────────────

test('applying a reversible change records it as reversible', async () => {
  setup()
  try {
    mock.pushToolCall('update_issue_fields', { issueCode: 'FON-1', patch: { priority: 'high' } })
    mock.pushText('승인?')
    const res = await agentAsk.ask({ question: 'x', req: fakeReq(), allowWrites: true })
    await runSvc.approve(ORG, res.runId, {
      approverId: 'user_1',
      apply: (p) => intentRunner.dispatch(p.tool, p.input, { req: fakeReq(), dryRun: false }),
    })

    const events = await repo.fake.listEvents(ORG, res.runId)
    const result = events.filter(e => e.type === 'result').pop()
    assert.equal(result.reversible, true)
    assert.equal(result.changes[0].reversible, true)
  } finally { teardown() }
})

test('a change revert cannot undo is recorded with the reason', async () => {
  setup()
  try {
    // A comment stays posted whatever the revert path does — the whole point of AIW-2-9 is that
    // the run says so instead of leaving the UI to promise otherwise.
    mock.pushToolCall('attach_run_result', { issueCode: 'FON-1', kind: 'test', exitCode: 0 })
    mock.pushText('승인?')
    const res = await agentAsk.ask({ question: 'x', req: fakeReq(), allowWrites: true })
    await runSvc.approve(ORG, res.runId, {
      approverId: 'user_1',
      apply: (p) => intentRunner.dispatch(p.tool, p.input, { req: fakeReq(), dryRun: false }),
    })

    const events = await repo.fake.listEvents(ORG, res.runId)
    const result = events.filter(e => e.type === 'result').pop()
    assert.equal(result.reversible, false, 'a posted comment must not be reported as undoable')
    assert.ok(result.changes[0].irreversibleReason, 'the reason is what the approval screen shows')
  } finally { teardown() }
})

test('one irreversible change makes the whole run irreversible', async () => {
  setup()
  try {
    // Per change, but the run-level verdict is the conservative one: a single "되돌리기" button
    // for a run that posted a comment is a promise the revert path cannot keep.
    mock.pushToolCall('update_issue_fields', { issueCode: 'FON-1', patch: { priority: 'low' } })
    mock.pushToolCall('attach_run_result', { issueCode: 'FON-1', kind: 'build', exitCode: 0 })
    mock.pushText('승인?')
    const res = await agentAsk.ask({ question: 'x', req: fakeReq(), allowWrites: true })
    await runSvc.approve(ORG, res.runId, {
      approverId: 'user_1',
      apply: (p) => intentRunner.dispatch(p.tool, p.input, { req: fakeReq(), dryRun: false }),
    })

    const events = await repo.fake.listEvents(ORG, res.runId)
    const result = events.filter(e => e.type === 'result').pop()
    assert.equal(result.changes.length, 2)
    assert.equal(result.changes.filter(c => c.reversible).length, 1)
    assert.equal(result.reversible, false)
  } finally { teardown() }
})
