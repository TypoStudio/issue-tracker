// IST-11 — escalating a CRM ticket into a development issue.
//
// The things worth pinning here are mostly invisible from the screen:
//
//  1. The contact's name, phone and email must not travel with the ticket, and the place they
//     actually live is the ticket's own free text — a phone agent types "홍길동 님(010-…)" into the
//     description as a matter of course. So the sentinels below sit inside the description, and the
//     default (no includeDescription) must leave them behind. They are swept over the whole
//     serialized issue and over every notification body, because a stray `contactId` or a helpful
//     notification message is the same leak by another route.
//  2. The link is written in both directions. The feedback half reads it from the development
//     issue's side, the screen reads it from the ticket's side; a one-sided link looks fine in
//     whichever view happened to be tested.
//  3. Once the issue exists the call succeeds. A 500 would have its message replaced by "Internal
//     server error" on the way out, the user would retry, and a second orphan issue would appear —
//     so a failed link comes back as a 201 carrying a warning, with the ticket left alone.
//  4. Only a ticket actually sitting in the transferred status hears about a completion. That is
//     what stops a reopen→done cycle from notifying twice, and what keeps hand-drawn "blocks" links
//     out of the feature.

const test = require('node:test')
const assert = require('node:assert')

process.env.AWS_REGION = process.env.AWS_REGION || 'ap-northeast-2'
process.env.DYNAMODB_TABLE_NAME = process.env.DYNAMODB_TABLE_NAME || 'test-users'

const escalateSvc = require('../src/services/crmEscalateService')
const issueSvc = require('../src/services/issueManagerService')
const linkSvc = require('../src/services/issueLinkService')
const notiSvc = require('../src/services/notificationService')
const authSvc = require('../src/services/authService')
const accountSvc = require('../src/services/accountService')
const configSvc = require('../src/services/configService')
const orgSvc = require('../src/services/orgService')
const webhookSvc = require('../src/services/webhookService')
const gitSvc = require('../src/services/gitIntegrationService')
const chatSvc = require('../src/services/googleChatService')
const { getRepos } = require('../src/repositories')

const ORG = 'org_1'
const AGENT = 'u_agent'   // the ticket's assignee — the person the feedback is for
const DEV = 'u_dev'       // the engineer who escalates and later completes the issue

// Personal data that must never cross into the development issue by default. They live in the
// ticket's description, which is where agents really put them.
const CONTACT_NAME = '홍길동PII'
const CONTACT_PHONE = '010-7777-8888'
const CONTACT_EMAIL = 'pii-sentinel@example.test'
const SENTINELS = [CONTACT_NAME, CONTACT_PHONE, CONTACT_EMAIL, 'contact_1']

const TICKET_DESCRIPTION = `담당자 ${CONTACT_NAME} 님(${CONTACT_PHONE}, ${CONTACT_EMAIL})이 아침부터 로그인 화면에서 멈춘다고 하십니다`

const CRM_PROJECT = { id: 'p_crm', name: '고객지원', prefix: 'SUP', template: 'crm', orgIds: [ORG] }
const DEV_PROJECT = { id: 'p_dev', name: '개발', prefix: 'DEV', template: 'default', orgIds: [ORG] }
const TRIAGE_PROJECT = { id: 'p_triage', name: '분류함', prefix: 'TRI', template: 'default', orgIds: [ORG], autoTriage: true }

const STATUS_OPTIONS = [
  { key: 'crm_received', label: '접수', category: 'todo' },
  { key: 'crm_in_progress', label: '처리중', category: 'doing' },
  { key: 'crm_transferred', label: '타부서이관', category: 'doing' },
  { key: 'crm_resolved', label: '해결완료', category: 'done' },
  { key: 'backlog', label: '백로그', category: 'todo' },
  { key: 'done', label: '완료', category: 'done' },
]

const TAXONOMIES = [
  { key: 'reception_type', items: [{ key: 'fault', label: { ko: '장애', en: 'Fault' } }] },
  { key: 'service_type', items: [{ key: 'mail', label: { ko: '메일', en: 'Mail' } }] },
  { key: 'category', items: [{ key: 'service_fault', label: { ko: '서비스장애' }, children: [{ key: 'outage', label: { ko: '서비스중단' }, children: [] }] }] },
]

const TICKET_LINK = 'https://tracker.example/acme/issue/SUP-7'

