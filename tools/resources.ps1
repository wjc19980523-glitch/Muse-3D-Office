using namespace System.Windows.Forms
using namespace System.Drawing

param([switch]$Check, [switch]$SelfTest)
. (Join-Path $PSScriptRoot 'address.ps1')
$ErrorActionPreference = 'Stop'
$node = (Join-Path $env:LOCALAPPDATA 'MuseOffice-Selfhost\runtime\node.exe')
$project = Split-Path -Parent $PSScriptRoot
$entry = Join-Path $project 'worker\resource-owner.mjs'
$idPattern = '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\z'

function Assert-ResourceFolder([string]$Path) {
    $item = Get-Item -LiteralPath $Path -Force
    if (!$item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Folder' }
}
function Assert-ResourceUser {
    $who = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = [Security.Principal.WindowsPrincipal]::new($who)
    if (![Environment]::UserInteractive -or $who.IsSystem -or $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
        throw 'Identity'
    }
    if ($env:LOCALAPPDATA -ne [Environment]::GetFolderPath('LocalApplicationData')) { throw 'Profile' }
    Assert-ResourceFolder $state
    $acl = [IO.Directory]::GetAccessControl($state)
    $rules = $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])
    if (!$acl.AreAccessRulesProtected -or !$rules.Count) { throw 'ACL' }
    foreach ($rule in $rules) {
        if ($rule.IdentityReference.Value -ne $who.User.Value) { throw 'ACL' }
    }
    foreach ($path in @($node, $entry)) {
        $item = Get-Item -LiteralPath $path
        if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Entry' }
    }
}

function Request-ResourceCode {
    # 直接读取子进程管道，不把验证码放到命令行、文件或控制台。
    $info = [Diagnostics.ProcessStartInfo]::new($node, '--disable-warning=ExperimentalWarning "' + $entry + '"')
    $info.WorkingDirectory = $project
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    $info.StandardOutputEncoding = [Text.UTF8Encoding]::new($false, $true)
    $info.EnvironmentVariables.Remove('NODE_OPTIONS')
    $info.EnvironmentVariables.Remove('NODE_PATH')
    $process = [Diagnostics.Process]::Start($info)
    try {
        $output = $process.StandardOutput.ReadToEndAsync()
        $errors = $process.StandardError.ReadToEndAsync()
        if (!$process.WaitForExit(60000)) { $process.Kill(); throw 'Timeout' }
        if ($process.ExitCode -ne 0) { throw 'Worker' }
        return ($output.GetAwaiter().GetResult() | ConvertFrom-Json)
    } finally {
        $process.Dispose()
    }
}

