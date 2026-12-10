// SEC-07 — the device authorization stub reflected ?user_code into HTML unescaped.
//
// toUpperCase() was mistaken for a sanitizer. It is not: tags survive it, and numeric character
// references (&#97;&#108;...) reach the browser as lowercase event-handler names regardless.

const test = require('node:test')
const assert = require('node:assert')

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-for-unit-tests-only-32b'
process.env.AWS_REGION = process.env.AWS_REGION || 'us-east-1'
process.env.DYNAMODB_TABLE_NAME = process.env.DYNAMODB_TABLE_NAME || 'test-users'

const controller = require('../../src/controllers/oauthDeviceController')

function render(userCode) {
  const headers = {}
  let body = ''
  const res = {
    set: (k, v) => { headers[k] = v; return res },
    type: () => res,
    send: (v) => { body = v; return res },
  }
  // A real Express request always carries get()/headers; the stub used to omit them.
  const req = {
    query: { user_code: userCode },
    headers: { host: 'tracker.example' },
    get: (name) => (String(name).toLowerCase() === 'host' ? 'tracker.example' : undefined),
    secure: true,
  }
  return controller.devicePage(req, res).then(() => ({ headers, body }))
}

test('a script payload is never reflected as markup', async () => {
  const { body } = await render('</code><img src=x onerror=&#97;&#108;&#101;&#114;&#116;(1)>')
  assert.ok(!/<img/i.test(body), 'raw <img> reached the response')
  assert.ok(!/onerror/i.test(body), 'an event attribute reached the response')
})

test('a malformed code is dropped rather than echoed', async () => {
  // The generator only ever emits ABCD-EFGH, so anything else did not come from this server.
  const { body } = await render('NOT-A-VALID-CODE-AT-ALL')
  assert.ok(!body.includes('NOT-A-VALID'), 'an unrecognised code was echoed back')
  assert.ok(body.includes('(없음)'))
})

test('a well-formed code still renders', async () => {
  const { body } = await render('ABCD-EF23')
  assert.ok(body.includes('ABCD-EF23'))
  assert.ok(body.includes('"user_code": "ABCD-EF23"'))
})

test('the stub sends a restrictive CSP', async () => {
  const { headers } = await render('ABCD-EF23')
  assert.match(headers['Content-Security-Policy'], /default-src 'none'/)
  assert.match(headers['Content-Security-Policy'], /frame-ancestors 'none'/)
})

// ── SEC-12 — an authorization code could be redeemed more than once ──
//
// The code is a stateless JWT with a 60-second life and nothing recorded its redemption, so the same
// code plus verifier produced as many never-expiring itk_ access tokens as the caller wanted.
// client_id and redirect_uri were compared only when the caller supplied them.

const crypto = require('node:crypto')
const jwt = require('jsonwebtoken')
const oauthService = require('../../src/services/oauthService')

function makeGrant() {
  const verifier = 'a'.repeat(64)
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url')
  const clientId = oauthService.registerClient({ redirect_uris: ['https://client.example/cb'], client_name: 'T' }).client_id
  const { code } = oauthService.issueAuthCode({
    userId: 'u@example.com',
    clientId,
    redirectUri: 'https://client.example/cb',
    codeChallenge: challenge,
    codeChallengeMethod: 'S256',
    scope: 'issues:read',
  })
  return { code, verifier, clientId, redirectUri: 'https://client.example/cb' }
}

function withStubs(fn) {
  const backend = require('../../src/repositories').getRepos()
  const authService = require('../../src/services/authService')
  const originals = { userRepo: backend.userRepo, createApiToken: authService.createApiToken }
  const claimed = new Set()
  backend.userRepo = {
    claimOnce: async (key) => { if (claimed.has(key)) return false; claimed.add(key); return true },
  }
  authService.createApiToken = async () => ({ token: 'itk_stub' })
  return Promise.resolve().then(fn).finally(() => {
    backend.userRepo = originals.userRepo
    authService.createApiToken = originals.createApiToken
  })
}

