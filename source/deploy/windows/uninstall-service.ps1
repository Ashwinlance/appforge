<#
.SYNOPSIS
  Stops AppForge and removes the "AppForge" scheduled task created by install-service.ps1. Data is not touched.
  Run from an elevated PowerShell:  powershell -ExecutionPolicy Bypass -File deploy\windows\uninstall-service.ps1
#>
param([string]$TaskName = 'AppForge')
$ErrorActionPreference = 'Stop'
$task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
if (-not $task) { Write-Output "No scheduled task named '$TaskName' - nothing to do."; exit 0 }
Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue   # ends the running node process
Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
Write-Output "Removed '$TaskName'. Your data folder and database were left as they are."
