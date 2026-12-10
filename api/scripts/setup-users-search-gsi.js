// Adds the two user-search GSIs to the issue-tracker-users table.
//   UserNameIndex       : HASH=gsiNameBucket (first letter of the name), RANGE=searchName
//                         (lowercased name) → exact and prefix search
//   UserEmailLocalIndex : HASH=searchEmailLocal (lowercased local part before the @) → exact search
//   Projection : ALL, so results can be serialized straight through buildPublicUser
//
// Usage:
//   node scripts/setup-users-search-gsi.js --dry-run   # print the plan only
//   node scripts/setup-users-search-gsi.js             # create the GSIs
//
// Notes:
//   - DynamoDB allows only one GSI per UpdateTable call, so each index is created after waiting
//     for the previous one to become ACTIVE.
//   - Existing user records have no gsiNameBucket/searchName/searchEmailLocal attributes, so they
//     do not enter the indexes automatically. Always run backfill-user-search-attrs.js afterwards.
//   - New environments (ops/scripts/init-local.sh) already include the GSIs at table creation, so this
//     script is unnecessary there.

require('dotenv').config({ path: require('path').join(__dirname, '../.env') });
const {
  DynamoDBClient,
  UpdateTableCommand,
  DescribeTableCommand,
} = require('@aws-sdk/client-dynamodb');

const isDryRun = process.argv.includes('--dry-run');
const TABLE = process.env.DYNAMODB_TABLE_NAME || 'issue-tracker-users';

const client = new DynamoDBClient({
  region: process.env.AWS_REGION || 'us-east-1',
  ...(process.env.DYNAMODB_ENDPOINT ? { endpoint: process.env.DYNAMODB_ENDPOINT } : {}),
});

const INDEXES = [
  {
    name: 'UserNameIndex',
    attrs: [
      { AttributeName: 'gsiNameBucket', AttributeType: 'S' },
      { AttributeName: 'searchName', AttributeType: 'S' },
    ],
    keySchema: [
      { AttributeName: 'gsiNameBucket', KeyType: 'HASH' },
      { AttributeName: 'searchName', KeyType: 'RANGE' },
    ],
  },
  {
    name: 'UserEmailLocalIndex',
    attrs: [{ AttributeName: 'searchEmailLocal', AttributeType: 'S' }],
    keySchema: [{ AttributeName: 'searchEmailLocal', KeyType: 'HASH' }],
  },
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function describe() {
  const out = await client.send(new DescribeTableCommand({ TableName: TABLE }));
  return out.Table;
}

// Wait until the table and every GSI reach an ACTIVE/usable state.
async function waitActive() {
  for (;;) {
    const t = await describe();
    const gsiBusy = (t.GlobalSecondaryIndexes || []).some((g) => g.IndexStatus !== 'ACTIVE');
    if (t.TableStatus === 'ACTIVE' && !gsiBusy) return t;
    process.stdout.write('.');
    await sleep(3000);
  }
}

async function ensureIndex(idx) {
  const t = await describe();
  const exists = (t.GlobalSecondaryIndexes || []).find((g) => g.IndexName === idx.name);
  if (exists) {
    console.log(`[users-gsi] '${idx.name}' 이미 존재. status=${exists.IndexStatus}`);
    return;
  }
  const params = {
    TableName: TABLE,
    AttributeDefinitions: idx.attrs,
    GlobalSecondaryIndexUpdates: [
      {
        Create: {
          IndexName: idx.name,
          KeySchema: idx.keySchema,
          Projection: { ProjectionType: 'ALL' },
        },
      },
    ],
  };
  if (isDryRun) {
    console.log(`[users-gsi] --dry-run, '${idx.name}' 생성 예정:`);
    console.log(JSON.stringify(params, null, 2));
    return;
  }
  console.log(`[users-gsi] '${idx.name}' 생성 중...`);
  await client.send(new UpdateTableCommand(params));
  process.stdout.write('  ACTIVE 대기 ');
  await waitActive();
  console.log(' done');
}

async function main() {
  console.log(`[users-gsi] table=${TABLE} dryRun=${isDryRun}`);
  for (const idx of INDEXES) {
    await ensureIndex(idx);
  }
  console.log('[users-gsi] 완료. 이어서 backfill-user-search-attrs.js 를 실행하세요.');
}

main().catch((err) => {
  console.error('[users-gsi] 실패:', err);
  process.exit(1);
});
