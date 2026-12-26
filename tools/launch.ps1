param([ValidateSet('start','stop','report','revoke','materials','results')][string]$Action)
$ErrorActionPreference='Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$identity = [System.Security.Principal.WindowsIdentity]::GetCurrent()
$principal = [System.Security.Principal.WindowsPrincipal]::new($identity)
if ($identity.IsSystem -or $principal.IsInRole([System.Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Write-Host '请用当前普通 Windows 用户双击启动，勿以管理员身份运行。'
    exit 1
}
$state = Join-Path $env:LOCALAPPDATA 'MuseOffice-Selfhost'
$node = (Join-Path $env:LOCALAPPDATA 'MuseOffice-Selfhost\runtime\node.exe')
$project = Split-Path -Parent $PSScriptRoot
if (!(Test-Path -LiteralPath $state) -or !(Test-Path -LiteralPath $node)) { throw '缺少已核实的运行时或本机存储，请先运行 02-安装工作室.cmd。' }
if($Action -in @('start','stop','revoke') -and !(Test-Path -LiteralPath (Join-Path $state 'target.json'))){throw '请先运行 02-安装工作室.cmd 完成部署。'}
$item=Get-Item -LiteralPath $state
$acl=[System.IO.Directory]::GetAccessControl($state)
if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or !$acl.AreAccessRulesProtected -or
    @($acl.Access | Where-Object { $_.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value -ne $identity.User.Value }).Count) {
    throw '本地存储必须只允许当前用户访问。'
}
if ($Action -eq 'materials' -or $Action -eq 'results') {
    $path=Join-Path $state $(if($Action -eq 'materials'){'资料'}else{'成果'})
    Start-Process -FilePath "$env:SystemRoot\explorer.exe" -ArgumentList ('"'+$path+'"')
    exit 0
}
if ($Action -eq 'report') {
    $path=Join-Path $state '工作台记录.txt'
    if (!(Test-Path -LiteralPath $path)) { $path=Join-Path $project 'README.md' }
    Start-Process -FilePath "$env:SystemRoot\System32\notepad.exe" -ArgumentList ('"'+$path+'"')
    exit 0
}
if ($Action -eq 'revoke') {
    Write-Host '解除配对将删除中转的本次任务与配对授权，正在处理的任务也会中断。Windows 成果保留。'
    if ((Read-Host '确认解除请输入 R 回车，其他输入退出') -ne 'R') { exit 0 }
}
Remove-Item -LiteralPath Env:NODE_OPTIONS,Env:NODE_PATH -ErrorAction SilentlyContinue
$entry=Join-Path $project 'worker\main.mjs'
& $node --disable-warning=ExperimentalWarning $entry $Action
exit $LASTEXITCODE