const ticketFixture = (overrides = {}) => ({
  id: 't1',
  code: 'SUP-7',
  projectId: CRM_PROJECT.id,
  title: '로그인이 안 됩니다',
  description: TICKET_DESCRIPTION,
  status: 'crm_in_progress',
  assigneeId: AGENT,
  assigneeIds: [AGENT],
  accountId: 'acc_1',
  contactId: 'contact_1',
  createdAt: '2026-09-18T01:00:00.000Z',
  crm: {
    receivedAt: '2026-09-18T01:00:00.000Z',
    receptionType: 'fault',
    serviceType: 'mail',
    category: { major: 'service_fault', mid: 'outage' },
    contactPhone: CONTACT_PHONE,
  },
  ...overrides,
})

/** Replaces module exports for the duration of one test, restoring them afterwards. */
function stub(target, patch) {
  const saved = {}
  for (const [name, fn] of Object.entries(patch)) {
    saved[name] = target[name]
    target[name] = fn
  }
  return () => { for (const [name, fn] of Object.entries(saved)) target[name] = fn }
}

function assertNoSentinels(value, what) {
  const serialized = typeof value === 'string' ? value : JSON.stringify(value)
  for (const sentinel of SENTINELS) {
    assert.ok(!serialized.includes(sentinel), `${sentinel} must not appear in ${what}: ${serialized}`)
  }
}

// A link store that writes both directions, exactly as issueLinkService does against a repo.
function fakeLinks() {
  const rows = []
  return {
    rows,
    createLink: async (projectId, issueId, payload) => {
      const id = `lnk_${rows.length + 1}`
      rows.push({ id, projectId, issueId, relation: payload.relation, targetProjectId: payload.targetProjectId, targetIssueId: payload.targetIssueId, targetCode: payload.targetCode })
      rows.push({ id, projectId: payload.targetProjectId, issueId: payload.targetIssueId, relation: linkSvc.INVERSE[payload.relation], targetProjectId: projectId, targetIssueId: issueId, targetCode: payload.sourceCode })
      return rows[rows.length - 2]
    },
    listLinks: async (projectId, issueId) => rows.filter(l => l.projectId === projectId && l.issueId === issueId),
  }
}

/** Installs the world the escalation runs in. `world.created` / `world.updates` / `world.notis` record what happened. */
function installWorld({ ticket = ticketFixture(), projects = [CRM_PROJECT, DEV_PROJECT, TRIAGE_PROJECT] } = {}) {
  const world = { created: null, updates: [], notis: [], cards: [], links: fakeLinks(), ticket }

  const restoreIssue = stub(issueSvc, {
    getIssue: async (projectId, id) => {
      if (id === world.ticket.id) return world.ticket
      if (world.created && id === world.created.id) return world.created
      return null
    },
    getProject: async (id) => projects.find(p => p.id === id) || null,
    getProjectOrgId: async () => ORG,
    getStatusOptions: async () => STATUS_OPTIONS,
    getTaxonomies: async () => TAXONOMIES,
    resolveOrgLang: async () => 'ko',
    getIssuesByProject: async () => [],
    getOrgIssueCodeSet: async () => new Set(['SUP-7']),
    createIssue: async (projectId, issueData, createdBy) => {
      world.created = { id: 'd1', projectId, createdBy, ...issueData }
      return world.created
    },
    updateIssue: async (projectId, issueId, updates) => {
      world.updates.push({ projectId, issueId, updates })
      world.ticket = { ...world.ticket, ...updates }
      return world.ticket
    },
  })
  const restoreLink = stub(linkSvc, { createLink: world.links.createLink, listLinks: world.links.listLinks })
  const restoreNoti = stub(notiSvc, {
    createNotification: async (payload) => { world.notis.push(payload); return payload },
    issueLinkFor: async (_orgId, code) => `https://tracker.example/acme/issue/${code}`,
  })
  const restoreAuth = stub(authSvc, {
    findUserById: async (userId) => ({ userId, locale: 'ko' }),
    getAllUsers: async () => [{ userId: AGENT, locale: 'ko', name: '상담원' }, { userId: DEV, locale: 'ko', name: '개발자' }],
  })
  const restoreChat = stub(chatSvc, { notifyPersonalCard: async (_u, ids, payload) => { world.cards.push({ ids, payload }) } })
  const restoreAccount = stub(accountSvc, {
    getAccount: async () => ({
      id: 'acc_1', name: '가나상사',
      contacts: [{ id: 'contact_1', name: CONTACT_NAME, phone: CONTACT_PHONE, email: CONTACT_EMAIL }],
    }),
  })

  world.restore = () => { restoreIssue(); restoreLink(); restoreNoti(); restoreAuth(); restoreChat(); restoreAccount() }
  return world
}

