@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\reset-presentation-data.ps1"
if errorlevel 1 (
  echo.
  echo Chua hoan tat. Xem thong bao o tren.
  pause
  exit /b 1
)
pause
