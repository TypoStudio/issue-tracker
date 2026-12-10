// Fills in the search-index attributes on existing user records.
//   searchName       = name.toLowerCase()            (left unset when absent → excluded from the name index)
//   gsiNameBucket    = the first code point of searchName
//   searchEmailLocal = the lowercased local part of email before the @  (left unset when absent)
//
// Run this after creating the GSIs with setup-users-search-gsi.js. Idempotent — rows that are
// already correct are skipped.
//
// Usage:
//   node scripts/backfill-user-search-attrs.js --dry-run   # classify only
//   node scripts/backfill-user-search-attrs.js             # write the changes

require('dotenv').config({ path: require('path').join(__dirname, '../.env') });
const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const { DynamoDBDocumentClient, ScanCommand, UpdateCommand } = require('@aws-sdk/lib-dynamodb');

const isDryRun = process.argv.includes('--dry-run');
const TABLE = process.env.DYNAMODB_TABLE_NAME || 'issue-tracker-users';

const base = new DynamoDBClient({
  region: process.env.AWS_REGION || 'us-east-1',
  ...(process.env.DYNAMODB_ENDPOINT ? { endpoint: process.env.DYNAMODB_ENDPOINT } : {}),
});
const doc = DynamoDBDocumentClient.from(base);

const isSystemId = (id) =>
  id === '__healthcheck__' ||
  id.startsWith('TOKEN#') ||
  id.startsWith('IDEMP#') ||
  id.startsWith('RL#') ||
  id.startsWith('METER#');

function computeSearchAttrs({ name, email }) {
  const out = {};
  const n = String(name || '').trim().toLowerCase();
  if (n) {
    out.searchName = n;
    out.gsiNameBucket = Array.from(n)[0];
  }
  const local = String(email || '').trim().toLowerCase().split('@')[0];
  if (local) out.searchEmailLocal = local;
  return out;
}

async function main() {
  console.log(`[backfill-search] table=${TABLE} dryRun=${isDryRun}`);
  let lastKey;
  let scanned = 0;
  let updated = 0;
  let skipped = 0;
  do {
    const res = await doc.send(new ScanCommand({ TableName: TABLE, ExclusiveStartKey: lastKey }));
    for (const u of res.Items || []) {
      scanned++;
      const id = String(u.UserID || '');
      if (isSystemId(id)) { skipped++; continue; }
      const want = computeSearchAttrs({ name: u.name, email: u.email });
      // Skip when the values already match (idempotent).
      const same =
        (u.searchName || undefined) === (want.searchName || undefined) &&
        (u.gsiNameBucket || undefined) === (want.gsiNameBucket || undefined) &&
        (u.searchEmailLocal || undefined) === (want.searchEmailLocal || undefined);
      if (same) { skipped++; continue; }

      const sets = [];
      const removes = [];
      const names = {};
      const values = {};
      for (const key of ['searchName', 'gsiNameBucket', 'searchEmailLocal']) {
        if (want[key]) {
          sets.push(`#${key} = :${key}`);
          names[`#${key}`] = key;
          values[`:${key}`] = want[key];
        } else if (u[key] !== undefined) {
          removes.push(`#${key}`);
          names[`#${key}`] = key;
        }
      }
      if (!sets.length && !removes.length) { skipped++; continue; }
      const expr = (sets.length ? `SET ${sets.join(', ')}` : '') +
        (removes.length ? `${sets.length ? ' ' : ''}REMOVE ${removes.join(', ')}` : '');

      if (isDryRun) {
        console.log(`  ${id} → ${JSON.stringify(want)}`);
      } else {
        await doc.send(new UpdateCommand({
          TableName: TABLE,
          Key: { UserID: id },
          UpdateExpression: expr,
          ExpressionAttributeNames: names,
          ...(Object.keys(values).length ? { ExpressionAttributeValues: values } : {}),
        }));
      }
      updated++;
    }
    lastKey = res.LastEvaluatedKey;
  } while (lastKey);

  console.log(`[backfill-search] scanned=${scanned} ${isDryRun ? 'would-update' : 'updated'}=${updated} skipped=${skipped}`);
}

main().catch((err) => {
  console.error('[backfill-search] 실패:', err);
  process.exit(1);
});
