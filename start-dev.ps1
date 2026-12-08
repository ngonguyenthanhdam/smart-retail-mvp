[CmdletBinding()]
param(
    [switch]$NoBrowser,
    [switch]$Sandbox,
    # Public storefront for ngrok (started by Open-PublicDemo.bat): main database, backend on loopback
    # with PUBLIC_ORIGIN, and a customer-only Next build on STOREFRONT_PORT. The back office stays on
    # http://localhost:3000. It opens no Internet access by itself (see scripts/public-demo.ps1).
    [switch]$Public,

    [ValidateSet('ML', 'Backend', 'Frontend', 'Storefront', 'Mailpit')]
    [string]$Service
)

$ErrorActionPreference = 'Stop'
if ($Public -and $Sandbox) { throw 'Use either -Public or -Sandbox, not both.' }
$ProjectRoot = $PSScriptRoot
$LauncherPath = $PSCommandPath
$PowerShellExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$LocalDirectory = Join-Path $ProjectRoot '.local'
. (Join-Path $ProjectRoot 'scripts/windows-runtime.ps1')
$Services = @(
    @{
        Name = 'ML'
        Title = 'ML Service'
        Directory = 'ml-service'
        Port = 8000
        Url = 'http://127.0.0.1:8000/health'
    },
    @{
        Name = 'Backend'
        Title = 'Backend'
        Directory = 'backend'
        Port = 3001
        Url = 'http://127.0.0.1:3001/health'
    },
    @{
        Name = 'Frontend'
        Title = 'Frontend'
        Directory = 'frontend'
        Port = 3000
        Url = 'http://127.0.0.1:3000'
    }
)
if ($Sandbox) {
    foreach ($entry in $Services) {
        $entry.Port += 100
        $entry.Url = $entry.Url -replace ':\d+', (':' + $entry.Port)
    }
}
$BackendEnvFile = Join-Path $ProjectRoot 'backend/.env'
$PublicOriginFile = Join-Path $LocalDirectory 'public-demo.env'
if ($Public) {
    $storefrontPort = 3200
    if (Test-Path -LiteralPath $BackendEnvFile) {
        $configuredPort = (Read-ProjectEnvironment $BackendEnvFile).STOREFRONT_PORT
        if ($configuredPort) { $storefrontPort = [int]$configuredPort }
    }
    $Services += @{
        Name = 'Storefront'
        Title = 'Public Storefront'
        Directory = 'frontend'
        Port = $storefrontPort
        Url = "http://127.0.0.1:$storefrontPort/shop"
    }
}
if (!$Sandbox -and (Test-Path -LiteralPath (Join-Path $LocalDirectory 'mailpit/mailpit.exe'))) {
    $Services = @(@{
            Name = 'Mailpit'
            Title = 'Local Mail'
            Directory = '.local/mailpit'
            Port = 8025
            Url = 'http://127.0.0.1:8025/api/v1/info'
        }) + $Services
}

function Require-Path([string]$RelativePath, [string]$Label, [string]$PathType = 'Leaf') {
    if (-not (Test-Path -LiteralPath (Join-Path $ProjectRoot $RelativePath) -PathType $PathType)) {
        throw "$Label not found: $RelativePath. Run Setup-SmartRetail.bat once, then retry this launcher."
    }
}

