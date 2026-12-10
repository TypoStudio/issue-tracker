/**
 * audit-editor-images.js
 *
 * Finds files under S3's upload/editor-images/ that no issue references.
 *
 * Usage:
 *   AWS_REGION=us-east-1 \
 *   UPLOAD_BUCKET=issue-tracker-upload-files \
 *   DYNAMODB_MANAGER_TABLE=issue-tracker-manager \
 *   node scripts/audit-editor-images.js [--delete]
 *
 * Without the --delete flag this is a dry run that only prints the list.
 * With --delete the orphaned files are actually removed.
 */

require("dotenv").config();
const { DynamoDBClient } = require("@aws-sdk/client-dynamodb");
const { DynamoDBDocumentClient, ScanCommand } = require("@aws-sdk/lib-dynamodb");
const { S3Client, ListObjectsV2Command, DeleteObjectsCommand } = require("@aws-sdk/client-s3");

const REGION = process.env.AWS_REGION || "us-east-1";
const BUCKET = process.env.UPLOAD_BUCKET || "issue-tracker-upload-files";
const TABLE  = process.env.DYNAMODB_MANAGER_TABLE || "issue-tracker-manager";
const PREFIX = "upload/editor-images/";
const DRY_RUN = !process.argv.includes("--delete");

const dynamo = DynamoDBDocumentClient.from(new DynamoDBClient({ region: REGION }));
const s3     = new S3Client({ region: REGION });

async function listS3Keys() {
  const keys = [];
  let token;
  do {
    const res = await s3.send(new ListObjectsV2Command({
      Bucket: BUCKET, Prefix: PREFIX, ContinuationToken: token,
    }));
    for (const obj of res.Contents || []) keys.push(obj.Key);
    token = res.IsTruncated ? res.NextContinuationToken : undefined;
  } while (token);
  return keys;
}

async function collectReferencedKeys() {
  const referenced = new Set();
  let lastKey;
  do {
    const res = await dynamo.send(new ScanCommand({
      TableName: TABLE,
      FilterExpression: "begins_with(SK, :sk)",
      ExpressionAttributeValues: { ":sk": "ISSUE#" },
      ProjectionExpression: "description, editorImageKeys",
      ExclusiveStartKey: lastKey,
    }));
    for (const item of res.Items || []) {
      // Source 1: the editorImageKeys array (issues saved after this change)
      for (const key of item.editorImageKeys || []) referenced.add(key);

      // Source 2: editor-images paths extracted from the description HTML (for older issues)
      const desc = item.description || "";
      const matches = desc.matchAll(/upload\/editor-images\/[^"'\s?]+/g);
      for (const m of matches) referenced.add(m[0]);
    }
    lastKey = res.LastEvaluatedKey;
  } while (lastKey);
  return referenced;
}

async function main() {
  console.log(`버킷: ${BUCKET}, 테이블: ${TABLE}`);
  console.log(DRY_RUN ? "[DRY RUN] --delete 없이 실행 중 — 실제 삭제 없음\n" : "[DELETE] 고아 파일 삭제 실행\n");

  const [s3Keys, referenced] = await Promise.all([listS3Keys(), collectReferencedKeys()]);

  const orphans = s3Keys.filter(k => !referenced.has(k));
  const inUse   = s3Keys.length - orphans.length;

  console.log(`S3 총 파일: ${s3Keys.length}`);
  console.log(`참조됨:    ${inUse}`);
  console.log(`고아 파일: ${orphans.length}\n`);

  if (!orphans.length) { console.log("고아 파일 없음."); return; }

  console.log("고아 파일 목록:");
  orphans.forEach(k => console.log(" ", k));

  if (!DRY_RUN) {
    // Delete in batches of 1000
    for (let i = 0; i < orphans.length; i += 1000) {
      const batch = orphans.slice(i, i + 1000);
      await s3.send(new DeleteObjectsCommand({
        Bucket: BUCKET,
        Delete: { Objects: batch.map(Key => ({ Key })) },
      }));
    }
    console.log(`\n${orphans.length}개 파일 삭제 완료.`);
  }
}

main().catch(err => { console.error(err); process.exit(1); });
