// Migrate legacy GLOBAL config/notifications/triggers into org-scoped (V2) keys.
//
// Multi-tenant transition: the controllers now use the V2 (ORG#<orgId>#...) services, so the
// existing global-PK data is copied onto org-scoped keys.
//   config       PK=CONFIG                 → PK=ORG#<orgId>#CONFIG          (copied to every org)
//   notification PK=NOTIFY#<userId>        → PK=ORG#<orgId>#NOTIFY#<userId> (orgId derived from the notification's projectId)
//   trigger      PK=GLOBAL#TRIGGER         → PK=ORG#<orgId>#GLOBAL#TRIGGER  (derived from the trigger's projectIds[0])
//   trigger log  PK=TRIGGER#<triggerId>    → PK=ORG#<orgId>#TRIGGER#<triggerId>
//
// By default it only copies, leaving the original global records in place, which is the safe
// choice. Use --purge-global to delete the originals.
// Idempotent: a re-run overwrites the same keys.
//
// Usage:
//   node scripts/migrate-global-to-org-scope.js --dry-run
//   node scripts/migrate-global-to-org-scope.js --org-id=org_xxxxx   # fallback org when orgId cannot be derived
//   node scripts/migrate-global-to-org-scope.js
//   node scripts/migrate-global-to-org-scope.js --purge-global       # delete the global originals afterwards

require('dotenv').config({ path: require('path').join(__dirname, '../.env') });
const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const { DynamoDBDocumentClient, ScanCommand, QueryCommand, BatchWriteCommand } = require('@aws-sdk/lib-dynamodb');

const isDryRun = process.argv.includes('--dry-run');
const purgeGlobal = process.argv.includes('--purge-global');
const orgIdArg = (process.argv.find(a => a.startsWith('--org-id=')) || '').split('=')[1] || null;

const client = new DynamoDBClient({
  region: process.env.AWS_REGION || 'us-east-1',
  ...(process.env.DYNAMODB_ENDPOINT ? { endpoint: process.env.DYNAMODB_ENDPOINT } : {}),
});
const doc = DynamoDBDocumentClient.from(client);

const ORG_TABLE = process.env.DYNAMODB_ORG_TABLE || 'IssueOrg';
const CONFIG_TABLE = process.env.DYNAMODB_CONFIG_TABLE || 'IssueConfig';
const NOTIF_TABLE = process.env.DYNAMODB_NOTIFICATIONS_TABLE || 'IssueNotifications';
const ISSUES_TABLE = process.env.DYNAMODB_ISSUES_TABLE || 'IssueItems';

async function scanAll(table, params = {}) {
  const items = [];
  let lastKey;
  do {
    const p = { TableName: table, ...params };
    if (lastKey) p.ExclusiveStartKey = lastKey;
    const { Items, LastEvaluatedKey } = await doc.send(new ScanCommand(p));
    if (Items) items.push(...Items);
    lastKey = LastEvaluatedKey;
  } while (lastKey);
  return items;
}

async function batchWrite(table, requests) {
  const SIZE = 25;
  for (let i = 0; i < requests.length; i += SIZE) {
    await doc.send(new BatchWriteCommand({ RequestItems: { [table]: requests.slice(i, i + SIZE) } }));
    process.stdout.write(`\r    ${table}: ${Math.min(i + SIZE, requests.length)} / ${requests.length}`);
  }
  if (requests.length) console.log();
}

