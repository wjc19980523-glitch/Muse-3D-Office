# 第三方代码和运行依赖

| 来源 | 用途与版本 | 许可位置 |
| --- | --- | --- |
| [Three.js](https://github.com/mrdoob/three.js/tree/r170) | r170，办公室三维渲染 | MIT 声明和全文保存在 relay/public/three.js |
| [LDRS](https://github.com/GriffinJohnston/ldrs/tree/f759f65beb8ab4f4a1f010438072180693ca01ec) | 1.1.9，Design Hub 的 ldrs.ring-2，用于角色耳灯和不定时等待状态 | Griffin Johnston，MIT 全文在 relay/public/crew.js 和 style.css |
| [daisyUI](https://github.com/saadeghi/daisyui/tree/43bc54e9ea25a0f26d85392c169dae6b9839d6e5) | 交接步骤、按实际完成数显示的进度、成员状态和资源中心控件 | Pouya Saadeghi，MIT 全文在 relay/public/office.css、resources.css |

沿用的 Design Hub 条目包括 daisyui.steps、daisyui.progress、daisyui.status、daisyui.timeline、daisyui.collapse、daisyui.fileinput、daisyui.select、daisyui.checkbox。保留了原有代码中的来源和许可。未打包参考视频。

安装时从上游获取 Node.js 24.24.0 与 Caddy 2.11.9，使用安装器内置摘要核对。可选的腾讯 CLI 使用固定依赖清单安装。Codex 和 Antigravity CLI 由使用者在自己的电脑上准备。发布包不包含这些运行时二进制文件、账号、登录数据或授权额度。各服务与软件的使用条件由相应提供者规定。
