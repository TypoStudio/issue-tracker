// Site widget: the boundaries that matter.
//
// Two of them are load-bearing and neither is visible from the UI:
//
//  1. The panel lists only issues the viewer reported, is assigned to, or watches. An admin page can
//     be open in front of anyone — a contractor, a customer looking over a shoulder — so "issues on
//     this page" is not the question the widget may answer. Titles leak.
//  2. Filing an issue and commenting go through the ordinary controllers, so a report made from a
//     customer's page notifies exactly the people an in-app report would. A widget path that grew
//     its own quiet copy of that logic is the failure this pins down.

const test = require('node:test')
const assert = require('node:assert')

process.env.AWS_REGION = process.env.AWS_REGION || 'ap-northeast-2'
process.env.DYNAMODB_TABLE_NAME = process.env.DYNAMODB_TABLE_NAME || 'test-users'
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret'

const widgetSvc = require('../src/services/widgetService')
const widgetCtrl = require('../src/controllers/widgetController')
const issueCtrl = require('../src/controllers/issueController')
const issueSvc = require('../src/services/issueManagerService')
const fileCtrl = require('../src/controllers/fileController')
const visSvc = require('../src/services/issueVisibility')

const ORG = 'org_1'
const PROJECT = 'proj_1'
const ME = 'user_me'
const OTHER = 'user_other'

const INTEGRATION = {
  id: 'wg_1',
  orgId: ORG,
  key: 'wk_test',
  projectId: PROJECT,
  allowedOrigins: ['https://admin.customer.com'],
  defaults: { type: null, priority: 'medium', tags: [] },
  urlRule: { stripQuery: true, collapseIds: true },
  enabled: true,
}

function reqFor(overrides = {}) {
  return {
    user: { sub: ME, name: '나' },
    currentUser: { userId: ME, name: '나', role: 'user', projectIds: [PROJECT], memberships: [{ orgId: ORG, orgRole: 'member', status: 'active' }] },
    actor: { userId: ME, type: 'human' },
    activeOrgId: ORG,
    query: {},
    body: {},
    params: {},
    headers: {},
    get() { return undefined },
    ...overrides,
  }
}

// Minimal res/next pair: the controllers answer through res.json, and anything they hand to next is
// an error the caller is expected to see.
function capture() {
  const out = { status: 200, body: null, error: null }
  const res = {
    status(code) { out.status = code; return this },
    json(payload) { out.body = payload; return this },
  }
  const next = (err) => { out.error = err }
  return { out, res, next }
}

/** Replaces module exports for the duration of one test, restoring them afterwards. */
function stub(target, patch) {
  const saved = {}
  for (const [name, fn] of Object.entries(patch)) {
    saved[name] = target[name]
    target[name] = fn
  }
  return () => { for (const [name, fn] of Object.entries(saved)) target[name] = fn }
}

// ── page keys ──

test('pageKeysFor: an id in the path is folded, so a report from one record is found from another', () => {
  const keys = widgetSvc.pageKeysFor('https://admin.customer.com/users/1234/edit?tab=2', { stripQuery: true, collapseIds: true })
  assert.deepStrictEqual(keys, [
    'https://admin.customer.com/users/1234/edit',
    'https://admin.customer.com/users/*/edit',
  ])
})

test('pageKeysFor: with collapsing off, only the exact path is written', () => {
  const keys = widgetSvc.pageKeysFor('https://admin.customer.com/users/1234', { stripQuery: true, collapseIds: false })
  assert.deepStrictEqual(keys, ['https://admin.customer.com/users/1234'])
})

test('pageKeysFor: the query is part of the key when the rule says to keep it', () => {
  const keys = widgetSvc.pageKeysFor('https://admin.customer.com/list?page=2', { stripQuery: false, collapseIds: true })
  assert.strictEqual(keys[0], 'https://admin.customer.com/list?page=2')
})

test('pageKeysFor: a non-http address is refused rather than indexed', () => {
  // The message is localized, so the contract asserted here is the status and code.
  assert.throws(() => widgetSvc.pageKeysFor('javascript:alert(1)', {}), (e) => e.statusCode === 400 && e.errorCode === 'WIDGET_INVALID')
  assert.throws(() => widgetSvc.pageKeysFor('not-a-url', {}), (e) => e.statusCode === 400)
})

