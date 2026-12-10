// SEC-03 — an archived (withdrawn) membership must not authorize anything.
//
// Removing someone from an org keeps their membership entry, flagged withdrawn, so that assignee
// names on their old issues still resolve. Every authorization path then had to remember to exclude
// that flag, and none of them did: a user with a second, live org could authenticate, send
// X-Org-Id: <the org they were removed from>, and get their old role back.

const test = require('node:test')
const assert = require('node:assert')

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-for-unit-tests-only-32b'
process.env.AWS_REGION = process.env.AWS_REGION || 'us-east-1'
process.env.DYNAMODB_TABLE_NAME = process.env.DYNAMODB_TABLE_NAME || 'test-users'

const authz = require('../../src/utils/authz')
const { requireMembership, softOrgContext } = require('../../src/middleware/orgContext')
const { effectiveRole } = require('../../src/middleware/roleMiddleware')

// A user removed from org-a but still active in org-b — the case that made the bug reachable,
// since being removed everywhere would have blocked login outright.
const removedUser = {
  UserID: 'ex@example.com',
  userRole: 'user',
  memberships: [
    { orgId: 'org-a', userRole: 'master', orgRole: 'owner', withdrawn: true, withdrawnAt: '2026-08-01T00:00:00Z' },
    { orgId: 'org-b', userRole: 'user', orgRole: 'member' },
  ],
}

test('an archived membership is not an active membership', () => {
  assert.equal(authz.findActiveMembership(removedUser, 'org-a'), null)
  assert.ok(authz.findActiveMembership(removedUser, 'org-b'))
  assert.equal(authz.hasActiveMembership(removedUser, 'org-a'), false)
  assert.deepEqual(authz.activeMemberships(removedUser).map(m => m.orgId), ['org-b'])
})

test('requireMembership rejects the org the user was removed from', () => {
  let err = null
  requireMembership({ currentUser: removedUser, activeOrgId: 'org-a' }, {}, (e) => { err = e })
  assert.ok(err, 'the request was allowed through')
  assert.equal(err.errorCode, 'NO_MEMBERSHIP')
})

test('softOrgContext will not select the archived org from the header', async () => {
  const req = { currentUser: removedUser, headers: { 'x-org-id': 'org-a' } }
  await new Promise(resolve => softOrgContext(req, {}, resolve))
  assert.notEqual(req.activeOrgId, 'org-a', 'the archived org became the active context')
  assert.equal(req.activeOrgId, 'org-b')
})

test('the old role does not come back with the old org', () => {
  // Before the fix this returned 'master' — the role recorded on the archived membership.
  assert.equal(effectiveRole({ currentUser: removedUser, activeOrgId: 'org-a' }), 'user')
  assert.equal(effectiveRole({ currentUser: removedUser, activeOrgId: 'org-b' }), 'user')
})

test('an active membership still grants its role', () => {
  const owner = { UserID: 'o@example.com', memberships: [{ orgId: 'org-a', userRole: 'master', orgRole: 'owner' }] }
  assert.equal(effectiveRole({ currentUser: owner, activeOrgId: 'org-a' }), 'master')
})

test('a platform admin still reaches every org', () => {
  const admin = { UserID: 'a@example.com', platformRole: 'platform_admin', memberships: [] }
  assert.equal(authz.hasActiveMembership(admin, 'any-org'), true)
  assert.equal(effectiveRole({ currentUser: admin, activeOrgId: 'any-org' }), 'master')
})

// ── SEC-02 — invites were scoped by a slug in the request body ──
//
// Any authenticated user could POST /api/auth/invite-link with someone else's org slug, get back a
// multi-use token, and redeem it against /orgs/by-slug/:slug/join. The invite endpoints never asked
// whether the caller belonged to the org they were inviting into.

const authService = require('../../src/services/authService')

function withUser(user, fn) {
  const backend = require('../../src/repositories').getRepos()
  const original = backend.userRepo
  backend.userRepo = { getById: async (id) => (id === user.UserID ? user : null) }
  return Promise.resolve()
    .then(fn)
    .finally(() => { backend.userRepo = original })
}

// orgService is reached through require() inside the invite functions, so its module object is the seam.
function withOrg(org, fn) {
  const orgService = require('../../src/services/orgService')
  const originals = { getOrgBySlug: orgService.getOrgBySlug, getOrgById: orgService.getOrgById }
  orgService.getOrgBySlug = async (slug) => (slug === org.slug ? { orgId: org.id } : null)
  orgService.getOrgById = async (id) => (id === org.id ? org : null)
  return Promise.resolve()
    .then(fn)
    .finally(() => Object.assign(orgService, originals))
}

