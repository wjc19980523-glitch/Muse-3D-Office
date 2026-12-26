$ErrorActionPreference='Stop'
$compiler=Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$root=Split-Path -Parent $PSScriptRoot
$src=Join-Path $PSScriptRoot 'Tray.cs'
$check=Join-Path $PSScriptRoot 'CheckTray.cs'
$probe=Join-Path $root ('TrayCheck-'+[guid]::NewGuid().ToString('N')+'.exe')
$logo=$probe+'.ico'
$exe=Join-Path $root '数茧工作台.exe'
$options=@('/nologo','/optimize+','/codepage:65001','/platform:x64','/r:System.dll','/r:System.Core.dll','/r:System.Drawing.dll','/r:System.Windows.Forms.dll','/r:Microsoft.CSharp.dll')
try {
    & $compiler @options /target:exe /main:CheckTray "/out:$probe" $src $check
    if($LASTEXITCODE -ne 0){throw '托盘检查程序编译失败'}
    & $probe $logo
    if($LASTEXITCODE -ne 0){throw '本机环境检查失败'}
    & $compiler @options /target:winexe /main:Desktop "/out:$exe" "/win32icon:$logo" $src
    if($LASTEXITCODE -ne 0){throw '托盘程序编译失败'}
    Get-Item -LiteralPath $exe | Select-Object Name,Length,LastWriteTime
}finally{
    foreach($item in @($probe,$logo)){
        if((Test-Path -LiteralPath $item) -and (Split-Path -Parent $item) -eq $root){
            Remove-Item -LiteralPath $item
        }
    }
}