// ── origins ──

test('normalizeOrigin: accepts a bare origin, refuses anything carrying a path or scheme trick', () => {
  assert.strictEqual(widgetSvc.normalizeOrigin('https://admin.customer.com'), 'https://admin.customer.com')
  assert.strictEqual(widgetSvc.normalizeOrigin('https://admin.customer.com/'), 'https://admin.customer.com')
  assert.strictEqual(widgetSvc.normalizeOrigin('https://admin.customer.com/app'), null)
  assert.strictEqual(widgetSvc.normalizeOrigin('javascript:alert(1)'), null)
  assert.strictEqual(widgetSvc.normalizeOrigin(''), null)
})

test('originAllowed: a lookalike host is not the allowed one', () => {
  assert.strictEqual(widgetSvc.originAllowed(INTEGRATION, 'https://admin.customer.com'), true)
  assert.strictEqual(widgetSvc.originAllowed(INTEGRATION, 'https://admin.customer.com.evil.test'), false)
  assert.strictEqual(widgetSvc.originAllowed(INTEGRATION, 'http://admin.customer.com'), false)
})

// ── relation ──

test('relationFor: reporter, assignee and watcher each count, and a stranger gets nothing', () => {
  assert.deepStrictEqual(widgetSvc.relationFor({ reporterId: ME }, ME), ['reporter'])
  assert.deepStrictEqual(widgetSvc.relationFor({ assigneeIds: [ME] }, ME), ['assignee'])
  assert.deepStrictEqual(widgetSvc.relationFor({ watcherIds: [ME] }, ME), ['watcher'])
  assert.deepStrictEqual(widgetSvc.relationFor({ reporterId: ME, watcherIds: [ME] }, ME), ['reporter', 'watcher'])
  assert.deepStrictEqual(widgetSvc.relationFor({ reporterId: OTHER, assigneeIds: [OTHER] }, ME), [])
})

// ── page listing ──

const PAGE_URL = 'https://admin.customer.com/users/7'

const ISSUES = {
  mine: { id: 'i1', code: 'DEV-1', title: '내가 쓴 것', status: 'in_progress', reporterId: ME, projectId: PROJECT, updatedAt: '2026-09-02T00:00:00Z' },
  assigned: { id: 'i2', code: 'DEV-2', title: '내가 맡은 것', status: 'done', assigneeIds: [ME], projectId: PROJECT, updatedAt: '2026-09-03T00:00:00Z' },
  watching: { id: 'i3', code: 'DEV-3', title: '내가 구독한 것', status: 'backlog', watcherIds: [ME], projectId: PROJECT, updatedAt: '2026-09-01T00:00:00Z' },
  theirs: { id: 'i4', code: 'DEV-4', title: '남의 것', status: 'in_progress', reporterId: OTHER, projectId: PROJECT, updatedAt: '2026-09-04T00:00:00Z' },
}

function installWorld(extra = {}) {
  const restoreWidget = stub(widgetSvc, {
    getByKeyForOrigin: async () => INTEGRATION,
    getByKey: async () => INTEGRATION,
    listPagePointers: async () => Object.values(ISSUES).map(i => ({ issueId: i.id, projectId: PROJECT })),
    issueBelongsToIntegration: async () => true,
    indexIssue: async () => {},
    ...extra.widget,
  })
  const restoreIssue = stub(issueSvc, {
    getIssue: async (_p, id) => Object.values(ISSUES).find(i => i.id === id) || null,
    findIssueByCode: async (code) => {
      const issue = Object.values(ISSUES).find(i => i.code === code)
      return issue ? { issue } : null
    },
    confidentialProjectIdSet: async () => new Set(),
    updateIssueRaw: async () => {},
    ...extra.issue,
  })
  const restoreVis = stub(visSvc, { buildViewer: async () => ({ isManager: false, userId: ME }), canView: () => true, ...extra.vis })
  return () => { restoreWidget(); restoreIssue(); restoreVis() }
}

