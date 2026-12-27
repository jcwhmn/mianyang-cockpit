# 手测前切票分支并 rebuild dev(mt 独立 worktree):按票号取票面分支 -> fetch -> 切远端最新 -> rebuild dev -> 校验交接 sha -> 落 .env.json
# 用法: D:\code\mianyang\flow-engine\script\dev-switch.ps1 661      (也可传 YPJ-661)
# MT lane 环境落地(MIANYANG-73):默认指向 D:/code/yangzhou-mt worktree;切完校验 /api/version commit == 交接 sha,不符 fail-fast
param(
    [Parameter(Mandatory = $true, Position = 0)]
    [string]$Item,
    [string]$HandoffSha,   # 交接契约:显式 pin 交接 sha(取自 qa-handoff JSON);缺省用分支 tip
                           # 注:不能叫 $Sha —— PowerShell 变量名大小写不敏感,$sha 会把它覆盖掉(实锤)
    [string]$ApiBase = "http://localhost:8081"
)

$ErrorActionPreference = "Stop"
# 输出重定向到文件时 PS5.1 用 OEM(936) 解码 yz 的 UTF-8 stdout → 中文乱码吃掉 JSON 引号(实锤)
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$repoRoot = Resolve-Path ($(if ($env:YZ_REPO_ROOT) { $env:YZ_REPO_ROOT } else { 'D:/code/yangzhou-mt' }))
Set-Location $repoRoot

$num = if ($Item -match '(\d+)') { $Matches[1] } else { throw "usage: dev-switch.ps1 <item number, e.g. 661>" }
$itemId = "YPJ-$num"

# 脏工作区不切:半截改动会跟着走,复验镜像里不是纯票代码
if (git status --porcelain -uno) { throw "working tree not clean in $repoRoot - commit or stash first" }

# infra/compose/.env 是 gitignored 的,新建 worktree 里没有;缺了 dev api 会拿空 S3 凭证起来就崩
# (2026-12-27 实测:缺文件 → 容器 restart 循环 → 后续误报 handoff sha mismatch)
if (-not (Test-Path (Join-Path $repoRoot 'infra/compose/.env'))) {
    throw "$repoRoot 缺少 infra/compose/.env(从主 checkout 拷一份再跑)"
}

$itemJson = (yz.cmd items show $itemId --json | ConvertFrom-Json)
$branch = $itemJson.gitRefs |
    Where-Object { $_.kind -eq 'branch' } | Select-Object -First 1 -ExpandProperty ref
if (-not $branch) { throw "$itemId has no branch in gitRefs" }

# 远端分支在(未合并)就取远端最新;PR 合并后远端会被删,退回本地同名分支
# 一律 --detach:分支常被其他 worktree 占着,switch <branch> 会直接失败(契约 3.3 也要求 detach)
if ($HandoffSha) {
    git fetch origin
    git switch --detach $HandoffSha
} elseif (git ls-remote --exit-code --heads origin $branch) {
    git fetch origin $branch
    git switch --detach "origin/$branch"
} else {
    git switch --detach $branch
}

# 交接 sha = 切出的分支 tip(与 judge mt-stale-env 口径同源:票 HEAD)
# native 命令非零退出不会抛(PS5 $ErrorActionPreference 管不住),所以必须比 HEAD 自证切换真的成功了
$sha = (git rev-parse HEAD).Trim()
if (-not $sha) { throw "checkout 后读不到 HEAD in $repoRoot" }
if ($HandoffSha -and $sha -ne $HandoffSha) { throw "checkout sha mismatch: HEAD $sha != 交接 sha $HandoffSha(git switch 失败时 HEAD 不移动,不校验就会带旧码复验)" }

# 防污染:dev/test 的 compose 必须已经是 per-env tag。分支未 rebase 到 MIANYANG-72 时仍是 :local,
# 此时 rebuild = 重写 prod 的 tag(2026-12-27 实测把 prod 镜像挤成 dangling,本机已发生一次)
$devImage = (Select-String -Path (Join-Path $repoRoot 'infra/compose/docker-compose.dev.yaml') -Pattern '^\s+image:\s*(\S+)' | Select-Object -First 1)
if ($devImage -and $devImage.Matches.Groups[1].Value -notmatch '-dev$') {
    throw "分支 compose 仍指向 $($devImage.Matches.Groups[1].Value)(prod tag)。rebuild dev 会重写 prod 镜像 tag —— 先 rebase 到含 MIANYANG-72 的 main"
}
Write-Host "checkout: $itemId -> $branch ($($sha.Substring(0,8)))" -ForegroundColor Green

# 分支可能带新依赖(YPJ-613 实锤)——切完先同步依赖
Push-Location (Join-Path $repoRoot "web")
pnpm install
if ($LASTEXITCODE -ne 0) { throw "pnpm install 失败(exit $LASTEXITCODE)" }
Pop-Location

powershell -File (Join-Path $PSScriptRoot "app-infra.ps1") rebuild dev
if ($LASTEXITCODE -ne 0) { throw "app-infra rebuild dev 失败(exit $LASTEXITCODE)" }

# rebuild 链自证(评审点:担心 build 只拎现成 jar):app-infra build 第 1 步就是 ./gradlew :api:bootJar,
# 产出的 jar 必带本检出 commit;对不上 = 镜像是陈货 / 烤错仓,当场上报(不靠人工看日志)
$jarInfo = Join-Path $repoRoot "backend/api/build/generated/git-info/git-info.properties"
if (-not (Test-Path $jarInfo)) { throw "rebuild 后无 $jarInfo —— app-infra build 未跑或烤的不是本检出 $repoRoot" }
$jarCommit = ((Select-String -Path $jarInfo -Pattern '^commit=' | Select-Object -First 1).Line -replace '^commit=', '') -replace '\\\\:', ':'
if ($jarCommit -and $sha -notlike "$($jarCommit.Substring(0,8))*" -and $jarCommit -notlike "$($sha.Substring(0,8))*") {
    throw "jar 不是本检出:git-info commit $jarCommit vs worktree $($sha.Substring(0,8))($repoRoot)"
}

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