const VICTIM_ORG = { id: 'org-victim', slug: 'victim', name: 'Victim Inc' }

test('a member of another org cannot mint an invite link for this one', async () => {
  const outsider = { UserID: 'outsider@example.com', memberships: [{ orgId: 'org-other', orgRole: 'owner', userRole: 'master' }] }
  await withOrg(VICTIM_ORG, () => withUser(outsider, async () => {
    await assert.rejects(
      () => authService.createInviteLink({ orgSlug: 'victim', inviterUserId: outsider.UserID }),
      (e) => e.statusCode === 403 && e.errorCode === 'INVITE_FORBIDDEN'
    )
  }))
})

test('a plain member cannot mint a multi-use invite link', async () => {
  // A multi-use link is a standing invitation, so it is an org-manager action even from the inside.
  const member = { UserID: 'member@example.com', memberships: [{ orgId: 'org-victim', orgRole: 'member', userRole: 'user' }] }
  await withOrg(VICTIM_ORG, () => withUser(member, async () => {
    await assert.rejects(
      () => authService.createInviteLink({ orgSlug: 'victim', inviterUserId: member.UserID }),
      (e) => e.statusCode === 403 && e.errorCode === 'INVITE_FORBIDDEN'
    )
  }))
})

test('an archived owner cannot invite into the org they were removed from', async () => {
  const removed = { UserID: 'ex@example.com', memberships: [{ orgId: 'org-victim', orgRole: 'owner', userRole: 'master', withdrawn: true }] }
  await withOrg(VICTIM_ORG, () => withUser(removed, async () => {
    await assert.rejects(
      () => authService.sendOrgInvite({ email: 'x@example.com', orgSlug: 'victim', inviterUserId: removed.UserID }),
      (e) => e.statusCode === 403 && e.errorCode === 'INVITE_FORBIDDEN'
    )
  }))
})

test('an unauthenticated invite is rejected before any org lookup', async () => {
  await withOrg(VICTIM_ORG, async () => {
    await assert.rejects(
      () => authService.createInviteLink({ orgSlug: 'victim', inviterUserId: null }),
      (e) => e.statusCode === 401
    )
  })
})

// ── SEC-04 — user administration ran on the global role, not the active org ──

const { requireTargetUserInActiveOrg } = require('../../src/middleware/roleMiddleware')

test('a global master with memberships does not keep master without org context', () => {
  // The single-tenant migration left accounts holding userRole:'master' globally. Reaching a route
  // with no org context used to hand that role back, which is authority over every tenant at once.
  const legacyMaster = {
    UserID: 'legacy@example.com',
    userRole: 'master',
    memberships: [{ orgId: 'org-a', userRole: 'master', orgRole: 'owner' }],
  }
  assert.equal(effectiveRole({ currentUser: legacyMaster, activeOrgId: null }), 'user')
  assert.equal(effectiveRole({ currentUser: legacyMaster, activeOrgId: 'org-a' }), 'master')
  assert.equal(effectiveRole({ currentUser: legacyMaster, activeOrgId: 'org-b' }), 'user')
})

test('a truly pre-org account keeps its global role', () => {
  // No memberships at all means a deployment that never adopted orgs; demoting it would lock the
  // only administrator out of their own install.
  const preOrg = { UserID: 'old@example.com', userRole: 'master', memberships: [] }
  assert.equal(effectiveRole({ currentUser: preOrg, activeOrgId: null }), 'master')
})

function runTargetGuard(req) {
  return new Promise((resolve) => requireTargetUserInActiveOrg(req, {}, resolve))
}

test('a master cannot act on a user from another org', async () => {
  const authService = require('../../src/services/authService')
  const original = authService.findUserById
  authService.findUserById = async () => ({ UserID: 'stranger@example.com', memberships: [{ orgId: 'org-b' }] })
  try {
    const err = await runTargetGuard({
      currentUser: { UserID: 'master@example.com', userRole: 'master' },
      user: { sub: 'master@example.com' },
      activeOrgId: 'org-a',
      params: { userId: 'stranger@example.com' },
      headers: {},
    })
    assert.ok(err, 'the cross-org target was allowed')
    assert.equal(err.statusCode, 403)
  } finally { authService.findUserById = original }
})

