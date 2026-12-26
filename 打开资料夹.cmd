@echo off
setlocal
chcp 65001 >nul
title 数茧 Codex 工作台
cd /d "%~dp0"
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy RemoteSigned -File "%~dp0tools\launch.ps1" materials
if errorlevel 1 pause
endlocal
