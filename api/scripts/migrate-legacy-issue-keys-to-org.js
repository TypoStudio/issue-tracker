// Re-keys legacy items (those without an orgId) onto ORG#<orgId># prefixed keys.
//
// Background: introducing the repository abstraction (org-scoped keys) changed the storage keys.
//   issues/releases/activity: PROJECT#<projectId> → ORG#<orgId>#PROJECT#<projectId>
//   notifications:           NOTIFY#<userId>      → ORG#<orgId>#NOTIFY#<userId>
//   The new code cannot read legacy data (no prefix, no orgId), so it disappears from the UI.
//
// Only the legacy PK prefixes listed per target get `ORG#<orgId>#` prepended; every other key is
// left strictly untouched.
//   - issues: PROJECT# (the issue itself plus ASSIGN#/LINK#/SUGGESTION#/WEBHOOK#). USER# audit
//     logs and the like are excluded.
//   - For the issue row itself (SK=ISSUE#<id>), missing assignee/aggregation GSI keys are filled
//     in (GSI1PK/GSI1SK/GSI2PK/GSI2SK).
//   - releases/activity: PROJECT# (RELEASE#/EVENT#). USER#<email> AUDIT logs are excluded.
//   - notifications: NOTIFY#.
// GSI1PK/GSI2PK get the same prefix unless they already start with ORG#.
// Non-destructive: an item is skipped when the target ORG# key already exists
//         (ConditionExpression attribute_not_exists(PK)).
//         The legacy originals are not deleted — duplicates remain, to be cleaned up separately
//         after verification.
// Idempotent (safe to re-run). Supports --dry-run, --org-id=<id> and
// --tables=issues,releases,activity,notifications.
//
// Usage (production example):
//   set -a; . deploy.prod.env; set +a
//   node scripts/migrate-legacy-issue-keys-to-org.js --dry-run
//   node scripts/migrate-legacy-issue-keys-to-org.js --org-id=org_xxxxx
//   node scripts/migrate-legacy-issue-keys-to-org.js --tables=notifications

require('dotenv').config({ path: require('path').join(__dirname, '../.env') });
const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const {
  DynamoDBDocumentClient, ScanCommand, PutCommand,
} = require('@aws-sdk/lib-dynamodb');

const isDryRun = process.argv.includes('--dry-run');
const orgIdArg = (process.argv.find(a => a.startsWith('--org-id=')) || '').split('=')[1] || null;
const tablesArg = (process.argv.find(a => a.startsWith('--tables=')) || '').split('=')[1] || null;
const onlyTables = tablesArg ? new Set(tablesArg.split(',').map(s => s.trim()).filter(Boolean)) : null;

const client = new DynamoDBClient({
  region: process.env.AWS_REGION || 'us-east-1',
  ...(process.env.DYNAMODB_ENDPOINT ? { endpoint: process.env.DYNAMODB_ENDPOINT } : {}),
});
const doc = DynamoDBDocumentClient.from(client);

// Defaults to the production Lambda table names (as in serverless.yml); override them via env.
const ORG_TABLE = process.env.DYNAMODB_ORG_TABLE || 'issue-tracker-org';

// Targets: key=label, table=table name, prefix=the legacy PK prefix to re-key, issueBody=whether
// to fill in the issue row's GSI keys.
const TARGETS = [
  { key: 'issues', table: process.env.DYNAMODB_ISSUES_TABLE || 'issue-tracker-issues', prefix: 'PROJECT#', issueBody: true },
  { key: 'releases', table: process.env.DYNAMODB_RELEASES_TABLE || 'issue-tracker-releases', prefix: 'PROJECT#' },
  { key: 'activity', table: process.env.DYNAMODB_ACTIVITY_TABLE || 'issue-tracker-activity', prefix: 'PROJECT#' },
  { key: 'notifications', table: process.env.DYNAMODB_NOTIFICATIONS_TABLE || 'issue-tracker-notifications', prefix: 'NOTIFY#' },
];

async function scanAll(table) {
  const items = [];
  let lastKey;
  do {
    const { Items, LastEvaluatedKey } = await doc.send(new ScanCommand({
      TableName: table, ...(lastKey ? { ExclusiveStartKey: lastKey } : {}),
    }));
    if (Items) items.push(...Items);
    lastKey = LastEvaluatedKey;
    process.stdout.write(`\r  [${table}] scanned ${items.length}…`);
  } while (lastKey);
  console.log();
  return items;
}

