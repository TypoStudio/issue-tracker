// Promote an existing user to approved=true, userRole=admin.
//
// When to use: promoting the first user to administrator right after a new environment boots.
// It is the recovery tool for older environments where signup()'s first-user auto-admin logic was
// never applied, or where a race condition left the first admin missing.
//
// Usage:
//   node api/scripts/seed-first-admin.js <userId>
//
// Requires the same AWS / DYNAMODB_* env as the api itself (loads api/.env).
// For cross-account use: AWS_PROFILE=my-profile AWS_REGION=us-east-1 \
//   DYNAMODB_TABLE_NAME=issue-tracker-users node api/scripts/seed-first-admin.js <userId>

require('dotenv').config({ path: require('path').join(__dirname, '../.env') });
const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const { DynamoDBDocumentClient, GetCommand, UpdateCommand } = require('@aws-sdk/lib-dynamodb');

const userId = process.argv[2];
if (!userId) {
  console.error('usage: node scripts/seed-first-admin.js <userId>');
  process.exit(1);
}

const TABLE = process.env.DYNAMODB_TABLE_NAME || 'issue-tracker-users';
const client = new DynamoDBClient({
  region: process.env.AWS_REGION || 'us-east-1',
  ...(process.env.DYNAMODB_ENDPOINT ? { endpoint: process.env.DYNAMODB_ENDPOINT } : {}),
});
const doc = DynamoDBDocumentClient.from(client);

(async () => {
  const { Item } = await doc.send(new GetCommand({ TableName: TABLE, Key: { UserID: userId } }));
  if (!Item) {
    console.error(`user not found: ${userId} (table=${TABLE})`);
    process.exit(2);
  }
  if (!Item.passwordHash) {
    console.error(`UserID '${userId}' is not a real user record (TOKEN#/RL#/METER#/__healthcheck__)`);
    process.exit(3);
  }

  const now = new Date().toISOString();
  const { Attributes } = await doc.send(new UpdateCommand({
    TableName: TABLE,
    Key: { UserID: userId },
    UpdateExpression: 'SET approved = :a, userRole = :r, updatedAt = :u',
    ExpressionAttributeValues: { ':a': true, ':r': 'master', ':u': now },
    ReturnValues: 'ALL_NEW',
  }));

  const { passwordHash, ...safe } = Attributes;
  console.log('promoted to admin:');
  console.log(JSON.stringify(safe, null, 2));
})().catch((err) => {
  console.error(err);
  process.exit(10);
});
