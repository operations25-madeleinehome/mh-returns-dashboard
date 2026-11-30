# Rebuild the dashboard data from the Drive workbooks and push it; GitHub Actions then redeploys the site.
# Usage:  .\publish.ps1            (or:  .\publish.ps1 -Message "Added November returns")
param([string]$Message = "Refresh returns data")
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

python scripts/build_data.py
if ($LASTEXITCODE -ne 0) { throw "Data build failed - nothing was published." }

git add site
git diff --cached --quiet
if ($LASTEXITCODE -eq 0) { Write-Host "No data changes since the last publish."; exit 0 }

git commit -m "$Message ($(Get-Date -Format 'yyyy-MM-dd HH:mm'))"
git push
Write-Host "Pushed. The site updates in about a minute once the 'Deploy dashboard' action finishes."
