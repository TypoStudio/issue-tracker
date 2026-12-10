// "@me" in a write intent resolves to the requester.
//
// The system prompt tells the model to write assigneeId: "@me" for the requester. Only the read
// executors resolved it, so an approved update_issue_fields stored the literal "@me" as the
// assignee. The runner now resolves it for every executor, and the proposal-storing callers resolve
// before storing, so the preview, the stored input and the applied change agree.

const test = require('node:test')
const assert = require('node:assert')

process.env.AI_PROVIDER = 'mock'
process.env.AWS_REGION = process.env.AWS_REGION || 'ap-northeast-2'
process.env.DYNAMODB_TABLE_NAME = process.env.DYNAMODB_TABLE_NAME || 'test-users'

const issueSvc = require('../src/services/issueManagerService')
const accountSvc = require('../src/services/accountService')
const intentRunner = require('../src/services/intentRunner')

const ISSUE_STUBS = {
  findIssueByCode: async (code) => ({
    issue: { id: 'i1', code, title: 't', status: 'backlog', version: 1, comments: [] },
    project: { id: 'p1', prefix: 'FON', name: 'p' },
  }),
  getProjectByPrefix: async (prefix) => ({ id: 'p1', prefix, name: 'p', template: 'crm' }),
  getIssuesByProject: async () => [],
  getOrgIssueCodeSet: async () => new Set(),
}
const ACCOUNT_STUBS = {
  getAccount: async (_orgId, id) => ({ id, name: 'acc', serviceTypes: [], contacts: [] }),
  listAccounts: async () => [],
}

function req(user = { sub: 'user_1' }) {
  // A master, so the IST-72 edit rule (issueVisibility.assertCanEdit) is not what these tests exercise.
  const currentUser = { userId: user?.sub, memberships: [{ orgId: 'org_1', userRole: 'master' }] }
  return { user, currentUser, actor: { userId: user?.sub, type: 'human' }, activeOrgId: 'org_1' }
}

// Stubs the read surface and captures what the mutators receive.
async function withStubs(fn) {
  const saved = {}
  const calls = { updateIssue: [], createIssue: [] }
  const stub = (svc, name, impl) => { saved[name] = [svc, svc[name]]; svc[name] = impl }
  for (const [n, f] of Object.entries(ISSUE_STUBS)) stub(issueSvc, n, f)
  for (const [n, f] of Object.entries(ACCOUNT_STUBS)) stub(accountSvc, n, f)
  stub(issueSvc, 'updateIssue', async (_p, _i, patch) => { calls.updateIssue.push(patch); return { version: 2 } })
  stub(issueSvc, 'createIssue', async (_p, data) => { calls.createIssue.push(data); return { id: 'new', ...data } })
  try { await fn(calls) } finally {
    for (const [n, [svc, f]] of Object.entries(saved)) svc[n] = f
  }
}

const UPDATE = { issueCode: 'FON-1', patch: { assigneeId: '@me', assigneeIds: ['u2', '@me'], watcherIds: ['@me'], reporterId: '@me' } }

test('update_issue_fields: preview and apply both carry the requester id', async () => {
  await withStubs(async (calls) => {
    const preview = await intentRunner.dispatch('update_issue_fields', UPDATE, { req: req(), dryRun: true })
    const expected = { assigneeId: 'user_1', assigneeIds: ['u2', 'user_1'], watcherIds: ['user_1'], reporterId: 'user_1' }
    assert.deepEqual(preview.wouldApply, expected)

    await intentRunner.dispatch('update_issue_fields', UPDATE, { req: req(), dryRun: false })
    assert.deepEqual(calls.updateIssue[0], expected)
  })
  // The caller's object is not mutated.
  assert.equal(UPDATE.patch.assigneeId, '@me')
})

test('stored input resolves to the requester, not whoever approves later', () => {
  const stored = intentRunner.resolveSelfRefs(UPDATE, req({ sub: 'requester' }))
  assert.equal(stored.patch.assigneeId, 'requester')
  assert.deepEqual(stored.patch.assigneeIds, ['u2', 'requester'])
  // Applying the stored input under a different approver keeps the requester.
  const applied = intentRunner.resolveSelfRefs(stored, req({ sub: 'approver' }))
  assert.equal(applied.patch.assigneeId, 'requester')
})

test('create_issue_with_setup: applies the requester id', async () => {
  await withStubs(async (calls) => {
    const params = { projectPrefix: 'FON', title: 'x', assigneeId: '@me', assigneeIds: ['@me'], watcherIds: ['@me', 'u3'] }
    await intentRunner.dispatch('create_issue_with_setup', params, { req: req(), dryRun: true })
    assert.equal(calls.createIssue.length, 0)
    await intentRunner.dispatch('create_issue_with_setup', params, { req: req(), dryRun: false })
    const d = calls.createIssue[0]
    assert.equal(d.assigneeId, 'user_1')
    assert.deepEqual(d.assigneeIds, ['user_1'])
    assert.deepEqual(d.watcherIds, ['user_1', 'u3'])
  })
})

test('create_ticket: applies the requester id', async () => {
  await withStubs(async (calls) => {
    const params = { projectPrefix: 'FON', title: 'x', accountId: 'acc_1', assigneeId: '@me' }
    await intentRunner.dispatch('create_ticket', params, { req: req(), dryRun: true })
    await intentRunner.dispatch('create_ticket', params, { req: req(), dryRun: false })
    assert.equal(calls.createIssue[0].assigneeId, 'user_1')
  })
})

test('without req.user "@me" is left untouched', async () => {
  assert.equal(intentRunner.resolveSelfRefs({ assigneeId: '@me' }, {}).assigneeId, '@me')
  await withStubs(async () => {
    const preview = await intentRunner.dispatch('update_issue_fields', UPDATE, { req: req(null), dryRun: true })
    assert.equal(preview.wouldApply.assigneeId, '@me')
  })
})
