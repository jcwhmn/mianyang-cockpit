# 主线复验/发布前:切到 main 远端最新 -> rebuild prod(3000+8080,PM 真实数据)
# 用法: D:\code\mianyang\flow-engine\script\prod-switch.ps1
$ErrorActionPreference = "Stop"
$repoRoot = Resolve-Path ($(if ($env:YZ_REPO_ROOT) { $env:YZ_REPO_ROOT } else { 'D:/code/yangzhou' }))
Set-Location $repoRoot

# 脏工作区不切:半截改动会跟着走,烤出来的 prod 不是纯 main
if (git status --porcelain -uno) { throw "working tree not clean in $repoRoot - commit or stash first" }

git fetch origin main
git switch --detach origin/main

Write-Host "checkout: main -> $(git rev-parse --short HEAD)" -ForegroundColor Green
powershell -File (Join-Path $PSScriptRoot "app-infra.ps1") rebuild prod