$outFile = "$env:TEMP\task-check.txt"
$xmlPath = "C:\Windows\System32\Tasks\WeChat-xxy-AutoStart"
$sb = [System.Text.StringBuilder]::new()

if (Test-Path $xmlPath) {
    $bytes = [System.IO.File]::ReadAllBytes($xmlPath)
    $xml = [System.Text.Encoding]::UTF8.GetString($bytes)
    [void]$sb.AppendLine("=== Task XML (first 2000 chars) ===")
    [void]$sb.AppendLine($xml.Substring(0, [Math]::Min(2000, $xml.Length)))
    [void]$sb.AppendLine("")
    if ($xml -match '<Arguments>(.+?)</Arguments>') {
        $args = $Matches[1]
        [void]$sb.AppendLine("Arguments: $args")
        $argBytes = [System.Text.Encoding]::UTF8.GetBytes($args)
        $hex = ($argBytes | ForEach-Object { '{0:X2}' -f $_ }) -join ' '
        [void]$sb.AppendLine("Arguments hex: $hex")
    }
} else {
    [void]$sb.AppendLine("Task XML not found at $xmlPath")
    Get-ChildItem "C:\Windows\System32\Tasks" -Recurse -Filter "*xxy*" 2>$null | ForEach-Object { [void]$sb.AppendLine("Found: $($_.FullName)") }
    Get-ChildItem "C:\Windows\System32\Tasks" -Recurse -Filter "*WeChat*" 2>$null | ForEach-Object { [void]$sb.AppendLine("Found: $($_.FullName)") }
}

[System.IO.File]::WriteAllText($outFile, $sb.ToString(), [System.Text.Encoding]::UTF8)
