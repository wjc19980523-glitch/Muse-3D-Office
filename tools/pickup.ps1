#requires -Version 5.1
param([switch]$Check)
. (Join-Path $PSScriptRoot 'address.ps1')
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()
$nodePath=(Join-Path $env:LOCALAPPDATA 'MuseOffice-Selfhost\runtime\node.exe')
$source=Join-Path (Split-Path -Parent $PSScriptRoot) 'worker\pickup-key.mjs'
if(!(Test-Path -LiteralPath $source) -or !(Test-Path -LiteralPath $nodePath)){throw '未找到工作台'}
Remove-Item -LiteralPath Env:NODE_OPTIONS,Env:NODE_PATH -ErrorAction SilentlyContinue
function Read-DeviceCode([string]$mode) {
  if($Check){return 'ABCDEFGHJKMNPQRSTVWXYZ2345'}
  $value=& $nodePath --disable-warning=ExperimentalWarning $source $mode
  if($LASTEXITCODE -ne 0 -or $value -cnotmatch '^[0-9A-HJKMNP-TV-Z]{26}$'){throw '授权已失效'}
  return $value
}
$form=New-Object System.Windows.Forms.Form
$form.Text='数茧 · 本人原件取件'
$form.StartPosition='CenterScreen'
$form.ClientSize=New-Object System.Drawing.Size(650,402)
$form.FormBorderStyle='FixedDialog'
$form.MaximizeBox=$false
$form.AutoScaleMode='Dpi'
$form.Font=New-Object System.Drawing.Font('Microsoft YaHei UI',10)
$form.BackColor=[Drawing.Color]::White
$form.ForeColor=[Drawing.Color]::FromArgb(22,64,54)
function Add-DeviceText($y,$h,$text){
  $line=New-Object Windows.Forms.Label
  $line.SetBounds(28,$y,592,$h)
  $line.Text=$text
  $form.Controls.Add($line)
  return $line
}
$heading=Add-DeviceText 24 40 '用 iPhone 领取原件'
$heading.Font=New-Object Drawing.Font('Microsoft YaHei UI',16,[Drawing.FontStyle]::Bold)
$hint=Add-DeviceText 74 34 '在自己的手机 Safari 打开下方地址，或在办公室点「本人取件」。'
$url=Add-DeviceText 112 36 ($officeUrl + '#pickup')
$url.Font=New-Object Drawing.Font('Consolas',14,[Drawing.FontStyle]::Bold)
$label=Add-DeviceText 161 66 ''
$label.BackColor=[Drawing.Color]::FromArgb(229,244,234)
$label.TextAlign='MiddleCenter'
$label.Font=New-Object Drawing.Font('Consolas',20,[Drawing.FontStyle]::Bold)
$note=Add-DeviceText 246 80 '在手机输入这 26 位钥匙，可忽略空格。在私人设备上可选择记住。持有者可查看最近成果和用量，请勿发给 Muse 或他人。窗口将在 3 分钟后关闭。'
function Show-DeviceCode([string]$mode){
  try{
    $code=Read-DeviceCode $mode
    $label.Text=$code.Substring(0,5)+' '+$code.Substring(5,5)+' '+$code.Substring(10,5)+' '+$code.Substring(15,5)+' '+$code.Substring(20,6)
    if($mode -eq 'rotate'){$note.Text='已在电脑更新钥匙。请保持工作台在线。中转收到更新前旧钥匙仍有效，更新后自动重新加密近期原件。'}
  }catch{
    $label.Text='暂不可用'
    $note.Text='请确认本机有有效的 Muse 配对并已启动。无需重新配对。'
  }
}
$renew=New-Object Windows.Forms.Button
$renew.SetBounds(28,334,200,44)
$renew.Text='更换钥匙并使旧钥匙失效'
$renew.Add_Click({
  if([Windows.Forms.MessageBox]::Show('手机遗失或钥匙泄露时更换。工作台联网同步后，所有旧取件设备都需输入新钥匙。保留 Muse 配对与任务。是否继续？','更换取件钥匙','YesNo','Warning') -eq 'Yes'){Show-DeviceCode 'rotate'}
})
$done=New-Object Windows.Forms.Button
$done.SetBounds(463,334,154,44)
$done.Text='关闭'
$done.Add_Click({$form.Close()})
$form.Controls.AddRange(@($renew,$done))
$clock=New-Object Windows.Forms.Timer
$clock.Interval=180000
$clock.Add_Tick({$form.Close()})
try{
  Show-DeviceCode 'reveal'
  if($Check){
    if($label.Text.Replace(' ','').Length -ne 26){throw '取件显示校验失败'}
    Write-Output 'Synthetic UI check passed'
  }else{$clock.Start();[void]$form.ShowDialog()}
}finally{$label.Text='';$clock.Dispose();$form.Dispose()}
