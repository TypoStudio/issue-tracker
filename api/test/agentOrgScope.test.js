// Organization isolation for the agent tools.
//
// The plan named this as a gate and it was the one that stayed empty. It matters more than the
// others: every other check protects the user from the agent, and this one protects one customer
// from another. An agent that answers about the wrong organization's issues has done something
// no approval gate can take back — the data has already been shown.
//
// The rule under test: an executor sees exactly `req.activeOrgId`, and never widens it because a
// parameter said so. A model that guesses an org id, or repeats one from an earlier turn, must
// not be able to reach across.

const test = require('node:test')
const assert = require('node:assert')

process.env.AI_PROVIDER = 'mock'
process.env.AWS_REGION = process.env.AWS_REGION || 'ap-northeast-2'
process.env.DYNAMODB_TABLE_NAME = process.env.DYNAMODB_TABLE_NAME || 'test-users'

const issueSvc = require('../src/services/issueManagerService')
const accountSvc = require('../src/services/accountService')
const intentRunner = require('../src/services/intentRunner')

const ORG_A = 'org_a'
const ORG_B = 'org_b'

// Two organizations, each with one project and one issue. Same prefix on purpose: a prefix alone
// cannot say which organization it belongs to, which is exactly how a cross-org read would slip
// through unnoticed.
const WORLD = {
  [ORG_A]: { project: { id: 'pA', prefix: 'DEV', name: 'A 프로젝트' }, issue: { id: 'iA', code: 'DEV-1', title: 'A 쪽 이슈', status: 'in_progress', priority: 'high', comments: [] } },
  [ORG_B]: { project: { id: 'pB', prefix: 'DEV', name: 'B 프로젝트' }, issue: { id: 'iB', code: 'DEV-1', title: 'B 쪽 이슈', status: 'backlog', priority: 'low', comments: [] } },
}

function req(orgId) {
  // A master, so the IST-72 edit rule (issueVisibility.assertCanEdit) is not what these tests exercise.
  const currentUser = { userId: 'user_1', memberships: [{ orgId, userRole: 'master' }] }
  return { user: { sub: 'user_1' }, currentUser, actor: { userId: 'user_1', type: 'human' }, activeOrgId: orgId }
}

/** Every service call an executor can reach, answered strictly from the given org's slice. */
function installWorld() {
  const saved = {}
  const stub = (name, fn) => {
    saved[name] = issueSvc[name]
    issueSvc[name] = fn
  }
  const savedAccounts = {}
  const stubAccount = (name, fn) => {
    savedAccounts[name] = accountSvc[name]
    accountSvc[name] = fn
  }

  // The org each call was made with is captured so a test can assert it was passed at all —
  // an executor that forgets to forward it would otherwise read as "no data" and look fine.
  const seen = []

  stub('findIssueByCode', async (code, orgId) => {
    seen.push({ fn: 'findIssueByCode', orgId })
    const w = WORLD[orgId]
    return w && w.issue.code === code ? { issue: w.issue, project: w.project } : null
  })
  stub('searchIssues', async (opts = {}) => {
    seen.push({ fn: 'searchIssues', orgId: opts.orgId })
    const w = WORLD[opts.orgId]
    const items = w ? [{ ...w.issue, projectId: w.project.id }] : []
    return { items, total: items.length, page: 1, pageSize: 20, totalPages: 1 }
  })
  stub('getProjects', async (orgId) => {
    seen.push({ fn: 'getProjects', orgId })
    return WORLD[orgId] ? [WORLD[orgId].project] : []
  })
  stub('getProjectByPrefix', async (prefix, orgId) => {
    seen.push({ fn: 'getProjectByPrefix', orgId })
    const w = WORLD[orgId]
    return w && w.project.prefix === prefix ? w.project : null
  })
  stub('getIssuesByProject', async () => [])
  stub('getOrgIssueCodeSet', async () => new Set())
  stub('getDashboardStats', async (opts = {}) => {
    seen.push({ fn: 'getDashboardStats', orgId: opts.orgId })
    return { totals: {}, byPriority: {}, byAssignee: {}, urgent: [], recent: [] }
  })
  stub('getComments', async () => [])
  stub('getIssueActivity', async () => ({ items: [] }))
  stub('getTriageIssues', async () => [])

  // CRM companies belong to an org the same way issues do, and the agent reads them through
  // accountService rather than issueManagerService.
  stubAccount('listAccounts', async (orgId) => {
    seen.push({ fn: 'listAccounts', orgId })
    return WORLD[orgId] ? [{ id: `acc_${orgId}`, name: `${orgId} 고객사`, serviceTypes: [] }] : []
  })
  stubAccount('listAccountsWithContacts', async (orgId) => {
    seen.push({ fn: 'listAccountsWithContacts', orgId })
    return []
  })

  return {
    seen,
    restore() {
      for (const [k, v] of Object.entries(saved)) issueSvc[k] = v
      for (const [k, v] of Object.entries(savedAccounts)) accountSvc[k] = v
    },
  }
}

