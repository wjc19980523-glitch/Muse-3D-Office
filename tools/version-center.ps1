param([switch]$CheckUi)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$identity = [System.Security.Principal.WindowsIdentity]::GetCurrent()
$principal = [System.Security.Principal.WindowsPrincipal]::new($identity)
if ($identity.IsSystem -or $principal.IsInRole([System.Security.Principal.WindowsBuiltInRole]::Administrator)) {throw '请使用普通 Windows 用户打开版本中心'}
$store = Join-Path $env:LOCALAPPDATA 'MuseOffice-Selfhost'
$acl = [System.IO.Directory]::GetAccessControl($store)
if (((Get-Item -LiteralPath $store).Attributes -band [IO.FileAttributes]::ReparsePoint) -or !$acl.AreAccessRulesProtected -or
    @($acl.Access).Count -eq 0 -or @($acl.Access | Where-Object {$_.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value -ne $identity.User.Value}).Count) {
    throw '无法核实本机目录权限'
}
$node = (Join-Path $env:LOCALAPPDATA 'MuseOffice-Selfhost\runtime\node.exe')
$engine = Join-Path (Split-Path -Parent $PSScriptRoot) 'worker\dev\version-center.mjs'
Remove-Item -LiteralPath Env:NODE_OPTIONS,Env:NODE_PATH -ErrorAction SilentlyContinue
$env:SHUJIAN_VERSION_UI = 'owner'
function Invoke-ProjectCenter {
    param([string[]]$Arguments)
    $result = & $node --disable-warning=ExperimentalWarning $engine @Arguments | ConvertFrom-Json
    if (!$result -or $result.error -or $LASTEXITCODE) {if ($result.error) {throw $result.error}; throw '未能读取本机记录'}
    return $result
}
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[Windows.Forms.Application]::EnableVisualStyles()
$form = New-Object Windows.Forms.Form
$form.Text = '数茧 · 本机版本中心 4.3'
$form.Font = [Drawing.Font]::new('Microsoft YaHei UI',10)
$form.ClientSize = [Drawing.Size]::new(730,540)
$form.MinimumSize = [Drawing.Size]::new(660,520)
$form.StartPosition = 'CenterScreen'
$form.BackColor = [Drawing.Color]::FromArgb(246,249,247)
$form.AutoScaleMode = 'Dpi'
function Add-VersionControl {
    param([string]$Kind,[int]$X,[int]$Y,[int]$Width,[int]$Height,[string]$Caption)
    $control = New-Object ("Windows.Forms." + $Kind)
    $control.SetBounds($X,$Y,$Width,$Height)
    $control.Text = $Caption
    $form.Controls.Add($control)
    return $control
}
$title = Add-VersionControl Label 24 18 650 36 '选择要保留的历史版本'
$title.Font = [Drawing.Font]::new('Microsoft YaHei UI',15,[Drawing.FontStyle]::Bold)
$title.ForeColor = [Drawing.Color]::FromArgb(22,77,61)
$help = Add-VersionControl Label 26 62 675 44 '回退只撤销所选版本之后的项目改动。先自动备份现有文件，遇到人工修改会停止。原订单、原件和历史备份都会保留。'
$project = Add-VersionControl ComboBox 26 114 186 32 ''
$to = Add-VersionControl ComboBox 222 114 395 32 ''
$project.DropDownStyle = $to.DropDownStyle = 'DropDownList'
$reload = Add-VersionControl Button 629 111 76 34 '刷新'
$preview = Add-VersionControl TextBox 26 156 679 283 ''
$preview.ReadOnly=$true
$preview.Multiline=$true
$preview.ScrollBars='Vertical'
$preview.BackColor=[Drawing.Color]::White
$preview.Anchor='Top,Left,Right,Bottom'
$state = Add-VersionControl Label 26 466 425 63 '在本机操作，不调用模型。'
$state.Anchor='Bottom,Left,Right'
$apply = Add-VersionControl Button 460 460 245 49 '回到所选版本'
$apply.Anchor='Bottom,Right'
$apply.FlatStyle='Flat'
$apply.BackColor=[Drawing.Color]::FromArgb(23,97,77)
$apply.ForeColor=[Drawing.Color]::White
$apply.Enabled=$false
$script:record=$null
function Update-RestoreSummary {
    $apply.Enabled=$false
    $index=$to.SelectedIndex
    if (!$script:record -or $index -lt 0) {return}
    $versions=@($script:record.versions)
    $count=$index+1
    $label=if ($count -lt $versions.Count) {$versions[$count].id} else {'工作台首次写回之前'}
    $files=@($versions[0..$index] | ForEach-Object {$_.changes} | Sort-Object -Unique)
    $lines=@('当前版本  '+$versions[0].id)
    $lines+=('保留至    '+$label)
    $lines+=('将撤销 '+$count+' 个版本的改动，涉及 '+$files.Count+' 个文件。')
    if ($count -lt $versions.Count) {$lines+=('所选版本目标    '+$versions[$count].objective)}
    $lines+='';$lines+='将恢复或移至备份的文件';$lines+=$files
    $preview.Lines=[string[]]$lines
    $state.Text='请核对项目、目标版本和受影响文件。'
    $apply.Enabled=$true
}
function Update-VersionRange {
    $script:record=$null
    $to.Items.Clear()
    $preview.Clear()
    $apply.Enabled=$false
    if (!$project.SelectedItem) {return}
    try {
        $script:record = Invoke-ProjectCenter @('read',[string]$project.SelectedItem)
        $versions=@($script:record.versions)
        if ($script:record.uncertain) {$state.Text='存在待核对的写回或回退，请先检查本机记录。';return}
        if (!$versions.Count) {$state.Text='当前配对下没有可回退版本。';return}
        for ($k=1;$k -lt $versions.Count;$k++) {[void]$to.Items.Add($versions[$k].title)}
        [void]$to.Items.Add('工作台首次写回之前')
        $to.SelectedIndex=0
    } catch {$state.Text=$_.Exception.Message}
}
$to.Add_SelectedIndexChanged({Update-RestoreSummary})
$project.Add_SelectedIndexChanged({Update-VersionRange})
$reload.Add_Click({Update-VersionRange})
$apply.Add_Click({
    if (!$apply.Enabled -or !$script:record -or $to.SelectedIndex -lt 0 -or $CheckUi) {return}
    $v=@($script:record.versions)
    $i=$to.SelectedIndex+1
    $target=if ($i -eq $v.Count) {'initial'} else {$v[$i].id}
    $question='确定备份并回退 '+$project.SelectedItem+' 的 '+$i+' 个版本吗？'+[Environment]::NewLine+'目标  '+$to.SelectedItem
    if ([Windows.Forms.MessageBox]::Show($form,$question,'核对本机项目','YesNo','Warning','Button2') -ne 'Yes') {return}
    $apply.Enabled=$false
    $form.UseWaitCursor=$true
    try {
        $done = Invoke-ProjectCenter @('apply',[string]$project.SelectedItem,[string]$v[0].id,[string]$target)
        Update-VersionRange
        $state.Text='已回退 '+$done.count+' 个版本，前一状态已备份。'
        [void][Windows.Forms.MessageBox]::Show($form,('已恢复 '+$done.changed+' 个文件。备份位置'+[Environment]::NewLine+$done.backup),'回退完成')
    } catch {$state.Text=$_.Exception.Message+'。请刷新后核对。'} finally {$form.UseWaitCursor=$false}
})
try {
    $data = Invoke-ProjectCenter @('list')
    foreach ($name in $data.aliases) {[void]$project.Items.Add($name)}
    if ($project.Items.Count) {$project.SelectedIndex=0}
    if ($CheckUi) {
        for ($i=0;$i -lt $project.Items.Count;$i++) {
            $project.SelectedIndex=$i
            if (!$script:record) {throw $state.Text}
            Write-Output ('项目 '+$project.SelectedItem+'，版本候选 '+$to.Items.Count+'，可预览 '+$apply.Enabled)
        }
        return
    }
    [void]$form.ShowDialog()
}finally{$form.Dispose()}
