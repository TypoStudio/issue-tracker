// Audit issue-tracker-releases for (projectId, code) duplicates, empty codes,
// and codes containing characters that are not allowed by the new validator
// (allowed: [A-Za-z0-9._-]). Run before enabling the backend uniqueness check.
//
// Usage:
//   node scripts/audit-releases.js              # dry-run report (default)
//   node scripts/audit-releases.js --fix-empty  # rewrite empty codes to auto-<shortId>
//
// Requires the same AWS / DYNAMODB_* env as the api itself (loads api/.env).

require('dotenv').config({ path: require('path').join(__dirname, '../.env') });
const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const { DynamoDBDocumentClient, ScanCommand, UpdateCommand } = require('@aws-sdk/lib-dynamodb');

const fixEmpty = process.argv.includes('--fix-empty');

const client = new DynamoDBClient({
  region: process.env.AWS_REGION || 'us-east-1',
  ...(process.env.DYNAMODB_ENDPOINT ? { endpoint: process.env.DYNAMODB_ENDPOINT } : {}),
});
const doc = DynamoDBDocumentClient.from(client);

const RELEASES = process.env.DYNAMODB_RELEASES_TABLE || 'IssueReleases';
const CODE_RE = /^[A-Za-z0-9._-]+$/;

async function scanAll() {
  const items = [];
  let ExclusiveStartKey;
  do {
    const out = await doc.send(new ScanCommand({ TableName: RELEASES, ExclusiveStartKey }));
    items.push(...(out.Items || []));
    ExclusiveStartKey = out.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return items;
}

function shortId() {
  return Math.random().toString(36).slice(2, 8);
}

(async () => {
  const items = await scanAll();
  console.log(`scanned ${items.length} releases from ${RELEASES}`);

  const empty = [];
  const invalid = [];
  const byKey = new Map(); // `${projectId}::${code}` → release[]

  for (const r of items) {
    const code = typeof r.code === 'string' ? r.code.trim() : '';
    if (!code) { empty.push(r); continue; }
    if (!CODE_RE.test(code)) invalid.push(r);
    const key = `${r.projectId}::${code}`;
    const list = byKey.get(key) || [];
    list.push(r);
    byKey.set(key, list);
  }

  const duplicates = [...byKey.entries()].filter(([, list]) => list.length > 1);

  console.log('');
  console.log(`empty code: ${empty.length}`);
  for (const r of empty) console.log(`  - projectId=${r.projectId} id=${r.id} title=${JSON.stringify(r.title)} createdAt=${r.createdAt}`);

  console.log('');
  console.log(`invalid code (chars outside [A-Za-z0-9._-]): ${invalid.length}`);
  for (const r of invalid) console.log(`  - projectId=${r.projectId} id=${r.id} code=${JSON.stringify(r.code)} title=${JSON.stringify(r.title)}`);

  console.log('');
  console.log(`duplicate (projectId, code) groups: ${duplicates.length}`);
  for (const [key, list] of duplicates) {
    console.log(`  group ${key} (${list.length})`);
    for (const r of list) console.log(`    - id=${r.id} title=${JSON.stringify(r.title)} status=${r.status} createdAt=${r.createdAt}`);
  }

  if (fixEmpty && empty.length) {
    console.log('');
    console.log(`--fix-empty: rewriting ${empty.length} empty codes to auto-<shortId>`);
    for (const r of empty) {
      const newCode = `auto-${shortId()}`;
      await doc.send(new UpdateCommand({
        TableName: RELEASES,
        Key: { PK: r.PK, SK: r.SK },
        UpdateExpression: 'SET #c = :c',
        ExpressionAttributeNames: { '#c': 'code' },
        ExpressionAttributeValues: { ':c': newCode },
      }));
      console.log(`  fixed ${r.projectId}/${r.id} → ${newCode}`);
    }
  }

  const hasIssues = empty.length || invalid.length || duplicates.length;
  process.exit(hasIssues && !fixEmpty ? 1 : 0);
})().catch(err => { console.error(err); process.exit(2); });
