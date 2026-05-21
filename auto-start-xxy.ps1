# WeChat-xxy auto-start script (called by scheduled task)
# Only start if not already running to avoid duplicates
$info = & pm2 show xxy 2>$null
if ($LASTEXITCODE -ne 0) {
    # Process not in pm2 list, fresh start
    & pm2 start index.mjs --name xxy --update-env
} elseif ($info -match "status\s+│\s+stopped|status\s+│\s+errored") {
    # Process exists but crashed, restart it
    & pm2 restart xxy --update-env
}
& pm2 save
