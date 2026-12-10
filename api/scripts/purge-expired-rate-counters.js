#!/usr/bin/env node
/**
 * Deletes expired per-minute rate counters (IST-104).
 *
 * Before IST-104 every request wrote a counter row (RL#/RLIP#/RLYRL#/LOGINFAIL#) with a 5-minute
 * TTL. DynamoDB Local never runs TTL deletion and Postgres had no cleanup job, so the rows piled up —
 * on DynamoDB inside the users table, where they made every member lookup scan 100k+ rows.
 * Outside Lambda these counters now live in memory; this removes what was already written.
 * METER# monthly totals are left alone.
 *
 * Dry-run by default. Idempotent.
 *
 *   node api/scripts/purge-expired-rate-counters.js            # count only
 *   node api/scripts/purge-expired-rate-counters.js --apply    # delete
 */

require("dotenv").config();

const APPLY = process.argv.includes("--apply");
const BACKEND = (process.env.DB_BACKEND || "dynamo").toLowerCase();
const PREFIXES = ["RL#", "RLIP#", "RLYRL#", "LOGINFAIL#"];

async function purgeDynamo() {
  const { ScanCommand, BatchWriteCommand } = require("@aws-sdk/lib-dynamodb");
  const doc = require("../src/config/dynamodb");
  const TABLE = process.env.DYNAMODB_TABLE_NAME;
  const nowSec = Math.floor(Date.now() / 1000);
  const expired = [];
  let lastKey;
  do {
    const res = await doc.send(new ScanCommand({
      TableName: TABLE,
      ExclusiveStartKey: lastKey,
      ProjectionExpression: "UserID, #ttl",
      ExpressionAttributeNames: { "#ttl": "ttl" },
    }));
    for (const it of res.Items || []) {
      const id = String(it.UserID);
      if (PREFIXES.some((p) => id.startsWith(p)) && Number(it.ttl) < nowSec) expired.push(id);
    }
    lastKey = res.LastEvaluatedKey;
  } while (lastKey);

  console.log(`[dynamo] ${TABLE}: expired counters ${expired.length}`);
  if (!APPLY) return;
  for (let i = 0; i < expired.length; i += 25) {
    let req = { [TABLE]: expired.slice(i, i + 25).map((UserID) => ({ DeleteRequest: { Key: { UserID } } })) };
    // BatchWrite may hand back unprocessed items under load; retry until none are left.
    while (req && Object.keys(req).length) {
      const out = await doc.send(new BatchWriteCommand({ RequestItems: req }));
      req = out.UnprocessedItems;
    }
  }
  console.log(`[dynamo] deleted ${expired.length}`);
}

async function purgePostgres() {
  const knex = require("../src/repositories/postgres/pool");
  const q = knex("rate_counters").where("expires_at", "<", knex.fn.now());
  const [{ n }] = await q.clone().count({ n: "*" });
  console.log(`[postgres] rate_counters: expired ${n}`);
  if (APPLY) console.log(`[postgres] deleted ${await q.clone().del()}`);
  await knex.destroy();
}

(BACKEND === "postgres" ? purgePostgres() : purgeDynamo())
  .then(() => { if (!APPLY) console.log("dry-run — pass --apply to delete"); })
  .catch((e) => { console.error(e); process.exit(1); });
