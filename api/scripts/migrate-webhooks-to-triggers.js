// Copies the existing chat notification webhooks — the project metadata's webhookUrl plus the
// WEBHOOK# items — into global triggers (GLOBAL#TRIGGER/TRIGGER#<id>).
// The original data (project.webhookUrl and the WEBHOOK# records) is preserved, never deleted.
//
// Usage:
//   node scripts/migrate-webhooks-to-triggers.js --dry-run   # preview
//   node scripts/migrate-webhooks-to-triggers.js              # write the changes
//
// Idempotency:
//   - triggers derived from project.webhookUrl carry a `migratedFromProjectId` marker
//   - triggers derived from a WEBHOOK# record carry a `migratedFromWebhookId` marker
//   A second run skips any source that already has one.

require('dotenv').config({ path: require('path').join(__dirname, '../.env') });
const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const {
  DynamoDBDocumentClient,
  ScanCommand,
  QueryCommand,
  PutCommand,
} = require('@aws-sdk/lib-dynamodb');
const crypto = require('crypto');

const isDryRun = process.argv.includes('--dry-run');

const client = new DynamoDBClient({
  region: process.env.AWS_REGION || 'us-east-1',
  ...(process.env.DYNAMODB_ENDPOINT ? { endpoint: process.env.DYNAMODB_ENDPOINT } : {}),
});
const doc = DynamoDBDocumentClient.from(client);

const ISSUES_TABLE = process.env.DYNAMODB_ISSUES_TABLE || 'issue-tracker-issues';
const ORG_TABLE = process.env.DYNAMODB_ORG_TABLE || 'issue-tracker-org';
const TRIGGERS_PK = 'GLOBAL#TRIGGER';

// The events that fire a project-level chat notification, taken from the call sites of
// googleChatService.notifyProject and notifyRelease.
const PROJECT_NOTIFY_EVENTS = [
  'issue.created',
  'issue.updated',
  'issue.deleted',
  'comment.added',
  'release.completed',
  'issue.linked',
  'issue.unlinked',
  'issue.unblocked',
];

async function scanProjectMetadata() {
  const items = [];
  let last;
  do {
    const res = await doc.send(new ScanCommand({
      TableName: ORG_TABLE,
      FilterExpression: 'begins_with(PK, :pk) AND SK = :sk',
      ExpressionAttributeValues: { ':pk': 'PROJECT#', ':sk': 'METADATA' },
      ExclusiveStartKey: last,
    }));
    items.push(...(res.Items || []));
    last = res.LastEvaluatedKey;
  } while (last);
  return items;
}

async function scanProjectWebhookItems() {
  const items = [];
  let last;
  do {
    const res = await doc.send(new ScanCommand({
      TableName: ISSUES_TABLE,
      FilterExpression: 'begins_with(SK, :sk) AND begins_with(PK, :pk)',
      ExpressionAttributeValues: { ':sk': 'WEBHOOK#', ':pk': 'PROJECT#' },
      ExclusiveStartKey: last,
    }));
    items.push(...(res.Items || []));
    last = res.LastEvaluatedKey;
  } while (last);
  return items;
}

async function listAllTriggers() {
  const items = [];
  let last;
  do {
    const res = await doc.send(new QueryCommand({
      TableName: ISSUES_TABLE,
      KeyConditionExpression: 'PK = :pk',
      ExpressionAttributeValues: { ':pk': TRIGGERS_PK },
      ExclusiveStartKey: last,
    }));
    items.push(...(res.Items || []));
    last = res.LastEvaluatedKey;
  } while (last);
  return items;
}

function buildTriggerFromProjectNotify(project) {
  const id = crypto.randomUUID();
  return {
    PK: TRIGGERS_PK,
    SK: `TRIGGER#${id}`,
    type: 'TRIGGER',
    id,
    name: `[migrated] ${project.name || project.id} Google Chat 알림`,
    enabled: true,
    projectIds: [project.id],
    events: PROJECT_NOTIFY_EVENTS,
    filter: null,
    delivery: {
      kind: 'notification',
      url: project.webhookUrl,
      method: 'POST',
      format: 'google-chat',
      headers: {},
      template: null,
    },
    secret: crypto.randomBytes(24).toString('hex'),
    retry: { maxAttempts: 3, backoffMs: 1000 },
    createdAt: new Date().toISOString(),
    createdBy: null,
    migratedFromProjectId: project.id,
  };
}

