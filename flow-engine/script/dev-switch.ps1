# 手测前切票分支并 rebuild dev(mt 独立 worktree):按票号取票面分支 -> fetch -> 切远端最新 -> rebuild dev -> 校验交接 sha -> 落 .env.json
# 用法: D:\code\mianyang\flow-engine\script\dev-switch.ps1 661      (也可传 YPJ-661)
# MT lane 环境落地(MIANYANG-73):默认指向 D:/code/yangzhou-mt worktree;切完校验 /api/version commit == 交接 sha,不符 fail-fast
param(
    [Parameter(Mandatory = $true, Position = 0)]
    [string]$Item,
    [string]$ApiBase = "http://localhost:8081"
)

$ErrorActionPreference = "Stop"
$repoRoot = Resolve-Path ($(if ($env:YZ_REPO_ROOT) { $env:YZ_REPO_ROOT } else { 'D:/code/yangzhou-mt' }))
Set-Location $repoRoot

$num = if ($Item -match '(\d+)') { $Matches[1] } else { throw "usage: dev-switch.ps1 <item number, e.g. 661>" }
$itemId = "YPJ-$num"

# 脏工作区不切:半截改动会跟着走,复验镜像里不是纯票代码
if (git status --porcelain -uno) { throw "working tree not clean in $repoRoot - commit or stash first" }

$itemJson = (yz.cmd items show $itemId --json | ConvertFrom-Json)
$branch = $itemJson.gitRefs |
    Where-Object { $_.kind -eq 'branch' } | Select-Object -First 1 -ExpandProperty ref
if (-not $branch) { throw "$itemId has no branch in gitRefs" }

# 远端分支在(未合并)就取远端最新;PR 合并后远端会被删,退回本地同名分支
if (git ls-remote --exit-code --heads origin $branch) {
    git fetch origin $branch
    git switch --detach "origin/$branch"
} else {
    git switch $branch
}

# 交接 sha = 切出的分支 tip(与 judge mt-stale-env 口径同源:票 HEAD)
$sha = (git rev-parse HEAD).Trim()
Write-Host "checkout: $itemId -> $branch ($($sha.Substring(0,8)))" -ForegroundColor Green

# 分支可能带新依赖(YPJ-613 实锤)——切完先同步依赖
Push-Location (Join-Path $repoRoot "web")
pnpm install
Pop-Location

powershell -File (Join-Path $PSScriptRoot "app-infra.ps1") rebuild dev

# 交接 sha 校验(MIANYANG-73):重建后 /api/version 的 commit 必须等于刚切出的 sha,
# 不符 = 镜像旧/构建没生效,fail-fast 中止且不落 .env.json
$version = Invoke-RestMethod -Uri "$($ApiBase.TrimEnd('/'))/api/version" -TimeoutSec 30
$commit = if ($version.commit) { $version.commit } elseif ($version.version.commit) { $version.version.commit } else { $null }
if (-not $commit) { throw "/api/version returned no commit field: $ApiBase" }
if ($commit -ne $sha -and $commit -notlike "$($sha.Substring(0,8))*") {
    throw "handoff sha mismatch: server commit $commit != checked-out $($sha.Substring(0,8)) - rebuild did not take effect, refusing"
}

# 落 .env.json(交接契约 v0:字段票面定死;seededFor 先记票号,seed 会话造完数据后同值)
$stackState = ((powershell -File (Join-Path $PSScriptRoot "app-infra.ps1") status dev) | Select-Object -Last 1) -join " "
$handoff = [ordered]@{
    ticket     = $itemId
    branch     = $branch
    sha        = $sha
    builtAt    = (Get-Date).ToUniversalTime().ToString("o")
    stackState = $stackState
    seededFor  = $itemId
    manualSha  = $sha
}
$handoff | ConvertTo-Json | Set-Content -Encoding UTF8 (Join-Path $repoRoot ".env.json")
Write-Host "handoff OK: server $commit == manualSha $($sha.Substring(0,8)); .env.json written" -ForegroundColor Green
