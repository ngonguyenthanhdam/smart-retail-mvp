function Read-ProjectEnvironment([string]$Path) {
    $values = @{}
    foreach ($line in Get-Content -LiteralPath $Path -Encoding UTF8) {
        if ($line -match '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$') {
            $value = $Matches[2].Trim()
            if ($value.Length -ge 2 -and (($value.StartsWith('"') -and $value.EndsWith('"')) -or
                    ($value.StartsWith("'") -and $value.EndsWith("'")))) {
                $value = $value.Substring(1, $value.Length - 2)
            }
            else {
                $value = ($value -split '\s+#', 2)[0].Trim()
            }
            $values[$Matches[1]] = $value
        }
    }
    return $values
}

function Use-ProjectNode([string]$Root) {
    $manifest = Get-Content -LiteralPath (Join-Path $Root 'scripts/windows-tools.json') -Raw | ConvertFrom-Json
    $node = Join-Path (Join-Path $Root $manifest.node.directory) $manifest.node.executable
    if (Test-Path -LiteralPath $node -PathType Leaf) {
        $env:PATH = (Split-Path -Parent $node) + ';' + $env:PATH
    }
    $nodeCommand = Get-Command node.exe -ErrorAction SilentlyContinue
    if (-not $nodeCommand -or -not (Get-Command npm.cmd -ErrorAction SilentlyContinue)) {
        throw 'Node.js/npm are missing. Run Setup-SmartRetail.bat once.'
    }
    $versionText = & $nodeCommand.Source --version
    if ($LASTEXITCODE -ne 0 -or $versionText -notmatch '^v22\.(\d+)\.' -or [int]$Matches[1] -lt 13) {
        throw 'This project requires Node.js 22.13+ within 22.x. Run Setup-SmartRetail.bat.'
    }
}

function Get-ProjectDatabasePort([string]$Root) {
    $configuration = Read-ProjectEnvironment (Join-Path $Root 'backend/.env')
    try {
        $uri = [uri]$configuration.DATABASE_URL
    }
    catch {
        throw 'Invalid DATABASE_URL in backend/.env.'
    }
    if ($null -eq $uri -or $uri.Scheme -notin @('postgres', 'postgresql') -or
        $uri.Host -notin @('localhost', '127.0.0.1', '[::1]')) {
        throw 'The Windows launcher requires a project-local PostgreSQL DATABASE_URL.'
    }
    if ($uri.Port -eq -1) {
        return 5432
    }
    if ($uri.Port -lt 1 -or $uri.Port -gt 65535) {
        throw 'Invalid PostgreSQL port in backend/.env.'
    }
    return $uri.Port
}

