<#
.SYNOPSIS
  Starts AppForge (if it isn't already running) and opens it in the default browser. Used by the Desktop shortcut.
.DESCRIPTION
  - Already running (an earlier start, or the AppForge service): just opens the browser.
  - Otherwise starts "node server.js" in the background (no console window), with its output in
    data\logs\launcher.log, waits until /health answers, then opens the browser.
  - Settings come from config\local.json and environment variables, exactly as for "npm start"; the port and
    HTTPS setting decide the address opened.
  - -Quiet prints messages instead of showing pop-ups.
  - -Stop stops an AppForge started by this launcher (not the Windows service: use Stop-ScheduledTask AppForge).
.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File deploy\windows\launch-appforge.ps1
  powershell -NoProfile -ExecutionPolicy Bypass -File deploy\windows\launch-appforge.ps1 -Stop
#>
param([switch]$Stop, [switch]$NoBrowser, [switch]$Quiet)   # -Quiet: messages to the console instead of pop-ups (scripts, tests)
$ErrorActionPreference = 'Stop'
$Source = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path          # ...\source (this file is in source\deploy\windows)

function Show-Message([string]$text, [string]$kind = 'Information') {
  if ($Quiet) { Write-Output "[$kind] $text"; return }
  Add-Type -AssemblyName PresentationFramework
  [void][System.Windows.MessageBox]::Show($text, 'AppForge', 'OK', $kind)
}

# ---------- settings (same precedence as the server: environment > config\local.json > defaults) ----------
$cfg = @{}
$cfgFile = if ($env:APPFORGE_CONFIG) { $env:APPFORGE_CONFIG } else { Join-Path $Source 'config\local.json' }
if (Test-Path $cfgFile) {
  try { (Get-Content $cfgFile -Raw | ConvertFrom-Json).PSObject.Properties | ForEach-Object { $cfg[$_.Name] = [string]$_.Value } }
  catch { Show-Message "config\local.json could not be read:`n$($_.Exception.Message)" 'Error'; exit 1 }
}
function Setting([string]$name, [string]$default) {
  $v = [Environment]::GetEnvironmentVariable($name)
  if ($v) { return $v }
  if ($cfg.ContainsKey($name) -and $cfg[$name]) { return $cfg[$name] }
  return $default
}
$port = Setting 'PORT' '5178'
$tls = (Setting 'TLS_CERT' '') -and (Setting 'TLS_KEY' '')
$scheme = if ($tls) { 'https' } else { 'http' }
$local = "${scheme}://127.0.0.1:$port"
$dataDir = Setting 'DATA_DIR' (Join-Path $Source 'data')
if (-not [IO.Path]::IsPathRooted($dataDir)) { $dataDir = Join-Path $Source $dataDir }
$logDir = Join-Path $dataDir 'logs'
$pidFile = Join-Path $dataDir 'launcher.pid'
# The address to open: APP_URL when it points at this machine's port, otherwise the local address.
$appUrl = Setting 'APP_URL' ''
$open = if ($appUrl -and $appUrl -match "^(https?)://(localhost|127\.0\.0\.1)(:$port)?/?$") { $appUrl.TrimEnd('/') } else { $local }

function Test-AppForge {
  # Up when /health answers with AppForge's health document (also when it reports a problem: 503)
  try {
    $r = Invoke-WebRequest "$local/health" -UseBasicParsing -TimeoutSec 3
    return ($r.Content -match '"status"' -and $r.Content -match '"checks"')
  } catch {
    $resp = $_.Exception.Response
    if ($resp) { try { $body = (New-Object IO.StreamReader($resp.GetResponseStream())).ReadToEnd(); return ($body -match '"checks"') } catch { } }
    return $false
  }
}
function Get-LauncherProcess {
  if (-not (Test-Path $pidFile)) { return $null }
  $id = [int](Get-Content $pidFile -Raw)
  $p = Get-CimInstance Win32_Process -Filter "ProcessId=$id" -ErrorAction SilentlyContinue
  if ($p -and $p.Name -eq 'node.exe' -and $p.CommandLine -match 'server\.js') { return $p }
  return $null
}

# ---------- stop ----------
if ($Stop) {
  $p = Get-LauncherProcess
  if (-not $p) { Show-Message 'AppForge was not started by this launcher, or has already stopped.'; exit 0 }
  Stop-Process -Id $p.ProcessId -Force
  Remove-Item $pidFile -ErrorAction SilentlyContinue
  Show-Message 'AppForge has stopped.'
  exit 0
}

# ---------- start (if needed) and open ----------
if ($tls) {   # a self-signed certificate would make the health check fail: trust the local server for this check only
  add-type @"
using System.Net; using System.Security.Cryptography.X509Certificates;
public class AfTrustLocal : ICertificatePolicy { public bool CheckValidationResult(ServicePoint s, X509Certificate c, WebRequest r, int p) { return r.RequestUri.Host == "127.0.0.1"; } }
"@
  [System.Net.ServicePointManager]::CertificatePolicy = New-Object AfTrustLocal
}
if (-not (Test-AppForge)) {
  $node = (Get-Command node -ErrorAction SilentlyContinue).Source
  if (-not $node) { Show-Message "Node.js was not found.`nInstall Node.js 22.13 or newer from https://nodejs.org and try again." 'Error'; exit 1 }
  if (-not (Test-Path (Join-Path $Source 'node_modules'))) { Show-Message "AppForge's components are not installed yet.`nOpen a terminal in:`n$Source`nand run:  npm ci --omit=dev" 'Error'; exit 1 }
  $busy = Get-NetTCPConnection -LocalPort ([int]$port) -State Listen -ErrorAction SilentlyContinue
  if ($busy) { Show-Message "Port $port is used by another program, so AppForge can't start.`nChange PORT in config\local.json." 'Error'; exit 1 }

  New-Item -ItemType Directory -Force $logDir | Out-Null
  $log = Join-Path $logDir 'launcher.log'; $err = Join-Path $logDir 'launcher-errors.log'
  # Created through WMI: fully detached from this script (no inherited handles, so whatever started the launcher –
  # a shortcut, a terminal, a script – isn't held open), with a hidden window. cmd writes node's output to the logs.
  $si = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16]0 }
  $cmdLine = "cmd.exe /d /c `"`"$node`" server.js 1>>`"$log`" 2>>`"$err`"`""
  $r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $cmdLine; CurrentDirectory = $Source; ProcessStartupInformation = $si }
  if ($r.ReturnValue -ne 0) { Show-Message "AppForge could not be started (Windows error $($r.ReturnValue))." 'Error'; exit 1 }
  $wrapper = $r.ProcessId

  $deadline = (Get-Date).AddSeconds(45); $nodePid = $null
  while (-not (Test-AppForge)) {
    if (-not $nodePid) {   # the node process started by the cmd wrapper: its id goes in the pid file, for -Stop
      $n = Get-CimInstance Win32_Process -Filter "ParentProcessId=$wrapper AND Name='node.exe'" -ErrorAction SilentlyContinue | Select-Object -First 1
      if ($n) { $nodePid = $n.ProcessId; Set-Content -Path $pidFile -Value $nodePid -Encoding ascii }
    }
    $alive = Get-CimInstance Win32_Process -Filter "ProcessId=$wrapper" -ErrorAction SilentlyContinue
    if (-not $alive -or (Get-Date) -gt $deadline) {
      $why = ''
      foreach ($f in @($err, $log)) { if (Test-Path $f) { $why += ((Get-Content $f -Tail 8) -join "`n") + "`n" } }
      if ($nodePid) { Stop-Process -Id $nodePid -Force -ErrorAction SilentlyContinue }
      Remove-Item $pidFile -ErrorAction SilentlyContinue
      Show-Message "AppForge could not start.`n`n$($why.Trim())`n`nFull log: $logDir" 'Error'
      exit 1
    }
    Start-Sleep -Milliseconds 400
  }
  if (-not $nodePid) { $n = Get-CimInstance Win32_Process -Filter "ParentProcessId=$wrapper AND Name='node.exe'" | Select-Object -First 1; if ($n) { Set-Content -Path $pidFile -Value $n.ProcessId -Encoding ascii } }
}
if (-not $NoBrowser) { Start-Process $open }
