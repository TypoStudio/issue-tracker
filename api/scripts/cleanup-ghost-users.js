#!/usr/bin/env node
/**
 * Cleans up ghost user records.
 *
 * Background: userRepo.update was an unconditional DynamoDB UpdateItem, so calling it with a
 * userId that did not exist created a new item (an upsert). The failed-login audit entry
 * (user.login_failed) wrote the submitted value straight into userId to refresh lastSeenAt, which
 * meant **typing any string into the login form and failing created an account record under that
 * name**. Those records had no approved field, so they passed the `approved === false` check, and
 * whoever owned the matching social account could sign in without an invite or approval.
 *
 * The code has been fixed — update now carries an attribute_exists guard and the approval check
 * is fail-closed — and this script cleans up the records that already accumulated.
 *
 * Detection: among user rows — excluding system records (TOKEN#/RL#/RLIP#/METER#/INVITE#/IDEMP#/__) —
 *   a row is a ghost when createdAt, passwordHash and email are all absent.
 *   - No trace (0 memberships)      → delete with --purge
 *   - Has a trace (≥1 membership)   → repair into a proper account with --repair:
 *       email=UserID (when it looks like an email), createdAt=the earliest joinedAt,
 *       approved=true, tokenVersion=0. These are people actually using the system, so they are
 *       never deleted.
 *
 * Dry-run by default. Idempotent.
 *
 *   node api/scripts/cleanup-ghost-users.js                 # print the classification only
 *   node api/scripts/cleanup-ghost-users.js --purge         # delete ghosts with no trace
 *   node api/scripts/cleanup-ghost-users.js --repair        # repair ghosts that have a trace
 *   node api/scripts/cleanup-ghost-users.js --purge --repair
 */

require("dotenv").config();
const { DynamoDBClient } = require("@aws-sdk/client-dynamodb");
const { DynamoDBDocumentClient, ScanCommand, DeleteCommand, UpdateCommand } = require("@aws-sdk/lib-dynamodb");

const TABLE = process.env.DYNAMODB_TABLE_NAME;
if (!TABLE) {
  console.error("DYNAMODB_TABLE_NAME 이 필요합니다.");
  process.exit(1);
}
const doc = DynamoDBDocumentClient.from(new DynamoDBClient({ region: process.env.AWS_REGION }));

const PURGE = process.argv.includes("--purge");
const REPAIR = process.argv.includes("--repair");

const SYSTEM_PREFIXES = ["TOKEN#", "RL#", "RLIP#", "METER#", "INVITE#", "IDEMP#"];
const isUserRow = (id) => {
  const s = String(id);
  return s !== "__healthcheck__" && !SYSTEM_PREFIXES.some((p) => s.startsWith(p));
};
// A ghost has all three fields empty — fields the signup path always fills in.
const isGhost = (u) => !u.createdAt && !u.passwordHash && !u.email;

async function scanAll() {
  const items = [];
  let ExclusiveStartKey;
  do {
    const r = await doc.send(new ScanCommand({ TableName: TABLE, ExclusiveStartKey }));
    items.push(...(r.Items || []));
    ExclusiveStartKey = r.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return items;
}

(async () => {
  const rows = (await scanAll()).filter((r) => isUserRow(r.UserID));
  const ghosts = rows.filter(isGhost);
  const orphans = ghosts.filter((u) => !(u.memberships || []).length);
  const inUse = ghosts.filter((u) => (u.memberships || []).length);

  console.log(`테이블 ${TABLE} — 사용자 행 ${rows.length}건, 유령 ${ghosts.length}건`);
  console.log(`  삭제 후보(멤버십 없음): ${orphans.length}`);
  for (const u of orphans) console.log(`    - ${u.UserID}  lastSeenAt=${u.lastSeenAt || "-"}`);
  console.log(`  보정 후보(멤버십 있음): ${inUse.length}`);
  for (const u of inUse) {
    const orgs = (u.memberships || []).map((m) => m.orgId).join(",");
    console.log(`    - ${u.UserID}  name=${u.name || "-"}  orgs=${orgs}`);
  }

  if (!PURGE && !REPAIR) {
    console.log("\n(dry-run) --purge / --repair 를 붙이면 실제로 반영합니다.");
    return;
  }

  if (PURGE) {
    for (const u of orphans) {
      await doc.send(new DeleteCommand({ TableName: TABLE, Key: { UserID: u.UserID } }));
      console.log(`삭제: ${u.UserID}`);
    }
  }

  if (REPAIR) {
    for (const u of inUse) {
      const joined = (u.memberships || []).map((m) => m.joinedAt).filter(Boolean).sort();
      const patch = {
        approved: true,
        tokenVersion: u.tokenVersion || 0,
        createdAt: joined[0] || new Date().toISOString(),
      };
      // Fill in email only when the UserID looks like one — that is the key login and duplicate
      // checks use.
      if (/^[^@\s]+@[^@\s]+$/.test(String(u.UserID))) patch.email = String(u.UserID);
      const names = {}, values = {}, sets = [];
      for (const [k, v] of Object.entries(patch)) {
        names[`#${k}`] = k; values[`:${k}`] = v; sets.push(`#${k} = :${k}`);
      }
      await doc.send(new UpdateCommand({
        TableName: TABLE,
        Key: { UserID: u.UserID },
        UpdateExpression: `SET ${sets.join(", ")}`,
        ConditionExpression: "attribute_exists(UserID)",
        ExpressionAttributeNames: names,
        ExpressionAttributeValues: values,
      }));
      console.log(`보정: ${u.UserID} → ${JSON.stringify(patch)}`);
    }
  }

  console.log("완료.");
})().catch((e) => {
  console.error("실패:", e?.message || e);
  process.exit(1);
});
