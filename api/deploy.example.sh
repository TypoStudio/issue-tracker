#!/bin/bash
set -e

echo "=== 배포 시작 ==="

# WSL 네이티브 경로로 복사
rm -rf ~/dynamodb-auth-api
cp -r /mnt/d/toy/issue/dynamodb-auth-api ~/dynamodb-auth-api
cd ~/dynamodb-auth-api

# node_modules 재설치
rm -rf node_modules .serverless
npm install --production

# 배포
JWT_SECRET=skyang86 serverless deploy

echo "=== 배포 완료 ==="
