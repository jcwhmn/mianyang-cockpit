@echo off
rem Rebuild cockpit images and restart containers (MIANYANG-62):
rem host-side build (gradle bootJar + next build) -> docker compose build -> up -d
rem Session data is in mounted dirs and DB is in shared PostgreSQL, rebuild never touches them.
setlocal
cd /d %~dp0

echo [1/4] Build backend bootJar ...
cd backend
set GRADLE_USER_HOME=F:\repo\gradle
call gradlew.bat :api:bootJar || exit /b 1
cd ..

echo [2/4] Build frontend standalone ...
cd frontend
call npm run build || exit /b 1
cd ..

echo [3/4] Build docker images ...
docker compose build || exit /b 1

echo [4/4] Restart containers ...
docker compose up -d
docker compose ps
endlocal