test('an authorization code is redeemable exactly once', async () => {
  await withStubs(async () => {
    const g = makeGrant()
    const first = await oauthService.redeemAuthCode({ code: g.code, codeVerifier: g.verifier, clientId: g.clientId, redirectUri: g.redirectUri })
    assert.equal(first.access_token, 'itk_stub')
    await assert.rejects(
      () => oauthService.redeemAuthCode({ code: g.code, codeVerifier: g.verifier, clientId: g.clientId, redirectUri: g.redirectUri }),
      (e) => e.oauthError === 'invalid_grant' && /already been used/.test(e.message)
    )
  })
})

test('client_id and redirect_uri are required, not optional', async () => {
  await withStubs(async () => {
    const g = makeGrant()
    await assert.rejects(
      () => oauthService.redeemAuthCode({ code: g.code, codeVerifier: g.verifier, redirectUri: g.redirectUri }),
      (e) => e.oauthError === 'invalid_request'
    )
    await assert.rejects(
      () => oauthService.redeemAuthCode({ code: g.code, codeVerifier: g.verifier, clientId: g.clientId }),
      (e) => e.oauthError === 'invalid_request'
    )
  })
})

test('a failed PKCE check does not burn the code', async () => {
  // Otherwise anyone who saw a code could deny its owner the exchange by presenting a wrong verifier.
  await withStubs(async () => {
    const g = makeGrant()
    await assert.rejects(
      () => oauthService.redeemAuthCode({ code: g.code, codeVerifier: 'b'.repeat(64), clientId: g.clientId, redirectUri: g.redirectUri }),
      (e) => e.oauthError === 'invalid_grant'
    )
    const ok = await oauthService.redeemAuthCode({ code: g.code, codeVerifier: g.verifier, clientId: g.clientId, redirectUri: g.redirectUri })
    assert.equal(ok.access_token, 'itk_stub')
  })
})

test('a code issued without a jti is rejected', async () => {
  // Guards the upgrade path: codes minted by the previous build carry no redemption identity, so
  // they cannot be tracked and must not be honoured.
  await withStubs(async () => {
    const verifier = 'c'.repeat(64)
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url')
    const clientId = oauthService.registerClient({ redirect_uris: ['https://client.example/cb'] }).client_id
    const legacy = jwt.sign(
      { t: 'oac', uid: 'u@example.com', cid: crypto.createHash('sha256').update(clientId).digest('hex'), ru: 'https://client.example/cb', cc: challenge, ccm: 'S256', scope: 'issues:read' },
      process.env.JWT_SECRET,
      { expiresIn: 60 }
    )
    await assert.rejects(
      () => oauthService.redeemAuthCode({ code: legacy, codeVerifier: verifier, clientId, redirectUri: 'https://client.example/cb' }),
      (e) => e.oauthError === 'invalid_grant'
    )
  })
})

// ── SEC-15 — dynamic client registration accepted script-bearing redirect URIs ──
//
// The scheme test was "not http and not https, therefore a native app's custom scheme". That admits
// javascript:, data: and file:. The consent screen then navigates the browser to redirect_uri — on
// approve *and* on deny — so the registered URI runs on this app's own origin, with the session and
// the authorization code within reach.

test('script-bearing schemes cannot be registered', () => {
  for (const uri of [
    'javascript:alert(document.domain)//',
    'JavaScript:alert(1)',            // scheme comparison must be case-insensitive
    'data:text/html,<script>x</script>',
    'file:///etc/passwd',
    'blob:https://example.com/uuid',
    'vbscript:msgbox(1)',
  ]) {
    assert.throws(
      () => oauthService.registerClient({ redirect_uris: [uri] }),
      (e) => e.oauthError === 'invalid_redirect_uri',
      `${uri} was accepted as a redirect target`
    )
  }
})

test('plain HTTP is confined to loopback', () => {
  assert.throws(() => oauthService.registerClient({ redirect_uris: ['http://evil.example/cb'] }),
    (e) => e.oauthError === 'invalid_redirect_uri')
  for (const uri of ['http://localhost:7777/cb', 'http://127.0.0.1:7777/cb']) {
    assert.doesNotThrow(() => oauthService.registerClient({ redirect_uris: [uri] }), uri)
  }
})

test('the legitimate targets still register', () => {
  // https for hosted connectors, sitk: for the desktop app's deep link.
  assert.doesNotThrow(() => oauthService.registerClient({ redirect_uris: ['https://claude.ai/api/mcp/auth_callback'] }))
  assert.doesNotThrow(() => oauthService.registerClient({ redirect_uris: ['sitk://oauth/callback'] }))
})

