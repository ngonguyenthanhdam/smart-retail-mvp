@echo off
setlocal EnableExtensions DisableDelayedExpansion
set "PSModulePath="
if not exist "%~dp0start-dev.ps1" (
    echo [ERROR] start-dev.ps1 was not found beside this launcher.
    if /i not "%~1"=="-NoBrowser" pause
    exit /b 1
)
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-dev.ps1" %*
set "launcherExit=%ERRORLEVEL%"
if not "%launcherExit%"=="0" (
    echo.
    echo [ERROR] Startup did not complete. Read the message above and the service windows.
    if /i not "%~1"=="-NoBrowser" pause
)
exit /b %launcherExit%
