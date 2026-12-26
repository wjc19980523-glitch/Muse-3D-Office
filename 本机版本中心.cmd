@echo off
setlocal
chcp 65001 >nul
title 数茧 · 本机版本中心
cd /d "%~dp0"
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -STA -ExecutionPolicy RemoteSigned -File "%~dp0tools\version-center.ps1"
if errorlevel 1 pause
endlocal
