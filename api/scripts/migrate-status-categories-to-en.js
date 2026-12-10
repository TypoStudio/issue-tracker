#!/usr/bin/env node
// Migrates the category field of the status options from Korean to English.
// Target table: issue-tracker-config (DYNAMODB_CONFIG_TABLE)
// Target items: PK = "CONFIG", SK begins_with "STATUS#"
//
// Usage:
//   node scripts/migrate-status-categories-to-en.js --dry-run
//   node scripts/migrate-status-categories-to-en.js
//
// Environment: api/.env (or exported) — AWS_REGION, DYNAMODB_CONFIG_TABLE and AWS credentials

require('dotenv').config({ path: require('path').resolve(__dirname, '../.env') });

const { ScanCommand, UpdateCommand } = require('@aws-sdk/lib-dynamodb');
const docClient = require('../src/config/dynamodb');

const CONFIG_TABLE = process.env.DYNAMODB_CONFIG_TABLE || 'IssueConfig';

const MAP = {
  '할일':   'todo',
  '진행중': 'doing',
  '완료':   'done',
  '기타':   'other',
};

const dryRun = process.argv.includes('--dry-run');

async function scanAllStatusItems() {
  const items = [];
  let lastKey;
  do {
    const out = await docClient.send(new ScanCommand({
      TableName: CONFIG_TABLE,
      FilterExpression: '#pk = :pk AND begins_with(#sk, :sk)',
      ExpressionAttributeNames: { '#pk': 'PK', '#sk': 'SK' },
      ExpressionAttributeValues: { ':pk': 'CONFIG', ':sk': 'STATUS#' },
      ExclusiveStartKey: lastKey,
    }));
    items.push(...(out.Items || []));
    lastKey = out.LastEvaluatedKey;
  } while (lastKey);
  return items;
}

async function main() {
  console.log(`[migrate-status-categories] table=${CONFIG_TABLE}  dryRun=${dryRun}`);
  const items = await scanAllStatusItems();
  console.log(`scanned: ${items.length} status items`);

  let changed = 0;
  let unchanged = 0;
  let unknown = 0;

  for (const item of items) {
    const cur = item.category;
    if (!cur) { unchanged++; continue; }
    const next = MAP[cur];
    if (!next) {
      // Already English, or a value with no mapping — leave it alone
      if (['todo', 'doing', 'done', 'other'].includes(cur)) unchanged++;
      else { unknown++; console.log(`  [unknown] ${item.SK}: category="${cur}" (그대로 둠)`); }
      continue;
    }
    console.log(`  ${dryRun ? '[dry]' : '[update]'} ${item.SK}: "${cur}" → "${next}"`);
    changed++;
    if (!dryRun) {
      await docClient.send(new UpdateCommand({
        TableName: CONFIG_TABLE,
        Key: { PK: item.PK, SK: item.SK },
        UpdateExpression: 'SET #c = :next',
        ExpressionAttributeNames: { '#c': 'category' },
        ExpressionAttributeValues: { ':next': next },
      }));
    }
  }

  console.log('');
  console.log(`changed:   ${changed}${dryRun ? ' (dry-run — no writes)' : ''}`);
  console.log(`unchanged: ${unchanged}`);
  console.log(`unknown:   ${unknown}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
