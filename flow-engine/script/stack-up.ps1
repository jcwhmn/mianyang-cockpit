# MIANYANG-55: one-shot stack-up = two supervise instances (one guards boss, one guards qa-runner).
# Idempotent: skip spawn if the matching supervise is alive. Called by schtasks (ONSTART/ONLOGON) or by hand.
# Ops rule: absolute paths + append redirection only (via supervise-wrap.cmd).
$ErrorActionPreference = 'Stop'
$fe = 'D:/code/mianyang/flow-engine'
$flowDir = 'D:/data/mianyang/flow/yangzhou'
$log = Join-Path $flowDir 'stack-up.log'

function Log($msg) { Add-Content -Path $log -Value ("[{0}] {1}" -f (Get-Date -Format s), $msg) -Encoding utf8 }

$sup = Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
  Where-Object { $_.CommandLine -match 'supervise\.mjs' -and $_.CommandLine -match 'mianyang' }
$bossSup = @($sup | Where-Object { $_.CommandLine -match '--name boss' })
$qaSup = @($sup | Where-Object { $_.CommandLine -notmatch '--name boss' })

if ($bossSup.Count -gt 0) { Log ("supervise boss alive pid={0}, skip" -f ($bossSup.ProcessId -join ',')) }
else { Start-Process -FilePath (Join-Path $fe 'script\supervise-wrap.cmd') -ArgumentList 'boss' -WindowStyle Hidden; Log 'spawned supervise --name boss via wrapper' }

if ($qaSup.Count -gt 0) { Log ("supervise qa-runner alive pid={0}, skip" -f ($qaSup.ProcessId -join ',')) }
else { Start-Process -FilePath (Join-Path $fe 'script\supervise-wrap.cmd') -ArgumentList 'qa' -WindowStyle Hidden; Log 'spawned supervise (qa-runner) via wrapper' }

# record which repo/commit is running, to prevent code drift
try {
  # safe.directory: schtasks 以 SYSTEM 跑,git 会拒「dubious ownership」;git 可能不在 SYSTEM PATH,先探
  $git = (Get-Command git -ErrorAction SilentlyContinue).Source
  if (-not $git) { Log 'git not on PATH (SYSTEM); commit not recorded' }
  else {
    $commit = (& $git -c safe.directory=* -C $fe rev-parse HEAD) 2>&1 | Out-String
    if ($commit.Trim() -match '^[0-9a-f]{40}$') { $commit = $Matches[0] }
    else { Log "git probe failed: $($commit.Trim())"; $commit = $null }
    $subject = (& $git -c safe.directory=* -C $fe log -1 --pretty=%s) 2>$null
  }
  $rec = @{ commit = $commit; subject = $subject; cwd = $fe; at = (Get-Date -Format s) } | ConvertTo-Json -Compress
  Set-Content -Path (Join-Path $flowDir 'stack-commit.txt') -Value $rec -Encoding utf8
  Log "commit=$commit"
} catch { Log "commit record failed: $($_.Exception.Message)" }
