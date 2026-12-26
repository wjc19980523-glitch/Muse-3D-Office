#requires -Version 5.1
$ErrorActionPreference='Stop'
$wsl=Join-Path $env:WINDIR 'System32\wsl.exe'
$node=Join-Path $env:LOCALAPPDATA 'MuseOffice-Selfhost\runtime\node.exe'
if(!(Test-Path -LiteralPath $node)){throw '请先完成电脑端预检。'}
if(!(Test-Path -LiteralPath $wsl)){throw '请先安装 WSL Ubuntu。'}
Remove-Item -LiteralPath Env:NODE_OPTIONS,Env:NODE_PATH -ErrorAction SilentlyContinue
& $wsl -d Ubuntu --cd / --exec /usr/bin/true
if($LASTEXITCODE -ne 0){throw '请在管理员终端运行 wsl --install -d Ubuntu ，初始化后再运行此入口。'}
& $node (Join-Path $PSScriptRoot 'sandbox-check.mjs')
if($LASTEXITCODE -eq 0){exit 0}
Write-Host '接下来将在本机 WSL 的 Ubuntu 里通过 apt 更新软件索引并安装项目运行依赖，不修改云服务器。'
if((Read-Host '确认安装请输入 YES') -cne 'YES'){exit 1}
& $wsl -d Ubuntu -u root --cd / --exec /usr/bin/apt-get update
if($LASTEXITCODE -ne 0){throw '无法更新 Ubuntu 软件索引。'}
& $wsl -d Ubuntu -u root --cd / --exec /usr/bin/apt-get install -y --no-install-recommends python3 nodejs git bubblewrap libseccomp2 file
if($LASTEXITCODE -ne 0){throw '未能安装完整依赖。'}
& $node (Join-Path $PSScriptRoot 'sandbox-check.mjs')
exit $LASTEXITCODE
