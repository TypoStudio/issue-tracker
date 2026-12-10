// Backfill emailNotify=true for users who never set the preference.
//
// Background: emailNotify is an opt-in field defaulting to false. Accounts that never turned it on
// from their profile have no such field in the database at all, so no email notification is sent
// (the gate in notificationService.js maybeSendIssueEmail). This script sets true only on accounts
// that have never set the field. Accounts where the user explicitly turned it off (false) and
// withdrawn accounts are left untouched. Idempotent.
//
// Usage:
//   node scripts/backfill-email-notify-optin.js --dry-run   # classify only
//   node scripts/backfill-email-notify-optin.js             # write the changes

require('dotenv').config({ path: require('path').join(__dirname, '../.env') });
const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const { DynamoDBDocumentClient, ScanCommand, UpdateCommand } = require('@aws-sdk/lib-dynamodb');

const isDryRun = process.argv.includes('--dry-run');
const TABLE = process.env.DYNAMODB_TABLE_NAME || 'issue-tracker-users';

const client = new DynamoDBClient({
  region: process.env.AWS_REGION || 'us-east-1',
  ...(process.env.DYNAMODB_ENDPOINT ? { endpoint: process.env.DYNAMODB_ENDPOINT } : {}),
});
const doc = DynamoDBDocumentClient.from(client);

const isSystemId = (id) =>
  id === '__healthcheck__' ||
  id.startsWith('TOKEN#') ||
  id.startsWith('IDEMP#') ||
  id.startsWith('RL#') ||
  id.startsWith('METER#') ||
  id.startsWith('INVITE#') ||
  id.startsWith('DEVICE#');

async function main() {
  console.log(`[backfill-email-notify-optin] table=${TABLE} ${isDryRun ? '[DRY RUN]' : '[LIVE]'}\n`);
  let lastKey;
  let scanned = 0;
  let skippedWithdrawn = 0;
  let skippedAlreadySet = 0;
  let usersUpdated = 0;
  const samples = [];

  do {
    const res = await doc.send(new ScanCommand({ TableName: TABLE, ExclusiveStartKey: lastKey }));
    for (const u of res.Items || []) {
      scanned++;
      const id = String(u.UserID || '');
      if (isSystemId(id)) continue;
      if (u.withdrawn) { skippedWithdrawn++; continue; }
      if (u.emailNotify !== undefined) { skippedAlreadySet++; continue; }

      usersUpdated++;
      if (samples.length < 15) samples.push(`${id} (${u.email || u.name || '?'})`);
      if (!isDryRun) {
        await doc.send(new UpdateCommand({
          TableName: TABLE,
          Key: { UserID: id },
          UpdateExpression: 'SET emailNotify = :v',
          ExpressionAttributeValues: { ':v': true },
        }));
      }
    }
    lastKey = res.LastEvaluatedKey;
    process.stdout.write(`\r  scanned ${scanned}…`);
  } while (lastKey);

  console.log(`\n\n분류 결과:`);
  console.log(`  스캔 사용자              ${scanned}`);
  console.log(`  제외(탈퇴)               ${skippedWithdrawn}`);
  console.log(`  제외(이미 설정됨)         ${skippedAlreadySet}`);
  console.log(`  ${isDryRun ? '켤 예정' : '켠'} 사용자 (emailNotify=true) ${usersUpdated}`);
  if (samples.length) {
    console.log(`\n샘플:`);
    samples.forEach((s) => console.log(`  ${s}`));
  }
  if (isDryRun) console.log('\n[DRY RUN] no writes performed.');
  else console.log('\nDone.');
}

main().catch((err) => { console.error(err); process.exit(1); });
