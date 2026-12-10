// Makes editor images (upload/editor-images/*) publicly readable.
//
// Exposure is policy-based only:
//   - bucket policy: allows Principal "*" for s3:GetObject on the upload/editor-images/* prefix, and
//     nothing else.
//   - s3:ListBucket is never granted, so the bucket and its directories cannot be listed — access
//     requires knowing the individual key.
//   - Of the Block Public Access settings, only the policy blocks
//     (BlockPublicPolicy/RestrictPublicBuckets) are lifted; the ACL blocks
//     (BlockPublicAcls/IgnorePublicAcls) stay on, preventing accidental exposure via object ACLs.
//
// This prefix policy applies both to files already uploaded and to files uploaded later.
//
// Usage:
//   node scripts/make-editor-images-public.js --dry-run   # print what would be applied
//   node scripts/make-editor-images-public.js             # apply it

require('dotenv').config({ path: require('path').join(__dirname, '../.env') });
const {
  S3Client,
  GetBucketPolicyCommand,
  PutBucketPolicyCommand,
  GetPublicAccessBlockCommand,
  PutPublicAccessBlockCommand,
} = require('@aws-sdk/client-s3');

const isDryRun = process.argv.includes('--dry-run');

const BUCKET = process.env.UPLOAD_BUCKET || 'issue-tracker-upload-files';
const REGION = process.env.S3_REGION || process.env.AWS_REGION || 'us-east-1';
const PREFIX = 'upload/editor-images/*';
const SID = 'PublicReadEditorImages';
// A dead statement that never worked because its path was wrong (editor-images/*, missing the
// upload/ segment). It gets cleaned up.
const LEGACY_SID = 'EditorImagesPublicRead';

const s3 = new S3Client({ region: REGION });

const publicReadStatement = {
  Sid: SID,
  Effect: 'Allow',
  Principal: '*',
  Action: 's3:GetObject',
  Resource: `arn:aws:s3:::${BUCKET}/${PREFIX}`,
};

async function getCurrentPolicy() {
  try {
    const { Policy } = await s3.send(new GetBucketPolicyCommand({ Bucket: BUCKET }));
    return JSON.parse(Policy);
  } catch (e) {
    if (e.name === 'NoSuchBucketPolicy') return { Version: '2012-10-17', Statement: [] };
    throw e;
  }
}

async function main() {
  console.log(`Bucket : ${BUCKET} (${REGION})`);
  console.log(`Prefix : ${PREFIX} → s3:GetObject (public). ListBucket 미부여.`);
  console.log(isDryRun ? '\n[DRY-RUN] 변경 없음\n' : '');

  // 1) Public Access Block: lift only the settings that block policy-based exposure
  //    (BlockPublicPolicy/RestrictPublicBuckets), and only when needed. The ACL-related settings
  //    are left alone to avoid unnecessary changes.
  let currentPab = null;
  try {
    const r = await s3.send(new GetPublicAccessBlockCommand({ Bucket: BUCKET }));
    currentPab = r.PublicAccessBlockConfiguration;
  } catch (e) {
    if (e.name !== 'NoSuchPublicAccessBlockConfiguration') throw e;
  }
  console.log('현재 PublicAccessBlock:', currentPab || '(없음)');
  const needsPab = !currentPab || currentPab.BlockPublicPolicy || currentPab.RestrictPublicBuckets;
  const pab = currentPab
    ? { ...currentPab, BlockPublicPolicy: false, RestrictPublicBuckets: false }
    : { BlockPublicAcls: true, IgnorePublicAcls: true, BlockPublicPolicy: false, RestrictPublicBuckets: false };
  console.log(needsPab ? '적용할 PublicAccessBlock:' : 'PublicAccessBlock 변경 불필요 (정책 공개 이미 허용)', needsPab ? pab : '');

  // 2) Bucket policy: keep the existing statements, drop the dead legacy one, and upsert the
  //    editor-images public statement.
  const policy = await getCurrentPolicy();
  policy.Statement = (policy.Statement || []).filter(s => s.Sid !== SID && s.Sid !== LEGACY_SID);
  policy.Statement.push(publicReadStatement);
  console.log('적용할 BucketPolicy:\n' + JSON.stringify(policy, null, 2));

  if (isDryRun) return;

  if (needsPab) {
    await s3.send(new PutPublicAccessBlockCommand({
      Bucket: BUCKET,
      PublicAccessBlockConfiguration: pab,
    }));
    console.log('✓ PublicAccessBlock 적용');
  }

  await s3.send(new PutBucketPolicyCommand({
    Bucket: BUCKET,
    Policy: JSON.stringify(policy),
  }));
  console.log('✓ BucketPolicy 적용');
  console.log('\n완료. editor-images 는 키를 아는 경우에만 공개 접근 가능 (목록 조회 불가).');
}

main().catch(err => { console.error('실패:', err); process.exit(1); });
