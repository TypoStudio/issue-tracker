// SEC-08 — the MCP endpoint accepted any bearer string and let the caller pick its own callback host.
//
// POST /api/mcp had no authMiddleware. rpcHandler only checked that an Authorization header existed,
// then built the self-loop origin from X-Forwarded-Host. So an unauthenticated request could make
// the server issue HTTP requests to arbitrary internal addresses and read part of the answer.

const test = require('node:test')
const assert = require('node:assert')

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-for-unit-tests-only-32b'
process.env.AWS_REGION = process.env.AWS_REGION || 'us-east-1'
process.env.DYNAMODB_TABLE_NAME = process.env.DYNAMODB_TABLE_NAME || 'test-users'
process.env.IT_SELF_HOST = 'https://issues.example.com'

const { handleMcpRequest } = require('../../src/mcp/rpcHandler')
const { createClient } = require('../../src/mcp/apiClient')

function fakeRes() {
  const out = { status: 200, headers: {}, body: null, ended: false }
  const res = {
    status: (c) => { out.status = c; return res },
    set: (h) => { Object.assign(out.headers, h); return res },
    json: (v) => { out.body = v; return res },
    end: () => { out.ended = true; return res },
  }
  return { res, out }
}

test('a forged bearer token is rejected', async () => {
  // Previously this reached dispatch() and ran tools/list against the caller's chosen origin.
  const { res, out } = fakeRes()
  await handleMcpRequest({
    headers: { authorization: 'Bearer arbitrary-unverified', 'x-forwarded-host': '127.0.0.1:9999' },
    body: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
  }, res)
  assert.equal(out.status, 401)
  assert.equal(out.body.error.code, -32001)
})

test('a missing token still triggers OAuth discovery', async () => {
  // MCP clients rely on this header to start the OAuth flow; the fix must not break it.
  const { res, out } = fakeRes()
  await handleMcpRequest({ headers: {}, body: { jsonrpc: '2.0', id: 1, method: 'initialize' } }, res)
  assert.equal(out.status, 401)
  assert.match(out.headers['WWW-Authenticate'], /resource_metadata="https:\/\/issues\.example\.com\/\.well-known\/oauth-protected-resource"/)
})

test('an invalid token is no more informative than a missing one', async () => {
  const { res: r1, out: missing } = fakeRes()
  await handleMcpRequest({ headers: {}, body: { jsonrpc: '2.0', id: 1, method: 'initialize' } }, r1)
  const { res: r2, out: invalid } = fakeRes()
  await handleMcpRequest({ headers: { authorization: 'Bearer nope' }, body: { jsonrpc: '2.0', id: 1, method: 'initialize' } }, r2)
  assert.equal(missing.status, invalid.status)
  assert.equal(missing.headers['WWW-Authenticate'], invalid.headers['WWW-Authenticate'])
})

test('forwarded headers cannot redirect the self-loop origin', async () => {
  // The client is built from configuration alone now, so no request header contributes to HOST.
  const { res, out } = fakeRes()
  await handleMcpRequest({
    headers: { authorization: 'Bearer nope', 'x-forwarded-host': 'attacker.example.net', host: 'attacker.example.net' },
    body: { jsonrpc: '2.0', id: 1, method: 'initialize' },
  }, res)
  assert.ok(!JSON.stringify(out).includes('attacker.example.net'))
})

test('the api client refuses an off-origin absolute URL', async () => {
  const client = createClient({ host: 'https://issues.example.com', token: 'itk_x' })
  await assert.rejects(
    () => client.get('http://169.254.169.254/latest/meta-data/'),
    (e) => e.status === 400
  )
})