test('page-issues: only the viewer\'s own issues come back — someone else\'s is not even counted', async () => {
  const restore = installWorld()
  try {
    const req = reqFor({ query: { key: 'wk_test', origin: 'https://admin.customer.com', url: PAGE_URL } })
    const { out, res, next } = capture()
    await widgetCtrl.pageIssues(req, res, next)

    assert.strictEqual(out.error, null)
    const codes = out.body.data.items.map(i => i.code)
    assert.deepStrictEqual(codes, ['DEV-2', 'DEV-1', 'DEV-3'], 'newest first, and DEV-4 absent')
    assert.ok(!JSON.stringify(out.body).includes('남의 것'), 'another user\'s title must not appear anywhere in the response')
  } finally { restore() }
})

test('page-issues: the relation is reported so the panel can label each row', async () => {
  const restore = installWorld()
  try {
    const req = reqFor({ query: { key: 'wk_test', origin: 'https://admin.customer.com', url: PAGE_URL } })
    const { out, res, next } = capture()
    await widgetCtrl.pageIssues(req, res, next)
    const byCode = Object.fromEntries(out.body.data.items.map(i => [i.code, i.relation]))
    assert.deepStrictEqual(byCode, { 'DEV-1': ['reporter'], 'DEV-2': ['assignee'], 'DEV-3': ['watcher'] })
  } finally { restore() }
})

test('page-issues: an issue hidden by confidential-project visibility drops out even when it is mine', async () => {
  const restore = installWorld({ vis: { canView: (issue) => issue.id !== 'i1' } })
  try {
    const req = reqFor({ query: { key: 'wk_test', origin: 'https://admin.customer.com', url: PAGE_URL } })
    const { out, res, next } = capture()
    await widgetCtrl.pageIssues(req, res, next)
    assert.deepStrictEqual(out.body.data.items.map(i => i.code), ['DEV-2', 'DEV-3'])
  } finally { restore() }
})

// ── detail ──

test('detail: an issue this widget never filed answers 404, not a redacted body', async () => {
  const restore = installWorld({ widget: { issueBelongsToIntegration: async () => false } })
  try {
    const req = reqFor({ params: { code: 'DEV-1' }, query: { key: 'wk_test', origin: 'https://admin.customer.com' } })
    const { out, res, next } = capture()
    await widgetCtrl.getIssue(req, res, next)
    assert.strictEqual(out.error?.statusCode, 404)
    assert.strictEqual(out.body, null)
  } finally { restore() }
})

test('detail: an unrelated issue answers 404 even though the widget filed it', async () => {
  const restore = installWorld()
  try {
    const req = reqFor({ params: { code: 'DEV-4' }, query: { key: 'wk_test', origin: 'https://admin.customer.com' } })
    const { out, res, next } = capture()
    await widgetCtrl.getIssue(req, res, next)
    assert.strictEqual(out.error?.statusCode, 404)
  } finally { restore() }
})

// ── creation ──

test('create: the ordinary issue controller does the work, so notifications keep firing', async () => {
  const restore = installWorld()
  let sawBody = null
  let sawServerFields = null
  const restoreCtrl = stub(issueCtrl, {
    createIssue: async (req, res) => {
      sawBody = req.body
      sawServerFields = req.serverIssueFields
      res.status(201).json({ success: true, data: { id: 'new_1', code: 'DEV-9', projectId: PROJECT } })
    },
  })
  try {
    const req = reqFor({
      body: {
        key: 'wk_test', origin: 'https://admin.customer.com',
        title: '로그인이 안 됩니다', description: '두 번 눌러야 넘어갑니다',
        pageUrl: PAGE_URL, pageTitle: '사용자 상세', viewport: '1440x900', ua: 'test-agent',
      },
    })
    const { out, res, next } = capture()
    await widgetCtrl.createIssue(req, res, next)

    assert.strictEqual(out.error, null)
    assert.strictEqual(out.status, 201)
    assert.strictEqual(out.body.data.code, 'DEV-9')
    assert.strictEqual(sawBody.projectId, PROJECT, 'the project comes from the integration, not the browser')
    assert.strictEqual(sawBody.priority, 'medium', 'the integration default applies when none was chosen')
    assert.match(sawBody.description, /admin\.customer\.com\/users\/7/, 'the page survives in the description')
    assert.strictEqual(sawBody.widget, undefined, 'the server-recorded field is not part of the client body')
    assert.strictEqual(sawServerFields.widget.hostOrigin, 'https://admin.customer.com')
  } finally { restoreCtrl(); restore() }
})

