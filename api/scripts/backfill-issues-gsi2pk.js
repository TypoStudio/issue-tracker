// Normalizes the GSI2PK on issue records so it equals the PK.
// Background: an old backfill bug stored some records' GSI2PK as
//       `PROJECT#ORG#<org>#PROJECT#<proj>` — a doubled prefix — which made lookups through the
//       GSI2-keyed indexes (ProjectCreatedAtIndex/ProjectAggIndex) miss.
//       The record's partition key (PK = ORG#<org>#PROJECT#<proj>) is exactly the correct GSI2PK
//       value, so this sets GSI2PK = PK.
//       (createIssueV2 and moveIssueToProjectV2 now also write the single projectPartitionKey
//       form, so everything stays consistent afterwards.)
//
// Non-destructive: only the GSI2PK attribute is updated; GSI2SK (`createdAt#id`) is left as-is.
//
// Usage:
//   node scripts/backfill-issues-gsi2pk.js --dry-run   # count the affected rows only
//   node scripts/backfill-issues-gsi2pk.js             # apply the update

require('dotenv').config({ path: require('path').join(__dirname, '../.env') });
const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const { DynamoDBDocumentClient, ScanCommand, UpdateCommand } = require('@aws-sdk/lib-dynamodb');

const isDryRun = process.argv.includes('--dry-run');
const TABLE = process.env.DYNAMODB_ISSUES_TABLE || 'issue-tracker-issues';
const BODY_SK = /^ISSUE#[^#]+$/;

const doc = DynamoDBDocumentClient.from(new DynamoDBClient({
  region: process.env.AWS_REGION || 'us-east-1',
  ...(process.env.DYNAMODB_ENDPOINT ? { endpoint: process.env.DYNAMODB_ENDPOINT } : {}),
}));

async function main() {
  let scanned = 0, bodies = 0, toFix = 0, fixed = 0;
  let ExclusiveStartKey;
  do {
    const res = await doc.send(new ScanCommand({
      TableName: TABLE,
      ProjectionExpression: "PK, SK, GSI2PK, GSI2SK, createdAt, id",
      ExclusiveStartKey,
    }));
    for (const it of (res.Items || [])) {
      scanned++;
      if (!BODY_SK.test(it.SK || "")) continue;
      bodies++;
      if (it.GSI2PK === it.PK) continue; // already correct
      toFix++;
      if (isDryRun) continue;
      const gsi2sk = it.GSI2SK || `${it.createdAt || new Date(0).toISOString()}#${it.id}`;
      await doc.send(new UpdateCommand({
        TableName: TABLE,
        Key: { PK: it.PK, SK: it.SK },
        UpdateExpression: "SET GSI2PK = :pk, GSI2SK = :sk",
        ExpressionAttributeValues: { ":pk": it.PK, ":sk": gsi2sk },
      }));
      fixed++;
    }
    ExclusiveStartKey = res.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  console.log(`[backfill-gsi2pk] scanned=${scanned} bodies=${bodies} needFix=${toFix} fixed=${fixed}${isDryRun ? ' (dry-run)' : ''}`);
}

main().catch(err => { console.error('backfill-gsi2pk 실패:', err?.message || err); process.exit(1); });
