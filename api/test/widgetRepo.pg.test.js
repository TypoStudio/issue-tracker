// widgetRepo (PostgreSQL): real round trip. Skipped unless TEST_DATABASE_URL points at a migrated database.

const test = require('node:test')
const assert = require('node:assert')

const URL = process.env.TEST_DATABASE_URL
if (URL) process.env.DATABASE_URL = URL

const skip = URL ? false : 'TEST_DATABASE_URL not set'
const knex = URL ? require('../src/repositories/postgres/pool') : null
const repo = URL ? require('../src/repositories/postgres/widgetRepo') : null

const ORG = 'org_pgtest_a'
const ORG2 = 'org_pgtest_b'
const mk = (over = {}) => ({
  id: 'wg_1', orgId: ORG, key: 'wk_pgtest_1', name: 'N', projectId: 'p1', allowedOrigins: ['https://a.com'],
  defaults: { type: null, priority: 'low', tags: ['x'] }, urlRule: { stripQuery: true, collapseIds: true },
  enabled: true, issueCount: 0, createdBy: 'u1', createdAt: '2026-01-01T00:00:00.123Z', updatedAt: '2026-01-01T00:00:00.123Z',
  ...over,
})

async function clean() {
  for (const t of ['widget_pages', 'widget_integrations']) await knex(t).whereIn('org_id', [ORG, ORG2]).delete()
}

test.before(async () => { if (URL) await clean() })
test.after(async () => { if (URL) { await clean(); await knex.destroy() } })

test('integration create / list / get round-trips ISO timestamps and fields', { skip }, async () => {
  const saved = await repo.putIntegration(ORG, mk())
  assert.deepStrictEqual(saved, mk())
  await repo.putIntegration(ORG, mk({ id: 'wg_0', key: 'wk_pgtest_0' }))
  assert.deepStrictEqual((await repo.listIntegrations(ORG)).map(i => i.id), ['wg_0', 'wg_1'])
  assert.deepStrictEqual(await repo.getIntegration(ORG, 'wg_1'), mk())
  assert.strictEqual(await repo.getIntegration(ORG, 'nope'), null)
})

test('lookup by key, update and key rotation', { skip }, async () => {
  assert.strictEqual((await repo.getIntegrationByKey('wk_pgtest_1')).id, 'wg_1')
  assert.strictEqual(await repo.getIntegrationByKey('unknown'), null)
  assert.strictEqual(await repo.getIntegrationByKey(''), null)

  await repo.putIntegration(ORG, mk({ name: 'Renamed', updatedAt: '2026-02-01T00:00:00.000Z' }))
  const upd = await repo.getIntegrationByKey('wk_pgtest_1')
  assert.strictEqual(upd.name, 'Renamed')
  assert.strictEqual(upd.updatedAt, '2026-02-01T00:00:00.000Z')

  await repo.putIntegration(ORG, mk({ key: 'wk_pgtest_rot' }))
  assert.strictEqual(await repo.getIntegrationByKey('wk_pgtest_1'), null, 'old key stops resolving')
  assert.strictEqual((await repo.getIntegrationByKey('wk_pgtest_rot')).id, 'wg_1')
})

test('the public key is unique across integrations', { skip }, async () => {
  await assert.rejects(repo.putIntegration(ORG2, mk({ orgId: ORG2, id: 'wg_x', key: 'wk_pgtest_rot' })))
})

test('page indexing is idempotent; pointers by page keys; issue-belongs check', { skip }, async () => {
  const p = (pageKey, issueId, extra = {}) => ({ pageKey, issueId, projectId: 'p1', reporterId: 'r1', pageUrl: 'https://a.com/u/7', hostOrigin: 'https://a.com', createdAt: '2026-03-01T00:00:00.000Z', ...extra })
  await repo.putPagePointers(ORG, 'wg_1', [p('k/7', 'i2'), p('k/*', 'i2'), p('k/7', 'i1')])
  await repo.putPagePointers(ORG, 'wg_1', [p('k/7', 'i2', { reporterId: null })]) // same key again
  const exact = await repo.listPagePointers(ORG, 'wg_1', ['k/7'])
  assert.deepStrictEqual(exact.map(x => x.issueId), ['i1', 'i2'], 'SK order within a page key, no duplicate')
  assert.strictEqual(exact[1].reporterId, null, 'overwritten like a Put')
  assert.strictEqual(exact[0].createdAt, '2026-03-01T00:00:00.000Z')
  assert.deepStrictEqual(exact[0], {
    orgId: ORG, integrationId: 'wg_1', issueId: 'i1', projectId: 'p1', reporterId: 'r1',
    pageKey: 'k/7', pageUrl: 'https://a.com/u/7', hostOrigin: 'https://a.com', createdAt: '2026-03-01T00:00:00.000Z',
  })
  const both = await repo.listPagePointers(ORG, 'wg_1', ['k/7', 'k/*'])
  assert.deepStrictEqual(both.map(x => x.issueId), ['i1', 'i2'], 'deduped by issue across page keys')
  assert.deepStrictEqual(await repo.listPagePointers(ORG, 'wg_1', ['other']), [])
  assert.deepStrictEqual(await repo.listPagePointers(ORG, 'wg_1', []), [])

  assert.strictEqual(await repo.issueBelongsToIntegration(ORG, 'wg_1', 'i1'), true)
  assert.strictEqual(await repo.issueBelongsToIntegration(ORG, 'wg_1', 'zzz'), false)
  assert.strictEqual(await repo.issueBelongsToIntegration(ORG, 'wg_0', 'i1'), false)
})

test('incrementIssueCount is atomic and visible on read', { skip }, async () => {
  await Promise.all([repo.incrementIssueCount(ORG, 'wg_1'), repo.incrementIssueCount(ORG, 'wg_1')])
  assert.strictEqual((await repo.getIntegration(ORG, 'wg_1')).issueCount, 2)
  await repo.incrementIssueCount(ORG, 'missing') // no-op, no throw
})

test('org isolation', { skip }, async () => {
  assert.strictEqual(await repo.getIntegration(ORG2, 'wg_1'), null)
  assert.deepStrictEqual(await repo.listIntegrations(ORG2), [])
  assert.deepStrictEqual(await repo.listPagePointers(ORG2, 'wg_1', ['k/7']), [])
  assert.strictEqual(await repo.issueBelongsToIntegration(ORG2, 'wg_1', 'i1'), false)
  await repo.deleteIntegration(ORG2, 'wg_1')
  assert.ok(await repo.getIntegration(ORG, 'wg_1'), 'another org cannot delete it')
  assert.strictEqual(await repo.issueBelongsToIntegration(ORG, 'wg_1', 'i1'), true)
})

test('delete removes the integration, its page rows and its key; others stay', { skip }, async () => {
  await repo.putPagePointers(ORG, 'wg_0', [{ pageKey: 'k/7', issueId: 'iZ', projectId: 'p1', createdAt: '2026-03-01T00:00:00.000Z' }])
  await repo.deleteIntegration(ORG, 'wg_1')
  assert.strictEqual(await repo.getIntegration(ORG, 'wg_1'), null)
  assert.strictEqual(await repo.getIntegrationByKey('wk_pgtest_rot'), null)
  assert.deepStrictEqual(await repo.listPagePointers(ORG, 'wg_1', ['k/7', 'k/*']), [])
  assert.strictEqual(await repo.issueBelongsToIntegration(ORG, 'wg_1', 'i1'), false)
  assert.strictEqual(await repo.issueBelongsToIntegration(ORG, 'wg_0', 'iZ'), true)
  assert.ok(await repo.getIntegration(ORG, 'wg_0'))
})
