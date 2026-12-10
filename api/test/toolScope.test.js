// AIW-7-6 — tool permission classification.
//
// The screen this backs exists so someone can decide whether to hand a token to an outside agent.
// The tests therefore check the properties that decision rests on, not the current contents of
// the catalog.

const test = require('node:test')
const assert = require('node:assert')

process.env.AI_PROVIDER = 'mock'

const svc = require('../src/services/toolScopeService')

const tools = svc.describeTools()

test('every tool is classified', () => {
  assert.ok(tools.length > 0)
  for (const t of tools) {
    assert.ok(t.access.length, `${t.tool}: no access classification`)
    assert.equal(typeof t.readsData, 'boolean')
    assert.equal(typeof t.changesData, 'boolean')
    assert.equal(typeof t.sendsExternally, 'boolean')
  }
})

test('a tool cannot claim it changes nothing while holding a write scope', () => {
  // The classification is derived from the scope rather than declared per tool, so this is the
  // property that keeps a new tool from quietly under-reporting itself.
  for (const t of tools) {
    if (String(t.scope || '').includes(':write')) {
      assert.equal(t.changesData, true, `${t.tool} holds ${t.scope} but claims read-only`)
    }
  }
})

test('read-only tools change nothing', () => {
  for (const t of tools.filter(x => x.scope === 'issues:read')) {
    assert.equal(t.changesData, false, `${t.tool} is read-scoped but marked as changing data`)
    assert.equal(t.sendsExternally, false)
  }
})

test('every write tool supports dry-run', () => {
  // Same invariant the catalog test enforces, restated here because the permissions screen shows
  // dryRunSupported as the reassurance that a change can be previewed.
  for (const t of tools.filter(x => x.changesData)) {
    assert.equal(t.dryRunSupported, true, `${t.tool} changes data but cannot be previewed`)
  }
})

test('an irreversible tool says so', () => {
  // attach_run_result posts a comment, and a comment cannot be reverted. The screen has to say
  // that where the person is deciding, not only in the run panel afterwards.
  const attach = tools.find(t => t.tool === 'attach_run_result')
  assert.ok(attach)
  assert.ok(attach.consequence, 'a tool whose effect cannot be undone needs a stated consequence')
})

test('a read-only token sees write tools listed but not granted', () => {
  const scoped = svc.describeTools({ grantedScopes: ['issues:read'] })
  const write = scoped.filter(t => t.changesData)
  assert.ok(write.length, 'there should be write tools to withhold')
  for (const t of write) {
    // Listed, not hidden: "what would happen if I granted this" is the question the screen exists
    // to answer, and hiding the tool makes it unanswerable.
    assert.equal(t.granted, false, `${t.tool} must not be granted to a read-only token`)
  }
  assert.ok(scoped.some(t => t.granted), 'read tools should still be granted')
})

test('a JWT caller is not scope-filtered', () => {
  for (const t of svc.describeTools({ grantedScopes: null })) {
    assert.equal(t.granted, true)
  }
})

test('scope summary covers every supported scope, including unused ones', () => {
  const scopes = svc.describeScopes()
  const names = scopes.map(s => s.scope)
  // A token can carry a scope no tool uses yet; omitting it would make the token look narrower
  // than it is.
  for (const required of ['issues:read', 'issues:write', 'issues:delete', 'webhooks:admin']) {
    assert.ok(names.includes(required), `${required} missing from the scope summary`)
  }
})

test('webhook administration is classified as sending data outside', () => {
  // A webhook is a standing instruction to send issue contents elsewhere. Treating it as an
  // ordinary write is the misclassification that matters most here.
  const wh = svc.describeScopes().find(s => s.scope === 'webhooks:admin')
  assert.ok(wh.access.includes(svc.ACCESS.EXTERNAL))
  assert.ok(wh.consequence)
})