test('create: both page keys are indexed, so the exact page and the folded one both find it', async () => {
  let indexed = null
  const restore = installWorld({ widget: { indexIssue: async (_o, _i, _issue, keys) => { indexed = keys } } })
  const restoreCtrl = stub(issueCtrl, {
    createIssue: async (req, res) => res.status(201).json({ success: true, data: { id: 'new_1', code: 'DEV-9', projectId: PROJECT } }),
  })
  try {
    const req = reqFor({ body: { key: 'wk_test', origin: 'https://admin.customer.com', title: 't', pageUrl: PAGE_URL } })
    const { res, next } = capture()
    await widgetCtrl.createIssue(req, res, next)
    assert.deepStrictEqual(indexed, [
      'https://admin.customer.com/users/7',
      'https://admin.customer.com/users/*',
    ])
  } finally { restoreCtrl(); restore() }
})

test('create: screenshots go through the app\'s attachment handler, so they carry an uploader and a date', async () => {
  const restore = installWorld()
  let sawUpload = null
  const restoreCtrl = stub(issueCtrl, {
    createIssue: async (req, res) => res.status(201).json({ success: true, data: { id: 'new_1', code: 'DEV-9', projectId: PROJECT } }),
  })
  // Writing the upload service's raw result onto the issue skipped uploadedBy/uploadedAt and the
  // attachment.added trigger, which the attachment handler adds. Delegating is the fix, so the test
  // is that it delegates.
  const restoreFile = stub(fileCtrl, {
    uploadAttachments: async (req, res) => {
      sawUpload = { params: req.params, count: req.files.length }
      res.json({ success: true, data: {} })
    },
  })
  try {
    const req = reqFor({
      body: { key: 'wk_test', origin: 'https://admin.customer.com', title: 't', pageUrl: PAGE_URL },
      files: [
        { originalname: 'a.png', buffer: Buffer.from('x'), size: 1, mimetype: 'image/png' },
        { originalname: 'b.png', buffer: Buffer.from('y'), size: 1, mimetype: 'image/png' },
      ],
    })
    const { out, res, next } = capture()
    await widgetCtrl.createIssue(req, res, next)

    assert.strictEqual(out.error, null)
    assert.deepStrictEqual(sawUpload, { params: { projectId: PROJECT, issueId: 'new_1' }, count: 2 })
    assert.strictEqual(out.body.data.attachmentFailed, false)
  } finally { restoreFile(); restoreCtrl(); restore() }
})

test('create: a screenshot that fails to attach still leaves the report filed', async () => {
  const restore = installWorld()
  const restoreCtrl = stub(issueCtrl, {
    createIssue: async (req, res) => res.status(201).json({ success: true, data: { id: 'new_1', code: 'DEV-9', projectId: PROJECT } }),
  })
  const restoreFile = stub(fileCtrl, {
    uploadAttachments: async () => { throw new Error('S3 down') },
  })
  try {
    const req = reqFor({
      body: { key: 'wk_test', origin: 'https://admin.customer.com', title: 't', pageUrl: PAGE_URL },
      files: [{ originalname: 'shot.png', buffer: Buffer.from('x'), size: 1, mimetype: 'image/png' }],
    })
    const { out, res, next } = capture()
    await widgetCtrl.createIssue(req, res, next)

    assert.strictEqual(out.error, null, 'a lost screenshot must not fail the request that already created an issue')
    assert.strictEqual(out.body.data.code, 'DEV-9')
    assert.strictEqual(out.body.data.attachmentFailed, true)
  } finally { restoreFile(); restoreCtrl(); restore() }
})

test('create: an oversized screenshot is dropped, and the report says so', async () => {
  const restore = installWorld()
  let uploaded = 0
  const restoreCtrl = stub(issueCtrl, {
    createIssue: async (req, res) => res.status(201).json({ success: true, data: { id: 'new_1', code: 'DEV-9', projectId: PROJECT } }),
  })
  const restoreFile = stub(fileCtrl, {
    uploadAttachments: async (req, res) => { uploaded = req.files.length; res.json({ success: true, data: {} }) },
  })
  try {
    const req = reqFor({
      body: { key: 'wk_test', origin: 'https://admin.customer.com', title: 't', pageUrl: PAGE_URL },
      files: [
        { originalname: 'ok.png', buffer: Buffer.from('x'), size: 1024, mimetype: 'image/png' },
        { originalname: 'huge.png', buffer: Buffer.from('y'), size: 20 * 1024 * 1024, mimetype: 'image/png' },
      ],
    })
    const { out, res, next } = capture()
    await widgetCtrl.createIssue(req, res, next)
    assert.strictEqual(uploaded, 1)
    assert.strictEqual(out.body.data.attachmentFailed, true)
  } finally { restoreFile(); restoreCtrl(); restore() }
})

