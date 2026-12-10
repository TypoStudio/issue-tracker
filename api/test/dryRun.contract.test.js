// AIW-2-8 — a dry run changes nothing.
//
// The catalog test already checks that every write intent *declares* dryRun support. This one
// checks it is true: each write executor is run with dryRun and the service layer is watched for
// any mutating call. That is the part a declaration cannot guarantee, and it is the assumption
// the whole approval design rests on — a write that ignores its dryRun flag would apply during
// the model loop, before anyone was asked.
//
// The service is stubbed rather than backed by a database: what is under test is whether the
// executor calls a mutator, not what the mutator does.

const test = require('node:test')
const assert = require('node:assert')

process.env.AI_PROVIDER = 'mock'
// The dynamo config validates these at import time. Present so the module loads; nothing here
// reaches the network, because every call an executor makes is stubbed below.
process.env.AWS_REGION = process.env.AWS_REGION || 'ap-northeast-2'
process.env.DYNAMODB_TABLE_NAME = process.env.DYNAMODB_TABLE_NAME || 'test-users'

const issueSvc = require('../src/services/issueManagerService')
const accountSvc = require('../src/services/accountService')
const intentRunner = require('../src/services/intentRunner')

// Every service function that changes stored state. Calling one during a dry run is the failure.
const MUTATORS = [
  'createIssue',
  'updateIssue',
  'updateIssueRaw',
  'deleteIssue',
  'moveIssueToProject',
  'addComment',
  'updateComment',
  'deleteComment',
  'recordActivity',
  'createRelease',
  'updateRelease',
  'deleteRelease',
  'deferIssue',
  'resumeIssue',
  'toggleReaction',
]

// The CRM executors write through accountService instead, so it is watched on the same terms.
const ACCOUNT_MUTATORS = [
  'createAccount',
  'updateAccount',
  'deleteAccount',
  'createContact',
  'updateContact',
  'deleteContact',
]

// Enough of a read surface for the executors to reach their dry-run branch.
const READ_STUBS = {
  findIssueByCode: async (code) => ({
    issue: {
      id: 'i1',
      code,
      title: '기존 제목',
      description: '',
      status: 'in_progress',
      priority: 'medium',
      tags: [],
      version: 3,
      updatedAt: '2026-08-01T00:00:00Z',
      comments: [],
    },
    project: { id: 'p1', prefix: 'FON', name: '프로젝트' },
  }),
  getProjects: async () => [{ id: 'p1', prefix: 'FON', name: '프로젝트' }],
  getIssue: async () => ({ id: 'i1', code: 'FON-1', comments: [] }),
  searchIssues: async () => ({ items: [], total: 0, page: 1, pageSize: 20, totalPages: 0 }),
  getIssuesByProject: async () => [],
  getComments: async () => [],
  getIssueActivity: async () => ({ items: [] }),
  getDashboardStats: async () => ({ totals: {}, byPriority: {}, byAssignee: {} }),
  getTriageIssues: async () => [],
  // template:'crm' so create_ticket reaches its dry-run branch — the non-CRM rejection is
  // covered separately in crmAgentTools.test.js.
  getProjectByPrefix: async (prefix) => ({ id: 'p1', prefix, name: '프로젝트', template: 'crm' }),
  getOrgIssueCodeSet: async () => new Set(['FON-1']),
  getIssuesByProjectPaged: async () => ({ items: [], nextCursor: null }),
  getAllTags: async () => [],
}

const ACCOUNT_READ_STUBS = {
  listAccounts: async () => [{ id: 'acc_1', name: '기존 고객사', serviceTypes: [] }],
  getAccount: async (_orgId, id) => ({ id, name: '기존 고객사', serviceTypes: [], contacts: [] }),
  listAccountsWithContacts: async () => [],
}

function req() {
  return {
    user: { sub: 'user_1' },
    actor: { userId: 'user_1', type: 'human' },
    activeOrgId: 'org_1',
    // A master, so the IST-72 edit rule (issueVisibility.assertCanEdit) is not what these tests exercise.
    currentUser: { userId: 'user_1', memberships: [{ orgId: 'org_1', userRole: 'master' }] },
  }
}

