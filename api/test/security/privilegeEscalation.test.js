// SEC-01 — an ordinary user must not be able to patch their own record into a platform admin.
//
// The escalation was one request: PATCH /api/auth/users/<self> with {"platformRole":"platform_admin"}.
// The controller stripped four known-dangerous keys from an otherwise open body, and the service
// forwarded everything except UserID/passwordHash to the repository. These tests pin the shape of
// the fix — an allowlist — rather than the specific keys that happened to be dangerous that day.

const test = require('node:test')
const assert = require('node:assert')

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-for-unit-tests-only-32b'
process.env.AWS_REGION = process.env.AWS_REGION || 'us-east-1'
process.env.DYNAMODB_TABLE_NAME = process.env.DYNAMODB_TABLE_NAME || 'test-users'

const authService = require('../../src/services/authService')
const authController = require('../../src/controllers/authController')

// Minimal repo stand-in: updateUser() only needs "the user exists" plus a place to record the patch.
// authService destructures getRepos at load time and calls getRepos().userRepo per operation, so the
// seam is the userRepo property on the selected backend module, not getRepos itself.
function installUserRepo(user) {
  const calls = []
  const backend = require('../../src/repositories').getRepos()
  const original = backend.userRepo
  backend.userRepo = {
    getById: async (id) => (id === user.userId ? { ...user, UserID: user.userId } : null),
    update: async (id, patch, opts) => { calls.push({ id, patch, opts }); return undefined },
  }
  return { calls, restore: () => { backend.userRepo = original } }
}

const PRIVILEGED = ['platformRole', 'memberships', 'tokenVersion', 'passwordHash', 'withdrawn', 'disabled']

test('updateUser rejects every privileged field', async () => {
  const { calls, restore } = installUserRepo({ userId: 'victim@example.com', userRole: 'user' })
  try {
    for (const field of PRIVILEGED) {
      await assert.rejects(
        () => authService.updateUser('victim@example.com', { [field]: 'anything' }),
        (e) => e.statusCode === 403 && e.errorCode === 'PROTECTED_FIELD',
        `${field} was not rejected`
      )
    }
    assert.equal(calls.length, 0, 'a rejected update must not reach the repository')
  } finally { restore() }
})

test('updateUser rejects unknown fields instead of forwarding them', async () => {
  // The allowlist has to fail closed: a field nobody thought about must not pass just because it is
  // not on a denylist. That asymmetry is what made the original bug possible.
  const { calls, restore } = installUserRepo({ userId: 'victim@example.com', userRole: 'user' })
  try {
    await assert.rejects(
      () => authService.updateUser('victim@example.com', { someFutureAdminFlag: true }),
      (e) => e.statusCode === 400 && e.errorCode === 'UNKNOWN_FIELD'
    )
    assert.equal(calls.length, 0)
  } finally { restore() }
})

test('updateUser still accepts the fields the admin UI actually sends', async () => {
  // issueStore.updateAssignee sends exactly this payload; the fix must not break it.
  const { calls, restore } = installUserRepo({ userId: 'member@example.com', userRole: 'user' })
  try {
    await authService.updateUser('member@example.com', {
      userRole: 'leader', teamId: 'team-1', projectIds: ['p1'], color: '#abcdef', name: 'Kim',
    })
    assert.equal(calls.length, 1)
    assert.equal(calls[0].patch.userRole, 'leader')
    assert.equal(calls[0].patch.name, 'Kim')
  } finally { restore() }
})

// ── controller layer ──

function fakeReq({ selfId, targetId, role, body }) {
  return {
    params: { userId: targetId },
    body,
    currentUser: { userId: selfId, UserID: selfId, userRole: role, memberships: [] },
    user: { sub: selfId },
    headers: {},
    query: {},
  }
}

function capture() {
  const out = {}
  return { res: { json: (v) => { out.json = v; return out }, status: () => ({ json: (v) => { out.json = v; return out } }) }, out }
}