function Test-Listening([int]$Port) {
    $listeners = [System.Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners()
    return @($listeners | Where-Object { $_.Port -eq $Port }).Count -gt 0
}

function Open-LaunchLock([string]$Name) {
    if ($Sandbox) { $Name = "Sandbox-$Name" }

    $lockPath = Join-Path $LocalDirectory "launcher-$Name.lock"
    try {
        return [System.IO.File]::Open($lockPath, [System.IO.FileMode]::OpenOrCreate,
            [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::None)
    }
    catch [System.IO.IOException] {
        return $null
    }
}

function Test-ServiceHealth($Entry) {
    try {
        $response = Invoke-WebRequest -Uri $Entry.Url -UseBasicParsing -TimeoutSec 2
        if ($response.StatusCode -ne 200) {
            return $false
        }
        if ($Entry.Name -eq 'Frontend') {
            return $response.Content -match '<title>[^<]*RetailSense'
        }
        if ($Entry.Name -eq 'Storefront') {
            if ($response.Content -notmatch '<title>[^<]*RetailSense') { return $false }
            # The browser reaches the API only through the same origin: prove the proxy reaches the public backend.
            $api = Invoke-WebRequest -Uri ("http://127.0.0.1:$($Entry.Port)/api/health") -UseBasicParsing -TimeoutSec 5
            $apiBody = $api.Content | ConvertFrom-Json
            return $api.StatusCode -eq 200 -and $apiBody.status -eq 'ok' -and $apiBody.public -eq $true
        }
        $body = $response.Content | ConvertFrom-Json
        if ($Entry.Name -eq 'ML') {
            return $body.status -eq 'ok' -and $body.service -eq 'ml-service'
        }
        if ($Entry.Name -eq 'Mailpit') {
            if ($body.Version -notmatch '^v\d+\.' -or $null -eq $body.RuntimeStats) {
                return $false
            }
            $client = [Net.Sockets.TcpClient]::new()
            try {
                if (-not $client.ConnectAsync('127.0.0.1', 1025).Wait(1000)) {
                    return $false
                }
                $stream = $client.GetStream()
                $stream.ReadTimeout = 1000
                $buffer = New-Object byte[] 1024
                $length = $stream.Read($buffer, 0, $buffer.Length)
                return [Text.Encoding]::ASCII.GetString($buffer, 0, $length) -match '^220 .*Mailpit'
            }
            finally {
                $client.Dispose()
            }
        }
        return $body.status -eq 'ok' -and (!$Sandbox -or $body.environment -eq 'sandbox') -and (!$Public -or $Entry.Name -ne 'Backend' -or $body.public -eq $true)
    }
    catch {
        return $false
    }
}

function Start-ServiceConsole($Entry) {
    if (Test-Listening $Entry.Port) {
        if ($Entry.Name -ne 'Mailpit' -or $Sandbox) {
            $lock = Open-LaunchLock $Entry.Name
            if ($null -ne $lock) {
                $lock.Dispose()
                throw "Port $($Entry.Port) is in use outside this launcher. Close that service or use its checkout."
            }
        }
        Write-Host "[SKIP] $($Entry.Title) already has a listener on port $($Entry.Port); checking health."
        return
    }
    if ($Entry.Name -eq 'Mailpit' -and (Test-Listening 1025)) {
        throw 'SMTP port 1025 belongs to another process. It was left untouched.'
    }
    $probe = Open-LaunchLock $Entry.Name
    if ($null -eq $probe) {
        Write-Host "[SKIP] $($Entry.Title) already has a launcher window; waiting for readiness."
        return
    }
    $probe.Dispose()
    Write-Host "[START] $($Entry.Title)"

    $arguments = '-NoProfile -ExecutionPolicy Bypass -NoExit -File "{0}" -Service {1}' -f $LauncherPath, $Entry.Name
    if ($Sandbox) { $arguments += ' -Sandbox' }
    if ($Public) { $arguments += ' -Public' }
    if ($NoBrowser) {
        $prefix = if ($Sandbox) { 'sandbox-' } else { '' }
        $log = Join-Path $LocalDirectory ("launcher-" + $prefix + $Entry.Name)
        Start-Process -FilePath $PowerShellExe -ArgumentList ($arguments.Replace('-NoExit ', '')) -WorkingDirectory (Join-Path $ProjectRoot $Entry.Directory) -WindowStyle Hidden -RedirectStandardOutput "$log.out.log" -RedirectStandardError "$log.err.log" | Out-Null
    } else {
        Start-Process -FilePath $PowerShellExe -ArgumentList $arguments -WorkingDirectory (Join-Path $ProjectRoot $Entry.Directory) -WindowStyle Normal | Out-Null
    }
}

function Start-ProjectPostgres {
    Start-ProjectDatabase $ProjectRoot
}



if ($Service) {
    $serviceLock = $null
    try {
        $entry = $Services | Where-Object { $_.Name -eq $Service }
        $Host.UI.RawUI.WindowTitle = "Smart Retail - $($entry.Title)"
        Set-Location -LiteralPath (Join-Path $ProjectRoot $entry.Directory)
        $serviceLock = Open-LaunchLock $Service
        if ($null -eq $serviceLock -or (Test-Listening $entry.Port)) {
            Write-Host "[SKIP] $($entry.Title) is already running or starting. You may close this window."
            return
        }
        Write-Host "[INFO] Working directory: $((Get-Location).Path)"
        if ($Service -eq 'ML') {
            & (Join-Path $ProjectRoot 'ml-service\.venv\Scripts\python.exe') -m uvicorn app:app --host 127.0.0.1 --port $entry.Port
        }
        elseif ($Service -eq 'Mailpit') {
            & (Join-Path $LocalDirectory 'mailpit/mailpit.exe') --smtp 127.0.0.1:1025 --listen 127.0.0.1:8025 --allowed-hosts localhost,127.0.0.1 --database (Join-Path $LocalDirectory 'mailpit/mailpit.db') --disable-version-check --smtp-disable-rdns
        }
        else {
            Use-ProjectNode $ProjectRoot
            if ($Service -eq 'Storefront') {
                # Customer-only production build in .next-demo; the browser calls /api on the same origin,
                # and src/proxy.ts forwards only customer API calls to the loopback backend.
                $backendEntry = $Services | Where-Object { $_.Name -eq 'Backend' }
                $env:RETAILSENSE_SANDBOX = $null
                $env:NODE_ENV = $null
                $env:NEXT_PUBLIC_API_URL = '/api'
                $env:RETAILSENSE_API_PROXY_TARGET = "http://127.0.0.1:$($backendEntry.Port)"
                $env:RETAILSENSE_STOREFRONT_ONLY = 'true'
                & npm.cmd run build
                if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
                & (Join-Path $ProjectRoot 'frontend\node_modules\.bin\next.cmd') start --hostname 127.0.0.1 --port $entry.Port
                exit $LASTEXITCODE
            }
            if ($Sandbox -and $Service -eq 'Backend') {
                & node.exe (Join-Path $ProjectRoot 'scripts/start-sandbox.cjs')
                exit $LASTEXITCODE
            }
            if ($Sandbox -and $Service -eq 'Frontend') {
                $env:RETAILSENSE_SANDBOX = 'true'
                $env:NEXT_PUBLIC_API_URL = 'http://127.0.0.1:3101'
                & npm.cmd run dev -- --hostname 127.0.0.1 --port 3100
                exit $LASTEXITCODE
            }
            if ($Service -eq 'Backend') {
                $configuration = Read-ProjectEnvironment $BackendEnvFile
                foreach ($key in $configuration.Keys) {
                    [Environment]::SetEnvironmentVariable($key, $configuration[$key], 'Process')
                }
                if ($Public) {
                    # Same database and accounts; loopback only, Secure cookie and one extra allowed https origin.
                    if (-not (Test-Path -LiteralPath $PublicOriginFile)) {
                        throw 'Missing .local/public-demo.env. Start the public mode with Open-PublicDemo.bat.'
                    }
                    $env:PUBLIC_ORIGIN = (Read-ProjectEnvironment $PublicOriginFile).PUBLIC_ORIGIN
                    $env:AUTH_COOKIE_SECURE = 'true'
                    $env:BIND_HOST = '127.0.0.1'
                }
            }
            else {
                $env:NODE_ENV = $null
                $env:NEXT_PUBLIC_API_URL = $null
                $frontendEnv = Join-Path $ProjectRoot 'frontend/.env.local'
                if (Test-Path -LiteralPath $frontendEnv) {
                    $env:NEXT_PUBLIC_API_URL = (Read-ProjectEnvironment $frontendEnv).NEXT_PUBLIC_API_URL
                }
            }
            & npm.cmd run dev
        }
        if ($LASTEXITCODE -ne 0) {
            Write-Host "[ERROR] $($entry.Title) exited with code $LASTEXITCODE. Review the logs above." -ForegroundColor Red
        }
    }
    catch {
        Write-Host "[ERROR] $($_.Exception.Message)" -ForegroundColor Red
    }
    finally {
        if ($null -ne $serviceLock) {
            $serviceLock.Dispose()
        }
    }
    return
}

$launchLock = $null
try {
    Write-Host "[INFO] Project root: $ProjectRoot"
    Require-Path 'backend' 'Backend directory' 'Container'
    Require-Path 'frontend' 'Frontend directory' 'Container'
    Require-Path 'ml-service' 'ML directory' 'Container'
    # PostgreSQL may live outside the project when its path has accented characters (Get-ProjectPostgresRoot).
    $postgresRoot = Get-ProjectPostgresRoot $ProjectRoot
    foreach ($check in @(@('pgsql\bin\pg_ctl.exe', 'PostgreSQL control executable'), @('pgsql\bin\pg_isready.exe', 'PostgreSQL readiness executable'),
            @('data\PG_VERSION', 'Initialized PostgreSQL data directory'))) {
        if (-not (Test-Path -LiteralPath (Join-Path $postgresRoot $check[0]) -PathType Leaf)) {
            throw "$($check[1]) not found: $(Join-Path $postgresRoot $check[0]). Run Setup-SmartRetail.bat once, then retry this launcher."
        }
    }
    Require-Path 'ml-service\.venv\Scripts\python.exe' 'Python virtual environment'
    Require-Path 'backend\package.json' 'Backend package.json'
    Require-Path 'frontend\package.json' 'Frontend package.json'
    Require-Path 'backend\.env' 'Private backend configuration'
    Require-Path 'backend\node_modules\.bin\prisma.cmd' 'Installed Prisma dependency'
    Require-Path 'backend\node_modules\.bin\tsc-watch.cmd' 'Installed backend dependencies'
    Require-Path 'frontend\node_modules\.bin\next.cmd' 'Installed frontend dependencies'
    Use-ProjectNode $ProjectRoot
    $launchLock = Open-LaunchLock 'main'
    if ($null -eq $launchLock) {
        Write-Host '[SKIP] Another launcher is still starting this project. See its window.'
        exit 0
    }
    if ($Public) {
        $backendEntry = $Services | Where-Object { $_.Name -eq 'Backend' }
        if ((Test-Listening $backendEntry.Port) -and -not (Test-ServiceHealth $backendEntry)) {
            throw "A backend without the public settings is running on port $($backendEntry.Port). Close the Backend window of Start-SmartRetail.bat (Ctrl+C), then run Open-PublicDemo.bat again."
        }
    }
    Start-ProjectPostgres
    # New code must never run against an older schema: apply pending migrations (never resets or deletes data).
    $migrateArguments = @((Join-Path $ProjectRoot 'scripts/migrate-database.cjs'))
    if ($Sandbox) { $migrateArguments += '--sandbox' }
    & node.exe @migrateArguments
    if ($LASTEXITCODE -ne 0) {
        throw 'Database migration failed (see the message above). No service was started; the data was not changed.'
    }
    . (Join-Path $ProjectRoot 'scripts/ollama-runtime.ps1')
    try {
        Start-ProjectOllama $ProjectRoot | Out-Null
    }
    catch {
        Write-Host "[OPTIONAL] AI chat: $($_.Exception.Message)"
    }
    foreach ($entry in $Services) {
        Start-ServiceConsole $entry
    }

    # Public demo builds backend and frontend first, so it needs longer than the dev servers.
    $waitSeconds = if ($Public) { 600 } else { 120 }
    Write-Host "[WAIT] Checking service health for up to about $waitSeconds seconds..."
    $deadline = [DateTime]::UtcNow.AddSeconds($waitSeconds)
    $pending = @($Services)
    do {
        $pending = @($pending | Where-Object {
                if (Test-ServiceHealth $_) {
                    Write-Host "[OK] $($_.Title) is ready."
                    return $false
                }
                return $true
            })
        if ($pending.Count -gt 0) {
            Start-Sleep -Milliseconds 500
        }
    } while ($pending.Count -gt 0 -and [DateTime]::UtcNow -lt $deadline)
    if ($pending.Count -gt 0) {
        $names = ($pending | ForEach-Object { "$($_.Title) ($($_.Url))" }) -join ', '
        throw "Not ready: $names. Check the service windows, configured ports and backend/.env. An occupied port may belong to another application. No process was stopped."
    }
    Write-Host ''
    Write-Host '========================================'
    Write-Host 'SMART RETAIL READY'
    Write-Host '========================================'
    $website = 'http://localhost:3000'
    if ($Sandbox) { $website = 'http://127.0.0.1:3100'; Write-Host 'SANDBOX - isolated demo database' }
    if ($Public) {
        Write-Host 'PUBLIC MODE - customers use the storefront build; the back office stays on this computer'
        Write-Host "Public origin  : $((Read-ProjectEnvironment $PublicOriginFile).PUBLIC_ORIGIN)"
    }
    Write-Host "Frontend : $website"
    foreach ($entry in $Services | Where-Object Name -ne 'Frontend') { Write-Host "$($entry.Name) : $($entry.Url)" }
    Write-Host "Database : PostgreSQL localhost:$(Get-ProjectDatabasePort $ProjectRoot)"
    if ($Services.Name -contains 'Mailpit') {
        Write-Host 'Local mail: http://localhost:8025 (no external email delivery)'
    }
    if (-not $NoBrowser) {
        Start-Process $website | Out-Null
    }
}
catch {
    Write-Host "[ERROR] $($_.Exception.Message)" -ForegroundColor Red
    exit 1
}
finally {
    if ($null -ne $launchLock) {
        $launchLock.Dispose()
    }
}
