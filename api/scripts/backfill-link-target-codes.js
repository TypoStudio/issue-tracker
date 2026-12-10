// Backfills issue-link `targetCode` to match the real code of the target issue.
// Fixes legacy reverse-link records that stored the wrong code (the forward
// target's code instead of the source issue's code) — see issueLinkService.createLink.
//
// Usage:
//   node scripts/backfill-link-target-codes.js --dry-run   # report only, no writes
//   node scripts/backfill-link-target-codes.js             # apply fixes
//
// Strategy (single Scan, no per-item GetItem):
//   1. Collect every issue body (SK = `ISSUE#<uuid>`) into a code map.
//   2. For each LINK record with an internal target, compare its stored
//      targetCode to the target issue's real code; UpdateItem when they differ.
//   Orphan links (target issue not found) are reported and left untouched.

require('dotenv').config({ path: require('path').join(__dirname, '../.env') });
const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const { DynamoDBDocumentClient, ScanCommand, UpdateCommand } = require('@aws-sdk/lib-dynamodb');

const isDryRun = process.argv.includes('--dry-run');

const client = new DynamoDBClient({
  region: process.env.AWS_REGION || 'us-east-1',
  ...(process.env.DYNAMODB_ENDPOINT ? { endpoint: process.env.DYNAMODB_ENDPOINT } : {}),
});
const doc = DynamoDBDocumentClient.from(client);

const ISSUES = process.env.DYNAMODB_ISSUES_TABLE || 'IssueItems';
const ISSUE_BODY_SK_RE = /^ISSUE#[^#]+$/;

async function scanAll() {
  const items = [];
  let lastKey;
  do {
    const res = await doc.send(new ScanCommand({ TableName: ISSUES, ExclusiveStartKey: lastKey }));
    items.push(...(res.Items || []));
    lastKey = res.LastEvaluatedKey;
  } while (lastKey);
  return items;
}

async function main() {
  console.log(`[backfill-link-target-codes] table=${ISSUES} dryRun=${isDryRun}`);
  const items = await scanAll();

  // issueId → real code
  const codeById = new Map();
  for (const it of items) {
    if (it.PK && it.SK && ISSUE_BODY_SK_RE.test(it.SK) && it.id) codeById.set(it.id, it.code || null);
  }

  const links = items.filter(it => it.type === 'LINK');
  let fixed = 0, orphan = 0, ok = 0;

  for (const link of links) {
    if (!link.targetIssueId) { ok++; continue; } // external link — no target issue
    const realCode = codeById.get(link.targetIssueId);
    if (realCode === undefined) {
      orphan++;
      console.warn(`  ORPHAN  ${link.SK} → targetIssueId ${link.targetIssueId} (no issue) [targetCode=${link.targetCode ?? 'null'}]`);
      continue;
    }
    if ((link.targetCode ?? null) === (realCode ?? null)) { ok++; continue; }

    console.log(`  FIX     ${link.SK}: targetCode ${link.targetCode ?? 'null'} → ${realCode ?? 'null'}`);
    fixed++;
    if (!isDryRun) {
      await doc.send(new UpdateCommand({
        TableName: ISSUES,
        Key: { PK: link.PK, SK: link.SK },
        UpdateExpression: 'SET targetCode = :c',
        ExpressionAttributeValues: { ':c': realCode ?? null },
      }));
    }
  }

  console.log(`\nDone. links=${links.length} fixed=${fixed} ok=${ok} orphan=${orphan}${isDryRun ? ' (dry-run, no writes)' : ''}`);
}

main().catch(err => { console.error(err); process.exit(1); });
