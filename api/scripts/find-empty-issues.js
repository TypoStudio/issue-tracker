// Audit script that finds issues with an empty title or body.
//
// Scope: rows in DYNAMODB_ISSUES_TABLE whose SK starts with ISSUE# — the issue records themselves.
// (Auxiliary rows such as LINK / SUGGESTION / ASSIGN# are excluded.)
//
// What counts as empty:
//   - title       : the attribute is missing, an empty string, or whitespace only
//   - description : the attribute is missing, an empty string, or whitespace only — including
//                   bodies that contain nothing but HTML tags
//
// Usage:
//   node scripts/find-empty-issues.js                # console output
//   node scripts/find-empty-issues.js --json         # JSON output
//   node scripts/find-empty-issues.js --only=title   # only those with an empty title
//   node scripts/find-empty-issues.js --only=desc    # only those with an empty body
//
// Environment: uses DYNAMODB_ISSUES_TABLE and AWS_REGION from api/.env.

require('dotenv').config({ path: require('path').join(__dirname, '../.env') });
const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const { DynamoDBDocumentClient, ScanCommand } = require('@aws-sdk/lib-dynamodb');

const argv = process.argv.slice(2);
const asJson = argv.includes('--json');
const onlyArg = argv.find(a => a.startsWith('--only='));
const only = onlyArg ? onlyArg.split('=')[1] : 'both'; // 'title' | 'desc' | 'both'

const client = new DynamoDBClient({
  region: process.env.AWS_REGION || 'us-east-1',
  ...(process.env.DYNAMODB_ENDPOINT ? { endpoint: process.env.DYNAMODB_ENDPOINT } : {}),
});
const doc = DynamoDBDocumentClient.from(client);

const TABLE = process.env.DYNAMODB_ISSUES_TABLE || 'IssueItems';

function isEmptyText(s) {
  if (s === undefined || s === null) return true;
  const str = String(s).trim();
  if (!str) return true;
  // A body containing only HTML tags counts as empty too — RichEditor stores an empty paragraph
  // as <p></p>.
  const stripped = str.replace(/<[^>]*>/g, '').trim();
  return stripped.length === 0;
}

async function scanAll() {
  const items = [];
  let last;
  let pages = 0;
  do {
    const res = await doc.send(new ScanCommand({
      TableName: TABLE,
      FilterExpression: 'begins_with(SK, :sk) AND attribute_not_exists(linkId) AND attribute_not_exists(suggestionId)',
      ExpressionAttributeValues: { ':sk': 'ISSUE#' },
      ExclusiveStartKey: last,
    }));
    items.push(...(res.Items || []));
    last = res.LastEvaluatedKey;
    pages++;
    if (!asJson) process.stderr.write(`  scanned page ${pages}: +${res.Items?.length || 0}  (total ${items.length})\r`);
  } while (last);
  if (!asJson) process.stderr.write('\n');
  return items;
}

async function main() {
  if (!asJson) console.log(`[find-empty-issues] table=${TABLE}  only=${only}`);
  const all = await scanAll();
  // Issue records only — the auxiliary SKs were filtered above, this re-checks by attributes.
  const issues = all.filter(it => typeof it.SK === 'string' && /^ISSUE#[^#]+$/.test(it.SK));
  const empties = [];
  for (const it of issues) {
    const noTitle = isEmptyText(it.title);
    const noDesc = isEmptyText(it.description);
    const include = only === 'title' ? noTitle
                  : only === 'desc'  ? noDesc
                  : (noTitle || noDesc);
    if (!include) continue;
    empties.push({
      code: it.code || '',
      projectId: (it.PK || '').replace(/^PROJECT#/, ''),
      issueId: (it.SK || '').replace(/^ISSUE#/, ''),
      title: it.title || '',
      hasTitle: !noTitle,
      hasDescription: !noDesc,
      createdAt: it.createdAt || '',
      updatedAt: it.updatedAt || '',
    });
  }
  if (asJson) {
    console.log(JSON.stringify(empties, null, 2));
  } else {
    console.log(`\n전체 이슈 ${issues.length}건 중 빈 이슈 ${empties.length}건`);
    if (empties.length) {
      console.log('\ncode\tproject\ttitle?\tdesc?\tcreatedAt');
      console.log('----\t-------\t------\t-----\t---------');
      for (const e of empties) {
        console.log(`${e.code}\t${e.projectId.slice(0, 8)}\t${e.hasTitle ? 'O' : 'X'}\t${e.hasDescription ? 'O' : 'X'}\t${e.createdAt}`);
      }
    }
  }
}

main().catch(err => {
  console.error('실패:', err?.message || err);
  process.exit(1);
});
