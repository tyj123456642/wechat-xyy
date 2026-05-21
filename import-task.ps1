#Requires -RunAsAdministrator
$xmlPath = Join-Path $PSScriptRoot "task.xml"
$taskName = "WeChat-xxy-AutoStart"

# Read the UTF-8 XML and write as UTF-16LE (what schtasks expects)
$xml = [System.IO.File]::ReadAllText($xmlPath, [System.Text.Encoding]::UTF8)
[System.IO.File]::WriteAllText($xmlPath, $xml, [System.Text.Encoding]::Unicode)

# Import the task
schtasks /Create /TN $taskName /XML $xmlPath /F

Write-Host ""
Write-Host "[OK] Task imported from XML" -ForegroundColor Green
Write-Host ""
Read-Host "Press Enter"
