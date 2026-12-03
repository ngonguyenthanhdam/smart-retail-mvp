[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [ValidateSet('Open', 'Close', 'Status')]
    [string]$Action,

    # Skips the typed confirmation. Use only when the project owner has already approved public access.
    [switch]$IUnderstandThisIsPublic,

    # Open the tunnel and write the allowlist only; start the demo later with Start-SmartRetail-Demo.bat.
    [switch]$NoStart,

    # Optional Cloudflare email gate: visitors must enter a one-time PIN sent to one of these addresses
    # (for example the examiners). Requires a recent cloudflared that supports --allowed-mail.
    [string[]]$AllowedMail = @()
)

# Public demo through a Cloudflare Quick Tunnel (Prompt 06, option A).
# Order: tunnel hostname first -> allowlist (.local/public-demo.env) -> app. Until the app is up,
# the hostname only returns a Cloudflare error page. Only port 3100 (the Next build) is published;
# the backend, PostgreSQL, Ollama, FastAPI and Mailpit stay on loopback.
# Quick Tunnel limits: random hostname per start, no SLA, max 200 in-flight requests, no SSE,
# the computer and network must stay on. https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/

$ErrorActionPreference = 'Stop'
$ProjectRoot = Split-Path -Parent $PSScriptRoot
. (Join-Path $PSScriptRoot 'windows-runtime.ps1')
$LocalDirectory = Join-Path $ProjectRoot '.local'
$StateDirectory = Join-Path $LocalDirectory 'public-demo'
$PublicFile = Join-Path $LocalDirectory 'public-demo.env'
$PidFile = Join-Path $StateDirectory 'cloudflared.pid'
$LogFile = Join-Path $StateDirectory 'cloudflared.log'
$EntryUrl = 'http://127.0.0.1:3100'
$OnWindows = $PSVersionTable.PSEdition -eq 'Desktop' -or $IsWindows
# Accept "-AllowedMail a@x.vn,b@y.vn" from a .bat (one string) as well as a PowerShell array.
$AllowedMail = @($AllowedMail | ForEach-Object { $_ -split ',' } | ForEach-Object { $_.Trim() } | Where-Object { $_ })

function Find-Cloudflared {
    $candidates = @()
    if ($env:RETAILSENSE_CLOUDFLARED) { $candidates += $env:RETAILSENSE_CLOUDFLARED }
    $candidates += @(
        (Join-Path $LocalDirectory 'cloudflared\cloudflared.exe'),
        (Join-Path $LocalDirectory 'cloudflared\cloudflared-windows-amd64.exe')
    )
    foreach ($candidate in $candidates) {
        if (Test-Path -LiteralPath $candidate -PathType Leaf) { return $candidate }
    }
    $command = Get-Command cloudflared -ErrorAction SilentlyContinue
    if ($null -ne $command) { return $command.Source }
    return $null
}

function Get-TunnelProcess {
    if (-not (Test-Path -LiteralPath $PidFile)) { return $null }
    $id = [int](Get-Content -LiteralPath $PidFile -Raw)
    $process = Get-Process -Id $id -ErrorAction SilentlyContinue
    if ($null -ne $process -and $process.ProcessName -like 'cloudflared*') { return $process }
    return $null
}

function Close-Tunnel {
    $process = Get-TunnelProcess
    if ($null -ne $process) {
        Stop-Process -Id $process.Id
        Write-Host '[OK] Public tunnel stopped.'
    }
    else {
        Write-Host '[INFO] No public tunnel started by this script is running.'
    }
    foreach ($file in @($PidFile, $PublicFile)) {
        if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file }
    }
    Write-Host 'Nothing is reachable from the Internet now. Localhost keeps working.'
    Write-Host 'Restart Start-SmartRetail-Demo.bat (or close its windows) to drop the old hostname from the backend allowlist.'
}

