// Creates the lightweight aggregation GSI (OrgAggIndex) on the issue-tracker-issues table.
// HASH : orgId
// SK   : GSI2SK = `<createdAtISO>#<id>`
// Projection : INCLUDE, the aggregation fields only — a sparse index covering just the issue
//              records themselves (items carrying both orgId and GSI2SK).
//
// Purpose: serve the dashboard, sidebar and tag aggregations from a single org-wide Query instead
//          of fanning out per project, scanning only small items — which makes it fast.
//
// Issue records already carry orgId and GSI2SK, so DynamoDB backfills the index automatically —
// no separate data backfill is needed.
// (In environments where GSI2SK used to be empty, normalize GSI2PK/GSI2SK first with
// backfill-issues-gsi2pk.js.)
//
// Usage:
//   node scripts/setup-issues-gsi-agg.js --dry-run
//   node scripts/setup-issues-gsi-agg.js

require('dotenv').config({ path: require('path').join(__dirname, '../.env') });
const { DynamoDBClient, UpdateTableCommand, DescribeTableCommand } = require('@aws-sdk/client-dynamodb');

const isDryRun = process.argv.includes('--dry-run');
const TABLE = process.env.DYNAMODB_ISSUES_TABLE || 'issue-tracker-issues';
const INDEX_NAME = 'OrgAggIndex';
const NON_KEY = ['id', 'code', 'title', 'projectId', 'status', 'priority', 'type', 'assigneeId', 'assigneeIds', 'createdAt', 'endDate', 'startDate', 'releaseId', 'parentId', 'tags'];

const client = new DynamoDBClient({
  region: process.env.AWS_REGION || 'us-east-1',
  ...(process.env.DYNAMODB_ENDPOINT ? { endpoint: process.env.DYNAMODB_ENDPOINT } : {}),
});

async function main() {
  const desc = await client.send(new DescribeTableCommand({ TableName: TABLE }));
  const existing = (desc.Table.GlobalSecondaryIndexes || []).find(g => g.IndexName === INDEX_NAME);
  if (existing) {
    console.log(`[setup-gsi-agg] '${INDEX_NAME}' 이미 존재. status=${existing.IndexStatus}, items=${existing.ItemCount}`);
    return;
  }

  const params = {
    TableName: TABLE,
    AttributeDefinitions: [
      { AttributeName: 'orgId', AttributeType: 'S' },
      { AttributeName: 'GSI2SK', AttributeType: 'S' },
    ],
    GlobalSecondaryIndexUpdates: [
      {
        Create: {
          IndexName: INDEX_NAME,
          KeySchema: [
            { AttributeName: 'orgId', KeyType: 'HASH' },
            { AttributeName: 'GSI2SK', KeyType: 'RANGE' },
          ],
          Projection: { ProjectionType: 'INCLUDE', NonKeyAttributes: NON_KEY },
        },
      },
    ],
  };

  if (isDryRun) {
    console.log('[setup-gsi-agg] --dry-run, 다음 파라미터로 GSI 를 생성할 예정:');
    console.log(JSON.stringify(params, null, 2));
    return;
  }

  console.log(`[setup-gsi-agg] '${INDEX_NAME}' 생성 요청...`);
  await client.send(new UpdateTableCommand(params));
  console.log(`[setup-gsi-agg] 요청 완료. DynamoDB 가 비동기로 backfill(본체에 orgId/GSI2SK 가 이미 있어 자동 반영).`);
  console.log(`[setup-gsi-agg] 상태 확인: aws dynamodb describe-table --table-name ${TABLE} --query 'Table.GlobalSecondaryIndexes[?IndexName==\\\`${INDEX_NAME}\\\`].IndexStatus'`);
}

main().catch(err => {
  console.error('setup-gsi-agg 실패:', err?.message || err);
  process.exit(1);
});
