// Migrates core data from issue-tracker-manager to 4 new tables.
// Usage: node scripts/migrate-manager-table.js [--dry-run]
//
// PK/SK routing:
//   TEAM#*            / METADATA          → ORG_TABLE
//   PROJECT#*         / METADATA          → ORG_TABLE
//   PROJECT#*         / ISSUE#*           → ISSUES_TABLE  (covers ISSUE#*#LINK#* and ISSUE#*#SUGGESTION#*)
//   PROJECT#*         / ASSIGN#*          → ISSUES_TABLE
//   PROJECT#*         / WEBHOOK#*         → ISSUES_TABLE  (Phase 2a)
//   PROJECT#*         / RELEASE#*         → RELEASES_TABLE
//   MSRC#*            / TGT#*             → ISSUES_TABLE  (Phase 2d, mention forward)
//   MENTION#*         / SRC#*             → ISSUES_TABLE  (Phase 2d, mention reverse)
//   CONFIG            / *                 → SKIPPED       (the config table is newer — avoids a regression)
//   anything else (saved views, EVENT#)   → skipped (stays in manager)

require('dotenv').config({ path: require('path').join(__dirname, '../.env') });
const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const { DynamoDBDocumentClient, ScanCommand, BatchWriteCommand } = require('@aws-sdk/lib-dynamodb');

const isDryRun = process.argv.includes('--dry-run');

const client = new DynamoDBClient({
  region: process.env.AWS_REGION || 'us-east-1',
  ...(process.env.DYNAMODB_ENDPOINT ? { endpoint: process.env.DYNAMODB_ENDPOINT } : {}),
});
const doc = DynamoDBDocumentClient.from(client);

const SOURCE   = process.env.DYNAMODB_MANAGER_TABLE   || 'issue-tracker-manager';
const ORG      = process.env.DYNAMODB_ORG_TABLE       || 'IssueOrg';
const ISSUES   = process.env.DYNAMODB_ISSUES_TABLE    || 'IssueItems';
const RELEASES = process.env.DYNAMODB_RELEASES_TABLE  || 'IssueReleases';
const CONFIG   = process.env.DYNAMODB_CONFIG_TABLE    || 'IssueConfig';

function classify({ PK, SK }) {
  if (PK.startsWith('TEAM#'))                                    return ORG;
  if (PK.startsWith('PROJECT#') && SK === 'METADATA')           return ORG;
  if (PK.startsWith('PROJECT#') && SK.startsWith('ISSUE#'))     return ISSUES; // ISSUE#, ISSUE#*#LINK#*, ISSUE#*#SUGGESTION#*
  if (PK.startsWith('PROJECT#') && SK.startsWith('ASSIGN#'))    return ISSUES;
  if (PK.startsWith('PROJECT#') && SK.startsWith('WEBHOOK#'))   return ISSUES; // Phase 2a
  if (PK.startsWith('PROJECT#') && SK.includes('#LINK#'))       return ISSUES;
  if (PK.startsWith('PROJECT#') && SK.startsWith('RELEASE#'))   return RELEASES;
  if (PK.startsWith('MSRC#'))                                    return ISSUES; // Phase 2d: mention forward
  if (PK.startsWith('MENTION#'))                                 return ISSUES; // Phase 2d: mention reverse
  // CONFIG is deliberately not routed — issue-tracker-config already holds newer data (the
  // STATUS/TYPE options). The manager table's CONFIG is a leftover from an older version, and
  // migrating it would overwrite the newer options and cause a regression.
  return null;
}

async function scanAll() {
  const items = [];
  let lastKey;
  do {
    const params = { TableName: SOURCE };
    if (lastKey) params.ExclusiveStartKey = lastKey;
    const { Items, LastEvaluatedKey } = await doc.send(new ScanCommand(params));
    if (Items) items.push(...Items);
    lastKey = LastEvaluatedKey;
    process.stdout.write(`\r  scanned ${items.length}…`);
  } while (lastKey);
  console.log();
  return items;
}

async function batchWrite(table, items) {
  const SIZE = 25;
  for (let i = 0; i < items.length; i += SIZE) {
    const batch = items.slice(i, i + SIZE).map(Item => ({ PutRequest: { Item } }));
    await doc.send(new BatchWriteCommand({ RequestItems: { [table]: batch } }));
  }
}

async function main() {
  console.log(`Source : ${SOURCE}`);
  console.log(`Targets: ${ORG}  |  ${ISSUES}  |  ${RELEASES}  |  ${CONFIG}`);
  console.log(isDryRun ? '[DRY RUN — no writes]\n' : '[LIVE — writing to DynamoDB]\n');

  const allItems = await scanAll();
  console.log(`Scanned ${allItems.length} items\n`);

  const buckets = { [ORG]: [], [ISSUES]: [], [RELEASES]: [], [CONFIG]: [], skipped: [] };
  for (const item of allItems) {
    const target = classify(item);
    (target ? buckets[target] : buckets.skipped).push(item);
  }

  console.log('Classification:');
  console.log(`  org      → ${buckets[ORG].length}`);
  console.log(`  issues   → ${buckets[ISSUES].length}`);
  console.log(`  releases → ${buckets[RELEASES].length}`);
  console.log(`  config   → ${buckets[CONFIG].length}`);
  console.log(`  skipped  → ${buckets.skipped.length} (stays in manager)`);
  if (buckets.skipped.length) {
    buckets.skipped.forEach(i => console.log(`    ${i.PK} / ${i.SK}`));
  }

  const classified = buckets[ORG].length + buckets[ISSUES].length + buckets[RELEASES].length + buckets[CONFIG].length;
  if (classified + buckets.skipped.length !== allItems.length) {
    console.error('\nCount mismatch — aborting');
    process.exit(1);
  }

  if (!isDryRun) {
    console.log('\nWriting…');
    await batchWrite(ORG,      buckets[ORG]);
    await batchWrite(ISSUES,   buckets[ISSUES]);
    await batchWrite(RELEASES, buckets[RELEASES]);
    await batchWrite(CONFIG,   buckets[CONFIG]);
    console.log('Done.');
  }

  console.log(`\nTotal: ${allItems.length} source → ${classified} migrated, ${buckets.skipped.length} skipped`);
}

main().catch(err => { console.error(err); process.exit(1); });