const escalate = (overrides = {}) => escalateSvc.escalateTicket({
  orgId: ORG,
  projectId: CRM_PROJECT.id,
  issueId: 't1',
  targetProjectId: DEV_PROJECT.id,
  createdBy: '개발자',
  actor: { userId: DEV, type: 'human' },
  locale: 'ko',
  ...overrides,
})

// ── privacy ──

test('by default the ticket body stays behind, and no contact detail reaches the new issue', async () => {
  const world = installWorld()
  try {
    const out = await escalate()

    assertNoSentinels(out.issue, 'the created issue')
    assert.ok(!out.issue.description.includes('로그인 화면에서 멈춘다'), 'the ticket body is not copied unless asked for')
    assert.ok(out.issue.description.includes('SUP-7'), 'the ticket code identifies the customer')
    assert.ok(out.issue.description.includes(TICKET_LINK), 'the link is built by notificationService, slug and all')
    assert.ok(out.issue.description.includes('가나상사'), 'the account name is allowed and expected')
    assert.ok(out.issue.description.includes('장애'), 'reception type label')
    assert.ok(out.issue.description.includes('서비스장애 › 서비스중단'), 'category labels')
    assert.strictEqual(out.issue.title, '로그인이 안 됩니다', 'the title defaults to the ticket title')

    for (const n of world.notis) assertNoSentinels(n.message, 'a notification message')
  } finally { world.restore() }
})

test('includeDescription is the only way the ticket body travels', async () => {
  const world = installWorld()
  try {
    const out = await escalate({ includeDescription: true })
    assert.ok(out.issue.description.includes(TICKET_DESCRIPTION), 'ticked: the body is copied verbatim')
    assert.ok(out.issue.description.includes(CONTACT_NAME), 'and with it whatever the agent wrote — that is the point of the tick')
  } finally { world.restore() }
})

test('a non-boolean includeDescription does not count as consent', async () => {
  const world = installWorld()
  try {
    const out = await escalate({ includeDescription: 'true' })
    assertNoSentinels(out.issue, 'the created issue')
  } finally { world.restore() }
})

test('an explicit title and assignee are used, and the title is capped at 200', async () => {
  const world = installWorld()
  try {
    const out = await escalate({ title: 'SMTP 타임아웃 수정', assigneeId: DEV })
    assert.strictEqual(out.issue.title, 'SMTP 타임아웃 수정')
    assert.deepStrictEqual(out.issue.assigneeIds, [DEV])

    const long = await escalate({ title: 'x'.repeat(300) })
    assert.strictEqual(long.issue.title.length, 200)
  } finally { world.restore() }
})

// ── parity with the ordinary create path ──

test('an unassigned issue in an auto-triage project starts in triage', async () => {
  const world = installWorld()
  try {
    const out = await escalate({ targetProjectId: TRIAGE_PROJECT.id })
    assert.strictEqual(out.issue.status, 'triage')
  } finally { world.restore() }
})

test('naming an assignee overrides auto-triage, as it does on the create path', async () => {
  const world = installWorld()
  try {
    const out = await escalate({ targetProjectId: TRIAGE_PROJECT.id, assigneeId: DEV })
    assert.strictEqual(out.issue.status, undefined)
  } finally { world.restore() }
})

test('the assignee gets the in-app notification and the personal channel card', async () => {
  const world = installWorld()
  try {
    const out = await escalate({ assigneeId: AGENT })
    const assigned = world.notis.filter(n => n.type === 'assigned')
    assert.deepStrictEqual(assigned.map(n => n.recipientId), [AGENT])
    assert.strictEqual(assigned[0].issueCode, out.issue.code)
    assert.deepStrictEqual(world.cards.map(c => c.ids), [[AGENT]])
    assert.strictEqual(world.cards[0].payload.action, 'created')
  } finally { world.restore() }
})

// ── linking ──

test('the link is visible from both sides', async () => {
  const world = installWorld()
  try {
    const out = await escalate()

    const fromDev = await linkSvc.listLinks(DEV_PROJECT.id, out.issue.id)
    assert.deepStrictEqual(fromDev.map(l => [l.relation, l.targetIssueId]), [['blocks', 't1']])

    const fromTicket = await linkSvc.listLinks(CRM_PROJECT.id, 't1')
    assert.deepStrictEqual(fromTicket.map(l => [l.relation, l.targetIssueId]), [['blocked-by', 'd1']])
    assert.strictEqual(fromTicket[0].targetCode, out.issue.code, 'the reverse row names the development issue')
  } finally { world.restore() }
})

