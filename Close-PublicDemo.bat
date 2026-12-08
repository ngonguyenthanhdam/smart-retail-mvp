@echo off
setlocal
rem Public customer storefront through ngrok (see scripts/public-demo.ps1 and backend/.env).
set "PSModulePath="
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\public-demo.ps1" -Action Close %*
set "exitCode=%ERRORLEVEL%"
if not "%exitCode%"=="0" pause
exit /b %exitCode%
