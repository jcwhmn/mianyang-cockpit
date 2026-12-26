# 手测前切票分支并 rebuild dev:按票号取票面分支 -> fetch -> 切到远端最新 -> rebuild dev
# 用法: D:\code\mianyang\flow-engine\script\dev-switch.ps1 567      (也可传 YPJ-567)
param(
    [Parameter(Mandatory = $true, Position = 0)]
    [string]$Item
)

$ErrorActionPreference = "Stop"
$repoRoot = Resolve-Path ($(if ($env:YZ_REPO_ROOT) { $env:YZ_REPO_ROOT } else { 'D:/code/yangzhou' }))
Set-Location $repoRoot

$num = if ($Item -match '(\d+)') { $Matches[1] } else { throw "usage: dev-switch.ps1 <item number, e.g. 567>" }
$itemId = "YPJ-$num"

# 脏工作区不切:半截改动会跟着走,复验镜像里不是纯票代码
if (git status --porcelain -uno) { throw "working tree not clean in $repoRoot - commit or stash first" }

$branch = (yz.cmd items show $itemId --json | ConvertFrom-Json).gitRefs |
    Where-Object { $_.kind -eq 'branch' } | Select-Object -First 1 -ExpandProperty ref
if (-not $branch) { throw "$itemId has no branch in gitRefs" }

# 远端分支在(未合并)就取远端最新;PR 合并后远端会被删,退回本地同名分支
if (git ls-remote --exit-code --heads origin $branch) {
    git fetch origin $branch
    git switch --detach "origin/$branch"
} else {
    git switch $branch
}

Write-Host "checkout: $itemId -> $branch ($(git rev-parse --short HEAD))" -ForegroundColor Green

# 分支可能带新依赖(YPJ-613 实锤:lock 加了 react-markdown,不装包 rebuild 必挂)——切完先同步依赖
Push-Location (Join-Path $repoRoot "web")
pnpm install
Pop-Location

powershell -File (Join-Path $PSScriptRoot "app-infra.ps1") rebuild dev