try {
    if ($Action -eq 'Status') {
        $process = Get-TunnelProcess
        if ($null -eq $process) { Write-Host 'Public tunnel: closed' }
        else { Write-Host "Public tunnel: running (process $($process.Id))" }
        if (Test-Path -LiteralPath $PublicFile) {
            Write-Host "Allowed public origin: $((Read-ProjectEnvironment $PublicFile).PUBLIC_ORIGIN)"
        }
        exit 0
    }
    if ($Action -eq 'Close') {
        Close-Tunnel
        exit 0
    }

    Write-Host 'This publishes the RetailSense demo build (port 3100, Sandbox database) on a random https://*.trycloudflare.com address.'
    if ($AllowedMail.Count -gt 0) {
        Write-Host "Visitors must confirm a one-time PIN sent to: $($AllowedMail -join ', ')"
    }
    else {
        Write-Host 'Anyone with the address can open the login page. Use only the separate demo accounts with strong passwords.'
    }
    if (-not $IUnderstandThisIsPublic) {
        $answer = Read-Host 'Type PUBLIC to continue'
        if ($answer -cne 'PUBLIC') {
            Write-Host 'Cancelled. Nothing was published.'
            exit 2
        }
    }
    if ($null -ne (Get-TunnelProcess)) { throw 'A public tunnel is already running. Run Close-PublicDemo.bat first.' }
    foreach ($port in 3100, 3101) {
        if (Test-ProjectPort $port) {
            throw "Port $port is in use. Close the Sandbox or demo windows first so the backend starts with the new public hostname."
        }
    }
    $cloudflared = Find-Cloudflared
    if ($null -eq $cloudflared) {
        throw 'cloudflared was not found. Put the official Windows build from https://github.com/cloudflare/cloudflared/releases in .local\cloudflared\cloudflared.exe.'
    }
    New-Item -ItemType Directory -Force -Path $StateDirectory | Out-Null
    foreach ($file in @($LogFile, "$LogFile.out")) {
        if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file }
    }
    $arguments = @('tunnel', '--no-autoupdate', '--url', $EntryUrl)
    foreach ($mail in $AllowedMail) {
        if ($mail -notmatch '^(\*|[^@\s]+)@[^@\s]+\.[^@\s]+$') { throw "Invalid -AllowedMail value: $mail" }
        $arguments += @('--allowed-mail', $mail)
    }
    $start = @{
        FilePath               = $cloudflared
        ArgumentList           = $arguments
        RedirectStandardError  = $LogFile
        RedirectStandardOutput = "$LogFile.out"
        PassThru               = $true
    }
    if ($OnWindows) { $start.WindowStyle = 'Hidden' }
    $tunnel = Start-Process @start
    Set-Content -LiteralPath $PidFile -Value $tunnel.Id -Encoding ASCII

    $origin = $null
    $deadline = [DateTime]::UtcNow.AddSeconds(60)
    while ($null -eq $origin -and [DateTime]::UtcNow -lt $deadline -and -not $tunnel.HasExited) {
        Start-Sleep -Milliseconds 500
        foreach ($file in @($LogFile, "$LogFile.out")) {
            if (Test-Path -LiteralPath $file) {
                $match = Select-String -LiteralPath $file -Pattern 'https://[a-z0-9-]+\.trycloudflare\.com' | Select-Object -First 1
                if ($null -ne $match) { $origin = $match.Matches[0].Value.ToLowerInvariant() }
            }
        }
    }
    if ($null -eq $origin) {
        Close-Tunnel
        throw 'No Quick Tunnel hostname within 60 seconds. Check the network, or remove a config.yml in %USERPROFILE%\.cloudflared, which blocks Quick Tunnels.'
    }
    Set-Content -LiteralPath $PublicFile -Value "PUBLIC_ORIGIN=$origin" -Encoding ASCII
    Write-Host "[OK] Tunnel hostname reserved and allowlisted: $origin"
    if ($NoStart) {
        Write-Host 'App not started (-NoStart). Run Start-SmartRetail-Demo.bat next; until then the hostname shows an error page.'
        exit 0
    }
    & (Join-Path $ProjectRoot 'start-dev.ps1') -PublicDemo -NoBrowser
    if ($LASTEXITCODE -ne 0) {
        Write-Host '[ERROR] The demo build did not start. Closing the tunnel.' -ForegroundColor Red
        Close-Tunnel
        exit 1
    }
    Write-Host ''
    Write-Host "PUBLIC DEMO URL: $origin"
    Write-Host 'Share it only with your audience. Close-PublicDemo.bat ends public access; localhost keeps working.'
}
catch {
    Write-Host "[ERROR] $($_.Exception.Message)" -ForegroundColor Red
    exit 1
}
