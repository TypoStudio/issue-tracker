// Backfill reporterId on legacy issues.
//
// An issue's `reporter` field used to hold a user name string; it has been replaced by
// `reporterId`, which stores the real userId just like assigneeId does.
// This script reverse-maps the legacy `reporter` (a name) to exactly one user within the org,
// fills in `reporterId`, and removes the legacy `reporter` attribute wherever the mapping succeeded.
//
//   1) Derive orgId from the issue's projectId (PROJECT#<id>/METADATA.orgIds[0] in
//      issue-tracker-org). On failure it falls back to --org-id, and without that it matches
//      against the global (org-independent) user list.
//   2) Among that org's members, find the user whose display name — the membership's displayName
//      override, or the global name — matches issue.reporter exactly.
//   3) On exactly one match, set reporterId and drop reporter.
//      With no match, or with two or more (ambiguous, same-name users), the issue is left alone
//      and reported in a list — the original reporter value stays so it can be handled manually.
//
// Idempotent: issues that already have a reporterId are skipped.
//
// Usage:
//   node scripts/migrate-reporter-to-id.js --dry-run            # print the classification only
//   node scripts/migrate-reporter-to-id.js --org-id=org_xxxxx   # fallback org when orgId cannot be derived
//   node scripts/migrate-reporter-to-id.js                      # apply the changes

require('dotenv').config({ path: require('path').join(__dirname, '../.env') });
const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const { DynamoDBDocumentClient, ScanCommand, UpdateCommand } = require('@aws-sdk/lib-dynamodb');

const isDryRun = process.argv.includes('--dry-run');
const fallbackOrgArg = (process.argv.find(a => a.startsWith('--org-id=')) || '').split('=')[1] || null;

const client = new DynamoDBClient({
  region: process.env.AWS_REGION || 'us-east-1',
  ...(process.env.DYNAMODB_ENDPOINT ? { endpoint: process.env.DYNAMODB_ENDPOINT } : {}),
});
const doc = DynamoDBDocumentClient.from(client);

const ISSUES_TABLE = process.env.DYNAMODB_ISSUES_TABLE || 'IssueItems';
const ORG_TABLE = process.env.DYNAMODB_ORG_TABLE || 'IssueOrg';
const USERS_TABLE = process.env.DYNAMODB_TABLE_NAME || 'issue-tracker-users';

const isSystemUserId = (id) =>
  id === '__healthcheck__' ||
  id.startsWith('TOKEN#') ||
  id.startsWith('IDEMP#') ||
  id.startsWith('RL#') ||
  id.startsWith('METER#') ||
  id.startsWith('INVITE#');

async function scanAll(table, params = {}) {
  const items = [];
  let lastKey;
  do {
    const res = await doc.send(new ScanCommand({ TableName: table, ExclusiveStartKey: lastKey, ...params }));
    items.push(...(res.Items || []));
    lastKey = res.LastEvaluatedKey;
    process.stdout.write(`\r  ${table}: scanned ${items.length}…`);
  } while (lastKey);
  console.log();
  return items;
}

// Resolves the display name the same way authService.getAllUsers(orgId) does: the membership's
// orgId-matched override (displayName) wins over the global name.
function resolveNameForOrg(user, orgId) {
  const membership = orgId && Array.isArray(user.memberships)
    ? user.memberships.find((m) => m && m.orgId === orgId)
    : null;
  return (membership && membership.displayName) || user.name || '';
}

// Builds a "display name → list of userIds" map for the given orgId (null means global).
function buildNameIndex(users, orgId) {
  const index = new Map();
  for (const u of users) {
    if (orgId) {
      const isMember = Array.isArray(u.memberships) && u.memberships.some((m) => m && m.orgId === orgId);
      if (!isMember) continue;
    }
    const name = resolveNameForOrg(u, orgId);
    if (!name) continue;
    const list = index.get(name) || [];
    list.push(u.UserID);
    index.set(name, list);
  }
  return index;
}