test('a master can act on a user in their own org', async () => {
  const authService = require('../../src/services/authService')
  const original = authService.findUserById
  authService.findUserById = async () => ({ UserID: 'peer@example.com', memberships: [{ orgId: 'org-a' }] })
  try {
    const err = await runTargetGuard({
      currentUser: { UserID: 'master@example.com', userRole: 'master' },
      user: { sub: 'master@example.com' },
      activeOrgId: 'org-a',
      params: { userId: 'peer@example.com' },
      headers: {},
    })
    assert.equal(err, undefined)
  } finally { authService.findUserById = original }
})

test('an archived member of my org is not a valid target either', async () => {
  const authService = require('../../src/services/authService')
  const original = authService.findUserById
  authService.findUserById = async () => ({ UserID: 'ex@example.com', memberships: [{ orgId: 'org-a', withdrawn: true }] })
  try {
    const err = await runTargetGuard({
      currentUser: { UserID: 'master@example.com', userRole: 'master' },
      user: { sub: 'master@example.com' },
      activeOrgId: 'org-a',
      params: { userId: 'ex@example.com' },
      headers: {},
    })
    assert.ok(err)
    assert.equal(err.statusCode, 403)
  } finally { authService.findUserById = original }
})

// ── SEC-11 — the directory was scoped by a query parameter the caller chose ──

const authController = require('../../src/controllers/authController')

test('a member cannot enumerate another org by passing its id', async () => {
  const req = {
    query: { orgId: 'org-somebody-else' },
    activeOrgId: 'org-a',
    currentUser: { userId: 'u@example.com', memberships: [{ orgId: 'org-a', userRole: 'user' }] },
    user: { sub: 'u@example.com' },
    headers: {},
  }
  await assert.rejects(
    async () => { await authController.getAllUsers(req, {}, (e) => { throw e }) },
    (e) => e.statusCode === 403 && e.errorCode === 'ORG_MISMATCH'
  )
})

test('a non-master sees other members without contact or integration data', async () => {
  const authService = require('../../src/services/authService')
  const original = authService.getAllUsers
  authService.getAllUsers = async () => ([
    { userId: 'me@example.com', name: 'Me', email: 'me@example.com', webhookUrl: 'https://hook' },
    { userId: 'peer@example.com', name: 'Peer', email: 'peer@example.com', phoneNumber: '010', webhookUrl: 'https://hook2', chattoServerUrl: 'https://chatto', memberships: [{ orgId: 'org-a' }, { orgId: 'org-b' }] },
  ])
  try {
    let payload = null
    const req = {
      query: {},
      activeOrgId: 'org-a',
      currentUser: { userId: 'me@example.com', memberships: [{ orgId: 'org-a', userRole: 'user' }] },
      user: { sub: 'me@example.com' },
      headers: {},
    }
    await authController.getAllUsers(req, { json: (v) => { payload = v } }, (e) => { throw e })
    const peer = payload.data.find(u => u.userId === 'peer@example.com')
    assert.equal(peer.email, null)
    assert.equal(peer.phoneNumber, null)
    assert.equal(peer.webhookUrl, undefined, 'a personal webhook URL was exposed')
    assert.equal(peer.chattoServerUrl, undefined, 'personal integration config was exposed')
    assert.equal(peer.memberships, undefined, 'other orgs the member belongs to were exposed')
    assert.equal(peer.name, 'Peer', 'the directory must still resolve display names')
    // My own record is untouched — it is my data.
    const me = payload.data.find(u => u.userId === 'me@example.com')
    assert.equal(me.webhookUrl, 'https://hook')
  } finally { authService.getAllUsers = original }
})

// ── SEC-03 잔여 — agent token management ignored archived memberships ──
//
// The first fix covered the request-scoped paths (orgContext, roleMiddleware, orgRoutes) but not the
// agent service, which compared orgId directly. An agent removed from org A while still belonging to
// org B stayed listable and token-manageable by A's master — and the tokens A minted carried B's
// access. That is cross-org credential theft, not stale bookkeeping.

test('an archived agent is not this org\'s agent any more', async () => {
  const agent = {
    UserID: 'bot@example.com',
    actorType: 'agent',
    memberships: [
      { orgId: 'org-a', withdrawn: true },
      { orgId: 'org-b' },
    ],
  }
  const backend = require('../../src/repositories').getRepos()
  const original = backend.userRepo
  let minted = 0
  backend.userRepo = {
    getById: async (id) => (id === agent.UserID ? agent : null),
    listTokensByUser: async () => ([]),
    putToken: async () => { minted += 1 },
  }
  try {
    // Tested through the entry points the routes actually call, not the internal guard.
    for (const call of [
      () => authService.listAgentTokens('bot@example.com', 'org-a'),
      () => authService.createAgentToken('bot@example.com', 'org-a', { name: 'x' }),
      () => authService.disableAgent('bot@example.com', 'org-a'),
    ]) {
      await assert.rejects(call, (e) => e.statusCode === 403 && e.errorCode === 'NO_MEMBERSHIP',
        'org-a could still manage an agent it had removed')
    }
    assert.equal(minted, 0, 'a token was issued for an agent this org had removed')
    // The org it actually belongs to still works.
    assert.deepEqual(await authService.listAgentTokens('bot@example.com', 'org-b'), [])
  } finally { backend.userRepo = original }
})