test('a failed link comes back as a warning on a successful response, not a 500', async () => {
  const world = installWorld()
  const restore = stub(linkSvc, { createLink: async () => { throw new Error('repo down: table IssueItems') } })
  try {
    const out = await escalate()
    assert.ok(out.issue.code, 'the created issue is reported — retrying would only orphan another')
    assert.strictEqual(out.warnings.length, 1)
    assert.ok(out.warnings[0].includes(out.issue.code), 'the warning names the issue so the user can find it')
    assert.ok(!out.warnings[0].includes('IssueItems'), 'the raw exception text stays in the log')
    assert.deepStrictEqual(world.updates, [], 'and the ticket is not marked as handed over')
    assert.strictEqual(out.ticket.status, 'crm_in_progress')
  } finally { restore(); world.restore() }
})

test('a failed status move is reported without the exception text', async () => {
  const world = installWorld()
  const restore = stub(issueSvc, { updateIssue: async () => { throw new Error('ConditionalCheckFailed on IssueItems') } })
  try {
    const out = await escalate()
    assert.strictEqual(out.warnings.length, 1)
    assert.ok(!out.warnings[0].includes('ConditionalCheckFailed'))
    assert.ok(!out.warnings[0].includes('IssueItems'))
  } finally { restore(); world.restore() }
})

// ── ticket status ──

test('the ticket moves to crm_transferred through the ordinary update path', async () => {
  const world = installWorld()
  try {
    const out = await escalate()
    assert.deepStrictEqual(world.updates.map(u => u.updates), [{ status: 'crm_transferred' }])
    assert.strictEqual(out.ticket.status, 'crm_transferred')
    assert.deepStrictEqual(out.warnings, [])
  } finally { world.restore() }
})

test('an org without the transferred status keeps the ticket where it is, and says so', async () => {
  const world = installWorld()
  const restore = stub(issueSvc, { getStatusOptions: async () => STATUS_OPTIONS.filter(s => s.key !== 'crm_transferred') })
  try {
    const out = await escalate()
    assert.deepStrictEqual(world.updates, [])
    assert.strictEqual(out.warnings.length, 1)
    assert.strictEqual(out.ticket.status, 'crm_in_progress')
  } finally { restore(); world.restore() }
})

// ── refusals ──

test('an issue outside a CRM project cannot be escalated', async () => {
  const world = installWorld({ ticket: ticketFixture({ projectId: DEV_PROJECT.id }) })
  try {
    await assert.rejects(
      () => escalate({ projectId: DEV_PROJECT.id, targetProjectId: DEV_PROJECT.id }),
      (e) => e.errorCode === 'ESCALATE_SOURCE_NOT_CRM' && e.statusCode === 400,
    )
  } finally { world.restore() }
})

test('a CRM project cannot be the target', async () => {
  const world = installWorld()
  try {
    await assert.rejects(
      () => escalate({ targetProjectId: CRM_PROJECT.id }),
      (e) => e.errorCode === 'ESCALATE_TARGET_IS_CRM' && e.statusCode === 400,
    )
  } finally { world.restore() }
})

test('a missing target project is a 404, and a missing target id a 400', async () => {
  const world = installWorld()
  try {
    await assert.rejects(() => escalate({ targetProjectId: 'p_nope' }), (e) => e.statusCode === 404)
    await assert.rejects(() => escalate({ targetProjectId: '' }), (e) => e.statusCode === 400)
  } finally { world.restore() }
})

test('a ticket already in a done status is refused', async () => {
  const world = installWorld({ ticket: ticketFixture({ status: 'crm_resolved' }) })
  try {
    await assert.rejects(() => escalate(), (e) => e.errorCode === 'ESCALATE_TICKET_DONE' && e.statusCode === 409)
  } finally { world.restore() }
})

// ── feedback on completion ──

test('completing the development issue notifies the ticket assignee exactly once', async () => {
  const world = installWorld()
  try {
    const out = await escalate()
    world.notis.length = 0

    await escalateSvc.notifyLinkedTickets(DEV_PROJECT.id, out.issue.id, out.issue, {
      actor: { userId: DEV, type: 'human' }, actorName: '개발자',
    })

    assert.strictEqual(world.notis.length, 1)
    const noti = world.notis[0]
    assert.strictEqual(noti.recipientId, AGENT)
    assert.strictEqual(noti.issueCode, 'SUP-7', 'the notification opens the ticket, not the development issue')
    assert.strictEqual(noti.projectId, CRM_PROJECT.id)
    assert.ok(noti.message.includes('DEV-1'), 'the message names the completed development issue')
    assertNoSentinels(noti.message, 'the feedback notification')
  } finally { world.restore() }
})