test('an unlisted private-use scheme is refused', () => {
  // Fail closed: a scheme nobody registered is not automatically a native app's.
  assert.throws(() => oauthService.registerClient({ redirect_uris: ['whatever://cb'] }),
    (e) => e.oauthError === 'invalid_redirect_uri')
})

test('a client registered before the allowlist cannot still get a code', async () => {
  // client_id is a signed JWT with no expiry, so anything registered by the previous build still
  // verifies and still carries its original redirect_uris. Re-checking at issue time is what closes it.
  const legacyClientId = jwt.sign(
    { t: 'occ', ru: ['javascript:alert(document.domain)//'], cn: 'legacy' },
    process.env.JWT_SECRET
  )
  const verifier = 'd'.repeat(64)
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url')
  assert.throws(
    () => oauthService.issueAuthCode({
      userId: 'u@example.com',
      clientId: legacyClientId,
      redirectUri: 'javascript:alert(document.domain)//',
      codeChallenge: challenge,
      codeChallengeMethod: 'S256',
    }),
    (e) => e.oauthError === 'invalid_redirect_uri'
  )
})

// ── Device Authorization Grant consent ──
//
// The flow issued a token from the client's own scope request while the approval screen showed
// neither the app nor the permissions, kept the plaintext token in the device record, and made both
// state transitions with a read followed by a write. These cover what replaced that.

const deviceSvc = require('../../src/services/oauthDeviceService')
const authServiceModule = require('../../src/services/authService')
const oauthClients = require('../../src/config/oauthClients')

function applyPatch(row, patch) {
  for (const [k, v] of Object.entries(patch || {})) {
    if (v === undefined) delete row[k]
    else row[k] = v
  }
}

// In-memory stand-in for oauthDeviceRepo. The conditional helpers read and mutate without an await
// in between, which is exactly the guarantee the real ConditionExpression / WHERE status = ? gives.
function memoryDeviceRepo() {
  const rows = new Map()
  const cond = async (deviceCode, expected, patch) => {
    const row = rows.get(deviceCode)
    if (!row || row.status !== expected) return null
    applyPatch(row, patch)
    return { ...row }
  }
  return {
    rows,
    create: async (rec) => { rows.set(rec.deviceCode, { ...rec }); return { ...rec } },
    getByDeviceCode: async (dc) => (rows.has(dc) ? { ...rows.get(dc) } : null),
    getByUserCode: async (uc, { status } = {}) => {
      for (const row of rows.values()) {
        if (row.userCode === uc && (!status || row.status === status)) return { ...row }
      }
      return null
    },
    update: async (dc, patch) => {
      const row = rows.get(dc)
      if (!row) return null
      applyPatch(row, patch)
      return { ...row }
    },
    approvePending: (dc, patch) => cond(dc, 'pending', patch),
    denyPending: (dc, patch) => cond(dc, 'pending', patch),
    consumeApproved: (dc, patch) => cond(dc, 'approved', patch),
  }
}

// Runs fn with a fresh in-memory device repo and a token minter that records its calls.
function withDeviceStubs(fn) {
  const backend = require('../../src/repositories').getRepos()
  const originals = { repo: backend.oauthDeviceRepo, createApiToken: authServiceModule.createApiToken }
  const repo = memoryDeviceRepo()
  const minted = []
  backend.oauthDeviceRepo = repo
  authServiceModule.createApiToken = async (userId, opts) => {
    minted.push({ userId, ...opts })
    return { token: `itk_stub_${minted.length}`, info: { id: `tok${minted.length}` } }
  }
  return Promise.resolve()
    .then(() => fn({ repo, minted }))
    .finally(() => {
      backend.oauthDeviceRepo = originals.repo
      authServiceModule.createApiToken = originals.createApiToken
    })
}

const startFlow = (scope) => deviceSvc.createDeviceCode({ client_id: 'claude-code', scope })

test('an unverified client cannot even request a privileged scope', async () => {
  // The user is never shown a checkbox for deletion or administration by an app that has not proven
  // who published it — the request is refused before a consent screen exists.
  await withDeviceStubs(async () => {
    for (const scope of ['issues:delete', 'agents:admin', 'webhooks:admin', 'config:admin', 'triggers:admin']) {
      await assert.rejects(() => startFlow(`issues:read ${scope}`),
        (e) => e.errorCode === 'invalid_scope', `${scope} was accepted`)
    }
  })
})

