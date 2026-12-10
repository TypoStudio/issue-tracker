// Backfill membership.userRole on legacy user records.
//
// Background: membership entries created before per-org roles (userRole) existed have no
// `userRole` field — the "legacy (field absent) membership" mentioned in the comment at
// `orgService.js:380`.
// Now that the security fix (roleMiddleware.effectiveRole) treats the active org membership's
// userRole as the source of truth for authorization, a membership without the field is demoted to
// 'user' (the lowest role), which can break existing access. This script fills the field in before
// that ships.
//
// The value written (access-preserving, idempotent):
//   m.userRole = m.userRole || user.userRole || 'user'
// In other words: an existing value is left untouched, and a missing one inherits the global
// userRole (the legacy role). That preserves today's behavior, where a global master is a master
// in every org.
// (Restricting a global master to their home org is a separate operational task.)
//
// Usage:
//   node scripts/backfill-membership-userrole.js --dry-run   # classify only
//   node scripts/backfill-membership-userrole.js             # write the changes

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
  console.log(`[backfill-membership-userrole] table=${TABLE} ${isDryRun ? '[DRY RUN]' : '[LIVE]'}\n`);
  let lastKey;
  let scanned = 0;
  let usersUpdated = 0;
  let membershipsFilled = 0;
  const samples = [];

  do {
    const res = await doc.send(new ScanCommand({ TableName: TABLE, ExclusiveStartKey: lastKey }));
    for (const u of res.Items || []) {
      scanned++;
      const id = String(u.UserID || '');
      if (isSystemId(id)) continue;
      if (!Array.isArray(u.memberships) || !u.memberships.length) continue;

      let changed = false;
      const next = u.memberships.map((m) => {
        if (m && !m.userRole) {
          changed = true;
          membershipsFilled++;
          const filled = m.userRole || u.userRole || 'user';
          if (samples.length < 15) samples.push(`${id} · org=${m.orgId} → ${filled}`);
          return { ...m, userRole: filled };
        }
        return m;
      });
      if (!changed) continue;

      usersUpdated++;
      if (!isDryRun) {
        await doc.send(new UpdateCommand({
          TableName: TABLE,
          Key: { UserID: id },
          UpdateExpression: 'SET memberships = :m',
          ExpressionAttributeValues: { ':m': next },
        }));
      }
    }
    lastKey = res.LastEvaluatedKey;
    process.stdout.write(`\r  scanned ${scanned}…`);
  } while (lastKey);

  console.log(`\n\n분류 결과:`);
  console.log(`  스캔 사용자        ${scanned}`);
  console.log(`  ${isDryRun ? '채울 예정' : '갱신된'} 사용자     ${usersUpdated}`);
  console.log(`  채운 멤버십 필드   ${membershipsFilled}`);
  if (samples.length) {
    console.log(`\n샘플:`);
    samples.forEach((s) => console.log(`  ${s}`));
  }
  if (isDryRun) console.log('\n[DRY RUN] no writes performed.');
  else console.log('\nDone.');
}

main().catch((err) => { console.error(err); process.exit(1); });
