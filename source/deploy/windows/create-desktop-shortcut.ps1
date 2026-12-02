<#
.SYNOPSIS
  Puts an "AppForge" shortcut (with the AppForge icon) on your Desktop and in the Start menu. It runs
  launch-appforge.ps1: starts AppForge if needed and opens it in the browser.
.PARAMETER WithStop
  Also add a "Stop AppForge" shortcut to the Start menu.
.PARAMETER Remove
  Remove the shortcuts again.
.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File deploy\windows\create-desktop-shortcut.ps1
#>
param([switch]$WithStop, [switch]$Remove)
$ErrorActionPreference = 'Stop'
$Source = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$launcher = Join-Path $PSScriptRoot 'launch-appforge.ps1'
$icon = Join-Path $PSScriptRoot 'appforge.ico'
$desktop = [Environment]::GetFolderPath('Desktop')                 # the real Desktop, also when OneDrive moves it
$menu = Join-Path ([Environment]::GetFolderPath('Programs')) 'AppForge'
$targets = @((Join-Path $desktop 'AppForge.lnk'), (Join-Path $menu 'AppForge.lnk'), (Join-Path $menu 'Stop AppForge.lnk'))

if ($Remove) {
  foreach ($t in $targets) { if (Test-Path $t) { Remove-Item $t; "Removed $t" } }
  if ((Test-Path $menu) -and -not (Get-ChildItem $menu)) { Remove-Item $menu }
  exit 0
}
foreach ($f in @($launcher, $icon)) { if (-not (Test-Path $f)) { throw "Missing $f" } }
New-Item -ItemType Directory -Force $menu | Out-Null
$ps = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$shell = New-Object -ComObject WScript.Shell
function New-Shortcut([string]$path, [string]$arguments, [string]$description) {
  $s = $shell.CreateShortcut($path)
  $s.TargetPath = $ps
  $s.Arguments = $arguments
  $s.WorkingDirectory = $Source
  $s.IconLocation = "$icon,0"
  $s.Description = $description
  $s.WindowStyle = 7                                               # minimized: no console window in the way
  $s.Save()
  "Created $path"
}
$run = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$launcher`""
New-Shortcut (Join-Path $desktop 'AppForge.lnk') $run 'Start AppForge and open it in your browser'
New-Shortcut (Join-Path $menu 'AppForge.lnk') $run 'Start AppForge and open it in your browser'
if ($WithStop) { New-Shortcut (Join-Path $menu 'Stop AppForge.lnk') "$run -Stop" 'Stop AppForge (started from the shortcut)' }
