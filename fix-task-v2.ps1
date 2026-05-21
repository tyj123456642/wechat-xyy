#Requires -RunAsAdministrator
$taskName = "WeChat-xxy-AutoStart"
$scriptPath = "C:\xxy-bot\auto-start-xxy.ps1"

Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue

$action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-ExecutionPolicy Bypass -WindowStyle Hidden -File `"$scriptPath`""
$trigger = New-ScheduledTaskTrigger -AtLogOn
$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries

Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force

Write-Host ""
Write-Host "[OK] Task registered via junction path:" -ForegroundColor Green
(Get-ScheduledTask -TaskName $taskName).Actions | Format-List Execute, Arguments
Read-Host "Press Enter"
