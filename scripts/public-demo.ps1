[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [ValidateSet('Open', 'Close', 'Status')]
    [string]$Action,

    # Skips the typed confirmation. Use only when the project owner has already approved public access.
    [switch]$IUnderstandThisIsPublic,

    # Open the tunnel and write the allowlist only; start the services later with Start-SmartRetail.bat -Public.
    [switch]$NoStart
)

# Public customer storefront through ngrok.
# Order: ngrok endpoint -> allowlist (.local/public-demo.env) -> services (start-dev.ps1 -Public).
# Only the customer-only Next build (STOREFRONT_PORT, default 3200, loopback) is published. The back office
# (http://localhost:3000), backend, PostgreSQL, FastAPI, Ollama and Mailpit stay on this computer.
# Configuration lives in backend/.env (git-ignored): NGROK_DOMAIN, NGROK_AUTHTOKEN (optional when
# "ngrok config add-authtoken" was run), STOREFRONT_PORT. Never commit the authtoken.

$ErrorActionPreference = 'Stop'
$ProjectRoot = Split-Path -Parent $PSScriptRoot
. (Join-Path $PSScriptRoot 'windows-runtime.ps1')
$LocalDirectory = Join-Path $ProjectRoot '.local'
$StateDirectory = Join-Path $LocalDirectory 'public-demo'
$PublicFile = Join-Path $LocalDirectory 'public-demo.env'
$PidFile = Join-Path $StateDirectory 'ngrok.pid'
$LogFile = Join-Path $StateDirectory 'ngrok.log'
$EnvFile = Join-Path $ProjectRoot 'backend/.env'

function Get-Settings {
    if (-not (Test-Path -LiteralPath $EnvFile)) { throw 'backend/.env was not found. Run Setup-SmartRetail.bat first.' }
    $values = Read-ProjectEnvironment $EnvFile
    $port = if ($values.STOREFRONT_PORT) { [int]$values.STOREFRONT_PORT } else { 3200 }
    if ($port -lt 1024 -or $port -gt 65535 -or $port -in 3000, 3001, 8000, 5432) {
        throw "STOREFRONT_PORT=$port is not allowed. Use a free port such as 3200."
    }
    $domain = ([string]$values.NGROK_DOMAIN).Trim()
    $origin = $null
    if ($domain) {
        $domain = ($domain -replace '^https?://', '').TrimEnd('/')
        if ($domain -notmatch '^[a-z0-9-]+(\.[a-z0-9-]+)+$') {
            throw 'NGROK_DOMAIN must be a hostname such as your-name.ngrok-free.dev (no path).'
        }
        $origin = "https://$($domain.ToLowerInvariant())"
    }
    return @{ Port = $port; Origin = $origin; Token = ([string]$values.NGROK_AUTHTOKEN).Trim(); Path = ([string]$values.NGROK_PATH).Trim() }
}

function Find-Ngrok([string]$Configured) {
    foreach ($candidate in @($Configured, (Join-Path $LocalDirectory 'ngrok\ngrok.exe'))) {
        if ($candidate -and (Test-Path -LiteralPath $candidate -PathType Leaf)) { return $candidate }
    }
    $command = Get-Command ngrok -ErrorAction SilentlyContinue
    if ($null -ne $command) { return $command.Source }
    return $null
}

function Get-TunnelProcess {
    if (-not (Test-Path -LiteralPath $PidFile)) { return $null }
    $id = [int](Get-Content -LiteralPath $PidFile -Raw)
    $process = Get-Process -Id $id -ErrorAction SilentlyContinue
    if ($null -ne $process -and $process.ProcessName -like 'ngrok*') { return $process }
    return $null
}

function Close-Tunnel {
    $process = Get-TunnelProcess
    if ($null -ne $process) {
        Stop-Process -Id $process.Id
        Write-Host '[OK] ngrok tunnel stopped.'
    }
    else {
        Write-Host '[INFO] No ngrok tunnel started by this script is running.'
    }
    foreach ($file in @($PidFile, $PublicFile)) {
        if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file }
    }
    Write-Host 'Nothing is reachable from the Internet now. The back office on http://localhost:3000 keeps working.'
    Write-Host 'Close the Backend and Public Storefront windows (Ctrl+C) to leave public mode completely.'
}

function Show-NgrokLog {
    foreach ($file in @($LogFile, "$LogFile.err")) {
        if (Test-Path -LiteralPath $file) {
            Get-Content -LiteralPath $file -Tail 12 | ForEach-Object {
                # Never echo an authtoken that ngrok might print.
                Write-Host ('  ' + ($_ -replace '[0-9A-Za-z]{20,}_[0-9A-Za-z]{10,}', '<hidden>'))
            }
        }
    }
}

