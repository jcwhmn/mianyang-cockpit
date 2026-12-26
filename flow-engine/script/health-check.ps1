# MIANYANG-55: health probe. boss.lock pid alive AND cycle fresh (<15min) AND supervise alive AND qa-runner alive.
# Any failure -> append health-check.log + Slack webhook + exit 1. Run by schtasks or manually.
$ErrorActionPreference = 'Continue'
$flowDir = 'D:/data/mianyang/flow/yangzhou'
$log = Join-Path $flowDir 'health-check.log'
$staleMin = 15   # keep in sync with project.yangzhou.yaml boss.staleMinutes

$problems = @()

# 1) boss.lock pid alive
try {
  $lock = Get-Content (Join-Path $flowDir 'boss.lock') -Encoding utf8 | ConvertFrom-Json
  $p = Get-Process -Id $lock.pid -ErrorAction SilentlyContinue
  if (-not $p) { $problems += "boss dead: pid $($lock.pid) in lock but no process" }
} catch { $problems += "boss.lock unreadable: $($_.Exception.Message)" }

# 2) cycle fresh
$hb = Join-Path $flowDir 'cycle.jsonl'
if (Test-Path $hb) {
  $age = ((Get-Date) - (Get-Item $hb).LastWriteTime).TotalMinutes
  if ($age -gt $staleMin) { $problems += ("cycle stale: {0:N0} min since last write" -f $age) }
} else { $problems += 'cycle.jsonl missing' }

# 3) supervise alive (one instance guards boss, another guards qa-runner)
$sup = Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
  Where-Object { $_.CommandLine -match 'supervise\.mjs' -and $_.CommandLine -match 'mianyang' }
$bossSup = @($sup | Where-Object { $_.CommandLine -match '--name boss' })
$qaSup = @($sup | Where-Object { $_.CommandLine -notmatch '--name boss' })
if ($bossSup.Count -eq 0) { $problems += 'supervise(boss) not running' }
if ($qaSup.Count -eq 0) { $problems += 'supervise(qa-runner) not running' }

# 4) qa-runner alive
$qa = Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
  Where-Object { $_.CommandLine -match 'qa-runner[\\/]main\.mjs' }
if (@($qa).Count -eq 0) { $problems += 'qa-runner not running' }

$msg = if ($problems.Count -gt 0) { 'FAIL: ' + ($problems -join '; ') } else { 'ok' }
Add-Content -Path $log -Value ("[{0}] {1}" -f (Get-Date -Format s), $msg) -Encoding utf8

if ($problems.Count -gt 0) {
  try {
    $hook = (Get-Content 'D:/data/mianyang/slack-webhook.txt' -Raw).Trim()
    $text = '[mianyang] health probe FAIL: ' + ($problems -join '; ')
    Invoke-RestMethod -Uri $hook -Method Post -ContentType 'application/json' -Body (@{ text = $text } | ConvertTo-Json)
  } catch { Add-Content -Path $log -Value "webhook failed: $($_.Exception.Message)" -Encoding utf8 }
  exit 1
}
exit 0
