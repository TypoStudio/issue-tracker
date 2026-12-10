// The Ari Base app signs the Standalone server's tokens itself, for its one user:
// `{ sub: "local", aud: "web" | "mcp" }` (docs/public/standalone-run-contract.md §6). The api looked
// that `sub` up as an account and answered every call 401 USER_NOT_FOUND. On the Standalone server
// it now names the admin start.js made; everywhere else it still names nobody.

const test = require('node:test')
const assert = require('node:assert')
const jwt = require('jsonwebtoken')

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-for-unit-tests-only-32b'
process.env.AWS_REGION = process.env.AWS_REGION || 'us-east-1'
process.env.DYNAMODB_TABLE_NAME = process.env.DYNAMODB_TABLE_NAME || 'test-users'
process.env.IT_SELF_HOST = 'http://127.0.0.1:23456'

const authMiddleware = require('../../src/middleware/authMiddleware')
const { handleMcpRequest } = require('../../src/mcp/rpcHandler')

const ADMIN = 'me@standalone.local'
const SECRET = process.env.JWT_SECRET

// The admin, and an account literally named `local` to show the mapping happens only where it should.
let users
function withUsers(t, records) {
  const backend = require('../../src/repositories').getRepos()
  const original = backend.userRepo
  users = new Map(records.map((u) => [u.UserID, u]))
  backend.userRepo = { getById: async (id) => users.get(id) || null }
  t.after(() => { backend.userRepo = original })
}

function withEnv(t, env) {
  const saved = {}
  for (const [k, v] of Object.entries(env)) {
    saved[k] = process.env[k]
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  t.after(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  })
}

const standalone = { STAGE: 'standalone', STANDALONE_ADMIN_USER_ID: ADMIN }

// What the app's `sign_local_token` makes: HS256, sub local, an audience, 15 minutes.
function localToken(aud, { iat = Math.floor(Date.now() / 1000), life = 15 * 60 } = {}) {
  const claims = { sub: 'local', iat, exp: iat + life }
  if (aud !== undefined) claims.aud = aud
  // Not noTimestamp: jsonwebtoken drops a given iat under it.
  return jwt.sign(claims, SECRET, { algorithm: 'HS256' })
}

// `mcp: true` is what the MCP route does before it authenticates (rpcHandler authenticateMcp).
async function run(path, token, { mcp = false } = {}) {
  const headers = {}
  const req = { headers: { authorization: `Bearer ${token}` }, originalUrl: path, url: path }
  if (mcp) req.requiredAudience = 'mcp'
  const res = { setHeader: (k, v) => { headers[k] = v } }
  const err = await new Promise((resolve) => authMiddleware(req, res, resolve))
  return { err, req, headers }
}

test('a local web token is the Standalone admin at the pages\' routes', async (t) => {
  withEnv(t, standalone)
  withUsers(t, [{ UserID: ADMIN, name: 'Me', email: ADMIN, approved: true, tokenVersion: 3 }])
  const { err, req } = await run('/api/auth/me', localToken('web'))
  assert.equal(err, undefined)
  assert.equal(req.user.sub, ADMIN, 'controllers read the account from req.user.sub')
  assert.equal(req.user.tokenVersion, 3)
  assert.equal(req.currentUser.UserID, ADMIN)
  assert.equal(req.actor.userId, ADMIN)
})

test('each audience is refused at the other\'s routes', async (t) => {
  withEnv(t, standalone)
  withUsers(t, [{ UserID: ADMIN, approved: true }])
  assert.equal((await run('/api/mcp', localToken('mcp'), { mcp: true })).err, undefined)
  for (const [path, aud, mcp] of [['/api/mcp', 'web', true], ['/api/manage/issues/search', 'mcp', false], ['/api/auth/me?x=1', 'mcp', false]]) {
    const { err } = await run(path, localToken(aud), { mcp })
    assert.equal(err && err.errorCode, 'INVALID_TOKEN', `${aud} at ${path}`)
    assert.equal(err.statusCode, 401)
  }
  const { err } = await run('/api/auth/me', localToken(undefined))
  assert.equal(err && err.errorCode, 'INVALID_TOKEN', 'a local token names its audience')
})

test('a local token is not slid into a 30-day one', async (t) => {
  // Past half its life: a normal token would get X-New-Token. The page renews through the app.
  withEnv(t, standalone)
  withUsers(t, [{ UserID: ADMIN, approved: true }])
  const iat = Math.floor(Date.now() / 1000) - 10 * 60
  const { err, headers } = await run('/api/auth/me', localToken('web', { iat }))
  assert.equal(err, undefined)
  assert.equal(headers['X-New-Token'], undefined)
})

test('a disabled admin is refused with a local token too', async (t) => {
  withEnv(t, standalone)
  withUsers(t, [{ UserID: ADMIN, approved: true, disabled: true }])
  const { err } = await run('/api/auth/me', localToken('web'))
  assert.equal(err && err.errorCode, 'ACCOUNT_UNAVAILABLE')
})

