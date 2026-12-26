@echo off
rem 重建 cockpit 镜像并重启容器(MIANYANG-62):宿主编译 → docker build → up -d
rem 数据(sqlite/pi session)在挂载目录,重建不受影响。
setlocal
cd /d %~dp0

echo [1/4] 编译后端 bootJar ...
cd backend
set GRADLE_USER_HOME=F:\repo\gradle
call gradlew.bat :api:bootJar || exit /b 1
cd ..

echo [2/4] 编译前端 standalone ...
cd frontend
call npm run build || exit /b 1
cd ..

echo [3/4] 构建 docker 镜像 ...
docker compose build || exit /b 1

echo [4/4] 重启容器 ...
docker compose up -d
docker compose ps
endlocal