test('a ticket that is no longer waiting on development is told nothing', async () => {
  const world = installWorld()
  try {
    const out = await escalate()

    // Every status other than the transferred one means the ticket moved on: closed, reopened and
    // closed again, or picked back up by the agent. None of them should page anybody.
    for (const status of ['crm_resolved', 'crm_in_progress', 'crm_received']) {
      world.ticket = { ...world.ticket, status }
      world.notis.length = 0
      await escalateSvc.notifyLinkedTickets(DEV_PROJECT.id, out.issue.id, out.issue, {
        actor: { userId: DEV, type: 'human' }, actorName: '개발자',
      })
      assert.deepStrictEqual(world.notis, [], `status ${status} must not notify`)
    }
  } finally { world.restore() }
})

test('a hand-drawn blocks link to a ticket nobody escalated is not this feature\'s business', async () => {
  const world = installWorld()
  try {
    // Same shape as an escalation link, but the ticket was never moved to the transferred status.
    await world.links.createLink(DEV_PROJECT.id, 'other_dev', {
      relation: 'blocks', targetProjectId: CRM_PROJECT.id, targetIssueId: 't1', targetCode: 'SUP-7', sourceCode: 'DEV-9',
    })
    world.notis.length = 0
    await escalateSvc.notifyLinkedTickets(DEV_PROJECT.id, 'other_dev', { id: 'other_dev', code: 'DEV-9' }, {
      actor: { userId: DEV, type: 'human' }, actorName: '개발자',
    })
    assert.deepStrictEqual(world.notis, [])
  } finally { world.restore() }
})

// ── the wiring, exercised through the real updateIssue ──
//
// The tests above call notifyLinkedTickets directly. This one drives the hook where it actually
// lives, so a status transition that stops reaching it fails here rather than in production. Only
// the repository layer is faked; issueManagerService.updateIssue runs unmodified.

test('a real done transition on the development issue reaches the ticket', async () => {
  const world = installWorld()
  const out = await escalate()
  world.restore()   // from here on updateIssue must run for real

  const repos = getRepos()
  const savedRepos = { orgRepo: repos.orgRepo, issueRepo: repos.issueRepo, activityRepo: repos.activityRepo }
  const notis = []
  const activityEvents = []
  let listLinkCalls = 0
  const devIssue = { ...out.issue, status: 'in_progress', activities: [], version: 1 }
  let ticket = { ...out.ticket }

  repos.orgRepo = { ...repos.orgRepo, getProject: async (id) => (id === DEV_PROJECT.id ? DEV_PROJECT : CRM_PROJECT) }
  repos.issueRepo = {
    ...repos.issueRepo,
    getById: async (_o, _p, id) => (id === devIssue.id ? devIssue : (id === ticket.id ? ticket : null)),
    update: async (_o, _p, _id, updates) => ({ ...devIssue, ...updates }),
    updateWithActivity: async (_o, _p, _id, updates, event) => { activityEvents.push(event); return { ...devIssue, ...updates } },
  }
  repos.activityRepo = { ...repos.activityRepo, putEvent: async () => {}, put: async () => {} }

  const restore = [
    stub(configSvc, { getStatuses: async () => STATUS_OPTIONS, getResolutions: async () => [] }),
    stub(orgSvc, { getOrgById: async () => ({ id: ORG, emailLang: 'ko', slug: 'acme' }) }),
    stub(webhookSvc, { dispatch: () => {} }),
    stub(gitSvc, { onIssueStatusChanged: async () => {} }),
    stub(linkSvc, {
      createLink: world.links.createLink,
      listLinks: async (p, i) => { listLinkCalls++; return world.links.listLinks(p, i) },
      computeIsBlocked: async () => true,
    }),
    stub(notiSvc, { createNotification: async (p) => { notis.push(p); return p } }),
    stub(authSvc, { findUserById: async (userId) => ({ userId, locale: 'ko' }) }),
  ]

  try {
    await issueSvc.updateIssue(DEV_PROJECT.id, devIssue.id, { status: 'done' }, devIssue, '개발자', { userId: DEV, type: 'human' })

    const forTicket = notis.filter(n => n.issueCode === 'SUP-7')
    assert.strictEqual(forTicket.length, 1)
    assert.strictEqual(forTicket[0].recipientId, AGENT)
    // Auto-unblock and the CRM feedback both react to this transition; they must share one query.
    assert.strictEqual(listLinkCalls, 1, 'listLinks is called once per update, not once per feature')
    assertNoSentinels(activityEvents, 'the activity payload')
    for (const n of notis) assertNoSentinels(n.message, 'a notification message')
  } finally {
    for (const r of restore) r()
    Object.assign(repos, savedRepos)
  }
})