test('off the Standalone server `local` is an ordinary sub', async (t) => {
  // No STAGE, or no admin named: nothing is mapped, so the token names the account `local`,
  // which does not exist here — exactly what a normal deployment answered before.
  withUsers(t, [{ UserID: ADMIN, approved: true }])
  for (const env of [
    { STAGE: undefined, STANDALONE_ADMIN_USER_ID: ADMIN },
    { STAGE: 'prod', STANDALONE_ADMIN_USER_ID: ADMIN },
    { STAGE: 'standalone', STANDALONE_ADMIN_USER_ID: undefined },
  ]) {
    await t.test(JSON.stringify(env), async (t) => {
      withEnv(t, env)
      const { err } = await run('/api/auth/me', localToken('web'))
      assert.equal(err && err.errorCode, 'USER_NOT_FOUND')
    })
  }
})

test('off the Standalone server an account named `local` keeps its tokenVersion check', async (t) => {
  withEnv(t, { STAGE: undefined, STANDALONE_ADMIN_USER_ID: undefined })
  withUsers(t, [{ UserID: 'local', approved: true, tokenVersion: 2 }])
  const stale = jwt.sign({ sub: 'local', tokenVersion: 1 }, SECRET, { expiresIn: '1h' })
  assert.equal((await run('/api/auth/me', stale)).err.errorCode, 'TOKEN_REVOKED')
  const current = jwt.sign({ sub: 'local', tokenVersion: 2 }, SECRET, { expiresIn: '1h' })
  assert.equal((await run('/api/auth/me', current)).err, undefined)
})

test('the old app\'s admin token still works on the Standalone server', async (t) => {
  // The v1 app (source removed in IST-122) signs ready.admin's claims: the real id and tokenVersion, no audience.
  withEnv(t, standalone)
  withUsers(t, [{ UserID: ADMIN, approved: true, tokenVersion: 4 }])
  const sign = (tokenVersion) => jwt.sign({ sub: ADMIN, name: 'Me', email: ADMIN, tokenVersion }, SECRET, { expiresIn: '30d' })
  for (const path of ['/api/auth/me', '/api/mcp']) {
    const { err, req } = await run(path, sign(4))
    assert.equal(err, undefined, path)
    assert.equal(req.user.sub, ADMIN)
  }
  assert.equal((await run('/api/auth/me', sign(3))).err.errorCode, 'TOKEN_REVOKED')
})

test('MCP tools reach the REST routes under the web audience', async (t) => {
  // The tools call this api back with the caller's token; an mcp token would be refused there.
  withEnv(t, standalone)
  withUsers(t, [{ UserID: ADMIN, approved: true }])
  const seen = []
  const realFetch = global.fetch
  global.fetch = async (url, opts) => {
    seen.push({ url: String(url), authorization: opts.headers.Authorization })
    return new Response(JSON.stringify({ success: true, data: [] }), { status: 200 })
  }
  t.after(() => { global.fetch = realFetch })

  const call = async (token) => {
    let body = null
    const res = { status: () => res, set: () => res, json: (v) => { body = v; return res }, end: () => res, setHeader: () => {} }
    await handleMcpRequest({
      headers: { authorization: `Bearer ${token}` },
      originalUrl: '/api/mcp',
      body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_projects', arguments: {} } },
    }, res)
    return body
  }

  const out = await call(localToken('mcp'))
  assert.ok(out && out.result, JSON.stringify(out))
  assert.ok(seen.length > 0, 'the tool called the api')
  for (const { url, authorization } of seen) {
    assert.ok(url.startsWith('http://127.0.0.1:23456/'), url)
    const claims = jwt.verify(authorization.replace(/^Bearer /, ''), SECRET)
    assert.equal(claims.sub, 'local')
    assert.equal(claims.aud, 'web')
    assert.ok(claims.exp - claims.iat <= 15 * 60)
  }

  // Any other caller's token goes through unchanged.
  seen.length = 0
  const own = jwt.sign({ sub: ADMIN, tokenVersion: 0 }, SECRET, { expiresIn: '1h' })
  await call(own)
  assert.ok(seen.length > 0)
  assert.ok(seen.every((s) => s.authorization === `Bearer ${own}`))
})

// Signs arbitrary local claims, for the shapes the app never makes.
function rawLocal(claims, opts = {}) {
  return jwt.sign(claims, SECRET, { algorithm: 'HS256', noTimestamp: !('iat' in claims), ...opts })
}

