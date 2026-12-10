// Seeds the built-in default email templates into existing organizations.
//
// New organizations get seedDefaults called automatically during createOrg, so this script only
// concerns organizations created before that behavior existed.
// Conditional writes with attribute_not_exists keep existing edits intact (idempotent).
//
// Usage:
//   node scripts/backfill-email-templates.js --dry-run
//       Print the target organizations and the planned work only. No writes.
//
//   node scripts/backfill-email-templates.js
//       Seed the default templates into every organization, preserving existing edits.
//
//   node scripts/backfill-email-templates.js --org-id=org_xxxxx
//       Process one organization only.
//
//   node scripts/backfill-email-templates.js --overwrite
//       Force-overwrite existing org-scoped rows with the built-in defaults.
//       ⚠️ This resets hand-edited templates. Use with care.
//
//   node scripts/backfill-email-templates.js --global
//       Also run seedDefaults(null) against the global fallback (the CONFIG PK).
//
//   node scripts/backfill-email-templates.js --dry-run --org-id=org_xxxxx --overwrite --global
//       The options can be combined.

require('dotenv').config({ path: require('path').join(__dirname, '../.env') });
const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const { DynamoDBDocumentClient, QueryCommand } = require('@aws-sdk/lib-dynamodb');

const isDryRun = process.argv.includes('--dry-run');
const isOverwrite = process.argv.includes('--overwrite');
const includeGlobal = process.argv.includes('--global');
const orgIdArg = (process.argv.find(a => a.startsWith('--org-id=')) || '').split('=')[1] || null;

const client = new DynamoDBClient({
  region: process.env.AWS_REGION || 'us-east-1',
  ...(process.env.DYNAMODB_ENDPOINT ? { endpoint: process.env.DYNAMODB_ENDPOINT } : {}),
});
const doc = DynamoDBDocumentClient.from(client);

const ORG_TABLE = process.env.DYNAMODB_ORG_TABLE || 'IssueOrg';

// Read the full organization list from the ORGS collection (PK=ORGS, SK=ORG#...).
async function listAllOrgIds() {
  const items = [];
  let lastKey;
  do {
    const params = {
      TableName: ORG_TABLE,
      KeyConditionExpression: 'PK = :p AND begins_with(SK, :sk)',
      ExpressionAttributeValues: { ':p': 'ORGS', ':sk': 'ORG#' },
    };
    if (lastKey) params.ExclusiveStartKey = lastKey;
    const { Items, LastEvaluatedKey } = await doc.send(new QueryCommand(params));
    if (Items) items.push(...Items);
    lastKey = LastEvaluatedKey;
  } while (lastKey);
  // Exclude deleted=true rows (tombstones awaiting a hard delete).
  return items.filter(it => !it.deleted).map(it => {
    // SK = "ORG#<orgId>"
    return String(it.SK || '').slice('ORG#'.length);
  }).filter(Boolean);
}

async function main() {
  console.log(`ORG 테이블 : ${ORG_TABLE}`);
  console.log(isDryRun ? '[DRY RUN — no writes]\n' : `[LIVE]${isOverwrite ? ' (--overwrite: 편집 내용 덮어쓰기)' : ''}\n`);

  if (isOverwrite && !isDryRun) {
    console.warn('⚠️  --overwrite 모드: 조직별로 직접 편집된 템플릿이 빌트인 기본값으로 초기화됩니다.');
  }

  // Decide the target organizations.
  let orgIds;
  if (orgIdArg) {
    orgIds = [orgIdArg];
    console.log(`대상 조직(지정): ${orgIdArg}\n`);
  } else {
    process.stdout.write('조직 목록 조회 중…');
    orgIds = await listAllOrgIds();
    console.log(` ${orgIds.length}개\n`);
  }

  if (!orgIds.length && !includeGlobal) {
    console.log('처리할 조직이 없습니다.');
    return;
  }

  const targets = [...orgIds];
  if (includeGlobal) targets.push(null); // null = the global fallback (CONFIG PK)

  console.log('대상:');
  orgIds.forEach(id => console.log(`  - ${id}`));
  if (includeGlobal) console.log('  - (전역 폴백, --global)');
  console.log();

  // Pre-compute the template × language count for the dry-run output.
  // emailTemplateDefaults does not require the AWS SDK, so it loads safely without any env.
  const { TEMPLATES, SUPPORTED_LANGS } = require('../src/services/emailTemplateDefaults');
  const tplCount = Object.keys(TEMPLATES).length;
  const langCount = SUPPORTED_LANGS.length;
  const perOrg = tplCount * langCount;

  console.log(`템플릿 ${tplCount}종 × 언어 ${langCount}개 = 조직당 최대 ${perOrg}건`);
  if (isDryRun) {
    console.log(`\n[DRY RUN] 실제 쓰기 없음. 조직 ${orgIds.length}개${includeGlobal ? ' + 전역 1개' : ''} × ${perOrg}건 = 최대 ${targets.length * perOrg}건 write 예상.`);
    return;
  }

  // Load the service module only when actually writing — it pulls in dynamodb.js env validation.
  const { seedDefaults } = require('../src/services/emailTemplateService');

  let totalWritten = 0;
  let totalSkipped = 0;

  for (const orgId of targets) {
    const label = orgId || '(전역 폴백)';
    process.stdout.write(`  시딩 중: ${label} … `);
    const { written, skipped } = await seedDefaults(orgId, { overwrite: isOverwrite });
    console.log(`written=${written}, skipped=${skipped}`);
    totalWritten += written;
    totalSkipped += skipped;
  }

  console.log(`\n완료. 총 written=${totalWritten}, skipped=${totalSkipped}.`);
  if (totalSkipped > 0 && !isOverwrite) {
    console.log('(skipped 는 이미 존재하는 행 — 기존 편집 보존됨. 덮어쓰려면 --overwrite 사용)');
  }
}

main().catch(err => { console.error(err); process.exit(1); });