test('a non-master self-edit cannot reach the admin update path', async () => {
  // Even if the service allowlist were widened later, the controller must not route a self-edit
  // through the admin entry point at all.
  const seen = []
  const originalAdmin = authService.updateUser
  const originalProfile = authService.updateMyProfile
  authService.updateUser = async (...a) => { seen.push(['admin', ...a]); }
  authService.updateMyProfile = async (...a) => { seen.push(['profile', ...a]); return {} }
  try {
    const { res, out } = capture()
    const req = fakeReq({ selfId: 'u@example.com', targetId: 'u@example.com', role: 'user', body: { name: 'New', platformRole: 'platform_admin' } })
    await authController.updateUser(req, res, (e) => { throw e })
    assert.equal(out.json.success, true)
    assert.equal(seen.length, 1)
    assert.equal(seen[0][0], 'profile', 'self-edit must go through updateMyProfile')
    assert.equal(seen[0][2].platformRole, undefined, 'platformRole must not survive the profile validator')
  } finally {
    authService.updateUser = originalAdmin
    authService.updateMyProfile = originalProfile
  }
})

test('a non-master cannot update another user', async () => {
  const { res } = capture()
  const req = fakeReq({ selfId: 'u@example.com', targetId: 'other@example.com', role: 'user', body: { name: 'x' } })
  await assert.rejects(
    async () => { await authController.updateUser(req, res, (e) => { throw e }) },
    (e) => e.statusCode === 403
  )
})

// ── SEC-05 — API token scopes were enforced on eleven routes out of 275 ──
//
// requireScope() was opt-in. Everything it was not written onto accepted any valid token, so a token
// granted `issues:read` could create issues, post comments, rewrite documents and call the user
// administration endpoints. The policy is a table now, consulted for every API-token request.

const { requiredScopesFor, DENY } = require('../../src/config/scopePolicy')

test('a read-only token cannot reach the write surfaces', () => {
  const granted = ['issues:read']
  const writes = [
    ['POST', '/api/manage/issues'],
    ['PATCH', '/api/manage/issues/p1/i1'],
    ['POST', '/api/documents/docs/org'],
    ['PATCH', '/api/auth/users/victim@example.com'],
    ['POST', '/api/manage/config/statuses'],
  ]
  for (const [method, path] of writes) {
    const required = requiredScopesFor(method, path)
    assert.notEqual(required, null, `${method} ${path} is unclassified`)
    assert.ok(
      required === DENY || !required.some(s => granted.includes(s)),
      `${method} ${path} was allowed with only issues:read`
    )
  }
})

test('the default token scopes still cover ordinary issue work', () => {
  // Existing tokens carry issues:read + issues:write + comments:write. Everyday use must keep working.
  const granted = ['issues:read', 'issues:write', 'comments:write']
  const allowed = [
    ['GET', '/api/manage/issues/project/p1'],
    ['POST', '/api/manage/issues'],
    ['PATCH', '/api/manage/issues/p1/i1'],
    ['POST', '/api/manage/issues/p1/i1/comments'],
    ['GET', '/api/documents/docs'],
    ['POST', '/api/documents/docs/org'],
    ['GET', '/api/issues/FON-1'],
    ['POST', '/api/mcp'],
  ]
  for (const [method, path] of allowed) {
    const required = requiredScopesFor(method, path)
    assert.notEqual(required, DENY, `${method} ${path} is denied to ordinary tokens`)
    assert.ok(required && required.some(s => granted.includes(s)), `${method} ${path} refused a default token`)
  }
})

test('no token may mint further credentials', () => {
  // A token that can issue tokens, change a password or approve a device makes revocation pointless.
  for (const [method, path] of [
    ['POST', '/api/auth/me/tokens'],
    ['DELETE', '/api/auth/me/tokens/t1'],
    ['PATCH', '/api/auth/me/password'],
    ['GET', '/api/auth/me/password-reset-link'],
    ['POST', '/api/auth/invite-link'],
    ['POST', '/api/oauth/device/approve'],
  ]) {
    assert.equal(requiredScopesFor(method, path), DENY, `${method} ${path} is reachable by an API token`)
  }
})

