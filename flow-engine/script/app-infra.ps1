# YPJ-118(spec 0087):yangzhou 应用容器一键 build/up/down/status
# 用法: D:\code\mianyang\flow-engine\script\app-infra.ps1 <build|rebuild|up|down|status> <prod|dev|test>
#       烤哪个检出 = 当前目录 / YZ_REPO_ROOT(脚本已迁 mianyang,不再据 PSScriptRoot 推仓库)
# 前置:postgres/rustfs 外部实例已起(F:/code/docker-compose/postgresql 与 script/dev-infra.ps1)
# 端口格局:prod=3000+8080 / dev=3001+8081 / test=8082(仅 api)
param(
    [Parameter(Mandatory = $true)]
    [ValidateSet("build", "rebuild", "up", "down", "status")]
    [string]$Action,

    [Parameter(Mandatory = $true)]
    [ValidateSet("prod", "dev", "test")]
    [string]$Env
)

$ErrorActionPreference = "Stop"
$repoRoot = if ($env:YZ_REPO_ROOT) { Resolve-Path $env:YZ_REPO_ROOT } else { (Get-Location).Path }
$composeFile = Join-Path $repoRoot "infra\compose\docker-compose.$Env.yaml"

# MIANYANG-72:dev/test 的镜像名由本脚本钉死,不信任分支里的 compose ——
# QA/MT 常检出老分支,那里 image 还是 :local(= prod tag),一次 rebuild 就把 prod 镜像挤成 dangling(2026-12-27 实锤)
$composeArgs = @("-f", $composeFile)
if ($Env -ne "prod") {
    $override = Join-Path ([System.IO.Path]::GetTempPath()) "yz-app-infra-$Env.override.yaml"
    # MIANYANG-85:只覆盖该 env compose 实际含有的服务(test 仅 api,dev 含 web);多写 web 会触发 up 去 pull 不存在的本地镜像
    $overlay = @("services:")
    foreach ($svc in @("api", "web")) {
        if (Select-String -Path $composeFile -Pattern "^  $($svc):\s*$" -Quiet) {
            $overlay += @("  $($svc):", "    image: yangzhou-$($svc):local-$Env")
        }
    }
    if ($overlay.Count -lt 3) { throw "$composeFile 里没有 api/web 服务段 —— override 无物可覆盖,疑似 compose 路径错(env=$Env)" }
    $overlay | Set-Content -Encoding UTF8 $override
    $composeArgs += @("-f", $override)
}

# 各环境暴露的 host 端口(占用预检用)
$ports = switch ($Env) {
    "prod" { 3000, 8080 }
    "dev"  { 3001, 8081 }
    "test" { 8082 }
}
# YPJ-430(spec 0346):actuator 指标端口(spec 0342 §4.6),一并纳入占用预检
$managementPort = switch ($Env) {
    "prod" { 9090 }
    "dev"  { 9091 }
    "test" { 9092 }
}

function Assert-PortsFree {
    # docker infra 持有 = 自家容器在发布端口(wslrelay/com.docker.backend),up -d 幂等,放行
    $dockerProcs = @('com.docker.backend', 'wslrelay', 'wslhost', 'vpnkit')
    foreach ($p in @($ports) + $managementPort) {
        $conn = Get-NetTCPConnection -LocalPort $p -State Listen -ErrorAction SilentlyContinue
        if ($conn) {
            $proc = (Get-CimInstance Win32_Process -Filter "ProcessId=$($conn[0].OwningProcess)").ProcessName
            if ($proc -and $dockerProcs -contains ($proc -replace '\.exe$', '')) { continue }
            throw "端口 $p 已被占用(PID $($conn[0].OwningProcess) / $proc)。请先停对应进程(严禁 taskkill /IM node.exe 或 java.exe,按端口找 PID)或 docker compose down 对应容器。"
        }
    }
}

function Compose { docker compose @composeArgs @args; if ($LASTEXITCODE -ne 0) { throw "docker compose $args 失败(exit $LASTEXITCODE)" } }

# rebuild = build + up 一条命令(YPJ-131 手测反馈)
if ($Action -eq "rebuild") {
    & $PSCommandPath build $Env
    & $PSCommandPath up $Env
    exit $LASTEXITCODE
}

switch ($Action) {
    "build" {
        Write-Host "== [1/2] gradle :api:bootJar(宿主构建,容器内不跑 gradle)" -ForegroundColor Cyan
        Push-Location (Join-Path $repoRoot "backend")
        try { ./gradlew :api:bootJar -q; if ($LASTEXITCODE -ne 0) { throw "bootJar 失败" } }
        finally { Pop-Location }
        $jar = Get-ChildItem (Join-Path $repoRoot "backend\api\build\libs") -Filter "api-*-SNAPSHOT.jar" |
            Where-Object { $_.Name -notlike "*-plain.jar" } |
            Sort-Object LastWriteTime -Descending | Select-Object -First 1
        if (-not $jar) { throw "找不到 bootJar 产物(backend/api/build/libs/api-*-SNAPSHOT.jar)" }
        Copy-Item $jar.FullName (Join-Path $repoRoot "backend\app.jar") -Force
        # YPJ-601(spec 0363):镜像 label 自证 commit / 构建时刻(compose 经 build arg 传进 Dockerfile)
        $env:APP_COMMIT = (git -C $repoRoot rev-parse HEAD 2>$null | Select-Object -First 1)
        if (-not $env:APP_COMMIT) { $env:APP_COMMIT = "unknown" }
        # builtAt 从刚生成的 git-info.properties 读(与 jar 内同值;Properties 把 ':' 转义成 '\:')
        $gitInfo = Join-Path $repoRoot "backend\api\build\generated\git-info\git-info.properties"
        $env:APP_BUILT_AT = "unknown"
        if (Test-Path $gitInfo) {
            $line = Get-Content $gitInfo | Where-Object { $_ -like "builtAt=*" } | Select-Object -First 1
            if ($line) { $env:APP_BUILT_AT = ($line -replace "^builtAt=", "") -replace "\\:", ":" }
        }
        Write-Host "== [2/2] docker compose build ($Env) APP_COMMIT=$env:APP_COMMIT APP_BUILT_AT=$env:APP_BUILT_AT" -ForegroundColor Cyan
        Compose build
        # prod 的 tag 由 compose 文件决定(脚本不碰);dev/test 由上面的 override 钉死
        Write-Host "`n镜像就绪:docker compose -f $composeFile build 完成($Env)" -ForegroundColor Green
    }
    "up" {
        Assert-PortsFree
        Compose up -d
        Write-Host "`n已启动 $Env :" -ForegroundColor Green
        if ($ports -contains 3000) { Write-Host "  web http://localhost:3000" }
        if ($ports -contains 3001) { Write-Host "  web http://localhost:3001" }
        Write-Host "  api http://localhost:$($ports[-1])"
        Write-Host "  metrics http://localhost:$managementPort/actuator/prometheus"
    }
    "down" {
        Compose down   # 刻意不带 -v:本组 compose 无卷,数据全在外部 postgres
        Write-Host "`n已停止 $Env(外部 postgres/rustfs 不受影响)" -ForegroundColor Green
    }
    "status" {
        Compose ps
    }
}
