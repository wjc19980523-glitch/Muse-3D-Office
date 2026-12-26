@echo off
setlocal
chcp 65001 >nul
title 数茧工作台 - WorkBuddy 授权
cd /d "%~dp0"
set "NODE_OPTIONS="
set "NODE_PATH="
set "NODE_DEBUG="
set "NODE_DEBUG_NATIVE="
set "NODE_TLS_REJECT_UNAUTHORIZED="
set "SSLKEYLOGFILE="
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -Command "$ErrorActionPreference='Stop'; $u=[Security.Principal.WindowsIdentity]::GetCurrent(); $p=[Security.Principal.WindowsPrincipal]::new($u); $d=Join-Path $env:LOCALAPPDATA 'MuseOffice-Selfhost'; $acl=[IO.Directory]::GetAccessControl($d); if($u.IsSystem -or $p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) -or ((Get-Item -LiteralPath $d).Attributes -band [IO.FileAttributes]::ReparsePoint) -or !$acl.AreAccessRulesProtected -or !@($acl.Access).Count -or @($acl.Access | Where-Object {$_.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value -ne $u.User.Value}).Count){exit 1}" >nul 2>&1
if errorlevel 1 (
  echo 请使用已初始化工作台的普通 Windows 用户，核对私有目录访问权限。
  pause
  exit /b 1
)
"%LOCALAPPDATA%\MuseOffice-Selfhost\runtime\node.exe" --disable-warning=ExperimentalWarning "%~dp0worker\buddy-auth.mjs"
pause
endlocal
