$ErrorActionPreference = 'Stop'
# Xóa dữ liệu nghiệp vụ hiện tại và tạo bộ dữ liệu thuyết trình (3 cửa hàng, ~40 sản phẩm, 6 tháng lịch sử).
# Giữ nguyên: tài khoản ADMIN, vai trò, lịch sử migration, file ảnh và model AI trên đĩa.
# Luôn sao lưu database vào .local/backups trước khi xóa.
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8
$projectRoot = Split-Path -Parent $PSScriptRoot
. (Join-Path $PSScriptRoot 'windows-runtime.ps1')
$mlProcess = $null
try {
    Use-ProjectNode $projectRoot
    $envFile = Join-Path $projectRoot 'backend/.env'
    if (-not (Test-Path -LiteralPath $envFile)) {
        throw 'Chưa có backend/.env. Chạy Setup-SmartRetail.bat trước.'
    }
    $configuration = Read-ProjectEnvironment $envFile
    $backendPort = if ($configuration.PORT) { [int]$configuration.PORT } else { 3001 }
    if (Test-ProjectPort $backendPort) {
        throw "Backend đang chạy ở cổng $backendPort. Đóng các cửa sổ của Start-SmartRetail (Backend, Frontend) rồi chạy lại."
    }

    Write-Host ''
    Write-Host '================ TẠO DỮ LIỆU THUYẾT TRÌNH ================'
    Write-Host 'Toàn bộ dữ liệu nghiệp vụ hiện tại (cửa hàng, sản phẩm, tồn kho, hóa đơn, đơn online,'
    Write-Host 'chi phí, dự báo, đề xuất, lịch sử AI, tài khoản không phải ADMIN) sẽ bị XÓA và tạo mới.'
    Write-Host 'Database được sao lưu vào .local\backups trước khi xóa.'
    Write-Host ''
    $answer = Read-Host 'Gõ XOA (chữ in hoa) để tiếp tục'
    if ($answer -cne 'XOA') { throw 'Đã hủy. Không có dữ liệu nào bị thay đổi.' }

    Start-ProjectDatabase $projectRoot

    $mlUrl = if ($configuration.ML_SERVICE_URL) { $configuration.ML_SERVICE_URL.TrimEnd('/') } else { 'http://127.0.0.1:8000' }
    $mlReady = $false
    try { $mlReady = (Invoke-WebRequest -UseBasicParsing -TimeoutSec 3 "$mlUrl/health").StatusCode -eq 200 } catch { $mlReady = $false }
    if (-not $mlReady) {
        $python = Join-Path $projectRoot 'ml-service\.venv\Scripts\python.exe'
        if (-not (Test-Path -LiteralPath $python)) { throw 'Thiếu ml-service\.venv. Chạy Setup-SmartRetail.bat trước.' }
        Write-Host '[START] ML service tạm thời (cần cho bước dự báo)'
        $mlProcess = Start-Process -FilePath $python -ArgumentList '-m', 'uvicorn', 'app:app', '--host', '127.0.0.1', '--port', '8000' `
            -WorkingDirectory (Join-Path $projectRoot 'ml-service') -WindowStyle Hidden -PassThru
        $deadline = [DateTime]::UtcNow.AddSeconds(90)
        do {
            Start-Sleep -Seconds 2
            try { $mlReady = (Invoke-WebRequest -UseBasicParsing -TimeoutSec 3 'http://127.0.0.1:8000/health').StatusCode -eq 200 } catch { $mlReady = $false }
        } while (-not $mlReady -and [DateTime]::UtcNow -lt $deadline)
        if (-not $mlReady) { throw 'ML service không khởi động được. Thử chạy Start-SmartRetail.bat một lần rồi đóng lại.' }
    }

    Push-Location -LiteralPath (Join-Path $projectRoot 'backend')
    try {
        Write-Host '[1/4] Sao lưu database hiện tại'
        & node.exe ..\scripts\backup-database.cjs
        if ($LASTEXITCODE -ne 0) { throw 'Sao lưu thất bại nên KHÔNG xóa dữ liệu. Xem thông báo ở trên.' }
        Write-Host '[2/4] Áp dụng migration còn thiếu (nếu có)'
        & npm.cmd run prisma:migrate
        if ($LASTEXITCODE -ne 0) { throw 'Không áp dụng được migration. Dữ liệu chưa bị xóa.' }
        Write-Host '[3/4] Biên dịch backend'
        & npm.cmd run build
        if ($LASTEXITCODE -ne 0) { throw 'Biên dịch backend thất bại. Dữ liệu chưa bị xóa.' }
        Write-Host '[4/4] Xóa dữ liệu cũ và tạo dữ liệu mới (khoảng 2-5 phút)'
        & node.exe --no-deprecation dist/prisma/presentation-data.js --confirm-reset
        if ($LASTEXITCODE -ne 0) { throw 'Tạo dữ liệu chưa hoàn tất. Xem thông báo ở trên; bản sao lưu nằm trong .local\backups.' }
    }
    finally { Pop-Location }
    Write-Host ''
    Write-Host 'HOÀN TẤT. Chạy Start-SmartRetail.bat để mở hệ thống.'
}
catch {
    Write-Host ''
    Write-Host $_.Exception.Message
    exit 1
}
finally {
    if ($mlProcess -and -not $mlProcess.HasExited) { Stop-Process -Id $mlProcess.Id -Force -ErrorAction SilentlyContinue }
}
