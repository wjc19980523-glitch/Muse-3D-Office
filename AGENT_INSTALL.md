# 交给电脑 Agent 的安装指南

这份指南适用于 **v4.3.0-beta.1**。请在使用者自己的 Windows 电脑上操作。先让电脑端通过预检，再准备服务器。没有服务器也能先完成第一步。

电脑 Agent 负责安装和检查站点。站点就绪后，使用者把安装程序生成的配对说明发给自己的 Muse。由 Muse 在它将来派单的浏览器里申请配对。

## 1. 核对环境，下载并检查

- 在 Windows 11 x64 上以普通用户身份操作。官方 Codex 桌面版需登录本人的个人 ChatGPT 工作区。缺少登录时请本人在官方界面完成。
- 如果你只能聊天或操作一台远程 Linux 主机，请将[安装包](https://github.com/wjc19980523-glitch/Muse-3D-Office/releases/download/v4.3.0-beta.1/muse-office-selfhost-v4.3.0-beta.1.zip)和[手动说明](README.md#首次使用)交给使用者，说明还需在本人的 Windows 电脑上运行。不要在其他设备上代为建立配对。
- 先检查 `%LOCALAPPDATA%\MuseOffice-Selfhost` 下是否已有 `target.json` 或 `dispatch.sqlite`。只检查文件是否存在，不读取凭据。已有站点请先按第 4 节核对，避免重复安装或换绑。

首次安装可在 Windows PowerShell 5.1 中运行以下命令。命令只下载、核验并解压到独立目录，遇到同名目录会停止。若只需继续此前的安装，请回到原解压目录，切勿覆盖现有文件。

```powershell
$ErrorActionPreference = 'Stop'
$folder = Join-Path $env:USERPROFILE 'Muse-3D-Office-v4.3.0-beta.1'
if (Test-Path -LiteralPath $folder) { throw '目录已存在，请先核对已有下载和安装状态。' }
$uri = 'https://github.com/wjc19980523-glitch/Muse-3D-Office/releases/download/v4.3.0-beta.1/muse-office-selfhost-v4.3.0-beta.1.zip'
$sha = '829285755b983e05178ea361a4ec8594eea27224def82d3cf941b2fa73bb785d'
$zip = Join-Path $env:TEMP ('MuseOffice-' + [guid]::NewGuid().ToString('N') + '.zip')
Invoke-WebRequest -UseBasicParsing -Uri $uri -OutFile $zip
if ((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne $sha) {
    throw '安装包校验失败。请停止，不要执行。'
}
Expand-Archive -LiteralPath $zip -DestinationPath $folder
$app = Join-Path $folder 'muse-office'
Set-Location -LiteralPath $app
Get-Content -LiteralPath '.\00-先看这里.txt' -Encoding UTF8
```

在解压后的 `muse-office` 目录，运行 `01-购买前检查.cmd`。如果 Agent 的命令窗口无法处理批处理文件末尾的暂停，可直接运行同一预检入口。

```powershell
& "$env:WINDIR\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -STA -ExecutionPolicy RemoteSigned -File ".\tools\setup.ps1" -Mode Test
if ($LASTEXITCODE -ne 0) { throw '电脑预检未通过，请先处理上方提示。' }
```

预检会准备本用户的 Node.js 和官方 Codex 副本，读取登录、模型与额度状态，不发送推理任务。遇到版本信任提示，请由本人选择。看到「电脑端已通过预检」再继续。若失败，按[账号条件](README.md#账号和运行时条件)定位，保留签名、模型、额度与隔离检查。

## 2. 部署到本人的空机

一次问清缺少的内容即可。需要独立子域名、SSH 登录地址和登录方式。使用者可以在安装窗口自行输入。不要在聊天里收集密码、私钥、令牌或配对码。

| 项目 | 核对方式 |
| --- | --- |
| 云主机 | 推荐全新 Ubuntu 24.04 LTS x86_64，带公网 IP、SSH、Python 3 和 systemd。使用 root 或已有免密 sudo 的用户 |
| 域名 | 填完整子域名，例如 `office.example.com`，不含协议和路径。A 记录指向本人服务器，确认没有错误的 AAAA 记录，先关闭代理和 CDN |
| 网络 | 云安全组与系统防火墙允许公网 TCP 80、443。SSH 只对管理地址开放。服务器应能访问 Node.js 官网、GitHub Releases 和证书服务 |

没有空机或域名时，报告电脑预检结果和缺少的条件，等待使用者准备。不要自行购买、停用现有网站或修改其他服务。

在 Windows 交互式窗口打开 `02-安装工作室.cmd`。如需从 PowerShell 启动，可在 `muse-office` 目录运行以下命令。

```powershell
Start-Process -FilePath (Resolve-Path -LiteralPath '.\02-安装工作室.cmd').Path -WorkingDirectory (Get-Location).Path
```

指导本人填写域名和 SSH 地址，例如 `ubuntu@203.0.113.10`，非默认端口可写为 `ubuntu@203.0.113.10:2222`。独立私钥只在本机选择文件。本人核对目标空机后输入 `YES` 确认部署。首次连接时，请本人核对 SSH 指纹与云控制台显示的一致再接受。

**打开窗口只表示安装已启动。** 等待「已通过 HTTPS、3D 页面、资源文件和工作端身份检查」和「正在等待 Muse 申请配对」。保留接单窗口。若看不到窗口输出，请使用者只反馈状态文字，不要让其粘贴整段日志。

## 3. 由本人和 Muse 配对

1. 打开安装器自动展示的记事本，或双击 `查看配对说明.cmd`。核对里面的域名确属使用者。请使用者把这份 `发给Muse.txt` 正文发送给自己的 Muse。不要转发 `target.json`、取件钥匙或资源中心验证码。
2. 请 Muse 使用自己的同一个普通浏览器申请一次配对。安装 Agent 不点击「申请配对」，不在其他浏览器代办。
3. 使用者本人核对 Muse 报出的 8 位数字和 Windows 显示值，完全相同才在工作台输入，保留前导零。随后请使用者发给 Muse 下面这句。

> 我已在电脑上确认。请回到刚才的原浏览器，检查是否显示「已配对 · 在线」。只报告状态，不要派单。

## 4. 验收与续接

- 在本人域名的 HTTPS 首页检查 3D 办公室能否显示和旋转。只看到首页不能证明已配对。以 Muse 原浏览器状态和工作台接单状态为准。
- 已安装时，先确认工作台是否正在运行。正在运行就复用它。完全退出前台和托盘后，才可用 `03-检查连接.cmd` 检查连接，再用 `启动工作台.cmd` 恢复。不要同时启动两份，也不要清除浏览器数据或自行撤销配对。
- 证书签发较慢时先核对 DNS 和端口，稍后运行连接检查。失败时说明具体卡在哪一步和下一项操作。站点能开、电脑在线、Muse 已配对、真实首单成功是四个不同结果。
- 交付时报告工作室网址、安装目录、已验证的状态和未验证项。接单时保持 Windows 电脑开机联网。日常双击 `启动工作台.cmd`，或在完全退出前台后运行托盘程序。
- 真实首单会使用本人额度。得到本人明确同意后才请 Muse 发送一次小任务，并核对任务号、下载的原件和本地成果。网络中断先查原单，避免重复发送。WorkBuddy、Gemini 和项目开发按需[单独选装](README.md#可选角色与开发环境)。
