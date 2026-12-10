// widgetRepo (DynamoDB): the storage scheme must stay byte-identical to what production already holds.
// The doc client is stubbed; every command the repo sends is recorded and answered from a script.

const test = require('node:test')
const assert = require('node:assert')

process.env.AWS_REGION = process.env.AWS_REGION || 'ap-northeast-2'
process.env.DYNAMODB_TABLE_NAME = process.env.DYNAMODB_TABLE_NAME || 'test-users'

const docClient = require('../src/config/dynamodb')
const repo = require('../src/repositories/dynamo/widgetRepo')

function install(responder = () => ({})) {
  const sent = []
  const original = docClient.send
  docClient.send = async (cmd) => {
    sent.push({ name: cmd.constructor.name, input: cmd.input })
    return responder(cmd, sent.length - 1)
  }
  return { sent, restore: () => { docClient.send = original } }
}

const INTEG = {
  id: 'wg_1', orgId: 'org_1', key: 'wk_abc', name: 'N', projectId: 'p1', allowedOrigins: ['https://a.com'],
  defaults: { type: null, priority: null, tags: [] }, urlRule: { stripQuery: true, collapseIds: true },
  enabled: true, issueCount: 0, createdBy: 'u1', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
}

test('putIntegration writes the original keys and item shape', async () => {
  const { sent, restore } = install()
  try {
    const out = await repo.putIntegration('org_1', INTEG)
    assert.strictEqual(sent[0].name, 'PutCommand')
    assert.strictEqual(sent[0].input.TableName, process.env.DYNAMODB_ISSUES_TABLE || 'IssueItems')
    assert.deepStrictEqual(sent[0].input.Item, {
      ...INTEG,
      PK: 'ORG#org_1#WIDGET', SK: 'INTEGRATION#wg_1',
      GSI1PK: 'WIDGET#wk_abc', GSI1SK: 'INTEGRATION#wg_1', type: 'WIDGET',
    })
    assert.deepStrictEqual(out, INTEG, 'keys and the type marker are not exposed')
  } finally { restore() }
})

test('putIntegration with a rotated key moves GSI1PK', async () => {
  const { sent, restore } = install()
  try {
    await repo.putIntegration('org_1', { ...INTEG, key: 'wk_new' })
    assert.strictEqual(sent[0].input.Item.GSI1PK, 'WIDGET#wk_new')
  } finally { restore() }
})

test('list/get/getByKey query the original keys and strip storage attributes', async () => {
  const stored = { ...INTEG, PK: 'ORG#org_1#WIDGET', SK: 'INTEGRATION#wg_1', GSI1PK: 'WIDGET#wk_abc', GSI1SK: 'INTEGRATION#wg_1', type: 'WIDGET' }
  const { sent, restore } = install(() => ({ Items: [stored] }))
  try {
    assert.deepStrictEqual(await repo.listIntegrations('org_1'), [INTEG])
    assert.deepStrictEqual(sent[0].input.ExpressionAttributeValues, { ':pk': 'ORG#org_1#WIDGET', ':sk': 'INTEGRATION#' })
    assert.deepStrictEqual(await repo.getIntegration('org_1', 'wg_1'), INTEG)
    assert.deepStrictEqual(sent[1].input.ExpressionAttributeValues, { ':pk': 'ORG#org_1#WIDGET', ':sk': 'INTEGRATION#wg_1' })
    assert.deepStrictEqual(await repo.getIntegrationByKey('wk_abc'), INTEG)
    assert.strictEqual(sent[2].input.IndexName, 'GSI1')
    assert.strictEqual(sent[2].input.Limit, 1)
    assert.deepStrictEqual(sent[2].input.ExpressionAttributeValues, { ':pk': 'WIDGET#wk_abc' })
    assert.strictEqual(await repo.getIntegrationByKey(''), null)
  } finally { restore() }
})