test('an unknown scope is refused rather than ignored', async () => {
  await withDeviceStubs(async () => {
    await assert.rejects(() => startFlow('issues:read not:a:scope'), (e) => e.errorCode === 'invalid_scope')
  })
})

test('an unregistered client_id gets no code', async () => {
  await withDeviceStubs(async () => {
    await assert.rejects(() => deviceSvc.createDeviceCode({ client_id: 'totally-made-up' }),
      (e) => e.errorCode === 'invalid_client')
  })
})

test('a verified client cannot be impersonated without its secret', async () => {
  // Configuring a secret is what makes a client_id an identity. Sending the bare string is then no
  // longer enough to start a flow in that app's name.
  const key = oauthClients.secretEnvKey('claude-code')
  process.env[key] = 'shared-secret-value'
  try {
    await withDeviceStubs(async () => {
      await assert.rejects(() => deviceSvc.createDeviceCode({ client_id: 'claude-code' }),
        (e) => e.errorCode === 'invalid_client')
      await assert.rejects(() => deviceSvc.createDeviceCode({ client_id: 'claude-code', client_secret: 'wrong' }),
        (e) => e.errorCode === 'invalid_client')
      const ok = await deviceSvc.createDeviceCode({ client_id: 'claude-code', client_secret: 'shared-secret-value' })
      assert.ok(ok.userCode)
    })
  } finally {
    delete process.env[key]
  }
})

test('the consent detail comes from the stored request, not from the caller', async () => {
  await withDeviceStubs(async () => {
    const { userCode } = await startFlow('issues:read comments:write')
    const detail = await deviceSvc.getConsentRequest(userCode)
    assert.equal(detail.client.clientId, 'claude-code')
    assert.equal(detail.client.displayName, 'Claude Code')
    assert.equal(detail.client.trustLevel, 'unverified')
    assert.deepEqual(detail.scopes.map(s => s.scope), ['issues:read', 'comments:write'])
    assert.ok(detail.tokenLifetimeSeconds > 0, 'a finite lifetime must be shown')
  })
})

test('the device code is stored only as a digest', async () => {
  await withDeviceStubs(async ({ repo }) => {
    const { deviceCode } = await startFlow('issues:read')
    assert.ok(!repo.rows.has(deviceCode), 'the raw device code was used as the storage key')
    for (const row of repo.rows.values()) {
      assert.ok(!JSON.stringify(row).includes(deviceCode), 'the raw device code was persisted')
    }
  })
})

test('approval cannot grant a scope the app never requested', async () => {
  await withDeviceStubs(async ({ minted }) => {
    const { userCode } = await startFlow('issues:read')
    await assert.rejects(
      () => deviceSvc.approveByUserCode({ user_code: userCode, userId: 'u@example.com', approvedScopes: ['issues:write'] }),
      (e) => e.errorCode === 'SCOPE_NOT_REQUESTED')
    assert.equal(minted.length, 0)
  })
})

test('approval with nothing selected is refused', async () => {
  await withDeviceStubs(async () => {
    const { userCode } = await startFlow('issues:read issues:write')
    await assert.rejects(
      () => deviceSvc.approveByUserCode({ user_code: userCode, userId: 'u@example.com', approvedScopes: [] }),
      (e) => e.errorCode === 'SCOPES_REQUIRED')
  })
})

test('approval records consent and mints nothing', async () => {
  await withDeviceStubs(async ({ repo, minted }) => {
    const { userCode } = await startFlow('issues:read issues:write comments:write')
    await deviceSvc.approveByUserCode({ user_code: userCode, userId: 'u@example.com', approvedScopes: ['issues:read'] })
    assert.equal(minted.length, 0, 'a token existed before the device asked for it')
    for (const row of repo.rows.values()) {
      assert.equal(row.status, 'approved')
      assert.ok(!row.rawToken, 'a plaintext token was parked in the device record')
    }
  })
})