function Test-ProjectPort([int]$Port) {
    $listeners = [System.Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners()
    return @($listeners | Where-Object { $_.Port -eq $Port }).Count -gt 0
}

function Test-AsciiPath([string]$Path) {
    return $Path -notmatch '[^\x20-\x7E]'
}

# PostgreSQL on Windows writes its own install path into SQL in the ANSI code page, so initdb fails with
# "invalid byte sequence for encoding UTF8" when the path has accented characters (e.g. a Vietnamese-named OneDrive Desktop folder).
# Such projects keep PostgreSQL (programs, data, password, log) in an ASCII-only folder outside the project;
# .local/postgresql-home.txt records it. Projects in ASCII paths keep using .local/postgresql unchanged.
function Get-ProjectPostgresRoot([string]$Root, [switch]$Create) {
    $local = Join-Path $Root '.local'
    $pointer = Join-Path $local 'postgresql-home.txt'
    if (Test-Path -LiteralPath $pointer -PathType Leaf) {
        $saved = (Get-Content -LiteralPath $pointer -Raw -Encoding UTF8).Trim()
        if ($saved) {
            return $saved
        }
    }
    $inProject = Join-Path $local 'postgresql'
    $inProjectData = Join-Path $inProject 'data'
    $hasData = (Test-Path -LiteralPath $inProjectData -PathType Container) -and @(Get-ChildItem -LiteralPath $inProjectData -Force).Count -gt 0
    if ((Test-AsciiPath $inProject) -or $hasData) {
        return $inProject
    }
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
        $bytes = $sha.ComputeHash([Text.Encoding]::UTF8.GetBytes([IO.Path]::GetFullPath($Root).TrimEnd('\').ToLowerInvariant()))
    }
    finally {
        $sha.Dispose()
    }
    $id = ([BitConverter]::ToString($bytes)).Replace('-', '').Substring(0, 12).ToLowerInvariant()
    foreach ($base in @($env:LOCALAPPDATA, $env:ProgramData)) {
        if ($base -and (Test-AsciiPath $base)) {
            $candidate = Join-Path $base "RetailSense\postgresql-$id"
            if ($Create) {
                New-Item -ItemType Directory -Path $candidate -Force | Out-Null
                New-Item -ItemType Directory -Path $local -Force | Out-Null
                [IO.File]::WriteAllText($pointer, $candidate, (New-Object System.Text.UTF8Encoding($false)))
                Write-Host "[INFO] The project path has accented characters; PostgreSQL is kept in $candidate"
            }
            return $candidate
        }
    }
    throw 'PostgreSQL needs a folder path without accented characters. Move the project to a folder such as C:\RetailSense and rerun Setup-SmartRetail.bat.'
}

function Start-ProjectDatabase([string]$Root) {
    $pgRoot = Get-ProjectPostgresRoot $Root
    $pgBin = Join-Path $pgRoot 'pgsql/bin'
    $pgCtl = Join-Path $pgBin 'pg_ctl.exe'
    $pgData = Join-Path $pgRoot 'data'
    $port = Get-ProjectDatabasePort $Root
    & $pgCtl -D $pgData status | Out-Host
    $status = $LASTEXITCODE
    if ($status -eq 0) {
        Write-Host '[OK] Project PostgreSQL is already running.'
    }
    elseif ($status -eq 3) {
        if (Test-ProjectPort $port) {
            throw "Port $port is occupied by another PostgreSQL/process. It was left untouched."
        }
        Write-Host "[START] Project PostgreSQL on port $port"
        $pgLog = Join-Path $pgRoot 'runtime.log'
        $arguments = '-D "{0}" -l "{1}" -w -t 60 start' -f $pgData, $pgLog
        $process = Start-Process -FilePath $pgCtl -ArgumentList $arguments -WindowStyle Hidden -PassThru
        if (-not $process.WaitForExit(60000) -or $process.ExitCode -ne 0) {
            throw "PostgreSQL startup failed. Check $pgLog; no existing process was stopped."
        }
    }
    else {
        throw "Cannot check project PostgreSQL (pg_ctl exit $status)."
    }
    $postmaster = @(Get-Content -LiteralPath (Join-Path $pgData 'postmaster.pid'))
    if ($postmaster.Count -lt 4 -or $postmaster[3].Trim() -ne [string]$port) {
        throw 'Project PostgreSQL port differs from backend/.env. No configuration was changed.'
    }
    $deadline = [DateTime]::UtcNow.AddSeconds(60)
    do {
        & (Join-Path $pgBin 'pg_isready.exe') -h localhost -p $port -t 3 | Out-Host
        if ($LASTEXITCODE -eq 0) {
            return
        }
        Start-Sleep -Milliseconds 500
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "Project PostgreSQL is not ready. Check $(Join-Path $pgRoot 'runtime.log')."
}

function Invoke-ProjectCommand([string]$Executable, [string[]]$Arguments, [string]$Directory, [string]$Label) {
    Write-Host "[RUN] $Label"
    Push-Location -LiteralPath $Directory
    try {
        & $Executable @Arguments | Out-Host
        if ($LASTEXITCODE -ne 0) {
            throw "$Label failed (exit $LASTEXITCODE). Fix the error above and rerun Setup-SmartRetail.bat."
        }
    }
    finally {
        Pop-Location
    }
}