// Minimal params that pass each executor's validate(). Kept next to the test rather than derived
// from the schema so a schema that drifts from what validate() accepts shows up as a failure.
const PARAMS = {
  update_issue_fields: { issueCode: 'FON-1', patch: { priority: 'urgent' } },
  create_issue_with_setup: { projectPrefix: 'FON', title: '새 이슈' },
  attach_run_result: { issueCode: 'FON-1', kind: 'test', exitCode: 1, log: 'boom' },
  propose_breakdown: { parentCode: 'FON-1', children: [{ title: '하위 1' }, { title: '하위 2' }] },
  add_comment: { issueCode: 'FON-1', content: '조사 결과 정리' },
  link_issues: { issueCode: 'FON-1', relation: 'blocks', targetCode: 'FON-2' },
  start_issue_work: { issueCode: 'FON-1' },
  start_issues_work: { issueCodes: ['FON-1', 'FON-2'] },
  create_account: { name: '새 고객사' },
  create_contact: { accountName: '새 고객사', name: '홍길동', phone: '010-1234-5678' },
  create_ticket: { projectPrefix: 'FON', title: '로그인이 안 됩니다', accountName: '새 고객사' },
}

test('every write intent has dry-run params declared in this test', () => {
  // Guards the guard: a new write executor with no entry above would otherwise be silently
  // skipped by the loop below, and the thing this file exists to prove would quietly stop
  // covering it.
  const writes = intentRunner
    .getCatalog()
    .filter(c => String(c.scope || '').includes(':write'))
    .map(c => c.intent)
  const missing = writes.filter(w => !PARAMS[w])
  assert.deepEqual(missing, [], `add dry-run params for: ${missing.join(', ')}`)
})

test('a dry run never calls a mutating service function', async () => {
  const originals = {}
  const called = []

  const accountOriginals = {}

  for (const name of MUTATORS) {
    if (typeof issueSvc[name] !== 'function') continue
    originals[name] = issueSvc[name]
    issueSvc[name] = async (...args) => {
      called.push(name)
      return originals[name].apply(issueSvc, args)
    }
  }
  for (const [name, fn] of Object.entries(READ_STUBS)) {
    if (!(name in originals) && typeof issueSvc[name] === 'function') {
      originals[name] = issueSvc[name]
    }
    issueSvc[name] = fn
  }
  for (const name of ACCOUNT_MUTATORS) {
    if (typeof accountSvc[name] !== 'function') continue
    accountOriginals[name] = accountSvc[name]
    accountSvc[name] = async () => { called.push(name) }
  }
  for (const [name, fn] of Object.entries(ACCOUNT_READ_STUBS)) {
    if (!(name in accountOriginals)) accountOriginals[name] = accountSvc[name]
    accountSvc[name] = fn
  }

  try {
    const writes = intentRunner
      .getCatalog()
      .filter(c => String(c.scope || '').includes(':write'))

    for (const c of writes) {
      called.length = 0
      const params = PARAMS[c.intent]
      const result = await intentRunner.dispatch(c.intent, params, { req: req(), dryRun: true })

      assert.deepEqual(
        called,
        [],
        `${c.intent}: dry run called ${called.join(', ')} — it must preview, not apply`
      )
      assert.ok(result, `${c.intent}: a dry run must still return a preview`)
      // The preview is what the user approves against, so it has to describe the change rather
      // than just succeed silently.
      const text = JSON.stringify(result)
      assert.ok(
        result.dryRun === true || /would|wouldApply|wouldCreate|wouldComment/i.test(text),
        `${c.intent}: dry-run result does not say what it would do`
      )
    }
  } finally {
    for (const [name, fn] of Object.entries(originals)) issueSvc[name] = fn
    for (const [name, fn] of Object.entries(accountOriginals)) accountSvc[name] = fn
  }
})

test('the same intent without dryRun does reach a mutator', async () => {
  // Proves the previous test is measuring something: with the flag off, the call goes through.
  const originalUpdate = issueSvc.updateIssue
  const originalFind = issueSvc.findIssueByCode
  let hit = false

  issueSvc.findIssueByCode = READ_STUBS.findIssueByCode
  issueSvc.updateIssue = async () => {
    hit = true
    return { code: 'FON-1', version: 4 }
  }

  try {
    await intentRunner.dispatch(
      'update_issue_fields',
      PARAMS.update_issue_fields,
      { req: req(), dryRun: false }
    )
    assert.equal(hit, true, 'a real run must reach the mutator')
  } finally {
    issueSvc.updateIssue = originalUpdate
    issueSvc.findIssueByCode = originalFind
  }
})