function ConvertTo-ResourceTable($Payload, [datetime]$Today) {
    if ($Payload.code -isnot [string] -or $Payload.code -cnotmatch '^[0-9]{12}\z' -or
        $Payload.expiresAt -isnot [long] -or $Payload.rows -isnot [array]) { throw 'Payload' }
    $table = [Data.DataTable]::new()
    foreach ($name in @('日期','员工','项目','类别','文件数','占用字节','复查','任务号')) {
        $type = if ($name -in @('文件数','占用字节')) { [long] } else { [string] }
        [void]$table.Columns.Add($name, $type)
    }
    foreach ($row in $Payload.rows) {
        if ($row.id -cnotmatch $idPattern -or $row.kind -cnotin @('成果','备份') -or
            $row.employee -cnotin @('Codex','WorkBuddy','GPT','Gemini','自动协作','四人协作','智能调度','较早任务') -or
            $row.project -cnotmatch '^(?:-|[a-z][a-z0-9-]{0,31})\z' -or
            [string]$row.files -cnotmatch '^[0-9]+\z' -or [string]$row.bytes -cnotmatch '^[0-9]+\z') { throw 'Row' }
        $date = [datetime]::ParseExact($row.date, 'yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture)
        $note = if ($row.kind -eq '备份' -and $date -le $Today.AddDays(-30)) { '建议复查' } else { '' }
        [void]$table.Rows.Add($row.date, $row.employee, $row.project, $row.kind, $row.files, $row.bytes, $note, $row.id)
    }
    $table.DefaultView.Sort = '日期 DESC'
    return ,$table
}

function Open-ResourceFolder($Grid) {
    if ($SelfTest -or !$Grid.CurrentRow) { return }
    try {
        $row = $Grid.CurrentRow.DataBoundItem
        $id = [string]$row['任务号']
        $kind = [string]$row['类别']
        if ($id -cnotmatch $idPattern -or $kind -cnotin @('成果','备份')) { throw 'Task' }
        Assert-ResourceUser
        $base = if ($kind -eq '备份') { 'project-backups' } else { '成果' }
        $root = Join-Path $state $base
        $folder = Join-Path $root $id
        Assert-ResourceFolder $root
        Assert-ResourceFolder $folder
        Start-Process -FilePath "$env:SystemRoot\explorer.exe" -ArgumentList ('"' + $folder + '"')
    } catch {
        [void][MessageBox]::Show('无法安全打开所选文件夹，请确认目录存在且没有被替换。','数茧资源中心')
    }
}

function Update-ResourceTimer([long]$Now) {
    $left = [Math]::Ceiling(($payload.expiresAt - $Now) / 1000.0)
    if ($left -le 0) {
        $payload.code = ''
        $code.Text = '已过期'
        $remaining.Text = '请重新打开本窗口获取新码'
        $toggle.Enabled = $false
        $timer.Stop()
        return
    }
    $remaining.Text = '剩余 {0:00} 分 {1:00} 秒' -f [Math]::Floor($left / 60), ($left % 60)
    if ($toggle.Tag) {
        $code.Text = '••••  ••••  ••••'
        $toggle.Text = '显示验证码'
    } else {
        $code.Text = $payload.code -replace '^(.{4})(.{4})(.{4})$', '$1  $2  $3'
        $toggle.Text = '隐藏验证码'
    }
}

function New-ResourceText([string]$Text, [string]$Color, [int]$Size = 10) {
    $label = [Label]::new()
    $label.Text = $Text
    $label.AutoSize = $true
    $label.UseMnemonic = $false
    $label.ForeColor = [ColorTranslator]::FromHtml($Color)
    $label.Font = [Font]::new('Microsoft YaHei UI', [single]$Size)
    $label.Anchor = 'Left'
    $label.Margin = [Padding]::new(0,5,12,5)
    return $label
}
function New-ResourceButton([string]$Text) {
    $button = [Button]::new()
    $button.Text = $Text
    $button.AutoSize = $true
    $button.Padding = [Padding]::new(8,4,8,4)
    $button.Margin = [Padding]::new(0,3,12,3)
    $button.Anchor = 'Left'
    $button.UseVisualStyleBackColor = $true
    return $button
}

function Show-ResourceWindow($Payload, $Table) {
    Add-Type -AssemblyName System.Windows.Forms, System.Drawing
    [Application]::EnableVisualStyles()
    $form = [Form]::new()
    $timer = [System.Windows.Forms.Timer]::new()
    try {
        $form.SuspendLayout()
        $form.Text = '数茧 Muse  ·  资源中心'
        $form.StartPosition = 'CenterScreen'
        $form.AutoScaleDimensions = [SizeF]::new(96,96)
        $form.AutoScaleMode = 'Dpi'
        $form.ClientSize = [Size]::new(1040,590)
        $form.MinimumSize = [Size]::new(760,460)
        $form.Font = [Font]::new('Microsoft YaHei UI',[single]10)
        $form.BackColor = [Color]::White
        $form.Padding = [Padding]::new(20,14,20,14)
        $panel = [TableLayoutPanel]::new()
        $panel.Dock = 'Fill'
        $panel.ColumnCount = 1
        $panel.RowCount = 6
        [void]$panel.ColumnStyles.Add([ColumnStyle]::new('Percent',100))
        for ($i=0; $i -lt 6; $i++) {
            $style = if ($i -eq 4) { [RowStyle]::new('Percent',100) } else { [RowStyle]::new('AutoSize') }
            [void]$panel.RowStyles.Add($style)
        }
        $form.Controls.Add($panel)
        $panel.Controls.Add((New-ResourceText '本人登录  ·  一次性验证码' '#183853' 14),0,0)
        $line = [FlowLayoutPanel]::new()
        $line.Dock = 'Fill'
        $line.AutoSize = $true
        $line.Margin = [Padding]::new(0)
        $code = New-ResourceText '' '#006D65' 20
        $code.Font = [Font]::new('Consolas',[single]23,[FontStyle]::Bold)
        $remaining = New-ResourceText '' '#183853'
        $toggle = New-ResourceButton '隐藏验证码'
        $toggle.Tag = $false
        $launch = New-ResourceButton '打开资源中心网页'
        $line.Controls.AddRange([Control[]]@($code,$remaining,$toggle,$launch))
        $panel.Controls.Add($line,0,1)
        $panel.Controls.Add((New-ResourceText "只在 $($officeUrl)resources/ 输入。请勿发给 Muse 或他人。" '#715322'),0,2)
        $summary = if (!$Table.Rows.Count) { '本机暂未找到成果或备份' }
                   else { '本机成果与备份  ·  {0} 条    点击列名排序，双击行打开目录' -f $Table.Rows.Count }
        $title = New-ResourceText $summary '#183853' 11
        $title.Margin = [Padding]::new(0,16,0,7)
        $panel.Controls.Add($title,0,3)
        $grid = [DataGridView]::new()
        $grid.Dock = 'Fill'
        $grid.Margin = [Padding]::new(0,2,0,8)
        $grid.BackgroundColor = [Color]::WhiteSmoke
        $grid.AlternatingRowsDefaultCellStyle.BackColor = [Color]::AliceBlue
        $grid.ReadOnly = $true
        $grid.AllowUserToAddRows = $grid.AllowUserToDeleteRows = $false
        $grid.MultiSelect = $grid.RowHeadersVisible = $false
        $grid.SelectionMode = 'FullRowSelect'
        $grid.ClipboardCopyMode = 'Disable'
        $grid.AutoSizeColumnsMode = 'AllCells'
        $grid.AutoSizeRowsMode = 'AllCells'
        $grid.ColumnHeadersHeightSizeMode = 'AutoSize'
        $grid.DefaultCellStyle.Padding = [Padding]::new(4)
        $panel.Controls.Add($grid,0,4)
        $grid.DataSource = $Table.DefaultView
        foreach ($name in @('文件数','占用字节')) {
            $grid.Columns[$name].DefaultCellStyle.Format = 'N0'
            $grid.Columns[$name].DefaultCellStyle.Alignment = 'MiddleRight'
        }
        $footer = [FlowLayoutPanel]::new()
        $footer.Dock = 'Fill'
        $footer.AutoSize = $true
        $footer.Margin = [Padding]::new(0)
        $open = New-ResourceButton '打开所选文件夹'
        $open.Enabled = $Table.Rows.Count -gt 0
        $footer.Controls.Add($open)
        $footer.Controls.Add((New-ResourceText '满 30 天的备份建议人工复查。平台清理不会删除本机文件。' '#436075'))
        $panel.Controls.Add($footer,0,5)
        $toggle.Add_Click({ $toggle.Tag = !$toggle.Tag; Update-ResourceTimer ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()) })
        $launch.Add_Click({
            if (!$SelfTest) {
                try { Start-Process -FilePath ($officeUrl + 'resources/') }
                catch { [void][MessageBox]::Show("请在本人浏览器手动打开 $($officeUrl)resources/",'数茧资源中心') }
            }
        })
        $open.Add_Click({ Open-ResourceFolder $grid })
        $grid.Add_CellDoubleClick({ param($sender,$e) if ($e.RowIndex -ge 0) { Open-ResourceFolder $sender } })
        $timer.Interval = 500
        $timer.Add_Tick({ Update-ResourceTimer ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()) })
        $form.ResumeLayout($true)
        if ($SelfTest) {
            Update-ResourceTimer ($Payload.expiresAt - 180000)
            if ($code.Text -ne '0012  3456  7890' -or $remaining.Text -ne '剩余 03 分 00 秒') { throw 'Timer' }
            $toggle.Tag = $true
            Update-ResourceTimer ($Payload.expiresAt - 1)
            if ($code.Text -match '\d' -or $remaining.Text -ne '剩余 00 分 01 秒') { throw 'Hide' }
            Update-ResourceTimer $Payload.expiresAt
            if ($Payload.code -or $toggle.Enabled -or $code.Text -ne '已过期') { throw 'Expiry' }
            if ($grid.Columns.Count -ne 8 -or !$grid.ReadOnly -or ($open.Enabled -ne ($Table.Rows.Count -gt 0))) { throw 'Grid' }
            return
        }
        $screen = [Screen]::FromControl($form).WorkingArea
        if ($form.Width -gt $screen.Width -or $form.Height -gt $screen.Height) { $form.WindowState = 'Maximized' }
        Update-ResourceTimer ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())
        $timer.Start()
        [void]$form.ShowDialog()
    } finally {
        $timer.Dispose()
        $Payload.code = ''
        $form.Dispose()
    }
}

