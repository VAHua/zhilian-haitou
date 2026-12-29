@echo off
setlocal
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0shutdown-helper.ps1" %*
echo.
pause