test('create: a page address the browser made up is refused before anything is written', async () => {
  const restore = installWorld()
  let created = false
  const restoreCtrl = stub(issueCtrl, { createIssue: async () => { created = true } })
  try {
    const req = reqFor({ body: { key: 'wk_test', origin: 'https://admin.customer.com', title: 't', pageUrl: 'not-a-url' } })
    const { out, res, next } = capture()
    await widgetCtrl.createIssue(req, res, next)
    assert.strictEqual(out.error?.statusCode, 400)
    assert.strictEqual(created, false)
  } finally { restoreCtrl(); restore() }
})

// ── comments ──

test('comment: the ordinary comment controller runs, so mentions and notifications are unchanged', async () => {
  const restore = installWorld()
  let sawParams = null
  const restoreCtrl = stub(issueCtrl, {
    addComment: async (req, res) => {
      sawParams = { ...req.params, content: req.body.content }
      res.status(201).json({ success: true, data: { id: 'c1', content: req.body.content } })
    },
  })
  try {
    const req = reqFor({
      params: { code: 'DEV-1' },
      body: { key: 'wk_test', origin: 'https://admin.customer.com', content: '고쳐졌나요?' },
    })
    const { out, res, next } = capture()
    await widgetCtrl.addComment(req, res, next)
    assert.strictEqual(out.error, null)
    assert.deepStrictEqual(sawParams, { projectId: PROJECT, issueId: 'i1', content: '고쳐졌나요?' })
  } finally { restoreCtrl(); restore() }
})

test('comment: an unrelated issue cannot be commented on through the widget', async () => {
  const restore = installWorld()
  let called = false
  const restoreCtrl = stub(issueCtrl, { addComment: async () => { called = true } })
  try {
    const req = reqFor({ params: { code: 'DEV-4' }, body: { key: 'wk_test', origin: 'https://admin.customer.com', content: 'hi' } })
    const { out, res, next } = capture()
    await widgetCtrl.addComment(req, res, next)
    assert.strictEqual(out.error?.statusCode, 404)
    assert.strictEqual(called, false)
  } finally { restoreCtrl(); restore() }
})

// ── token minting ──

test('session: an API token cannot mint another token', async () => {
  const restore = installWorld()
  try {
    const req = reqFor({ user: { sub: ME, authType: 'api_token' }, body: { key: 'wk_test', origin: 'https://admin.customer.com' } })
    const { out, res, next } = capture()
    await widgetCtrl.createSession(req, res, next)
    assert.strictEqual(out.error?.errorCode, 'TOKEN_ORIGIN_FORBIDDEN')
  } finally { restore() }
})

test('session: a site outside the allowlist gets nothing, whatever key it copied', async () => {
  const restore = installWorld({
    widget: {
      getByKeyForOrigin: async (_key, origin) => {
        if (!widgetSvc.originAllowed(INTEGRATION, origin)) {
          const e = new Error('not allowed'); e.statusCode = 403; e.errorCode = 'WIDGET_ORIGIN_NOT_ALLOWED'; throw e
        }
        return INTEGRATION
      },
    },
  })
  try {
    const req = reqFor({ body: { key: 'wk_test', origin: 'https://evil.test' } })
    const { out, res, next } = capture()
    await widgetCtrl.createSession(req, res, next)
    assert.strictEqual(out.error?.errorCode, 'WIDGET_ORIGIN_NOT_ALLOWED')
  } finally { restore() }
})

// ── the field the browser may not write ──

test('the widget block is server-owned: a normal update cannot rewrite where a report came from', async () => {
  const updates = { title: 'ok', widget: { pageUrl: 'https://elsewhere.test/' } }
  await issueSvc.updateIssue(PROJECT, 'i1', updates, { id: 'i1' }, '나', { userId: ME })
    .catch(() => { /* the write itself needs a database; the stripping happens first */ })
  assert.ok(!('widget' in updates), 'updateIssue must drop a client-supplied widget block')
})
