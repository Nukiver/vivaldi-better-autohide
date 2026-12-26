@echo off
rem Better Auto-Hide for Vivaldi - double-click to install or update.
rem Extra options are passed through, e.g.:  install.cmd -RegisterAutoPatch
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1" %*
echo.
pause