test('an unclassified path is refused rather than allowed', () => {
  // The point of the table: a route surface added later fails closed until someone classifies it.
  assert.equal(requiredScopesFor('POST', '/api/something-new'), null)
})

test('a comments-only token can comment but not edit the issue', () => {
  // This is the whole reason comments:write exists as a separate grant. If issue edits accepted it,
  // the narrower scope would be indistinguishable from issues:write.
  const granted = ['issues:read', 'comments:write']
  const may = (m, p) => {
    const required = requiredScopesFor(m, p)
    return required !== DENY && required !== null && required.some(s => granted.includes(s))
  }
  assert.ok(may('POST', '/api/manage/issues/p1/i1/comments'))
  assert.ok(may('PATCH', '/api/manage/issues/p1/i1/comments/c1'))
  assert.ok(may('POST', '/api/documents/docs/org/d1/comments'))
  assert.equal(may('PATCH', '/api/manage/issues/p1/i1'), false, 'a commenting token could edit the issue body')
  assert.equal(may('PATCH', '/api/documents/docs/org/d1'), false, 'a commenting token could rewrite the document')
})

// ── SEC-05 후속 — the policy matched the raw URL, the router matched a normalized one ──
//
// Found in the third review pass. Express routes /api/auth/me/%74okens, /api/auth/me//tokens,
// /api/auth/me/./tokens and /api/manage/../auth/me/tokens all to the token-creation handler, but as
// raw strings they missed the DENY rule and fell through to the general /api/auth/me rule. A token
// holding the default issues:write scope could mint further API tokens by encoding one character —
// exactly what the DENY rules exist to stop.

const { normalizePath } = require('../../src/config/scopePolicy')

test('path mutations that still route cannot dodge a DENY rule', () => {
  const mutations = [
    '/api/auth/me/tokens',
    '/api/auth/me/%74okens',        // percent-encoded character
    '/api/auth/me/%2574okens',      // double-encoded
    '/API/AUTH/ME/TOKENS',          // express routes case-insensitively
    '/api/auth/me//tokens',         // empty segment
    '/api/auth/me/./tokens',        // dot segment
    '/api/manage/../auth/me/tokens',// dot-dot out of a looser prefix
    '/api/auth/me/tokens/',         // trailing slash
    '/api/auth/me\\tokens'.replace('\\t', '/t'), // backslash separator
  ]
  for (const path of mutations) {
    assert.equal(requiredScopesFor('POST', path), DENY, `${path} escaped the DENY rule`)
  }
})

test('normalization does not let a strict path resolve into a looser one', () => {
  // The opposite failure, and the reason decoding happens inside a segment rather than before the
  // split: %2F is not a separator to the router, so decoding it first would turn one path parameter
  // into several segments and re-resolve user administration into /api/manage.
  assert.equal(normalizePath('/api/auth/users/a%2F..%2F..%2Fmanage'), '/api/auth/users/a/../../manage')
  const required = requiredScopesFor('PATCH', '/api/auth/users/a%2F..%2F..%2Fmanage')
  assert.deepEqual(required, ['agents:admin'], 'a user-admin path was re-resolved into the issue surface')
})

test('malformed encoding is refused, not guessed at', () => {
  assert.equal(normalizePath('/api/manage/%ZZ'), null)
  assert.equal(requiredScopesFor('POST', '/api/manage/%ZZ'), null) // null → refusal
})

test('normalization leaves ordinary paths classified as before', () => {
  assert.deepEqual(requiredScopesFor('GET', '/api/manage/issues/project/p1'), ['issues:read'])
  assert.deepEqual(requiredScopesFor('POST', '/api/manage/issues'), ['issues:write'])
  assert.deepEqual(requiredScopesFor('POST', '/api/manage/issues/P1/I1/comments'), ['issues:write', 'comments:write'])
})
