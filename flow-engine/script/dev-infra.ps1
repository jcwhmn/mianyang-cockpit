# YPJ-77:本机基础设施一键起停(仅项目独用服务;postgres 为外部共享实例,不归本脚本管)
# 用法: D:\code\mianyang\flow-engine\script\dev-infra.ps1 up|down|status
param(
    [Parameter(Mandatory = $true)]
    [ValidateSet("up", "down", "status")]
    [string]$Action
)

$ErrorActionPreference = "Stop"
$repoRoot = if ($env:YZ_REPO_ROOT) { $env:YZ_REPO_ROOT } else { "D:/code/yangzhou" }
$composeFile = Join-Path $repoRoot "infra\compose\docker-compose.yaml"

Write-Host "== yangzhou 项目独用基础设施(compose: $composeFile)" -ForegroundColor Cyan
Write-Host "   注意:postgres 为外部共享实例(F:/code/docker-compose/postgresql, localhost:5432),不归本脚本管理" -ForegroundColor Yellow

switch ($Action) {
    "up" {
        docker compose -f $composeFile up -d
        if ($LASTEXITCODE -eq 0) {
            Write-Host "`n已启动:rustfs(S3 API localhost:9000 / 控制台 localhost:9001,凭据默认 rustfsadmin/rustfsadmin,可经 YANGZHOU_ATTACHMENT_* env 覆盖)" -ForegroundColor Green
            # YPJ-431(spec 0347):指标存储/展示(只绑回环;targets 需 430 的 actuator 在跑才是 UP)
            Write-Host "  prometheus http://localhost:9093 (targets 页 /targets)" -ForegroundColor Green
            Write-Host "  grafana    http://localhost:3030 (admin/admin,看板在 folder yangzhou;密码可经 GRAFANA_ADMIN_PASSWORD 覆盖)" -ForegroundColor Green
        }
    }
    "down" {
        # 刻意不带 -v:卷(rustfs_data/rustfs_logs/prometheus_data/grafana_data)保留,附件与指标历史不丢
        docker compose -f $composeFile down
        if ($LASTEXITCODE -eq 0) { Write-Host "`n已停止(卷已保留,数据不丢)" -ForegroundColor Green }
    }
    "status" {
        docker compose -f $composeFile ps
    }
}