test('the agent list excludes agents removed from the org', async () => {
  const backend = require('../../src/repositories').getRepos()
  const original = backend.userRepo
  backend.userRepo = {
    listAgents: async () => ([
      { UserID: 'gone@example.com', actorType: 'agent', memberships: [{ orgId: 'org-a', withdrawn: true }] },
      { UserID: 'live@example.com', actorType: 'agent', memberships: [{ orgId: 'org-a', allProjects: true }] },
    ]),
    countTokensByOwner: async () => ({}),
  }
  try {
    const list = await authService.listAgents('org-a')
    assert.deepEqual(list.map(a => a.userId), ['live@example.com'])
  } finally { backend.userRepo = original }
})

test('org master mail skips archived masters', async () => {
  // getOrgMasters feeds signup notification mail and the last-active-master guard, so an archived
  // master counted here both leaks mail and distorts "is this the last administrator".
  const orgService = require('../../src/services/orgService')
  const backend = require('../../src/repositories').getRepos()
  const original = backend.userRepo
  backend.userRepo = {
    listUsers: async () => ([
      { UserID: 'ex@example.com', email: 'ex@example.com', approved: true, memberships: [{ orgId: 'org-a', userRole: 'master', withdrawn: true }] },
      { UserID: 'gone@example.com', email: 'gone@example.com', approved: true, withdrawn: true, memberships: [{ orgId: 'org-a', userRole: 'master' }] },
      { UserID: 'now@example.com', email: 'now@example.com', approved: true, memberships: [{ orgId: 'org-a', userRole: 'master' }] },
    ]),
  }
  try {
    const masters = await orgService.getOrgMasters('org-a')
    assert.deepEqual(masters.map(m => m.userId), ['now@example.com'])
  } finally { backend.userRepo = original }
})

// ── SEC-11 잔여 — the global search returned the full profile ──

test('user search returns only what the picker needs', async () => {
  // The search is global on purpose: it is how a master finds an existing account to invite. That
  // makes the response shape the whole control — buildPublicUser handed over the target's email,
  // phone, platformRole, every org it belongs to, its personal webhook and its chat integrations.
  const backend = require('../../src/repositories').getRepos()
  const original = backend.userRepo
  backend.userRepo = {
    searchByName: async () => ([{
      UserID: 'target@example.com', name: 'Target', email: 'target@example.com',
      phoneNumber: '010-0000-0000', platformRole: 'platform_admin', webhookUrl: 'https://hook',
      chattoServerUrl: 'https://chatto', slackUserId: 'U1',
      memberships: [{ orgId: 'org-a' }, { orgId: 'org-secret' }],
    }]),
    searchByEmailLocal: async () => ([]),
  }
  try {
    const [hit] = await authService.searchUsers('target', { orgId: 'org-a' })
    assert.deepEqual(Object.keys(hit).sort(), ['alreadyMember', 'email', 'name', 'userId'])
    assert.equal(hit.alreadyMember, true, 'membership in the caller\'s org must still be reported')
    assert.equal(hit.platformRole, undefined)
    assert.equal(hit.memberships, undefined, 'other orgs the account belongs to were exposed')
    assert.equal(hit.webhookUrl, undefined)
    assert.equal(hit.phoneNumber, undefined)
  } finally { backend.userRepo = original }
})

test('archived membership does not count as already a member', async () => {
  const backend = require('../../src/repositories').getRepos()
  const original = backend.userRepo
  backend.userRepo = {
    searchByName: async () => ([{ UserID: 'ex@example.com', name: 'Ex', memberships: [{ orgId: 'org-a', withdrawn: true }] }]),
    searchByEmailLocal: async () => ([]),
  }
  try {
    const [hit] = await authService.searchUsers('ex', { orgId: 'org-a' })
    assert.equal(hit.alreadyMember, false, 'a removed member showed as already joined and could not be re-added')
  } finally { backend.userRepo = original }
})
