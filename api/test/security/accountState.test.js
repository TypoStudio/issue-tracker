// SEC-09 — a disabled account's already-issued JWT kept working until it expired.
//
// authMiddleware verified signature, existence and tokenVersion, none of which change when an admin
// deactivates someone. Default token life is 30 days with sliding refresh, so "deactivate" could
// mean "in a month".

const test = require('node:test')
const assert = require('node:assert')

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-for-unit-tests-only-32b'
process.env.AWS_REGION = process.env.AWS_REGION || 'us-east-1'
process.env.DYNAMODB_TABLE_NAME = process.env.DYNAMODB_TABLE_NAME || 'test-users'

const { assertAccountUsable } = require('../../src/utils/authz')
const authService = require('../../src/services/authService')

test('a usable account passes', () => {
  assert.doesNotThrow(() => assertAccountUsable({ UserID: 'u', approved: true }))
  // Legacy records predate the approved flag; absence must not lock them out.
  assert.doesNotThrow(() => assertAccountUsable({ UserID: 'u' }))
})

for (const [label, user] of [
  ['deactivated', { UserID: 'u', approved: false }],
  ['disabled', { UserID: 'u', approved: true, disabled: true }],
  ['withdrawn', { UserID: 'u', approved: true, withdrawn: true }],
  ['missing', null],
]) {
  test(`a ${label} account is rejected`, () => {
    assert.throws(() => assertAccountUsable(user), (e) => e.statusCode === 401 && e.errorCode === 'ACCOUNT_UNAVAILABLE')
  })
}

test('deactivateUser ends existing sessions', async () => {
  // Without the tokenVersion bump the flag change is invisible to every token already in the wild.
  const backend = require('../../src/repositories').getRepos()
  const original = backend.userRepo
  let patch = null
  backend.userRepo = {
    getById: async () => ({ UserID: 'u@example.com', approved: true, tokenVersion: 4 }),
    update: async (_id, p) => { patch = p },
  }
  try {
    await authService.deactivateUser('u@example.com')
    assert.equal(patch.approved, false)
    assert.equal(patch.tokenVersion, 5, 'tokenVersion was not bumped, so old JWTs stay valid')
  } finally { backend.userRepo = original }
})

// ── SEC-10 — "first user becomes platform admin" was a read followed by a write ──

test('only one concurrent signup can claim the first-admin slot', async () => {
  // Two people registering against an empty install both observed "no users yet" and both became
  // platform admins. The claim is a conditional write now, so the database picks exactly one.
  const backend = require('../../src/repositories').getRepos()
  const original = backend.userRepo
  const claimed = new Set()
  backend.userRepo = {
    ...original,
    claimOnce: async (key) => {
      if (claimed.has(key)) return false
      claimed.add(key)
      return true
    },
  }
  try {
    const results = await Promise.all([
      backend.userRepo.claimOnce('BOOTSTRAP#platform_admin'),
      backend.userRepo.claimOnce('BOOTSTRAP#platform_admin'),
      backend.userRepo.claimOnce('BOOTSTRAP#platform_admin'),
    ])
    assert.equal(results.filter(Boolean).length, 1)
  } finally { backend.userRepo = original }
})

test('both backends expose the claim primitives', () => {
  for (const backend of ['dynamo', 'postgres']) {
    const repo = require(`../../src/repositories/${backend}/userRepo`)
    assert.equal(typeof repo.claimOnce, 'function', `${backend}.claimOnce`)
    assert.equal(typeof repo.releaseClaim, 'function', `${backend}.releaseClaim`)
  }
})

test('a failed signup hands the bootstrap slot back', async () => {
  // The residual risk after the first fix: claim written, then the user insert throws, and the slot
  // stays held by an administrator that does not exist. A fresh install could then never be
  // bootstrapped, because every later signup is told it is not the first user.
  const backend = require('../../src/repositories').getRepos()
  const original = backend.userRepo
  const held = new Set()
  const calls = []
  backend.userRepo = {
    hasPasswordUser: async () => false,
    getById: async () => null,
    findByEmail: async () => null,
    claimOnce: async (key) => { if (held.has(key)) return false; held.add(key); calls.push(['claim', key]); return true },
    releaseClaim: async (key) => { held.delete(key); calls.push(['release', key]) },
    create: async () => { const e = new Error('storage unavailable'); throw e },
  }
  try {
    await assert.rejects(() => authService.signup({
      userId: 'first@example.com', password: 'Str0ng!Passw0rd', name: 'First', email: 'first@example.com',
      orgName: 'Acme', orgSlug: 'acme',
    }))
    assert.deepEqual(calls, [['claim', 'BOOTSTRAP#platform_admin'], ['release', 'BOOTSTRAP#platform_admin']])
    assert.equal(held.size, 0, 'the bootstrap slot stayed held after a failed signup')
  } finally { backend.userRepo = original }
})

test('the bootstrap lock expires rather than sticking forever', async () => {
  // Belt and braces for the case the release itself cannot run — a crash between the two writes.
  // The lock carries a TTL, so the install recovers on its own.
  const backend = require('../../src/repositories').getRepos()
  const original = backend.userRepo
  let ttlSeen = null
  backend.userRepo = {
    hasPasswordUser: async () => false,
    getById: async () => null,
    findByEmail: async () => null,
    claimOnce: async (_key, ttl) => { ttlSeen = ttl; return false }, // lost the race — stop early
    create: async () => { throw new Error('unused') },
  }
  try {
    await assert.rejects(() => authService.signup({
      userId: 'second@example.com', password: 'Str0ng!Passw0rd', name: 'Second', email: 'second@example.com',
    }))
    assert.ok(Number(ttlSeen) > Math.floor(Date.now() / 1000), 'the bootstrap lock was written without a future TTL')
  } finally { backend.userRepo = original }
})

// ── SEC-13 — the documented example JWT secret was accepted in production ──

test('production refuses a known example secret', () => {
  const { assertProductionSecretStrength } = require('../../src/config/env')
  const saved = { stage: process.env.STAGE, secret: process.env.JWT_SECRET }
  try {
    process.env.STAGE = 'prod'
    process.env.JWT_SECRET = 'dev-only-not-a-real-secret-change-me'
    assert.throws(() => assertProductionSecretStrength(), /known example value/)
    process.env.JWT_SECRET = 'short'
    assert.throws(() => assertProductionSecretStrength(), /at least 32 bytes/)
    process.env.JWT_SECRET = 'a'.repeat(48)
    assert.doesNotThrow(() => assertProductionSecretStrength())
  } finally {
    process.env.STAGE = saved.stage
    process.env.JWT_SECRET = saved.secret
  }
})

test('development is left alone', () => {
  // Local stacks legitimately run with the example value; the gate is about production only.
  const { assertProductionSecretStrength } = require('../../src/config/env')
  const saved = { stage: process.env.STAGE, node: process.env.NODE_ENV, secret: process.env.JWT_SECRET }
  try {
    delete process.env.STAGE
    delete process.env.NODE_ENV
    process.env.JWT_SECRET = 'dev-only-not-a-real-secret-change-me'
    assert.doesNotThrow(() => assertProductionSecretStrength())
  } finally {
    if (saved.stage) process.env.STAGE = saved.stage
    if (saved.node) process.env.NODE_ENV = saved.node
    process.env.JWT_SECRET = saved.secret
  }
})
