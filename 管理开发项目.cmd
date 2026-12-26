@echo off
setlocal
chcp 65001 >nul
title 数茧 Codex 工作台 · 管理开发项目
cd /d "%~dp0"
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy RemoteSigned -File "%~dp0tools\manage-projects.ps1"
if errorlevel 1 pause
endlocal
