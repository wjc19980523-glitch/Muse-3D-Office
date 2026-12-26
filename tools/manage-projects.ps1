$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$identity = [System.Security.Principal.WindowsIdentity]::GetCurrent()
$principal = [System.Security.Principal.WindowsPrincipal]::new($identity)
if ($identity.IsSystem -or $principal.IsInRole([System.Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Write-Host '请用当前普通 Windows 用户双击管理开发项目，勿以管理员身份运行。'
    exit 1
}
if ([Console]::IsInputRedirected -or [Console]::IsOutputRedirected) {
    Write-Host '项目登记须在本机交互窗口中手动确认。'
    exit 1
}
$state = Join-Path $env:LOCALAPPDATA 'MuseOffice-Selfhost'
$node = (Join-Path $env:LOCALAPPDATA 'MuseOffice-Selfhost\runtime\node.exe')
$entry = Join-Path (Split-Path -Parent $PSScriptRoot) 'worker\dev\manage.mjs'
if (!(Test-Path -LiteralPath $state -PathType Container) -or !(Test-Path -LiteralPath $node -PathType Leaf) -or
    !(Test-Path -LiteralPath $entry -PathType Leaf)) {
    throw '请先恢复工作台的本机私有存储、已核实的 Node 运行时和项目管理入口。'
}
$item = Get-Item -LiteralPath $state
$acl = [System.IO.Directory]::GetAccessControl($state)
if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or !$acl.AreAccessRulesProtected -or
    @($acl.Access).Count -eq 0 -or
    @($acl.Access | Where-Object { $_.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value -ne $identity.User.Value }).Count) {
    throw '本机私有存储须仅允许当前用户访问，且不能是目录链接。'
}
Remove-Item -LiteralPath Env:NODE_OPTIONS,Env:NODE_PATH -ErrorAction SilentlyContinue
$env:SHUJIAN_PROJECT_CONSOLE = 'local'
& $node --disable-warning=ExperimentalWarning $entry
exit $LASTEXITCODE
