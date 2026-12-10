// Backfill orgId onto legacy teams and orgIds onto legacy projects.
//
// Teams (`TEAM#<id>/METADATA`) without an orgId get assigned the target org.
// Projects (`PROJECT#<id>/METADATA`) whose orgIds is empty or missing get orgIds assigned:
//   the org of their team (post-backfill value) when teamId is set, otherwise the target org.
// Both the metadata (`*#<id>/METADATA`) and the collection keys (`TEAMS/TEAM#<id>`,
// `PROJECTS/PROJECT#<id>`) are updated together.
//
// Idempotent: entries that already have an orgId/orgIds are skipped.
//
// Usage:
//   node scripts/backfill-team-org.js --dry-run             # print the classification only
//   node scripts/backfill-team-org.js --org-id=org_xxxxx    # name the target org explicitly
//   node scripts/backfill-team-org.js                       # auto-detects when exactly one org exists

require('dotenv').config({ path: require('path').join(__dirname, '../.env') });
const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const { DynamoDBDocumentClient, ScanCommand, BatchWriteCommand } = require('@aws-sdk/lib-dynamodb');

const isDryRun = process.argv.includes('--dry-run');
const orgIdArg = (process.argv.find(a => a.startsWith('--org-id=')) || '').split('=')[1] || null;

const client = new DynamoDBClient({
  region: process.env.AWS_REGION || 'us-east-1',
  ...(process.env.DYNAMODB_ENDPOINT ? { endpoint: process.env.DYNAMODB_ENDPOINT } : {}),
});
const doc = DynamoDBDocumentClient.from(client);

const ORG = process.env.DYNAMODB_ORG_TABLE || 'issue-tracker-org';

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

// Extract the list of orgIds from the org metadata (PK=ORG#<id>, SK=METADATA).
function findOrgIds(allItems) {
  return allItems
    .filter(it => typeof it.PK === 'string' && it.SK === 'METADATA' && it.id && it.PK === `ORG#${it.id}`)
    .map(it => it.id);
}

async function main() {
  console.log(`Table : ${ORG}`);
  console.log(isDryRun ? '[DRY RUN — no writes]\n' : '[LIVE — writing to DynamoDB]\n');

  const allItems = await scanAll();
  console.log(`Scanned ${allItems.length} items\n`);

  // Decide the target org.
  const orgIds = findOrgIds(allItems);
  let targetOrgId = orgIdArg;
  if (!targetOrgId) {
    if (orgIds.length === 1) {
      targetOrgId = orgIds[0];
      console.log(`Auto-detected single org: ${targetOrgId}\n`);
    } else if (orgIds.length === 0) {
      console.error('조직이 없습니다. 먼저 조직을 생성하거나 --org-id 를 지정하세요.');
      process.exit(1);
    } else {
      console.error(`조직이 여러 개입니다(${orgIds.length}). --org-id=<id> 로 대상을 지정하세요:\n  ${orgIds.join('\n  ')}`);
      process.exit(1);
    }
  } else if (!orgIds.includes(targetOrgId)) {
    console.error(`--org-id=${targetOrgId} 가 조직 목록에 없습니다: ${orgIds.join(', ') || '(없음)'}`);
    process.exit(1);
  }

  // Collect the team metadata and build the orgId map using post-backfill values: a team without
  // an orgId counts as targetOrgId.
  const teamMetas = allItems.filter(it => typeof it.PK === 'string' && it.PK.startsWith('TEAM#') && it.SK === 'METADATA' && it.id);
  const teamOrgMap = new Map(); // teamId → orgId (post-backfill)
  for (const tm of teamMetas) teamOrgMap.set(tm.id, tm.orgId || targetOrgId);

  // 1) Teams: those without an orgId get targetOrgId. Metadata plus collection key.
  const teamWrites = [];
  for (const tm of teamMetas) {
    if (tm.orgId) continue; // already assigned
    const next = { ...tm, orgId: targetOrgId };
    teamWrites.push(next);                                              // metadata
    teamWrites.push({ ...next, PK: 'TEAMS', SK: `TEAM#${tm.id}` });     // collection
  }

  // 2) Projects: an empty or missing orgIds gets the team's orgId when there is one, otherwise
  //    targetOrgId. Metadata plus collection key.
  const projectMetas = allItems.filter(it => typeof it.PK === 'string' && it.PK.startsWith('PROJECT#') && it.SK === 'METADATA' && it.id);
  const projectWrites = [];
  for (const pj of projectMetas) {
    if (Array.isArray(pj.orgIds) && pj.orgIds.length) continue; // already assigned
    const inherited = (pj.teamId && teamOrgMap.get(pj.teamId)) || targetOrgId;
    const next = { ...pj, orgIds: [inherited] };
    projectWrites.push(next);                                              // metadata
    projectWrites.push({ ...next, PK: 'PROJECTS', SK: `PROJECT#${pj.id}` }); // collection
  }

  console.log('Classification:');
  console.log(`  teams total   ${teamMetas.length}, needing orgId    ${teamWrites.length / 2}`);
  console.log(`  projects total ${projectMetas.length}, needing orgIds ${projectWrites.length / 2}`);
  console.log(`  target org    ${targetOrgId}\n`);

  if (isDryRun) {
    const sampleT = teamWrites.filter(w => w.SK === 'METADATA').slice(0, 10);
    const sampleP = projectWrites.filter(w => w.SK === 'METADATA').slice(0, 10);
    if (sampleT.length) { console.log('teams →'); sampleT.forEach(t => console.log(`  ${t.id} (${t.name}) → orgId=${t.orgId}`)); }
    if (sampleP.length) { console.log('projects →'); sampleP.forEach(p => console.log(`  ${p.id} (${p.name}) teamId=${p.teamId || '∅'} → orgIds=[${p.orgIds.join(',')}]`)); }
    console.log('\n[DRY RUN] no writes performed.');
    return;
  }

  if (teamWrites.length) {
    console.log(`Writing ${teamWrites.length} team records (meta + collection)…`);
    await batchWrite(teamWrites);
  }
  if (projectWrites.length) {
    console.log(`Writing ${projectWrites.length} project records (meta + collection)…`);
    await batchWrite(projectWrites);
  }
  console.log('\nDone.');
}

main().catch(err => { console.error(err); process.exit(1); });
