// IST-19 — handing several issues to coding agents behind one approval.
//
// What the batch owes on top of start_issue_work: one failing code does not fail the rest
// (agentRunService.approve stops at the first executor that throws), and the shared options pass
// through each issue by the single tool's own rules.

const test = require('node:test')
const assert = require('node:assert')

process.env.AI_PROVIDER = 'mock'
process.env.AWS_REGION = process.env.AWS_REGION || 'ap-northeast-2'
process.env.DYNAMODB_TABLE_NAME = process.env.DYNAMODB_TABLE_NAME || 'test-users'

const issueSvc = require('../src/services/issueManagerService')
const intentRunner = require('../src/services/intentRunner')
const startIssuesWork = require('../src/services/intentExecutors/startIssuesWork')

const PROJECT = { id: 'p1', prefix: 'IST', name: '이슈트래커' }
const ISSUES = {
  'IST-2': { id: 'i2', code: 'IST-2', title: '둘', status: 'backlog' },
  'IST-3': { id: 'i3', code: 'IST-3', title: '셋', status: 'backlog' },
}

function req() {
  return { user: { sub: 'user_1' }, actor: { userId: 'user_1', type: 'human' }, activeOrgId: 'org_1' }
}

async function withStubs(fn) {
  const original = {
    findIssueByCode: issueSvc.findIssueByCode,
    getIssuesByProject: issueSvc.getIssuesByProject,
    getComments: issueSvc.getComments,
  }
  issueSvc.findIssueByCode = async (code) => (ISSUES[code] ? { issue: ISSUES[code], project: PROJECT } : null)
  issueSvc.getIssuesByProject = async () => Object.values(ISSUES)
  issueSvc.getComments = async () => []
  try {
    return await fn()
  } finally {
    Object.assign(issueSvc, original)
  }
}

test('the preview lists every issue and its count', async () => {
  await withStubs(async () => {
    const out = await intentRunner.dispatch(
      'start_issues_work',
      { issueCodes: ['ist-2', 'IST-3', 'IST-9'] },
      { req: req(), dryRun: true }
    )
    assert.equal(out.count, 3)
    assert.deepEqual(out.wouldStart.map((i) => i.issueCode), ['IST-2', 'IST-3', 'IST-9'])
    assert.equal(out.wouldStart[0].title, '둘')
    assert.equal(out.wouldStart[2].pending, true)
  })
})

test('a code that does not resolve fails alone and the rest still start', async () => {
  await withStubs(async () => {
    const out = await intentRunner.dispatch(
      'start_issues_work',
      { issueCodes: ['IST-2', 'IST-9', 'IST-3'], instruction: '테스트부터' },
      { req: req(), dryRun: false }
    )
    assert.deepEqual(out.started.map((d) => d.issueCode), ['IST-2', 'IST-3'])
    assert.equal(out.started[0].instruction, '테스트부터')
    assert.equal(out.started[0].model, null)
    assert.deepEqual(out.failed.map((f) => f.issueCode), ['IST-9'])
  })
})

test('duplicates collapse and blanks are dropped', () => {
  const v = startIssuesWork.validate({ issueCodes: ['ist-2', 'IST-2 ', '', 'IST-3'] })
  assert.deepEqual(v.issueCodes, ['IST-2', 'IST-3'])
})

test('an empty list, too many codes, or an invented permission mode are refused', () => {
  const bad = (params) =>
    assert.throws(() => startIssuesWork.validate(params), (e) => e.errorCode === 'BAD_INTENT_PARAMS')
  bad({ issueCodes: [] })
  bad({ issueCodes: Array.from({ length: startIssuesWork.MAX_ISSUES + 1 }, (_, i) => `IST-${i + 1}`) })
  bad({ issueCodes: ['IST-2'], permissionMode: 'yolo' })
})
