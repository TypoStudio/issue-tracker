// IST-2 — handing an issue to a coding agent from the quick conversation.
//
// The executor never starts anything: the runners are on the user's machine. What it owes the
// client is the brief material and, before that, a preview honest enough to approve against. The
// two cases worth pinning are the ones the design rests on:
//
//   - the preview tolerates a code that does not exist yet, because "make this issue and start on
//     it" previews both halves before either has happened;
//   - the real run does not, because by then create_issue_with_setup has been applied and a code
//     that still does not resolve is a mistake, not a prediction.

const test = require('node:test')
const assert = require('node:assert')

process.env.AI_PROVIDER = 'mock'
process.env.AWS_REGION = process.env.AWS_REGION || 'ap-northeast-2'
process.env.DYNAMODB_TABLE_NAME = process.env.DYNAMODB_TABLE_NAME || 'test-users'

const issueSvc = require('../src/services/issueManagerService')
const intentRunner = require('../src/services/intentRunner')
const startIssueWork = require('../src/services/intentExecutors/startIssueWork')

const PROJECT = { id: 'p1', prefix: 'IST', name: '이슈트래커' }
const ISSUE = {
  id: 'i2',
  code: 'IST-2',
  title: '빠른 대화에서 이슈 생성 및 에이전트 작업을 진행',
  description: '본문',
  type: 'feature',
  status: 'backlog',
  parentId: 'i1',
}
const PARENT = { id: 'i1', code: 'IST-1', title: '상위', status: 'in_progress' }
const SIBLING = { id: 'i3', code: 'IST-3', title: '형제', status: 'backlog', parentId: 'i1' }
const CHILD = { id: 'i4', code: 'IST-2-1', title: '하위', status: 'backlog', parentId: 'i2' }

function req() {
  return { user: { sub: 'user_1' }, actor: { userId: 'user_1', type: 'human' }, activeOrgId: 'org_1' }
}

/** Stubs the reads the executor makes, and restores them however the test ends. */
async function withStubs(found, fn) {
  const original = {
    findIssueByCode: issueSvc.findIssueByCode,
    getIssuesByProject: issueSvc.getIssuesByProject,
    getComments: issueSvc.getComments,
  }
  issueSvc.findIssueByCode = async (code) =>
    code === ISSUE.code && found ? { issue: ISSUE, project: PROJECT } : null
  issueSvc.getIssuesByProject = async () => [PARENT, ISSUE, SIBLING, CHILD]
  issueSvc.getComments = async () => [{ userName: '가비', content: '먼저 러너부터' }]
  try {
    return await fn()
  } finally {
    Object.assign(issueSvc, original)
  }
}

test('the preview of an issue that does not exist yet is pending, not an error', async () => {
  await withStubs(false, async () => {
    const out = await intentRunner.dispatch(
      'start_issue_work',
      { issueCode: 'IST-9' },
      { req: req(), dryRun: true }
    )
    assert.equal(out.dryRun, true)
    assert.equal(out.pending, true)
    assert.equal(out.wouldStart, 'IST-9')
  })
})

test('the preview of an existing issue names it', async () => {
  await withStubs(true, async () => {
    const out = await intentRunner.dispatch(
      'start_issue_work',
      { issueCode: 'ist-2' },
      { req: req(), dryRun: true }
    )
    assert.equal(out.wouldStart, 'IST-2')
    assert.equal(out.title, ISSUE.title)
    assert.equal(out.projectPrefix, 'IST')
  })
})

test('a real run returns the brief material the client renders', async () => {
  await withStubs(true, async () => {
    const out = await intentRunner.dispatch(
      'start_issue_work',
      { issueCode: 'IST-2', instruction: '테스트부터 쓰고' },
      { req: req(), dryRun: false }
    )
    assert.equal(out.issueCode, 'IST-2')
    assert.equal(out.projectPrefix, 'IST')
    assert.equal(out.issue.description, '본문')
    assert.deepEqual(out.parent, { code: 'IST-1', title: '상위' })
    assert.deepEqual(out.subIssues.map((i) => i.code), ['IST-2-1'])
    // The issue itself must not appear among its own siblings.
    assert.deepEqual(out.siblings.map((i) => i.code), ['IST-3'])
    assert.deepEqual(out.comments, [{ author: '가비', body: '먼저 러너부터' }])
    assert.equal(out.instruction, '테스트부터 쓰고')
  })
})

test('a real run refuses a code that still does not resolve', async () => {
  await withStubs(false, async () => {
    await assert.rejects(
      () => intentRunner.dispatch('start_issue_work', { issueCode: 'IST-9' }, { req: req(), dryRun: false }),
      (e) => e.errorCode === 'NOT_FOUND'
    )
  })
})

test('model and permission stay unset unless the user named them', () => {
  // The whole point of the defaults rule: an empty string here would be handed to the runner as a
  // model name, and the project's configured default would never apply.
  const v = startIssueWork.validate({ issueCode: 'IST-2', model: '  ' })
  assert.equal(v.model, null)
  assert.equal(v.permissionMode, null)
  assert.equal(v.instruction, null)
})

test('an invented permission mode is refused rather than passed through', () => {
  assert.throws(
    () => startIssueWork.validate({ issueCode: 'IST-2', permissionMode: 'yolo' }),
    (e) => e.errorCode === 'BAD_INTENT_PARAMS'
  )
})
