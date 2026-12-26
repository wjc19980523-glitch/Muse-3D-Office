#requires -Version 5.1
param([ValidateSet('Install','Test','Check','WorkBuddy','Gemini','Runtime')][string]$Mode='Install')
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false)
[Console]::InputEncoding=[System.Text.UTF8Encoding]::new($false)
$root=Split-Path -Parent $PSScriptRoot
$who=[Security.Principal.WindowsIdentity]::GetCurrent()
$user=[Security.Principal.WindowsPrincipal]::new($who)
$state=Join-Path $env:LOCALAPPDATA 'MuseOffice-Selfhost'
$rt=Join-Path $state 'runtime'
$node=Join-Path $rt 'node.exe'
$cli=Join-Path $rt 'codex.exe'
$pin=Join-Path $rt 'codex.json'
$target=Join-Path $state 'target.json'
$deploy=Join-Path $PSScriptRoot 'deploy.mjs'
$utf8=[Text.UTF8Encoding]::new($false)
$zip=Join-Path $rt 'node-v24.24.0-win-x64.zip'
$zipHash='97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc'
$nodeHash='48d1892809ac34d21aed7b21b3fbf6d6a4273b34a6637215e02f2d8fcefcb38e'
function Test-OfficeHash([string]$File,[string]$Expected){
    if(!(Test-Path -LiteralPath $File -PathType Leaf)){return $false}
    return (Get-FileHash -Algorithm SHA256 -LiteralPath $File).Hash -eq $Expected
}
function Initialize-OfficeDirectory([string]$Path) {
    if(!(Test-Path -LiteralPath $Path)){
        $acl=[Security.AccessControl.DirectorySecurity]::new()
        $acl.SetAccessRuleProtection($true,$false)
        $acl.SetOwner($who.User)
        $rule=[Security.AccessControl.FileSystemAccessRule]::new($who.User,'FullControl','ContainerInherit,ObjectInherit','None','Allow')
        $acl.AddAccessRule($rule)
        [void][IO.Directory]::CreateDirectory($Path,$acl)
    }
    $dir=Get-Item -LiteralPath $Path -Force
    $acl=[IO.Directory]::GetAccessControl($Path)
    if(!$dir.PSIsContainer -or ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        !$acl.AreAccessRulesProtected -or !$acl.GetOwner([Security.Principal.SecurityIdentifier]).Equals($who.User) -or
        !@($acl.Access).Count -or @($acl.Access | Where-Object { !$_.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Equals($who.User) }).Count){
        throw "目录权限不符合要求，请检查 $Path"
    }
}
function Install-OfficeNode {
    if((Test-OfficeHash $node $nodeHash) -and $Mode -ne 'WorkBuddy'){return}
    if(!(Test-OfficeHash $zip $zipHash)){
        Write-Host '正在下载 Node.js 24.24.0，只装到当前用户的工作台目录。'
        [Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12
        (New-Object Net.WebClient).DownloadFile('https://nodejs.org/dist/v24.24.0/node-v24.24.0-win-x64.zip',$zip)
        if(!(Test-OfficeHash $zip $zipHash)){throw 'Node.js 压缩包校验失败。'}
    }
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    if(!(Test-OfficeHash $node $nodeHash)){
        $file=[IO.Compression.ZipFile]::OpenRead($zip)
        try{
            [IO.Compression.ZipFileExtensions]::ExtractToFile($file.GetEntry('node-v24.24.0-win-x64/node.exe'),$node,$true)
        }finally{$file.Dispose()}
    }
    if(!(Test-OfficeHash $node $nodeHash)){throw 'Node.js 校验失败。'}
}
function Install-OfficeCodex {
    if((Test-Path -LiteralPath $pin) -and (Test-Path -LiteralPath $cli)){
        $saved=Get-Content -LiteralPath $pin -Raw -Encoding UTF8 | ConvertFrom-Json
        if(!(Test-OfficeHash $cli $saved.sha256)){throw '已安装的 Codex 文件发生变化，已停止。'}
        return
    }
    $app=Get-AppxPackage -Name OpenAI.Codex | Select-Object -First 1
    $source=if($app){Join-Path $app.InstallLocation 'app\resources\codex.exe'}else{''}
    if(!$source -or !(Test-Path -LiteralPath $source -PathType Leaf)){
        $source=(Read-Host '请先安装官方 Codex 桌面版并登录。已有独立官方 codex.exe 可输入完整路径，回车退出').Trim('"')
    }
    if(!$source -or !(Test-Path -LiteralPath $source -PathType Leaf)){throw '没有找到 Codex。请安装后重试。'}
    $sig=Get-AuthenticodeSignature -LiteralPath $source
    if($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Subject -notmatch '^CN="?OpenAI (OpCo, LLC|LLC|Inc\.)"?,'){
        throw '无法验证 OpenAI 签名。请使用官方 Windows x64 版本。'
    }
    $hash=(Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash.ToLowerInvariant()
    Copy-Item -LiteralPath $source -Destination $cli -Force
    if(!(Test-OfficeHash $cli $hash) -or (Get-AuthenticodeSignature -LiteralPath $cli).Status -ne 'Valid'){throw 'Codex 副本校验失败。'}
    $v=(& $cli --version | Out-String).Trim()
    if($LASTEXITCODE -ne 0 -or $v -cnotmatch '^codex-cli [0-9]+\.[0-9]+\.[0-9]+([-+.][a-zA-Z0-9.]+)?$'){throw '无法识别 Codex 版本。'}
    Write-Host "已核验 OpenAI 签名，固定本机版本 $v"
    if ($hash -notin @('3f3cf63676a1904bdaeebd3cfa55e6d112f81b3612f4eb1244ac6995a488a9bd','354298e06c4272b6e5413bfd0554bc8f35e7862bc0dabe432909948964751beb')) {
        Write-Host '这是其他已签名版本。协议兼容性待确认，仍须通过账号、模型和隔离预检。'
        if((Read-Host '同意将此版本固定为本机运行时，输入 YES') -cne 'YES'){throw '已取消安装。'}
    }
    [IO.File]::WriteAllText($pin,(@{sha256=$hash;version=$v}|ConvertTo-Json -Compress),$utf8)
}
function Install-OfficeBuddy {
    $dir=Join-Path $state 'TencentCLI-2.192.0'
    foreach($path in @($dir,"$dir\workspace","$dir\profile")){Initialize-OfficeDirectory $path}
    $locked=Join-Path $PSScriptRoot 'tencent-lock.json'
    if(!(Test-OfficeHash $locked '940e4e45408e65dd755fb3b8fa37eb5a210fa613cd9bc737d1090c2c01030544')){throw '依赖清单有误。'}
    $npm=Join-Path $rt 'node-v24.24.0-win-x64\node_modules\npm\bin\npm-cli.js'
    if(!(Test-Path -LiteralPath $npm)){[IO.Compression.ZipFile]::ExtractToDirectory($zip,$rt)}
    Copy-Item -LiteralPath $locked -Destination (Join-Path $dir 'package-lock.json') -Force
    [IO.File]::WriteAllText((Join-Path $dir 'package.json'),'{"name":"shujian-workbuddy-local","version":"1.0.0","private":true,"dependencies":{"@tencent-ai/codebuddy-code":"2.192.0"}}',$utf8)
    Push-Location -LiteralPath $dir
    try{
        & $node $npm ci --ignore-scripts --no-audit --no-fund --registry=https://registry.npmjs.org/
        if($LASTEXITCODE -ne 0){throw 'WorkBuddy 下载失败。'}
    }finally{Pop-Location}
    if(!(Test-OfficeHash "$dir\node_modules\@tencent-ai\codebuddy-code\bin\codebuddy" 'ea76849c89330ebeecd598d049e1792ae4f7498ffec1a822814c349cf290caff')){throw 'WorkBuddy 版本不匹配。'}
    & $node --disable-warning=ExperimentalWarning (Join-Path $root 'worker\buddy-auth.mjs')
    exit $LASTEXITCODE
}
function Set-OfficeGemini {
    $agy=Join-Path $rt 'agy.exe'
    $hash='a96005a611213c9136a0d54c3b842076c2ee93ee7fd40455e24bd84da1203018'
    if(!(Test-OfficeHash $agy $hash)){
        $candidate=Get-Command agy.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        $path=if($candidate){$candidate.Source}else{(Read-Host '请输入已登录的官方 agy.exe 完整路径').Trim('"')}
        if(!(Test-OfficeHash $path $hash)){throw '当前 agy.exe 与已适配的 1.6.4 文件不一致，已停止。'}
        Copy-Item -LiteralPath $path -Destination $agy -Force
    }
    & $node --disable-warning=ExperimentalWarning (Join-Path $root 'worker\enroll-gemini.mjs')
    exit $LASTEXITCODE
}
try{
    if ($who.IsSystem -or $user.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) -or !$env:LOCALAPPDATA -or
        $env:LOCALAPPDATA -ne [Environment]::GetFolderPath('LocalApplicationData') -or ![Environment]::Is64BitProcess){
        throw '请用普通 Windows x64 用户双击，勿以管理员身份运行。'
    }
    Remove-Item -LiteralPath Env:NODE_OPTIONS,Env:NODE_PATH,Env:NODE_DEBUG,Env:NODE_DEBUG_NATIVE,Env:NODE_TLS_REJECT_UNAUTHORIZED,Env:SSLKEYLOGFILE -ErrorAction SilentlyContinue
    foreach($path in @($state,$rt,"$state\empty","$state\资料","$state\成果","$state\projects","$state\project-backups","$state\WorkBuddy资料")){
        Initialize-OfficeDirectory $path
    }
    Install-OfficeNode
    if($Mode -eq 'WorkBuddy'){Install-OfficeBuddy}
    if($Mode -eq 'Gemini'){Set-OfficeGemini}
    if($Mode -in @('Test','Install') -and !(Test-Path -LiteralPath "$env:WINDIR\System32\OpenSSH\ssh.exe")){
        throw '未找到 Windows OpenSSH 客户端，请先在系统可选功能中安装。'
    }
    Install-OfficeCodex
    if($Mode -eq 'Runtime'){Write-Host '工作台运行时准备完成。';exit 0}
    Write-Host '正在核对本机 Codex 登录、模型和可用额度，不执行推理。'
    & $node --disable-warning=ExperimentalWarning $deploy preflight
    if($LASTEXITCODE -ne 0){throw '请用个人 ChatGPT 登录本机 Codex，核对 README 中的账号要求。'}
    if($Mode -eq 'Test'){Write-Host '电脑端已通过预检。尚未连接云服务器。';exit 0}
    if($Mode -eq 'Check'){
        & $node --disable-warning=ExperimentalWarning $deploy local
        exit $LASTEXITCODE
    }
    $projects=Join-Path $env:USERPROFILE 'MuseProjects'
    if(!(Test-Path -LiteralPath $projects)){[void][IO.Directory]::CreateDirectory($projects)}
    if(Test-Path -LiteralPath $target){
        $domain=([uri](Get-Content -LiteralPath $target -Raw -Encoding UTF8 | ConvertFrom-Json).url).Host
        Write-Host "继续部署已保存的站点 $domain ，请先退出托盘、停止接单并确认没有进行中的任务。"
    }else{
        $domain=(Read-Host '工作室域名，例如 office.example.com，先将 DNS 指向服务器').Trim().ToLowerInvariant()
    }
    if($domain.Length -gt 253 -or $domain -cnotmatch '^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}\z'){
        throw '请输入裸域名，不含协议或路径。'
    }
    $addresses=[Net.Dns]::GetHostAddresses($domain)
    Write-Host ('当前域名解析到  '+($addresses.IPAddressToString -join '，')+'  请对照云服务器公网地址。')
    $hostInfo=(Read-Host "SSH 登录地址，回车使用 root@$domain ，也可填 ubuntu@服务器IP 或用户名@服务器IP:端口").Trim()
    if(!$hostInfo){$hostInfo="root@$domain"}
    $parts=$hostInfo.Split(':')
    if($parts.Count -gt 2){throw '请使用主机名或 IPv4 地址。'}
    $port=if($parts.Count -eq 2){$parts[1]}else{'22'}
    $key=(Read-Host '如使用单独的 SSH 私钥文件可拖入此处。密码或默认密钥登录请直接回车').Trim().Trim('"')
    Write-Host '仅用于独立空机或本机部署的同一站点。首次连接请在云服务商控制台核对 SSH 指纹。'
    Write-Host 'SSH 登录密码由系统提示输入，输入时不回显。安装不会修改 DNS 或防火墙。'
    if((Read-Host "在 $hostInfo 部署 https://$domain/ ，输入 YES 继续") -cne 'YES'){throw '已取消部署。'}
    $params=@('install',$domain,$parts[0],$port)
    if($key){$params+=$key}
    & $node --disable-warning=ExperimentalWarning $deploy @params
    if($LASTEXITCODE -ne 0){throw '安装尚未完成，请按照上方提示修复后重试。'}
    try{& (Join-Path $PSScriptRoot 'build-tray.ps1') | Out-Null}catch{Write-Warning '托盘生成失败，可继续使用前台工作台。'}
    Write-Host "已生成配对说明。等窗口显示正在等待 Muse 申请配对时，把记事本正文发给 Muse。"
    Start-Process -FilePath "$env:SystemRoot\System32\notepad.exe" -ArgumentList ('"'+(Join-Path $state '发给Muse.txt')+'"')
    & (Join-Path $PSScriptRoot 'launch.ps1') start
}catch{
    Write-Host ('安装提示  '+$_.Exception.Message) -ForegroundColor Yellow
    exit 1
}