test('the exchanged token carries exactly the selected subset, and expires', async () => {
  await withDeviceStubs(async ({ minted }) => {
    const { deviceCode, userCode } = await startFlow('issues:read issues:write comments:write')
    await deviceSvc.approveByUserCode({ user_code: userCode, userId: 'u@example.com', approvedScopes: ['issues:read', 'comments:write'] })
    const res = await deviceSvc.pollDeviceToken({ device_code: deviceCode, client_id: 'claude-code' })
    assert.equal(res.scope, 'issues:read comments:write')
    assert.equal(minted.length, 1)
    assert.deepEqual(minted[0].scopes, ['issues:read', 'comments:write'])
    assert.ok(minted[0].expiresAt, 'device-flow tokens must not be perpetual')
    assert.equal(minted[0].meta.clientId, 'claude-code')
    assert.ok(res.expires_in > 0)
  })
})

test('polling before approval says pending, never a token', async () => {
  await withDeviceStubs(async ({ minted }) => {
    const { deviceCode } = await startFlow('issues:read')
    await assert.rejects(() => deviceSvc.pollDeviceToken({ device_code: deviceCode, client_id: 'claude-code' }),
      (e) => e.errorCode === 'authorization_pending')
    assert.equal(minted.length, 0)
  })
})

test('concurrent polls yield exactly one token', async () => {
  await withDeviceStubs(async ({ minted }) => {
    const { deviceCode, userCode } = await startFlow('issues:read')
    await deviceSvc.approveByUserCode({ user_code: userCode, userId: 'u@example.com', approvedScopes: ['issues:read'] })
    const results = await Promise.allSettled([
      deviceSvc.pollDeviceToken({ device_code: deviceCode, client_id: 'claude-code' }),
      deviceSvc.pollDeviceToken({ device_code: deviceCode, client_id: 'claude-code' }),
    ])
    const ok = results.filter(r => r.status === 'fulfilled')
    assert.equal(ok.length, 1, 'the same grant produced two credentials')
    assert.equal(minted.length, 1)
    assert.ok(results.some(r => r.status === 'rejected' && r.reason.errorCode === 'invalid_grant'))
  })
})

test('a consumed request cannot be exchanged again later', async () => {
  await withDeviceStubs(async () => {
    const { deviceCode, userCode } = await startFlow('issues:read')
    await deviceSvc.approveByUserCode({ user_code: userCode, userId: 'u@example.com', approvedScopes: ['issues:read'] })
    await deviceSvc.pollDeviceToken({ device_code: deviceCode, client_id: 'claude-code' })
    await assert.rejects(() => deviceSvc.pollDeviceToken({ device_code: deviceCode, client_id: 'claude-code' }),
      (e) => e.errorCode === 'invalid_grant')
  })
})

test('concurrent approvals produce one consent', async () => {
  await withDeviceStubs(async () => {
    const { userCode } = await startFlow('issues:read issues:write')
    const results = await Promise.allSettled([
      deviceSvc.approveByUserCode({ user_code: userCode, userId: 'u@example.com', approvedScopes: ['issues:read'] }),
      deviceSvc.approveByUserCode({ user_code: userCode, userId: 'u@example.com', approvedScopes: ['issues:read', 'issues:write'] }),
    ])
    assert.equal(results.filter(r => r.status === 'fulfilled').length, 1)
  })
})

test('a denied request never becomes a token', async () => {
  await withDeviceStubs(async ({ minted }) => {
    const { deviceCode, userCode } = await startFlow('issues:read')
    await deviceSvc.denyByUserCode(userCode, { userId: 'u@example.com' })
    await assert.rejects(() => deviceSvc.pollDeviceToken({ device_code: deviceCode, client_id: 'claude-code' }),
      (e) => e.errorCode === 'access_denied')
    await assert.rejects(
      () => deviceSvc.approveByUserCode({ user_code: userCode, userId: 'u@example.com', approvedScopes: ['issues:read'] }),
      (e) => e.errorCode === 'USER_CODE_NOT_FOUND')
    assert.equal(minted.length, 0)
  })
})

test('an expired request is neither shown nor approved', async () => {
  await withDeviceStubs(async ({ repo, minted }) => {
    const { userCode } = await startFlow('issues:read')
    for (const row of repo.rows.values()) row.ttl = Math.floor(Date.now() / 1000) - 1
    await assert.rejects(() => deviceSvc.getConsentRequest(userCode), (e) => e.statusCode === 410)
    await assert.rejects(
      () => deviceSvc.approveByUserCode({ user_code: userCode, userId: 'u@example.com', approvedScopes: ['issues:read'] }),
      (e) => e.statusCode === 410)
    assert.equal(minted.length, 0)
  })
})

