@echo off
chcp 65001 >nul
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Atualizar-Axon-Portatil.ps1" %*
echo.
pause
