// Removes the legacy project.webhookUrl from the database once the trigger migration is complete.
// (This step is needed because migrate-webhooks-to-triggers.js preserved the original data.)
//
// Targets:
//   - issue-tracker-org, PK=PROJECT#<id>, SK=METADATA (the individual metadata row)
//   - issue-tracker-org, PK=PROJECTS,     SK=PROJECT#<id> (the collection copy)
//   The webhookUrl attribute is REMOVEd from both.
//
// Usage:
//   node scripts/clear-project-webhook-urls.js --dry-run   # preview
//   node scripts/clear-project-webhook-urls.js             # write the changes
//
// Idempotent: rows whose webhookUrl is already empty are skipped.

require('dotenv').config({ path: require('path').join(__dirname, '../.env') });
const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const {
  DynamoDBDocumentClient,
  ScanCommand,
  UpdateCommand,
} = require('@aws-sdk/lib-dynamodb');

const isDryRun = process.argv.includes('--dry-run');

const client = new DynamoDBClient({
  region: process.env.AWS_REGION || 'us-east-1',
  ...(process.env.DYNAMODB_ENDPOINT ? { endpoint: process.env.DYNAMODB_ENDPOINT } : {}),
});
const doc = DynamoDBDocumentClient.from(client);

const ORG_TABLE = process.env.DYNAMODB_ORG_TABLE || 'issue-tracker-org';

async function scanProjectsWithWebhookUrl() {
  const items = [];
  let last;
  do {
    const res = await doc.send(new ScanCommand({
      TableName: ORG_TABLE,
      // Both the METADATA row and the collection copy — only where webhookUrl exists and is non-empty
      FilterExpression:
        '(SK = :meta OR begins_with(PK, :collPk)) AND attribute_exists(webhookUrl) AND webhookUrl <> :empty',
      ExpressionAttributeValues: {
        ':meta': 'METADATA',
        ':collPk': 'PROJECTS',
        ':empty': '',
      },
      ExclusiveStartKey: last,
    }));
    items.push(...(res.Items || []));
    last = res.LastEvaluatedKey;
  } while (last);
  return items;
}

function truncate(s, n) {
  s = String(s || '');
  return s.length > n ? s.slice(0, n) + '…' : s;
}

async function main() {
  console.log(`정리 시작 (dry-run=${isDryRun})`);
  console.log(`  ORG 테이블: ${ORG_TABLE}`);

  const items = await scanProjectsWithWebhookUrl();
  console.log(`webhookUrl 보유 레코드 ${items.length}건`);
  if (!items.length) {
    console.log('할 일이 없습니다.');
    return;
  }

  for (const it of items) {
    console.log(
      `  - PK=${it.PK} SK=${it.SK} name=${it.name || '-'} url=${truncate(it.webhookUrl, 60)} → REMOVE`
    );
    if (!isDryRun) {
      await doc.send(new UpdateCommand({
        TableName: ORG_TABLE,
        Key: { PK: it.PK, SK: it.SK },
        UpdateExpression: 'REMOVE webhookUrl',
      }));
    }
  }

  console.log(
    isDryRun
      ? '완료(dry-run). 실제 쓰기는 --dry-run 빼고 다시 실행하세요.'
      : `완료. ${items.length}건의 레코드에서 webhookUrl 제거.`
  );
}

main().catch(err => {
  console.error('정리 실패:', err);
  process.exit(1);
});
