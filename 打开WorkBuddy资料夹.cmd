@echo off
setlocal
chcp 65001 >nul
if not exist "%LOCALAPPDATA%\MuseOffice-Selfhost\WorkBuddy资料\." exit /b 1
"%SystemRoot%\explorer.exe" "%LOCALAPPDATA%\MuseOffice-Selfhost\WorkBuddy资料"
endlocal
