@echo off
chcp 65001 >nul
echo.
echo ========================================
echo   Issue Tracker 프론트 S3 배포
echo ========================================
echo.

if not defined FRONT_BUCKET set FRONT_BUCKET=your-frontend-bucket
set BUCKET=%FRONT_BUCKET%
set AWS_CLI="C:\Program Files\Amazon\AWSCLIV2\aws.exe"
if not defined AWS_REGION set AWS_REGION=us-east-1

echo [1/2] 빌드 중...
call npm run build-only
if %errorlevel% neq 0 (
    echo 빌드 실패!
    pause
    exit /b 1
)
echo 빌드 완료!
echo.

echo [2/2] S3 업로드 중... (s3://%BUCKET%)
%AWS_CLI% s3 sync dist/ s3://%BUCKET%/ --delete --region %AWS_REGION%
if %errorlevel% neq 0 (
    echo 업로드 실패!
    pause
    exit /b 1
)

echo.
echo ========================================
echo   배포 완료!
echo   http://%BUCKET%.s3-website.%AWS_REGION%.amazonaws.com
echo ========================================
echo.
pause