try {
    if ($Action -eq 'Status') {
        $process = Get-TunnelProcess
        if ($null -eq $process) { Write-Host 'Public tunnel (ngrok): closed' }
        else { Write-Host "Public tunnel (ngrok): running (process $($process.Id))" }
        if (Test-Path -LiteralPath $PublicFile) {
            Write-Host "Public URL: $((Read-ProjectEnvironment $PublicFile).PUBLIC_ORIGIN)"
        }
        exit 0
    }
    if ($Action -eq 'Close') {
        Close-Tunnel
        exit 0
    }

    $settings = Get-Settings
    Write-Host 'This publishes the RetailSense CUSTOMER storefront (shop, sign-up, sign-in, orders) through ngrok.'
    Write-Host 'Orders are saved in the main database on this computer. Admin, manager and staff pages stay local.'
    if (-not $IUnderstandThisIsPublic) {
        $answer = Read-Host 'Type PUBLIC to continue'
        if ($answer -cne 'PUBLIC') {
            Write-Host 'Cancelled. Nothing was published.'
            exit 2
        }
    }
    if ($null -ne (Get-TunnelProcess)) { throw 'A public tunnel is already running. Run Close-PublicDemo.bat first.' }
    if (Test-ProjectPort $settings.Port) {
        throw "Port $($settings.Port) is in use. Close the old Public Storefront window or set another STOREFRONT_PORT in backend/.env."
    }
    $ngrok = Find-Ngrok $settings.Path
    if ($null -eq $ngrok) {
        throw 'ngrok was not found. Install it from Microsoft Store (or: winget install ngrok -s msstore), run "ngrok config add-authtoken <token>" once, then retry.'
    }

    New-Item -ItemType Directory -Force -Path $StateDirectory | Out-Null
    foreach ($file in @($LogFile, "$LogFile.err")) {
        if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file }
    }
    $arguments = @('http', "127.0.0.1:$($settings.Port)", '--log', 'stdout', '--log-format', 'logfmt', '--inspect=false')
    if ($settings.Origin) { $arguments += @('--url', $settings.Origin) }
    # The authtoken goes through the environment, never the command line (visible to other processes).
    $previousToken = $env:NGROK_AUTHTOKEN
    if ($settings.Token) { $env:NGROK_AUTHTOKEN = $settings.Token }
    try {
        $tunnel = Start-Process -FilePath $ngrok -ArgumentList $arguments -RedirectStandardOutput $LogFile `
            -RedirectStandardError "$LogFile.err" -WindowStyle Hidden -PassThru
    }
    finally {
        $env:NGROK_AUTHTOKEN = $previousToken
    }
    Set-Content -LiteralPath $PidFile -Value $tunnel.Id -Encoding ASCII

    $origin = $null
    $deadline = [DateTime]::UtcNow.AddSeconds(45)
    while ($null -eq $origin -and [DateTime]::UtcNow -lt $deadline -and -not $tunnel.HasExited) {
        Start-Sleep -Milliseconds 500
        if (Test-Path -LiteralPath $LogFile) {
            $match = Select-String -LiteralPath $LogFile -Pattern 'msg="started tunnel".*url=(https://[^\s"]+)' | Select-Object -First 1
            if ($null -ne $match) { $origin = $match.Matches[0].Groups[1].Value.TrimEnd('/').ToLowerInvariant() }
        }
    }
    if ($null -eq $origin) {
        Write-Host '[ERROR] ngrok did not start a tunnel. Last log lines:' -ForegroundColor Red
        Show-NgrokLog
        Close-Tunnel
        throw 'Check NGROK_DOMAIN and the authtoken ("ngrok config add-authtoken <token>" or NGROK_AUTHTOKEN in backend/.env). A free account allows one ngrok session: close other ngrok windows.'
    }
    if ($settings.Origin -and $origin -ne $settings.Origin) {
        Close-Tunnel
        throw "ngrok opened $origin instead of NGROK_DOMAIN=$($settings.Origin)."
    }
    Set-Content -LiteralPath $PublicFile -Value "PUBLIC_ORIGIN=$origin" -Encoding ASCII
    Write-Host "[OK] ngrok tunnel ready and allowlisted: $origin -> http://127.0.0.1:$($settings.Port)"
    if ($NoStart) {
        Write-Host 'Services not started (-NoStart). Run Start-SmartRetail.bat -Public next; until then the URL shows an ngrok error page.'
        exit 0
    }
    & (Join-Path $ProjectRoot 'start-dev.ps1') -Public
    if ($LASTEXITCODE -ne 0) {
        Write-Host '[ERROR] The public services did not start. Closing the tunnel.' -ForegroundColor Red
        Close-Tunnel
        exit 1
    }
    try {
        $check = Invoke-WebRequest -Uri "$origin/api/health" -UseBasicParsing -TimeoutSec 20 -Headers @{ 'ngrok-skip-browser-warning' = '1' }
        if (($check.Content | ConvertFrom-Json).public -eq $true) { Write-Host '[OK] The public URL reaches the storefront and the backend.' }
        else { Write-Host '[WARN] The public URL answered, but not from the public backend. Check the service windows.' }
    }
    catch {
        Write-Host "[WARN] Could not verify the public URL from this computer: $($_.Exception.Message)"
    }
    Write-Host ''
    Write-Host "PUBLIC STOREFRONT URL : $origin/shop"
    Write-Host 'BACK OFFICE (local)   : http://localhost:3000'
    Write-Host 'Close-PublicDemo.bat ends public access; the back office keeps working on this computer.'
}
catch {
    Write-Host "[ERROR] $($_.Exception.Message)" -ForegroundColor Red
    exit 1
}