test('a local token is refused unless it has the exact shape the app signs', async (t) => {
  withEnv(t, standalone)
  withUsers(t, [{ UserID: ADMIN, approved: true }])
  const now = Math.floor(Date.now() / 1000)
  const cases = [
    ['an audience array at REST', '/api/auth/me', rawLocal({ sub: 'local', aud: ['web'], iat: now, exp: now + 900 }), false],
    ['an audience array at /api/mcp', '/api/mcp', rawLocal({ sub: 'local', aud: ['mcp'], iat: now, exp: now + 900 }), true],
    ['both audiences in an array', '/api/mcp', rawLocal({ sub: 'local', aud: ['web', 'mcp'], iat: now, exp: now + 900 }), true],
    ['a non-string audience', '/api/auth/me', rawLocal({ sub: 'local', aud: 1, iat: now, exp: now + 900 }), false],
    ['no exp', '/api/auth/me', rawLocal({ sub: 'local', aud: 'web', iat: now }), false],
    ['no iat', '/api/auth/me', rawLocal({ sub: 'local', aud: 'web', exp: now + 900 }), false],
    ['a lifetime over 15 minutes', '/api/auth/me', localToken('web', { life: 15 * 60 + 61 }), false],
    ['a 30-day lifetime', '/api/auth/me', localToken('web', { life: 30 * 86400 }), false],
    ['an iat in the future', '/api/auth/me', localToken('web', { iat: now + 3600 }), false],
    ['HS512', '/api/auth/me', rawLocal({ sub: 'local', aud: 'web', iat: now, exp: now + 900 }, { algorithm: 'HS512' }), false],
    ['expired', '/api/auth/me', localToken('web', { iat: now - 20 * 60 }), false],
  ]
  for (const [name, path, token, mcp] of cases) {
    const { err } = await run(path, token, { mcp })
    assert.equal(err && err.errorCode, 'INVALID_TOKEN', name)
    assert.equal(err.statusCode, 401, name)
  }
  // The skew allowance itself is accepted.
  assert.equal((await run('/api/auth/me', localToken('web', { life: 15 * 60 + 60 }))).err, undefined)
})

test('the old app\'s admin token on the Standalone server still slides', async (t) => {
  withEnv(t, standalone)
  withUsers(t, [{ UserID: ADMIN, approved: true, tokenVersion: 4 }])
  const iat = Math.floor(Date.now() / 1000) - 20 * 86400
  const token = jwt.sign({ sub: ADMIN, name: 'Me', email: ADMIN, tokenVersion: 4, iat, exp: iat + 30 * 86400 }, SECRET)
  const { err, headers } = await run('/api/auth/me', token)
  assert.equal(err, undefined)
  assert.ok(headers['X-New-Token'], 'past half its life a real-claims token is renewed')
})

test('off the Standalone server an account named `local` is not held to the local token\'s shape', async (t) => {
  // A 30-day session token, no audience, past half its life: what a normal deployment always accepted.
  withEnv(t, { STAGE: undefined, STANDALONE_ADMIN_USER_ID: undefined })
  withUsers(t, [{ UserID: 'local', approved: true, tokenVersion: 0 }])
  const iat = Math.floor(Date.now() / 1000) - 20 * 86400
  const token = jwt.sign({ sub: 'local', tokenVersion: 0, iat, exp: iat + 30 * 86400 }, SECRET)
  for (const mcp of [false, true]) {
    const { err, req, headers } = await run('/api/auth/me', token, { mcp })
    assert.equal(err, undefined)
    assert.equal(req.user.sub, 'local')
    assert.ok(headers['X-New-Token'])
  }
})

// Through the real app: the audience follows the route Express matched, not the URL's spelling.
test('the real app asks for the mcp audience however /api/mcp is spelled', async (t) => {
  withEnv(t, standalone)
  withUsers(t, [{ UserID: ADMIN, approved: true }])
  const app = require('../../src/app')
  const server = app.listen(0, '127.0.0.1')
  await new Promise((resolve) => server.once('listening', resolve))
  t.after(() => new Promise((resolve) => server.close(resolve)))
  const base = `http://127.0.0.1:${server.address().port}`
  const post = (path, token) => fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } } }),
  })
  for (const path of ['/api/mcp', '/API/MCP', '/api/mcp/', '/Api/Mcp/']) {
    assert.equal((await post(path, localToken('web'))).status, 401, `web at ${path}`)
    const ok = await post(path, localToken('mcp'))
    assert.equal(ok.status, 200, `mcp at ${path}`)
    assert.ok((await ok.json()).result, path)
  }
  // And a REST route, however spelled, still wants web.
  const me = (token) => fetch(`${base}/API/AUTH/ME`, { headers: { authorization: `Bearer ${token}` } })
  assert.equal((await me(localToken('mcp'))).status, 401)
  assert.notEqual((await me(localToken('web'))).status, 401)
})

// server/start.js mounts GET /api/health exactly this way; start.js itself needs Postgres to get
// that far, so the mount is reproduced here around the real middleware and error handler.
test('GET /api/health wants a web token', async (t) => {
  withEnv(t, standalone)
  withUsers(t, [{ UserID: ADMIN, approved: true }])
  const express = require('express')
  const app = express()
  app.get('/api/health', authMiddleware, (req, res) => res.json({ success: true, data: { ok: true } }), require('../../src/middleware/errorHandler'))
  const server = app.listen(0, '127.0.0.1')
  await new Promise((resolve) => server.once('listening', resolve))
  t.after(() => new Promise((resolve) => server.close(resolve)))
  const url = `http://127.0.0.1:${server.address().port}/api/health`
  const get = (token) => fetch(url, token ? { headers: { authorization: `Bearer ${token}` } } : undefined)
  assert.equal((await get()).status, 401)
  assert.equal((await get(localToken('mcp'))).status, 401)
  const ok = await get(localToken('web'))
  assert.equal(ok.status, 200)
  assert.equal((await ok.json()).data.ok, true)
})