test('a stale consent screen cannot approve under old rules', async () => {
  await withDeviceStubs(async () => {
    const { userCode } = await startFlow('issues:read')
    await assert.rejects(
      () => deviceSvc.approveByUserCode({ user_code: userCode, userId: 'u@example.com', approvedScopes: ['issues:read'], consentVersion: 0 }),
      (e) => e.errorCode === 'CONSENT_VERSION_MISMATCH')
  })
})

test('the consent surfaces stay closed to API tokens', () => {
  // A token that could read a pending request and approve it would mint its own successor, and
  // revoking it would mean nothing.
  const { requiredScopesFor, DENY } = require('../../src/config/scopePolicy')
  assert.equal(requiredScopesFor('GET', '/api/oauth/device/requests/ABCD-EF23'), DENY)
  assert.equal(requiredScopesFor('POST', '/api/oauth/device/approve'), DENY)
  assert.equal(requiredScopesFor('POST', '/api/oauth/device/deny'), DENY)
})

test('a consent record with no scopes mints nothing', async () => {
  // createApiToken substitutes its defaults for an empty list. A record from another build reaching
  // the exchange must not become a default-scoped token.
  await withDeviceStubs(async ({ repo, minted }) => {
    const { deviceCode, userCode } = await startFlow('issues:read')
    await deviceSvc.approveByUserCode({ user_code: userCode, userId: 'u@example.com', approvedScopes: ['issues:read'] })
    for (const row of repo.rows.values()) row.approvedScopes = []
    await assert.rejects(() => deviceSvc.pollDeviceToken({ device_code: deviceCode, client_id: 'claude-code' }),
      (e) => e.errorCode === 'invalid_grant')
    assert.equal(minted.length, 0)
  })
})


test('the fallback page points at the web app, not at itself', async () => {
  // The consent screen is a page in the web app. Deriving its address from the API request host sent
  // users to this stub instead whenever the two are on different origins (api :4000, web :5173),
  // which is why the approval screen appeared to have no permissions on it.
  process.env.FRONT_URL = 'https://tracker.example.com'
  try {
    const { body } = await render('ABCD-EF23')
    assert.ok(body.includes('https://tracker.example.com/oauth/device?user_code=ABCD-EF23'),
      'the stub did not link to the configured web app')
  } finally {
    delete process.env.FRONT_URL
  }
})

test('without FRONT_URL the request host is still used', async () => {
  // Single-origin deployments (one CDN in front of api and web) need no extra configuration.
  const { body } = await render('ABCD-EF23')
  assert.ok(body.includes('https://tracker.example/oauth/device?user_code=ABCD-EF23'))
})

// ── Authorization-code consent: deselecting everything granted everything ──

test('an unticked consent grants nothing rather than the default set', async () => {
  // normalizeScopes fell back to the whole MCP set whenever nothing survived filtering, so the
  // screen showing "no permissions selected" and the code carrying read+write+comment were the same
  // request. Absent-entirely still means "the client left it to the server".
  assert.throws(
    () => oauthService.issueAuthCode({
      userId: 'u@example.com',
      clientId: oauthService.registerClient({ redirect_uris: ['https://client.example/cb'] }).client_id,
      redirectUri: 'https://client.example/cb',
      codeChallenge: crypto.createHash('sha256').update('e'.repeat(64)).digest('base64url'),
      codeChallengeMethod: 'S256',
      scope: 'agents:admin config:admin',   // nothing grantable through this flow
    }),
    (e) => e.oauthError === 'invalid_scope'
  )
})

test('a narrowed selection is honoured, not widened', async () => {
  const g = oauthService.issueAuthCode({
    userId: 'u@example.com',
    clientId: oauthService.registerClient({ redirect_uris: ['https://client.example/cb'] }).client_id,
    redirectUri: 'https://client.example/cb',
    codeChallenge: crypto.createHash('sha256').update('f'.repeat(64)).digest('base64url'),
    codeChallengeMethod: 'S256',
    scope: 'issues:read',
  })
  assert.deepEqual(g.grantedScopes, ['issues:read'])
})