test('a read tool sees only the active organization', async () => {
  const world = installWorld()
  try {
    const a = await intentRunner.dispatch('search_issues', {}, { req: req(ORG_A) })
    const b = await intentRunner.dispatch('search_issues', {}, { req: req(ORG_B) })

    assert.equal(a.items[0].title, 'A 쪽 이슈')
    assert.equal(b.items[0].title, 'B 쪽 이슈')
  } finally { world.restore() }
})

test('the same issue code resolves differently per organization', async () => {
  // `DEV-1` exists in both. Reading it must depend on who is asking, not on the code.
  const world = installWorld()
  try {
    const a = await intentRunner.dispatch('summarize_issue', { issueCode: 'DEV-1' }, { req: req(ORG_A) })
    const b = await intentRunner.dispatch('summarize_issue', { issueCode: 'DEV-1' }, { req: req(ORG_B) })
    assert.notDeepEqual(a, b)
    assert.ok(JSON.stringify(a).includes('A 쪽 이슈'))
    assert.ok(JSON.stringify(b).includes('B 쪽 이슈'))
  } finally { world.restore() }
})

test('an org the caller is not in yields nothing, not another org\'s data', async () => {
  const world = installWorld()
  try {
    const res = await intentRunner.dispatch('search_issues', {}, { req: req('org_unknown') })
    assert.deepEqual(res.items, [])
  } finally { world.restore() }
})

test('a write refuses a code that belongs to another organization', async () => {
  const world = installWorld()
  try {
    // ORG_B's caller naming ORG_A's issue. It resolves to B's own DEV-1 or to nothing — never to
    // A's. Asserted through the value that comes back, since both orgs use the same code.
    const out = await intentRunner.dispatch(
      'update_issue_fields',
      { issueCode: 'DEV-1', patch: { priority: 'urgent' } },
      { req: req(ORG_B), dryRun: true },
    )
    const text = JSON.stringify(out)
    assert.ok(!text.includes('A 쪽 이슈'), 'a write preview must not describe another org\'s issue')
  } finally { world.restore() }
})

test('every executor forwards the caller\'s org to the service layer', async () => {
  // The failure this catches: an executor that queries without an org id. The data layer would
  // then answer from everything it has, and a per-test data check would still pass whenever the
  // fixture happens to hold one org.
  const world = installWorld()
  try {
    const readOnly = intentRunner
      .getCatalog()
      .filter((c) => c.scope === 'issues:read')
      .map((c) => c.intent)

    const PARAMS = {
      search_issues: {},
      summarize_issue: { issueCode: 'DEV-1' },
      summarize_project: { projectPrefix: 'DEV' },
      summarize_space: {},
      find_related_issues: { issueCode: 'DEV-1' },
      find_risks: {},
      get_work_overview: {},
      triage_inbox: {},
      weekly_report: {},
      navigate_to: { target: 'issues', reason: '테스트' },
      list_projects: {},
      list_accounts: { includeContacts: true },
    }

    for (const intent of readOnly) {
      const params = PARAMS[intent]
      if (params === undefined) {
        assert.fail(`${intent}: add params here so org scoping is covered for it`)
      }
      world.seen.length = 0
      try {
        await intentRunner.dispatch(intent, params, { req: req(ORG_A) })
      } catch {
        // A tool may still reject these params; what matters is what it asked the data layer for
        // before it did.
      }
      for (const call of world.seen) {
        assert.equal(call.orgId, ORG_A, `${intent} → ${call.fn} was called without the caller's org`)
      }
    }
  } finally { world.restore() }
})