function buildTriggerFromWebhookItem(webhook) {
  const id = crypto.randomUUID();
  return {
    PK: TRIGGERS_PK,
    SK: `TRIGGER#${id}`,
    type: 'TRIGGER',
    id,
    name: `[migrated] ${webhook.projectId} webhook`,
    enabled: webhook.enabled !== false,
    projectIds: [webhook.projectId],
    events: Array.isArray(webhook.events) ? webhook.events : [],
    filter: null,
    delivery: {
      kind: 'webhook',
      url: webhook.url,
      method: 'POST',
      format: 'tracker-v1',
      headers: {},
      template: null,
    },
    secret: webhook.secret || crypto.randomBytes(24).toString('hex'),
    retry: { maxAttempts: 3, backoffMs: 1000 },
    createdAt: new Date().toISOString(),
    createdBy: webhook.createdBy || null,
    migratedFromWebhookId: webhook.id,
  };
}

async function main() {
  console.log(`마이그레이션 시작 (dry-run=${isDryRun})`);
  console.log(`  ORG 테이블: ${ORG_TABLE}`);
  console.log(`  ISSUES 테이블: ${ISSUES_TABLE}`);

  const [projects, webhookItems, triggers] = await Promise.all([
    scanProjectMetadata(),
    scanProjectWebhookItems(),
    listAllTriggers(),
  ]);
  const projectsWithUrl = projects.filter(p => p.webhookUrl);
  console.log(
    `프로젝트 ${projects.length}건 (그 중 webhookUrl 보유 ${projectsWithUrl.length}건), ` +
    `WEBHOOK# 항목 ${webhookItems.length}건, 기존 글로벌 trigger ${triggers.length}건`
  );

  const projectAlready = new Set(triggers.map(t => t.migratedFromProjectId).filter(Boolean));
  const webhookAlready = new Set(triggers.map(t => t.migratedFromWebhookId).filter(Boolean));

  const projectTodo = projectsWithUrl.filter(p => !projectAlready.has(p.id));
  const webhookTodo = webhookItems.filter(w => !webhookAlready.has(w.id));

  console.log(
    `복제 대상: project.webhookUrl ${projectTodo.length}건 (skip ${projectsWithUrl.length - projectTodo.length}), ` +
    `WEBHOOK# ${webhookTodo.length}건 (skip ${webhookItems.length - webhookTodo.length})`
  );

  if (!projectTodo.length && !webhookTodo.length) {
    console.log('할 일이 없습니다.');
    return;
  }

  for (const p of projectTodo) {
    const item = buildTriggerFromProjectNotify(p);
    console.log(
      `  + project=${p.id} (${p.name}) url=${truncate(p.webhookUrl, 60)} → trigger=${item.id} (google-chat)`
    );
    if (!isDryRun) {
      await doc.send(new PutCommand({ TableName: ISSUES_TABLE, Item: item }));
    }
  }
  for (const wh of webhookTodo) {
    const item = buildTriggerFromWebhookItem(wh);
    console.log(
      `  + project=${wh.projectId} webhook=${wh.id} url=${truncate(wh.url, 60)} → trigger=${item.id} (tracker-v1)`
    );
    if (!isDryRun) {
      await doc.send(new PutCommand({ TableName: ISSUES_TABLE, Item: item }));
    }
  }

  console.log(
    isDryRun
      ? '완료(dry-run). 실제 쓰기는 --dry-run 빼고 다시 실행하세요.'
      : `완료. ${projectTodo.length + webhookTodo.length}건의 글로벌 트리거가 추가되었습니다.`
  );
  console.log('기존 project.webhookUrl 필드와 WEBHOOK# 레코드는 그대로 보존됩니다.');
}

function truncate(s, n) {
  s = String(s || '');
  return s.length > n ? s.slice(0, n) + '…' : s;
}

main().catch(err => {
  console.error('마이그레이션 실패:', err);
  process.exit(1);
});
