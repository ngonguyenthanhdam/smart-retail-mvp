@echo off
setlocal
set "PSModulePath="
rem Public demo build on this computer only: Sandbox database, production build, same-origin /api proxy.
rem It does not open Internet access. Use Open-PublicDemo.bat for that (owner approval required).
call "%~dp0Start-SmartRetail.bat" -PublicDemo %*
exit /b %ERRORLEVEL%