try {
    if ($SelfTest) {
        # 完全合成的内存自检。跳过本机资料、工作端、发码请求和可见窗口。
        $payload = '{"code":"001234567890","expiresAt":1800000000000,"rows":[
          {"date":"2026-12-26","employee":"Codex","project":"demo","kind":"备份","id":"12345678-1234-4000-8000-123456789012","files":1,"bytes":20},
          {"date":"2026-12-27","employee":"WorkBuddy","project":"-","kind":"成果","id":"12345678-1234-4000-8000-123456789013","files":2,"bytes":3}
        ]}' | ConvertFrom-Json
        $table = ConvertTo-ResourceTable $payload ([datetime]::new(2027,1,25))
        if ($table.Rows[0]['复查'] -ne '建议复查' -or $table.Rows[1]['复查']) { throw 'Notes' }
        $table.DefaultView.Sort = '占用字节 ASC'
        if ($table.DefaultView[0]['员工'] -ne 'WorkBuddy') { throw 'Sort' }
        foreach ($label in @('GPT','Gemini','自动协作','四人协作','智能调度')) {
            $payload.rows[0].employee = $label
            $checkTable = ConvertTo-ResourceTable $payload ([datetime]::new(2027,1,25))
            if ($checkTable.Rows[0]['员工'] -cne $label) { throw 'Employee' }
        }
        $payload.rows[0].employee = 'Codex'
        Show-ResourceWindow $payload $table
        $payload.code = '001234567890'
        $payload.rows[0].id = '..\outside'
        $blocked = $false
        try { [void](ConvertTo-ResourceTable $payload ([datetime]::new(2027,1,25))) } catch { $blocked = $true }
        if (!$blocked) { throw 'Task' }
        $payload.rows = @()
        $empty = ConvertTo-ResourceTable $payload ([datetime]::new(2027,1,25))
        Show-ResourceWindow $payload $empty
        Write-Host '资源中心内存自检通过。'
        exit 0
    }
    $state = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'MuseOffice-Selfhost'
    Assert-ResourceUser
    if ($Check) { Write-Host '已核对本机身份、目录权限和运行入口。'; exit 0 }
    Write-Host '正在核对本机成果与备份并获取一次性验证码，请稍候。'
    $payload = Request-ResourceCode
    $table = ConvertTo-ResourceTable $payload ([datetime]::UtcNow.AddHours(8).Date)
    Show-ResourceWindow $payload $table
    exit 0
} catch {
    if ($SelfTest) { Write-Host ('内存自检失败，脚本行号 ' + $_.InvocationInfo.ScriptLineNumber) }
    else { Write-Host '无法打开资源中心。请使用原普通 Windows 用户，检查工作台配对、网络和本机目录权限。请勿以管理员身份运行。' }
    exit 1
}