function findOrgIds(orgItems) {
  const ids = new Set();
  for (const it of orgItems) {
    const pk = String(it.PK || '');
    if (it.SK !== 'METADATA' || !pk.startsWith('ORG#')) continue;
    const id = pk.slice('ORG#'.length);
    // Org metadata (PK=ORG#<id>) only — nested keys such as TEAM#/PROJECT#/TRIGGER are excluded.
    if (id && !id.includes('#')) ids.add(id);
  }
  return [...ids];
}

const isIssueBody = (sk) => /^ISSUE#[^#]+$/.test(String(sk || ''));

// Legacy item → org-scoped item. Returns null (skip) when the key already starts with ORG#.
function reKey(item, org, { issueBody }) {
  const pk = item.PK;
  if (typeof pk !== 'string' || !pk || pk.startsWith('ORG#')) return null;
  const out = { ...item, PK: `ORG#${org}#${pk}`, orgId: org };
  for (const g of ['GSI1PK', 'GSI2PK']) {
    if (typeof out[g] === 'string' && out[g] && !out[g].startsWith('ORG#')) {
      out[g] = `ORG#${org}#${out[g]}`;
    }
  }
  // The issue row: fill in the assignee and aggregation GSI keys. Lists resolve through the PK,
  // but these back the assignee filter and the dashboard aggregations.
  if (issueBody && isIssueBody(out.SK)) {
    if (!out.GSI1SK) out.GSI1SK = out.SK;                       // ISSUE#<id>
    if (!out.GSI1PK && out.assigneeId) out.GSI1PK = `ORG#${org}#ASSIGNEE#${out.assigneeId}`;
    if (!out.GSI2PK) out.GSI2PK = out.PK;                       // = ORG#<org>#PROJECT#<pid>
    if (!out.GSI2SK) out.GSI2SK = `${out.createdAt || ''}#${out.id || ''}`;
  }
  return out;
}

async function migrateTable(target, org) {
  const { table, prefix, issueBody } = target;
  const items = await scanAll(table);
  const legacy = items.filter(it => typeof it.PK === 'string' && it.PK.startsWith(prefix));
  console.log(`  [${table}] total ${items.length}, legacy(${prefix}) ${legacy.length}`);
  if (isDryRun) {
    legacy.slice(0, 4).forEach(i => console.log(`    e.g. ${i.PK} | ${i.SK}`));
    return { table, legacy: legacy.length, created: 0, skipped: 0, errors: 0 };
  }
  let created = 0, skipped = 0, errors = 0;
  for (const it of legacy) {
    const next = reKey(it, org, { issueBody });
    if (!next) { skipped++; continue; }
    try {
      await doc.send(new PutCommand({
        TableName: table, Item: next,
        ConditionExpression: 'attribute_not_exists(PK)', // never overwrite an existing item
      }));
      created++;
    } catch (e) {
      if (e && e.name === 'ConditionalCheckFailedException') skipped++;
      else { errors++; console.error(`\n  put 실패 ${next.PK} | ${next.SK}:`, e.message); }
    }
    if ((created + skipped) % 200 === 0) process.stdout.write(`\r  [${table}] created ${created}, skipped ${skipped}`);
  }
  console.log(`\r  [${table}] created ${created}, skipped(existing) ${skipped}, errors ${errors}`);
  return { table, legacy: legacy.length, created, skipped, errors };
}

(async () => {
  const targets = TARGETS.filter(t => !onlyTables || onlyTables.has(t.key));
  console.log(`Targets: ${targets.map(t => `${t.key}=${t.table}`).join(' ')}  org=${ORG_TABLE}`);
  console.log(isDryRun ? '[DRY RUN — no writes]\n' : '[LIVE — writing]\n');

  const orgItems = await scanAll(ORG_TABLE);
  const orgIds = findOrgIds(orgItems);
  let org = orgIdArg;
  if (!org) {
    if (orgIds.length === 1) { org = orgIds[0]; console.log(`Auto-detected single org: ${org}\n`); }
    else { console.error(`조직이 ${orgIds.length}개. --org-id=<id> 로 지정:\n  ${orgIds.join('\n  ')}`); process.exit(1); }
  } else if (!orgIds.includes(org)) {
    console.error(`--org-id=${org} 가 조직 목록에 없음: ${orgIds.join(', ') || '(없음)'}`); process.exit(1);
  }

  const results = [];
  for (const t of targets) results.push(await migrateTable(t, org));

  console.log('\n=== summary ===');
  for (const r of results) {
    console.log(`  ${r.table}: legacy ${r.legacy}` + (isDryRun ? '' : ` → created ${r.created}, skipped ${r.skipped}, errors ${r.errors || 0}`));
  }
  if (isDryRun) console.log('\n[DRY RUN] no writes performed.');
})().catch(e => { console.error(e); process.exit(1); });
