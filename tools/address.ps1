$ErrorActionPreference = 'Stop'
$officeUrl = 'https://office.example.test/'
if (!$SelfTest -and !$Check) {
    $officeUrl = (Get-Content -LiteralPath (Join-Path $env:LOCALAPPDATA 'MuseOffice-Selfhost\target.json') -Raw -Encoding UTF8 | ConvertFrom-Json).url
    if ($officeUrl -cnotmatch '^https://([a-z0-9][a-z0-9-]{0,62}\.)+[a-z]{2,63}/\z') {throw '站点配置有误，请重新运行安装程序'}
}
