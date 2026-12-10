#!/bin/bash
set -e

BUCKET="${FRONT_BUCKET:?set FRONT_BUCKET, e.g. my-app-front}"
REGION="${AWS_REGION:-us-east-1}"

echo ""
echo "========================================"
echo "  Issue Tracker 프론트 S3 배포"
echo "========================================"
echo ""

echo "[1/2] 빌드 중..."
npm run build-only
echo "빌드 완료!"
echo ""

echo "[2/3] S3 업로드 중... (s3://$BUCKET)"
aws s3 sync dist/ s3://$BUCKET/ --delete --region $REGION
echo "S3 업로드 완료!"
echo ""

echo "[3/3] CloudFront 캐시 무효화 중..."
DISTRIBUTION_ID="${CLOUDFRONT_DISTRIBUTION_ID:?set CLOUDFRONT_DISTRIBUTION_ID}"
aws cloudfront create-invalidation --distribution-id $DISTRIBUTION_ID --paths "/*" --query 'Invalidation.Id' --output text
echo "캐시 무효화 요청 완료!"
echo ""

echo "========================================"
echo "  배포 완료!"
echo "  http://$BUCKET.s3-website.$REGION.amazonaws.com"
echo "  (CloudFront 캐시 무효화 진행 중...)"
echo "========================================"
