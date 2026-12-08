# Read-only environment check for RetailSense on Windows (RetailSense.bat -> "check").
# It changes no files, services or databases and never prints secret values.
$ErrorActionPreference = 'Stop'
$ProjectRoot = Split-Path -Parent $PSScriptRoot
. (Join-Path $PSScriptRoot 'windows-runtime.ps1')
$problems = 0
function Report([bool]$Ok, [string]$Label, [string]$Hint = '') {
    if ($Ok) { Write-Host "[OK]   $Label" }
    else {
        Write-Host "[MISS] $Label" -ForegroundColor Yellow
        if ($Hint) { Write-Host "       -> $Hint" }
        $script:problems++
    }
}

Report ([Environment]::Is64BitOperatingSystem -and [Environment]::OSVersion.Version.Major -ge 10) 'Windows 10/11 64-bit' 'RetailSense supports 64-bit Windows 10/11 on Intel/AMD.'
Report (-not $ProjectRoot.StartsWith('\\')) 'Project on a local disk' 'Copy or clone the project to a local drive (not a network share).'
Report (Test-Path -LiteralPath (Join-Path $ProjectRoot 'backend/.env')) 'backend/.env created by setup' 'Run option 1 (Setup-SmartRetail.bat).'
$installed = @('backend/node_modules/.bin/prisma.cmd', 'frontend/node_modules/.bin/next.cmd', 'ml-service/.venv/Scripts/python.exe') |
    Where-Object { -not (Test-Path -LiteralPath (Join-Path $ProjectRoot $_)) }
Report ($installed.Count -eq 0) 'Node, Python and project dependencies installed' 'Run option 1 (Setup-SmartRetail.bat).'
$database = $false
try { $database = Test-Path -LiteralPath (Join-Path (Get-ProjectPostgresRoot $ProjectRoot) 'data/PG_VERSION') } catch { $database = $false }
Report $database 'Portable PostgreSQL initialized' 'Run option 1 (Setup-SmartRetail.bat).'

$envFile = Join-Path $ProjectRoot 'backend/.env'
if (Test-Path -LiteralPath $envFile) {
    $values = Read-ProjectEnvironment $envFile
    Report ([bool]$values.GEMINI_API_KEY) 'GEMINI_API_KEY set (AI assistants)' 'Open backend/.env and paste your Google AI Studio key into GEMINI_API_KEY.'
    $ngrok = $null
    if ($values.NGROK_PATH -and (Test-Path -LiteralPath $values.NGROK_PATH)) { $ngrok = $values.NGROK_PATH }
    elseif (Test-Path -LiteralPath (Join-Path $ProjectRoot '.local\ngrok\ngrok.exe')) { $ngrok = Join-Path $ProjectRoot '.local\ngrok\ngrok.exe' }
    else { $command = Get-Command ngrok -ErrorAction SilentlyContinue; if ($command) { $ngrok = $command.Source } }
    Report ($null -ne $ngrok) 'ngrok installed (only for public access)' 'Install ngrok from Microsoft Store (or: winget install ngrok -s msstore).'
    $configured = [bool]$values.NGROK_AUTHTOKEN
    if (-not $configured) {
        # Microsoft Store (MSIX) builds keep their config under the package folder.
        $files = @((Join-Path $env:LOCALAPPDATA 'ngrok\ngrok.yml'), (Join-Path $env:USERPROFILE '.config\ngrok\ngrok.yml')) +
            @(Get-ChildItem -Path (Join-Path $env:LOCALAPPDATA 'Packages') -Filter 'ngrok.yml' -Recurse -Depth 5 -ErrorAction SilentlyContinue |
                Where-Object { $_.DirectoryName -like '*ngrok*' } | ForEach-Object { $_.FullName })
        foreach ($file in $files) {
            if ((Test-Path -LiteralPath $file) -and (Select-String -LiteralPath $file -Pattern '^\s*authtoken:\s*\S' -Quiet)) { $configured = $true }
        }
    }
    Report $configured 'ngrok authtoken configured' 'Paste your token into NGROK_AUTHTOKEN in backend/.env (most reliable), or run: ngrok config add-authtoken <your-token>.'
    Report ([bool]$values.NGROK_DOMAIN) 'NGROK_DOMAIN set (fixed public URL)' 'Optional. Paste your free static domain from dashboard.ngrok.com/domains; empty = random URL.'
}
Write-Host ''
if ($problems -eq 0) { Write-Host 'Everything is ready.' }
else { Write-Host "$problems item(s) need attention (see -> hints). Items about ngrok matter only for public access." }
exit 0