async function main() {
  console.log(isDryRun ? '[DRY RUN — no writes]\n' : '[LIVE — writing to DynamoDB]\n');
  console.log(`issues=${ISSUES_TABLE} org=${ORG_TABLE} users=${USERS_TABLE}\n`);

  // 1) projectId → orgId map.
  const orgRows = await scanAll(ORG_TABLE);
  const projectOrgId = new Map();
  for (const r of orgRows) {
    if (typeof r.PK === 'string' && r.PK.startsWith('PROJECT#') && r.SK === 'METADATA' && r.id) {
      const oid = Array.isArray(r.orgIds) && r.orgIds[0];
      if (oid) projectOrgId.set(r.id, oid);
    }
  }

  // 2) Load the user records, excluding system records.
  const userRows = (await scanAll(USERS_TABLE))
    .filter((u) => typeof u.UserID === 'string' && !isSystemUserId(u.UserID));
  const userIdSet = new Set(userRows.map((u) => u.UserID));

  // Name-index cache keyed by orgId (a string; '' means global).
  const nameIndexCache = new Map();
  const getNameIndex = (orgId) => {
    const key = orgId || '';
    if (!nameIndexCache.has(key)) nameIndexCache.set(key, buildNameIndex(userRows, orgId || null));
    return nameIndexCache.get(key);
  };

  // 3) Issue records only (SK=ISSUE#<id>), excluding the auxiliary rows.
  const issueRows = (await scanAll(ISSUES_TABLE)).filter(
    (it) => typeof it.SK === 'string' && /^ISSUE#[^#]+$/.test(it.SK)
  );

  let alreadyMigrated = 0;
  let noReporter = 0;
  const toUpdate = []; // { PK, SK, code, reporter, reporterId }
  const ambiguous = []; // { PK, SK, code, reporter, candidates }
  const unmatched = []; // { PK, SK, code, reporter }

  for (const issue of issueRows) {
    if (issue.reporterId) { alreadyMigrated++; continue; }
    if (!issue.reporter) { noReporter++; continue; }

    // When reporter already holds a real userId (an email) — for instance because API-token
    // automation sent the email instead of the name — take it as-is, ahead of name matching.
    if (userIdSet.has(issue.reporter)) {
      toUpdate.push({ PK: issue.PK, SK: issue.SK, code: issue.code, reporter: issue.reporter, reporterId: issue.reporter });
      continue;
    }

    const projectId = String(issue.PK || '').replace(/^PROJECT#/, '');
    const orgId = projectOrgId.get(projectId) || fallbackOrgArg || null;
    const candidates = getNameIndex(orgId).get(issue.reporter) || [];

    if (candidates.length === 1) {
      toUpdate.push({ PK: issue.PK, SK: issue.SK, code: issue.code, reporter: issue.reporter, reporterId: candidates[0] });
    } else if (candidates.length > 1) {
      ambiguous.push({ PK: issue.PK, SK: issue.SK, code: issue.code, reporter: issue.reporter, candidates });
    } else {
      unmatched.push({ PK: issue.PK, SK: issue.SK, code: issue.code, reporter: issue.reporter });
    }
  }

  console.log('분류 결과:');
  console.log(`  전체 이슈           ${issueRows.length}`);
  console.log(`  이미 마이그레이션됨  ${alreadyMigrated}`);
  console.log(`  reporter 없음        ${noReporter}`);
  console.log(`  매칭(반영 대상)      ${toUpdate.length}`);
  console.log(`  모호(동명이인)       ${ambiguous.length}`);
  console.log(`  미매칭               ${unmatched.length}\n`);

  if (ambiguous.length) {
    console.log('모호(수동 확인 필요):');
    ambiguous.slice(0, 20).forEach((a) => console.log(`  ${a.code || a.SK} reporter="${a.reporter}" candidates=[${a.candidates.join(', ')}]`));
    if (ambiguous.length > 20) console.log(`  … 외 ${ambiguous.length - 20}건`);
    console.log();
  }
  if (unmatched.length) {
    console.log('미매칭(수동 확인 필요):');
    unmatched.slice(0, 20).forEach((u) => console.log(`  ${u.code || u.SK} reporter="${u.reporter}"`));
    if (unmatched.length > 20) console.log(`  … 외 ${unmatched.length - 20}건`);
    console.log();
  }

  if (isDryRun) {
    if (toUpdate.length) {
      console.log('반영 예정 샘플:');
      toUpdate.slice(0, 10).forEach((u) => console.log(`  ${u.code || u.SK} reporter="${u.reporter}" → reporterId=${u.reporterId}`));
    }
    console.log('\n[DRY RUN] no writes performed.');
    return;
  }

  for (let i = 0; i < toUpdate.length; i++) {
    const u = toUpdate[i];
    await doc.send(new UpdateCommand({
      TableName: ISSUES_TABLE,
      Key: { PK: u.PK, SK: u.SK },
      UpdateExpression: 'SET reporterId = :rid REMOVE reporter',
      ExpressionAttributeValues: { ':rid': u.reporterId },
    }));
    process.stdout.write(`\r  written ${i + 1} / ${toUpdate.length}`);
  }
  if (toUpdate.length) console.log();
  console.log('\nDone.');
}

main().catch((err) => { console.error(err); process.exit(1); });
