// Backfill org collection records to enable Query-based listing.
//
// Scans `issue-tracker-org` for existing TEAM/PROJECT METADATA rows and writes
// a parallel collection record:
//   PK=TEAM#<id>,    SK=METADATA   →  PK=TEAMS,    SK=TEAM#<id>
//   PK=PROJECT#<id>, SK=METADATA   →  PK=PROJECTS, SK=PROJECT#<id>
//
// Idempotent: re-running overwrites the collection rows with the same data.
//
// Usage:
//   node scripts/backfill-org-collection.js --dry-run   # print the classification only
//   node scripts/backfill-org-collection.js             # write the changes

require('dotenv').config({ path: require('path').join(__dirname, '../.env') });
const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const { DynamoDBDocumentClient, ScanCommand, BatchWriteCommand } = require('@aws-sdk/lib-dynamodb');

const isDryRun = process.argv.includes('--dry-run');

const client = new DynamoDBClient({
  region: process.env.AWS_REGION || 'us-east-1',
  ...(process.env.DYNAMODB_ENDPOINT ? { endpoint: process.env.DYNAMODB_ENDPOINT } : {}),
});
const doc = DynamoDBDocumentClient.from(client);

const ORG = process.env.DYNAMODB_ORG_TABLE || 'issue-tracker-org';

function classify({ PK, SK }) {
  if (SK !== 'METADATA') return null;
  if (PK.startsWith('TEAM#'))    return 'TEAM';
  if (PK.startsWith('PROJECT#')) return 'PROJECT';
  return null;
}

function toCollectionItem(kind, item) {
  return { ...item, PK: kind === 'TEAM' ? 'TEAMS' : 'PROJECTS', SK: `${kind}#${item.id}` };
}

async function scanAll() {
  const items = [];
  let lastKey;
  do {
    const params = { TableName: ORG };
    if (lastKey) params.ExclusiveStartKey = lastKey;
    const { Items, LastEvaluatedKey } = await doc.send(new ScanCommand(params));
    if (Items) items.push(...Items);
    lastKey = LastEvaluatedKey;
    process.stdout.write(`\r  scanned ${items.length}…`);
  } while (lastKey);
  console.log();
  return items;
}

async function batchWrite(items) {
  const SIZE = 25;
  for (let i = 0; i < items.length; i += SIZE) {
    const batch = items.slice(i, i + SIZE).map(Item => ({ PutRequest: { Item } }));
    await doc.send(new BatchWriteCommand({ RequestItems: { [ORG]: batch } }));
    process.stdout.write(`\r  written ${Math.min(i + SIZE, items.length)} / ${items.length}`);
  }
  console.log();
}

async function main() {
  console.log(`Table : ${ORG}`);
  console.log(isDryRun ? '[DRY RUN — no writes]\n' : '[LIVE — writing to DynamoDB]\n');

  const allItems = await scanAll();
  console.log(`Scanned ${allItems.length} items\n`);

  const teams = [];
  const projects = [];
  const skipped = [];
  for (const item of allItems) {
    const kind = classify(item);
    if (!kind) { skipped.push(item); continue; }
    if (!item.id) { skipped.push(item); continue; }
    // The collection records themselves (PK=TEAMS/PROJECTS) are not reprocessed.
    if (item.PK === 'TEAMS' || item.PK === 'PROJECTS') { skipped.push(item); continue; }
    (kind === 'TEAM' ? teams : projects).push(toCollectionItem(kind, item));
  }

  console.log('Classification:');
  console.log(`  TEAM    → ${teams.length}`);
  console.log(`  PROJECT → ${projects.length}`);
  console.log(`  skipped → ${skipped.length}\n`);

  if (isDryRun) {
    console.log('[DRY RUN] no writes performed.');
    return;
  }

  if (teams.length) {
    console.log(`Writing ${teams.length} team collection records…`);
    await batchWrite(teams);
  }
  if (projects.length) {
    console.log(`Writing ${projects.length} project collection records…`);
    await batchWrite(projects);
  }
  console.log('\nDone.');
}

main().catch(err => { console.error(err); process.exit(1); });
