@echo off
setlocal EnableExtensions
rem RetailSense - main menu for Windows. Every option calls the matching launcher beside this file.
rem Optional argument for direct use: setup ^| start ^| public ^| close ^| status ^| reset ^| check
set "PSModulePath="
cd /d "%~dp0"
set "PS=%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe"
if not "%~1"=="" (
    set "choice=%~1"
    goto :run
)

:menu
cls
echo ==================================================================
echo   RETAILSENSE - Smart Retail MVP
echo ==================================================================
echo   1. Cai dat / cap nhat (Node, Python, PostgreSQL, thu vien, migration)
echo   2. Chay he thong tren may nay   (http://localhost:3000)
echo   3. Mo trang KHACH HANG ra Internet qua ngrok
echo   4. Dong truy cap Internet (tat ngrok)
echo   5. Xem trang thai ngrok
echo   6. Tao lai du lieu thuyet trinh (XOA du lieu nghiep vu hien tai)
echo   7. Kiem tra moi truong
echo   0. Thoat
echo ==================================================================
set "choice="
set /p "choice=Chon (0-7): "

:run
if /i "%choice%"=="1" goto :setup
if /i "%choice%"=="setup" goto :setup
if /i "%choice%"=="2" goto :start
if /i "%choice%"=="start" goto :start
if /i "%choice%"=="3" goto :public
if /i "%choice%"=="public" goto :public
if /i "%choice%"=="4" goto :close
if /i "%choice%"=="close" goto :close
if /i "%choice%"=="5" goto :status
if /i "%choice%"=="status" goto :status
if /i "%choice%"=="6" goto :reset
if /i "%choice%"=="reset" goto :reset
if /i "%choice%"=="7" goto :check
if /i "%choice%"=="check" goto :check
if "%choice%"=="0" exit /b 0
if not "%~1"=="" (
    echo Lua chon khong hop le: %~1
    exit /b 1
)
goto :menu

:setup
call "%~dp0Setup-SmartRetail.bat"
goto :done
:start
call "%~dp0Start-SmartRetail.bat"
goto :pause
:public
call "%~dp0Open-PublicDemo.bat"
goto :pause
:close
call "%~dp0Close-PublicDemo.bat"
goto :pause
:status
"%PS%" -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\public-demo.ps1" -Action Status
goto :pause
:reset
call "%~dp0Reset-Presentation-Data.bat"
goto :done
:check
"%PS%" -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\check-environment.ps1"
goto :pause

:pause
echo.
pause
:done
if not "%~1"=="" exit /b 0
goto :menu
