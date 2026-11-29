@echo off
rem Smart Auto-Hide for Vivaldi - double-click to remove the mod (and the auto-patch task).
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1" -Uninstall -UnregisterAutoPatch %*
echo.
pause