async function main() {
  console.log(isDryRun ? '[DRY RUN — no writes]\n' : `[LIVE]${purgeGlobal ? ' (purge-global)' : ''}\n`);

  // Collect the org and project metadata.
  const orgRows = await scanAll(ORG_TABLE);
  const orgIds = orgRows.filter(r => typeof r.PK === 'string' && r.SK === 'METADATA' && r.id && r.PK === `ORG#${r.id}`).map(r => r.id);
  const projectOrg = new Map(); // projectId → orgId
  for (const r of orgRows) {
    if (typeof r.PK === 'string' && r.PK.startsWith('PROJECT#') && r.SK === 'METADATA' && r.id) {
      const oid = Array.isArray(r.orgIds) && r.orgIds[0];
      if (oid) projectOrg.set(r.id, oid);
    }
  }
  if (!orgIds.length && !orgIdArg) { console.error('조직이 없습니다. --org-id 를 지정하거나 먼저 조직을 만드세요.'); process.exit(1); }
  const fallbackOrg = orgIdArg || (orgIds.length === 1 ? orgIds[0] : null);
  console.log(`조직 ${orgIds.length}개, 프로젝트 매핑 ${projectOrg.size}개, 폴백 조직: ${fallbackOrg || '(없음 — 도출 실패 시 skip)'}\n`);

  const puts = { [CONFIG_TABLE]: [], [NOTIF_TABLE]: [], [ISSUES_TABLE]: [] };
  const dels = { [CONFIG_TABLE]: [], [NOTIF_TABLE]: [], [ISSUES_TABLE]: [] };
  const skipped = [];

  // 1) config: PK=CONFIG → copied to every org.
  const cfgRows = (await scanAll(CONFIG_TABLE)).filter(r => r.PK === 'CONFIG');
  const targetOrgs = orgIds.length ? orgIds : [fallbackOrg];
  for (const row of cfgRows) {
    for (const oid of targetOrgs) {
      puts[CONFIG_TABLE].push({ PutRequest: { Item: { ...row, PK: `ORG#${oid}#CONFIG` } } });
    }
    if (purgeGlobal) dels[CONFIG_TABLE].push({ DeleteRequest: { Key: { PK: row.PK, SK: row.SK } } });
  }

  // 2) notifications: PK=NOTIFY#<userId> → orgId derived from projectId.
  const notiRows = (await scanAll(NOTIF_TABLE)).filter(r => typeof r.PK === 'string' && r.PK.startsWith('NOTIFY#'));
  for (const row of notiRows) {
    const userId = row.PK.slice('NOTIFY#'.length);
    const oid = (row.projectId && projectOrg.get(row.projectId)) || fallbackOrg;
    if (!oid) { skipped.push(`noti ${row.PK}/${row.SK} (orgId 도출 실패)`); continue; }
    puts[NOTIF_TABLE].push({ PutRequest: { Item: { ...row, PK: `ORG#${oid}#NOTIFY#${userId}`, orgId: oid } } });
    if (purgeGlobal) dels[NOTIF_TABLE].push({ DeleteRequest: { Key: { PK: row.PK, SK: row.SK } } });
  }

  // 3) triggers: PK=GLOBAL#TRIGGER (record) + PK=TRIGGER#<id> (delivery log).
  const trigRows = await scanAll(ISSUES_TABLE, {
    FilterExpression: 'PK = :g OR begins_with(PK, :t)',
    ExpressionAttributeValues: { ':g': 'GLOBAL#TRIGGER', ':t': 'TRIGGER#' },
  });
  const triggerOrg = new Map(); // triggerId → orgId (taken from the trigger record)
  for (const row of trigRows) {
    if (row.PK === 'GLOBAL#TRIGGER') {
      const triggerId = String(row.SK || '').slice('TRIGGER#'.length);
      const oid = (Array.isArray(row.projectIds) && row.projectIds.map(p => projectOrg.get(p)).find(Boolean)) || fallbackOrg;
      if (!oid) { skipped.push(`trigger ${row.SK} (orgId 도출 실패)`); continue; }
      if (triggerId) triggerOrg.set(triggerId, oid);
      puts[ISSUES_TABLE].push({ PutRequest: { Item: { ...row, PK: `ORG#${oid}#GLOBAL#TRIGGER`, orgId: oid } } });
      if (purgeGlobal) dels[ISSUES_TABLE].push({ DeleteRequest: { Key: { PK: row.PK, SK: row.SK } } });
    }
  }
  // Deliveries map to an orgId through their triggerId — triggerOrg is complete by now, since the
  // trigger records were processed first.
  for (const row of trigRows) {
    if (typeof row.PK === 'string' && row.PK.startsWith('TRIGGER#')) {
      const triggerId = row.PK.slice('TRIGGER#'.length);
      const oid = triggerOrg.get(triggerId) || fallbackOrg;
      if (!oid) { skipped.push(`delivery ${row.PK}/${row.SK} (orgId 도출 실패)`); continue; }
      puts[ISSUES_TABLE].push({ PutRequest: { Item: { ...row, PK: `ORG#${oid}#TRIGGER#${triggerId}`, orgId: oid } } });
      if (purgeGlobal) dels[ISSUES_TABLE].push({ DeleteRequest: { Key: { PK: row.PK, SK: row.SK } } });
    }
  }

  console.log('이전 계획:');
  console.log(`  config   : ${cfgRows.length}개 × ${targetOrgs.length}조직 = ${puts[CONFIG_TABLE].length} writes`);
  console.log(`  noti     : ${puts[NOTIF_TABLE].length} writes`);
  console.log(`  trigger  : ${puts[ISSUES_TABLE].length} writes`);
  console.log(`  skipped  : ${skipped.length}`);
  if (skipped.length) skipped.slice(0, 20).forEach(s => console.log(`    - ${s}`));
  if (purgeGlobal) console.log(`  purge    : config ${dels[CONFIG_TABLE].length}, noti ${dels[NOTIF_TABLE].length}, trigger ${dels[ISSUES_TABLE].length}`);
  console.log();

  if (isDryRun) { console.log('[DRY RUN] no writes performed.'); return; }

  for (const [table, reqs] of Object.entries(puts)) {
    if (reqs.length) { console.log(`Writing → ${table}`); await batchWrite(table, reqs); }
  }
  if (purgeGlobal) {
    for (const [table, reqs] of Object.entries(dels)) {
      if (reqs.length) { console.log(`Purging global → ${table}`); await batchWrite(table, reqs); }
    }
  }
  console.log('\nDone.');
}

main().catch(err => { console.error(err); process.exit(1); });
