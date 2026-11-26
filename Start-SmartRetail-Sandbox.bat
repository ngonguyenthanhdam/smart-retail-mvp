@echo off
setlocal
set "PSModulePath="
call "%~dp0Start-SmartRetail.bat" -Sandbox %*
exit /b %ERRORLEVEL%
