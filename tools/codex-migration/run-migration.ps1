$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$env:PYTHONUTF8 = '1'
$env:PYTHONDONTWRITEBYTECODE = '1'
Write-Host 'Scraper project relocation: D:\001-vibecoding\scraper -> D:\project\scraper'
Write-Host 'Completely exit ChatGPT, Codex desktop, and Codex CLI before continuing.'
Write-Host 'This program creates metadata backups and verifies every project file.'
$taskMigrationExit = 1
try {
    & 'C:\Python312\python.exe' -u (Join-Path $PSScriptRoot 'migrate.py') --apply
    $taskMigrationExit = $LASTEXITCODE
    if ($taskMigrationExit -eq 0) {
        Write-Host 'SUCCESS: relocation and verification completed. You may reopen Codex.' -ForegroundColor Green
        Write-Host 'Report: C:\Users\Administrator\.codex\migration-backups\last-scraper-result.json'
    } else {
        Write-Host 'Migration did not complete. Read the message above; do not move files manually.' -ForegroundColor Yellow
    }
} catch {
    Write-Host ('Migration could not start: ' + $_.Exception.Message) -ForegroundColor Red
}
[void](Read-Host 'Press Enter to close this window')
exit $taskMigrationExit