test('a client that sends no scope still gets the documented default', async () => {
  const g = oauthService.issueAuthCode({
    userId: 'u@example.com',
    clientId: oauthService.registerClient({ redirect_uris: ['https://client.example/cb'] }).client_id,
    redirectUri: 'https://client.example/cb',
    codeChallenge: crypto.createHash('sha256').update('g'.repeat(64)).digest('base64url'),
    codeChallengeMethod: 'S256',
  })
  assert.deepEqual(g.grantedScopes, oauthService.MCP_SCOPES)
})

// ── Changing an existing token's permissions ──
//
// Editing scopes in place is a convenience for tokens the user made themselves. For a token an app
// holds through an OAuth grant, the scope list *is* the record of what the consent screen showed, so
// it may only shrink.

const authSvc = require('../../src/services/authService')

function withTokenStore(records, fn) {
  const backend = require('../../src/repositories').getRepos()
  const original = backend.userRepo
  const store = new Map(records.map(r => [r.tokenId, { ...r }]))
  backend.userRepo = {
    getToken: async (id) => (store.has(id) ? { ...store.get(id) } : null),
    updateTokenScopes: async (id, scopes) => {
      const rec = store.get(id)
      rec.scopes = scopes
      return { ...rec }
    },
  }
  return Promise.resolve().then(() => fn(store)).finally(() => { backend.userRepo = original })
}

const selfToken = { tokenId: 'self1', userId: 'u@example.com', name: 'mine', scopes: ['issues:read', 'issues:write'] }
const appToken = { tokenId: 'app1', userId: 'u@example.com', name: 'Claude Code (device)', grantType: 'device_code', clientId: 'claude-code', scopes: ['issues:read', 'comments:write'] }

test('a self-made token can be narrowed and widened', async () => {
  await withTokenStore([selfToken], async (store) => {
    const narrowed = await authSvc.updateApiTokenScopes('u@example.com', 'self1', ['issues:read'])
    assert.deepEqual(narrowed.scopes, ['issues:read'])
    const widened = await authSvc.updateApiTokenScopes('u@example.com', 'self1', ['issues:read', 'webhooks:admin'])
    assert.deepEqual(widened.scopes, ['issues:read', 'webhooks:admin'])
    assert.deepEqual(store.get('self1').scopes, ['issues:read', 'webhooks:admin'])
  })
})

test('an app-granted token can only be narrowed', async () => {
  await withTokenStore([appToken], async (store) => {
    const narrowed = await authSvc.updateApiTokenScopes('u@example.com', 'app1', ['issues:read'])
    assert.deepEqual(narrowed.scopes, ['issues:read'])
    await assert.rejects(
      () => authSvc.updateApiTokenScopes('u@example.com', 'app1', ['issues:read', 'issues:write']),
      (e) => e.errorCode === 'TOKEN_SCOPE_CONSENT_BOUND')
    assert.deepEqual(store.get('app1').scopes, ['issues:read'], 'the refused change was still written')
  })
})

test('an empty or unknown scope list is refused', async () => {
  await withTokenStore([selfToken], async () => {
    await assert.rejects(() => authSvc.updateApiTokenScopes('u@example.com', 'self1', []),
      (e) => e.errorCode === 'TOKEN_SCOPE_REQUIRED')
    await assert.rejects(() => authSvc.updateApiTokenScopes('u@example.com', 'self1', ['not:a:scope']),
      (e) => e.errorCode === 'TOKEN_SCOPE_UNKNOWN')
  })
})

test("another user's token cannot be edited", async () => {
  await withTokenStore([selfToken], async () => {
    await assert.rejects(() => authSvc.updateApiTokenScopes('someone@else.com', 'self1', ['issues:read']),
      (e) => e.errorCode === 'TOKEN_FORBIDDEN')
    await assert.rejects(() => authSvc.updateApiTokenScopes('u@example.com', 'nope', ['issues:read']),
      (e) => e.errorCode === 'TOKEN_NOT_FOUND')
  })
})

test('the token surface stays closed to API tokens', () => {
  const { requiredScopesFor, DENY } = require('../../src/config/scopePolicy')
  assert.equal(requiredScopesFor('PATCH', '/api/auth/me/tokens/self1'), DENY)
})
