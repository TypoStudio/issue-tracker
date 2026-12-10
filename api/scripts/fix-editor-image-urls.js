// Rewrites the expired presigned editor-image URLs baked into issue bodies (description) and
// comments (comments[].content) as static public URLs.
//
// Background: generateEditorImageUrl used to store a presigned GET URL — signed with temporary STS
// credentials — directly in the body, so once the STS session expired (~1 hour) the image broke
// with InvalidToken.
// After make-editor-images-public.js opens up the prefix, this script normalizes the existing body
// links to static URLs without a query string.
//
// Rewrite rule: https://<host>.amazonaws.com/upload/editor-images/<...>?<presign query>
//        →  https://<BUCKET>.s3.<REGION>.amazonaws.com/upload/editor-images/<...>
//
// Usage:
//   node scripts/fix-editor-image-urls.js --dry-run   # print the rows that would change
//   node scripts/fix-editor-image-urls.js             # write the changes

require('dotenv').config({ path: require('path').join(__dirname, '../.env') });
const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const { DynamoDBDocumentClient, ScanCommand, UpdateCommand } = require('@aws-sdk/lib-dynamodb');

const isDryRun = process.argv.includes('--dry-run');

const BUCKET = process.env.UPLOAD_BUCKET || 'issue-tracker-upload-files';
const REGION = process.env.S3_REGION || process.env.AWS_REGION || 'us-east-1';
const ISSUES = process.env.DYNAMODB_ISSUES_TABLE || 'IssueItems';

const client = new DynamoDBClient({
  region: process.env.AWS_REGION || REGION,
  ...(process.env.DYNAMODB_ENDPOINT ? { endpoint: process.env.DYNAMODB_ENDPOINT } : {}),
});
const doc = DynamoDBDocumentClient.from(client);

const STATIC_HOST = `${BUCKET}.s3.${REGION}.amazonaws.com`;
// Captures editor-images keys on an amazonaws.com host and drops the presign query string that
// follows.
const RE = /https:\/\/[^"'\s)]*amazonaws\.com\/(upload\/editor-images\/[^"'\s?)]+)(?:\?[^"'\s)]*)?/g;

function rewrite(text) {
  if (typeof text !== 'string' || !text.includes('editor-images')) return { text, changed: false };
  let changed = false;
  const out = text.replace(RE, (_m, path) => {
    changed = true;
    return `https://${STATIC_HOST}/${path}`;
  });
  return { text: out, changed };
}

async function* scanIssues() {
  let lastKey;
  do {
    const params = {
      TableName: ISSUES,
      FilterExpression: 'begins_with(SK, :p)',
      ExpressionAttributeValues: { ':p': 'ISSUE#' },
    };
    if (lastKey) params.ExclusiveStartKey = lastKey;
    const { Items, LastEvaluatedKey } = await doc.send(new ScanCommand(params));
    for (const it of Items || []) yield it;
    lastKey = LastEvaluatedKey;
  } while (lastKey);
}

async function main() {
  console.log(`Table  : ${ISSUES}`);
  console.log(`Target : ${STATIC_HOST}/upload/editor-images/...`);
  console.log(isDryRun ? '[DRY-RUN]\n' : '');

  let scanned = 0, updated = 0, descHits = 0, commentHits = 0;

  for await (const item of scanIssues()) {
    // Issue records only — auxiliary rows such as links, suggestions and mentions are excluded.
    if (!/^ISSUE#[^#]+$/.test(item.SK)) continue;
    scanned++;

    const updates = {};

    const d = rewrite(item.description);
    if (d.changed) { updates.description = d.text; descHits++; }

    if (Array.isArray(item.comments)) {
      let cChanged = false;
      const comments = item.comments.map(c => {
        const r = rewrite(c && c.content);
        if (r.changed) { cChanged = true; commentHits++; return { ...c, content: r.text }; }
        return c;
      });
      if (cChanged) updates.comments = comments;
    }

    if (!Object.keys(updates).length) continue;
    updated++;
    console.log(`  ${item.code || item.id}  [${Object.keys(updates).join(', ')}]`);

    if (isDryRun) continue;

    const names = {}, values = {};
    const sets = Object.keys(updates).map((k, i) => {
      names[`#k${i}`] = k; values[`:v${i}`] = updates[k];
      return `#k${i} = :v${i}`;
    });
    await doc.send(new UpdateCommand({
      TableName: ISSUES,
      Key: { PK: item.PK, SK: item.SK },
      UpdateExpression: 'SET ' + sets.join(', '),
      ExpressionAttributeNames: names,
      ExpressionAttributeValues: values,
    }));
  }

  console.log(`\n스캔 ${scanned}건 / 변경 ${updated}건 (description ${descHits}, comment ${commentHits})`);
  if (isDryRun) console.log('실제 적용하려면 --dry-run 없이 다시 실행.');
}

main().catch(err => { console.error('실패:', err); process.exit(1); });
