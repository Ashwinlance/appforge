<#
.SYNOPSIS
  Runs AppForge in the background on Windows: starts at boot, restarts if it stops, no one needs to be signed in.

.DESCRIPTION
  Registers a Windows Scheduled Task ("AppForge") that runs `node server.js` from this AppForge folder at startup,
  as a low-privilege account (LocalService by default), and restarts it every minute if it exits.
  The account gets write access to the data folder only – never to the program files.
  Settings come from config\local.json (copy config\local.example.json first). Run from an elevated PowerShell:

    powershell -ExecutionPolicy Bypass -File deploy\windows\install-service.ps1
    powershell -ExecutionPolicy Bypass -File deploy\windows\install-service.ps1 -WhatIf     # show what it would do

.PARAMETER RunAs
  Account to run as. Default: NT AUTHORITY\LocalService. Use a dedicated local user if the database is on a share.
.PARAMETER TaskName
  Name of the scheduled task. Default: AppForge.
.PARAMETER WhatIf
  Print what would be registered and exit without changing anything.
#>
param(
  [string]$RunAs = 'NT AUTHORITY\LocalService',
  [string]$TaskName = 'AppForge',
  [switch]$WhatIf
)
$ErrorActionPreference = 'Stop'
$src = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$serverJs = Join-Path $src 'server.js'
if (-not (Test-Path $serverJs)) { throw "server.js not found in $src" }
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { throw 'Node.js is not installed or not on PATH (Node 22.13 or newer is required).' }

# Where AppForge writes: read config\local.json the same way the server does (relative paths are inside the AppForge folder).
$cfgFile = Join-Path $src 'config\local.json'
$cfg = @{}
if (Test-Path $cfgFile) { (Get-Content $cfgFile -Raw | ConvertFrom-Json).PSObject.Properties | ForEach-Object { $cfg[$_.Name] = [string]$_.Value } }
function Resolve-Setting($name, $default) {
  $v = if ($cfg.ContainsKey($name) -and $cfg[$name]) { $cfg[$name] } else { $default }
  if ([System.IO.Path]::IsPathRooted($v)) { $v } else { Join-Path $src $v }
}
$dataDir = Resolve-Setting 'DATA_DIR' 'data'
$dbFile = Resolve-Setting 'DB' 'appforge.db'
$writable = @($dataDir)
foreach ($k in 'LOG_DIR', 'BACKUP_DIR') { if ($cfg.ContainsKey($k) -and $cfg[$k]) { $writable += (Resolve-Setting $k '') } }
$dbDir = Split-Path $dbFile -Parent
$dbInsideData = ([System.IO.Path]::GetFullPath($dbDir) + '\').StartsWith([System.IO.Path]::GetFullPath($dataDir) + '\', [StringComparison]::OrdinalIgnoreCase) -or
                ([System.IO.Path]::GetFullPath($dbDir) -ieq [System.IO.Path]::GetFullPath($dataDir))

Write-Output "AppForge folder : $src"
Write-Output "Node            : $node"
Write-Output "Runs as         : $RunAs"
Write-Output "Settings file   : $(if (Test-Path $cfgFile) { $cfgFile } else { '(none - built-in defaults)' })"
Write-Output "Database        : $dbFile"
Write-Output "Writable folders: $($writable -join ', ')"
if (-not $dbInsideData) {
  Write-Warning "The database is outside the data folder. The service account would need write access to $dbDir."
  Write-Warning 'Recommended: stop AppForge, move appforge.db into the data folder and set "DB": "data/appforge.db" in config\local.json.'
}
if (-not $cfg.ContainsKey('NODE_ENV')) { Write-Warning 'config\local.json does not set "NODE_ENV": "production".' }

if ($WhatIf) {
  Write-Output "WhatIf: would register scheduled task '$TaskName' running `"$node`" server.js in $src at startup as $RunAs, restarting every minute on failure."
  exit 0
}

$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) { throw 'Run this from an elevated PowerShell (Run as administrator).' }
if (-not $dbInsideData -and $RunAs -match 'LocalService|NetworkService') { throw 'Move the database into the data folder first (see the warning above), or pass -RunAs with an account that may write there.' }

# Data folders: create and give the service account Modify rights (inherited by new files).
foreach ($d in $writable) {
  if (-not (Test-Path $d)) { New-Item -ItemType Directory -Path $d | Out-Null }
  & icacls $d /grant "${RunAs}:(OI)(CI)M" /T /Q | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "Could not grant $RunAs access to $d" }
}
# Read access to the program folder (no write access, so the service can't change its own code).
& icacls $src /grant "${RunAs}:(OI)(CI)RX" /Q | Out-Null

$action = New-ScheduledTaskAction -Execute $node -Argument '"server.js"' -WorkingDirectory $src
$trigger = New-ScheduledTaskTrigger -AtStartup
$settings = New-ScheduledTaskSettingsSet -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) `
  -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew
$principal = New-ScheduledTaskPrincipal -UserId $RunAs -LogonType ServiceAccount -RunLevel Limited
Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Principal $principal `
  -Description 'AppForge server (node server.js). Installed by deploy\windows\install-service.ps1' -Force | Out-Null
Start-ScheduledTask -TaskName $TaskName
Write-Output "Installed and started '$TaskName'. Check: Get-ScheduledTask $TaskName ; logs in $dataDir\logs (or LOG_DIR)."
