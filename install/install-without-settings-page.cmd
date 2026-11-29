@echo off
rem Better Auto-Hide for Vivaldi - install WITHOUT the section in Vivaldi's settings page.
rem The settings are then opened by right-clicking any screen edge.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1" -NoSettingsPage %*
echo.
pause
