<#
.SYNOPSIS
  Downloads a model into Ollama on a slow or unreliable connection: restarts the download whenever it stops making
  progress (Ollama resumes from what it already has), then gives it a short name.
    powershell -ExecutionPolicy Bypass -File deploy\ollama\pull-with-retry.ps1
#>
param(
  [string]$Model = 'hf.co/unsloth/Qwen3-4B-Instruct-2507-GGUF:Q4_K_M',
  [string]$Alias = 'qwen3-4b-instruct',
  [int]$StallSeconds = 180,
  [int]$MaxHours = 24
)
$ErrorActionPreference = 'Stop'
$blobs = Join-Path $env:USERPROFILE '.ollama\models\blobs'
function Progress { $d = 0; Get-ChildItem $blobs -Filter '*-partial-*' -ErrorAction SilentlyContinue | ForEach-Object { try { $d += (Get-Content $_.FullName -Raw | ConvertFrom-Json).Completed } catch {} }; $d }
function Installed { (& ollama list) -match [regex]::Escape($Model.Split(':')[0]) }
$deadline = (Get-Date).AddHours($MaxHours)
while ((Get-Date) -lt $deadline) {
  Get-CimInstance Win32_Process -Filter "Name='ollama.exe'" | Where-Object { $_.CommandLine -match ' pull ' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  Write-Output "$(Get-Date -Format HH:mm:ss) starting download of $Model"
  $p = Start-Process -FilePath ollama -ArgumentList @('pull', $Model) -NoNewWindow -PassThru -RedirectStandardOutput "$env:TEMP\ollama-pull.out" -RedirectStandardError "$env:TEMP\ollama-pull.err"
  $null = $p.Handle   # keep the process handle, otherwise ExitCode stays empty after it exits
  $last = Progress; $lastChange = Get-Date
  while (-not $p.HasExited) {
    Start-Sleep -Seconds 15
    $now = Progress
    if ($now -ne $last) { $last = $now; $lastChange = Get-Date; Write-Output "$(Get-Date -Format HH:mm:ss) $([math]::Round($now / 1MB)) MB downloaded" }
    elseif (((Get-Date) - $lastChange).TotalSeconds -gt $StallSeconds) { Write-Output "$(Get-Date -Format HH:mm:ss) no progress for $StallSeconds s - restarting"; Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue; break }
  }
  $ok = $p.HasExited -and ($p.ExitCode -eq 0 -or (Get-Content "$env:TEMP\ollama-pull.err" -Tail 2 -ErrorAction SilentlyContinue) -match 'success')
  if ($ok) {
    & ollama cp $Model $Alias
    Write-Output "$(Get-Date -Format HH:mm:ss) done: $Model installed as $Alias"
    exit 0
  }
  Start-Sleep -Seconds 5
}
Write-Output 'Gave up after the time limit.'; exit 1