test('putPagePointers writes one WIDGETPAGE item per page key', async () => {
  const { sent, restore } = install()
  try {
    await repo.putPagePointers('org_1', 'wg_1', [
      { pageKey: 'https://a.com/u/1', issueId: 'i1', projectId: 'p1', reporterId: null, pageUrl: 'https://a.com/u/1', hostOrigin: 'https://a.com', createdAt: 'T' },
      { pageKey: 'https://a.com/u/*', issueId: 'i1', projectId: 'p1', reporterId: 'r1', createdAt: 'T' },
    ])
    assert.strictEqual(sent.length, 2)
    assert.deepStrictEqual(sent[0].input.Item, {
      PK: 'ORG#org_1#WIDGET#wg_1', SK: 'PAGE#https://a.com/u/1#ISSUE#i1', type: 'WIDGETPAGE',
      orgId: 'org_1', integrationId: 'wg_1', issueId: 'i1', projectId: 'p1', reporterId: null,
      pageKey: 'https://a.com/u/1', pageUrl: 'https://a.com/u/1', hostOrigin: 'https://a.com', createdAt: 'T',
    })
    assert.strictEqual(sent[1].input.Item.SK, 'PAGE#https://a.com/u/*#ISSUE#i1')
    assert.strictEqual(sent[1].input.Item.pageUrl, null)
  } finally { restore() }
})

test('incrementIssueCount keeps the if_not_exists counter update', async () => {
  const { sent, restore } = install()
  try {
    await repo.incrementIssueCount('org_1', 'wg_1')
    assert.strictEqual(sent[0].name, 'UpdateCommand')
    assert.deepStrictEqual(sent[0].input.Key, { PK: 'ORG#org_1#WIDGET', SK: 'INTEGRATION#wg_1' })
    assert.strictEqual(sent[0].input.UpdateExpression, 'SET issueCount = if_not_exists(issueCount, :zero) + :one')
    assert.deepStrictEqual(sent[0].input.ExpressionAttributeValues, { ':zero': 0, ':one': 1 })
  } finally { restore() }
})

test('listPagePointers queries per page key, dedupes by issue and strips keys', async () => {
  const row = (pageKey, issueId) => ({ PK: 'x', SK: 'y', type: 'WIDGETPAGE', issueId, pageKey, projectId: 'p1' })
  const { sent, restore } = install((cmd) =>
    ({ Items: cmd.input.ExpressionAttributeValues[':sk'] === 'PAGE#k1#ISSUE#' ? [row('k1', 'i1'), row('k1', 'i2')] : [row('k2', 'i2'), row('k2', 'i3')] }))
  try {
    const out = await repo.listPagePointers('org_1', 'wg_1', ['k1', 'k2'])
    assert.deepStrictEqual(out.map(p => p.issueId), ['i1', 'i2', 'i3'])
    assert.strictEqual(out[1].pageKey, 'k1')
    assert.ok(!('PK' in out[0]) && !('type' in out[0]))
    assert.strictEqual(sent[0].input.ExpressionAttributeValues[':pk'], 'ORG#org_1#WIDGET#wg_1')
  } finally { restore() }
})

test('issueBelongsToIntegration paginates with a filter on issueId', async () => {
  const { sent, restore } = install((_c, n) => (n === 0 ? { Items: [], LastEvaluatedKey: { PK: 'a' } } : { Items: [{ issueId: 'i1' }] }))
  try {
    assert.strictEqual(await repo.issueBelongsToIntegration('org_1', 'wg_1', 'i1'), true)
    assert.strictEqual(sent.length, 2)
    assert.strictEqual(sent[0].input.FilterExpression, 'issueId = :iid')
    assert.deepStrictEqual(sent[1].input.ExclusiveStartKey, { PK: 'a' })
  } finally { restore() }
})

test('deleteIntegration deletes every page row across pages, then the integration', async () => {
  const { sent, restore } = install((cmd, n) => {
    if (cmd.constructor.name !== 'QueryCommand') return {}
    return n === 0
      ? { Items: [{ PK: 'P', SK: 'S1' }], LastEvaluatedKey: { PK: 'P', SK: 'S1' } }
      : { Items: [{ PK: 'P', SK: 'S2' }] }
  })
  try {
    await repo.deleteIntegration('org_1', 'wg_1')
    const deletes = sent.filter(s => s.name === 'DeleteCommand').map(s => s.input.Key)
    assert.deepStrictEqual(deletes, [
      { PK: 'P', SK: 'S1' }, { PK: 'P', SK: 'S2' },
      { PK: 'ORG#org_1#WIDGET', SK: 'INTEGRATION#wg_1' },
    ])
    assert.strictEqual(sent[0].input.ExpressionAttributeValues[':pk'], 'ORG#org_1#WIDGET#wg_1')
  } finally { restore() }
})
