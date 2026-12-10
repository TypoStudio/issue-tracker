// Removes the legacy global triggers (PK=GLOBAL#TRIGGER) left behind when
// migrate-global-to-org-scope.js was run in copy mode, which keeps the originals.
//
// Background: triggerService.js (loadAllTriggers → triggerRepo.list) only ever queries
// PK=ORG#<orgId>#GLOBAL#TRIGGER (see triggersPK at dynamo/triggerRepo.js:28).
// So the old unprefixed PK=GLOBAL#TRIGGER records are dead data that no dispatch path reads —
// deleting them does not affect the currently active (ORG#-scoped) triggers.
//
// Safety guard: only records that carry a migratedFromProjectId or migratedFromWebhookId marker
// AND have a real ORG#<orgId>#GLOBAL#TRIGGER copy under the same id are deleted. Anything that was
// never migrated is left alone, because the original is then the only copy.
//
// Usage:
//   node scripts/purge-legacy-global-triggers.js --dry-run   # preview the targets
//   node scripts/purge-legacy-global-triggers.js             # delete them

require('dotenv').config({ path: require('path').join(__dirname, '../.env') });
const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const { DynamoDBDocumentClient, ScanCommand, QueryCommand, DeleteCommand } = require('@aws-sdk/lib-dynamodb');

const isDryRun = process.argv.includes('--dry-run');
const ISSUES_TABLE = process.env.DYNAMODB_ISSUES_TABLE || 'issue-tracker-issues';

const client = new DynamoDBClient({
  region: process.env.AWS_REGION || 'us-east-1',
  ...(process.env.DYNAMODB_ENDPOINT ? { endpoint: process.env.DYNAMODB_ENDPOINT } : {}),
});
const doc = DynamoDBDocumentClient.from(client);

async function scanAll(params) {
  const items = [];
  let last;
  do {
    const res = await doc.send(new ScanCommand({ ...params, ExclusiveStartKey: last }));
    items.push(...(res.Items || []));
    last = res.LastEvaluatedKey;
  } while (last);
  return items;
}

async function main() {
  console.log(`[purge-legacy-global-triggers] table=${ISSUES_TABLE} ${isDryRun ? '[DRY RUN]' : '[LIVE]'}\n`);

  const legacy = await scanAll({
    TableName: ISSUES_TABLE,
    FilterExpression: 'PK = :pk AND begins_with(SK, :sk)',
    ExpressionAttributeValues: { ':pk': 'GLOBAL#TRIGGER', ':sk': 'TRIGGER#' },
  });
  console.log(`레거시 전역 트리거(PK=GLOBAL#TRIGGER): ${legacy.length}건 발견\n`);

  const orgScoped = await scanAll({
    TableName: ISSUES_TABLE,
    FilterExpression: 'contains(PK, :mid) AND begins_with(SK, :sk)',
    ExpressionAttributeValues: { ':mid': '#GLOBAL#TRIGGER', ':sk': 'TRIGGER#' },
  });
  const orgScopedIds = new Set(orgScoped.map(t => t.id));

  let toDelete = 0, skipped = 0;
  for (const t of legacy) {
    const migrated = !!(t.migratedFromProjectId || t.migratedFromWebhookId);
    const hasOrgCopy = orgScopedIds.has(t.id);
    if (migrated && hasOrgCopy) {
      toDelete++;
      console.log(`  - 삭제: id=${t.id} name="${t.name}" (org 스코프 사본 존재)`);
      if (!isDryRun) {
        await doc.send(new DeleteCommand({ TableName: ISSUES_TABLE, Key: { PK: t.PK, SK: t.SK } }));
      }
    } else {
      skipped++;
      console.log(`  - 건너뜀(마이그레이션 안 됨/사본 없음): id=${t.id} name="${t.name}"`);
    }
  }

  console.log(`\n${isDryRun ? '삭제 예정' : '삭제됨'} ${toDelete}건, 건너뜀 ${skipped}건`);
  console.log(isDryRun ? '\n[DRY RUN] no writes performed.' : '\nDone.');
}

main().catch(err => { console.error(err); process.exit(1); });
