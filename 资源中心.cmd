@echo off
setlocal
chcp 65001 >nul
title Shujian Muse - Resources
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -STA -ExecutionPolicy RemoteSigned -File "%~dp0tools\resources.ps1"
if errorlevel 1 pause
endlocal
