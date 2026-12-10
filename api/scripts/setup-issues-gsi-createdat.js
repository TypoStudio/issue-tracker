// Creates GSI2 (ProjectCreatedAtIndex) on the issue-tracker-issues table.
// PK : GSI2PK = `PROJECT#<projectId>`
// SK : GSI2SK = `<createdAtISO>#<id>`
// Projection : ALL
//
// Purpose: server-side DynamoDB pagination of the issue list ordered by createdAt.
//
// Usage:
//   node scripts/setup-issues-gsi-createdat.js --dry-run   # print the plan only
//   node scripts/setup-issues-gsi-createdat.js             # create the GSI
//
// Notes:
//   - Adding a GSI is non-destructive, and DynamoDB backfills it asynchronously.
//   - IndexStatus is CREATING right after creation and only becomes ACTIVE once backfilling ends.
//   - Existing items have no GSI2PK / GSI2SK attributes, so they do not enter the GSI on their own.
//     A separate backfill is required to populate those attributes on existing issues (not needed
//     in a fresh environment, which has no data).

require('dotenv').config({ path: require('path').join(__dirname, '../.env') });
const { DynamoDBClient, UpdateTableCommand, DescribeTableCommand } = require('@aws-sdk/client-dynamodb');

const isDryRun = process.argv.includes('--dry-run');
const TABLE = process.env.DYNAMODB_ISSUES_TABLE || 'issue-tracker-issues';
const INDEX_NAME = 'ProjectCreatedAtIndex';

const client = new DynamoDBClient({
  region: process.env.AWS_REGION || 'us-east-1',
  ...(process.env.DYNAMODB_ENDPOINT ? { endpoint: process.env.DYNAMODB_ENDPOINT } : {}),
});

async function main() {
  const desc = await client.send(new DescribeTableCommand({ TableName: TABLE }));
  const existing = (desc.Table.GlobalSecondaryIndexes || []).find(g => g.IndexName === INDEX_NAME);
  if (existing) {
    console.log(`[setup-gsi] '${INDEX_NAME}' 이미 존재. status=${existing.IndexStatus}, items=${existing.ItemCount}`);
    return;
  }

  const params = {
    TableName: TABLE,
    AttributeDefinitions: [
      { AttributeName: 'GSI2PK', AttributeType: 'S' },
      { AttributeName: 'GSI2SK', AttributeType: 'S' },
    ],
    GlobalSecondaryIndexUpdates: [
      {
        Create: {
          IndexName: INDEX_NAME,
          KeySchema: [
            { AttributeName: 'GSI2PK', KeyType: 'HASH' },
            { AttributeName: 'GSI2SK', KeyType: 'RANGE' },
          ],
          Projection: { ProjectionType: 'ALL' },
          // Omit ProvisionedThroughput when BillingMode is PAY_PER_REQUEST.
        },
      },
    ],
  };

  if (isDryRun) {
    console.log('[setup-gsi] --dry-run, 다음 파라미터로 GSI 를 생성할 예정:');
    console.log(JSON.stringify(params, null, 2));
    return;
  }

  console.log(`[setup-gsi] '${INDEX_NAME}' 생성 요청...`);
  await client.send(new UpdateTableCommand(params));
  console.log(`[setup-gsi] 요청 완료. DynamoDB 가 비동기로 backfill 합니다.`);
  console.log(`[setup-gsi] 상태 확인: aws dynamodb describe-table --table-name ${TABLE} --query 'Table.GlobalSecondaryIndexes[?IndexName=\\\`${INDEX_NAME}\\\`].IndexStatus'`);
  console.log(`[setup-gsi] 기존 이슈가 있다면 GSI2PK/GSI2SK 속성을 backfill 해야 인덱스에 반영됩니다.`);
}

main().catch(err => {
  console.error('setup-gsi 실패:', err?.message || err);
  process.exit(1);
});
