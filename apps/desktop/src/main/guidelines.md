# apps/desktop/src/main/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `accounts.ts`：串行协调账号变更并通知 runtime；协议可用时由浏览器确认返回，缺失时登录后恢复窗口；仅显式登录请求安全存储恢复指引，公开品牌 IPC 无需凭据。
- `app-links.ts`：安装版注册 monkeyai，macOS/Windows 开发版注册 monkeyai-dev；只唤起所属实例，返回地址交给 runtime。
- `attachments.ts`：实现 attachments 的模块边界；入口 previewAttachment、fileAttachment、fileAttachments、PastedAttachments。
- `browser-host.ts`：按窗口、账号与会话托管浏览器视图；校验标签标识，生成不重名的下载路径并通知宿主。
- `browser/`：浏览器工具、MCP 与网页检索；Agent 无 visible 参数或面板可见性工具，旧调用直接拒绝。前后台只跟随客户端上报的用户状态，默认后台，用户收起后剩余查询继续后台执行，检索通知不改变面板开关。
- `capture.ts`：反馈用的窗口截图：整窗按设备像素抓；太宽先缩到上限，PNG 超过反馈单张上限时改用 JPEG。
- `chrome-login.ts`：Chrome 登录态只从最近使用的档案导入，失败不跨档案回退；档案摘要与导入来源一致，跳过无法保留分区键的 CHIPS Cookie，兼容旧版无分区列数据库；Windows 的 DPAPI 密钥由宿主注入解密函数，本模块不碰系统 API。
- `credentials.ts`：使用 safeStorage 封装 profile 数据密钥；检测 WSL 与存储可用性，失败只返回错误，不触发界面；OAuth 凭据归 runtime。
- `desktop-entry.ts`：Linux Wayland 的窗口图标靠 .desktop 的 Icon= 解析；缺入口或 Exec 指向旧的 AppImage 时提示，并写入用户级 `.desktop` 与 hicolor 图标。
- `design-provider.ts`：设计能力进程（apps/design-provider，docs/RUNTIME-ARCHITECTURE.md 第 6 节）：随应用启动，自己连 runtime 注册设计能力。
- `dpapi.ts`：与随包 DPAPI 解密程序（monkeyai-dpapi，仅 Windows）的进程边界：密文经 stdin 交出、明文从 stdout 读回，不弹窗口，失败一律带 chrome_import_unavailable。
- `edit-commands.ts`：右键菜单画在渲染层（和终端那套菜单同一套样式），但动作留在原生。
- `env.d.ts`：实现 env.d 的模块边界。
- `fonts.ts`：实现 fonts 的模块边界；入口 parseMacFonts、listSystemFonts。
- `hotkeys.ts`：内嵌浏览器和 HTML 预览是独立的 WebContentsView，焦点在里面时主窗口的页面收不到任何键盘事件。
- `html-preview-host.ts`：隔离 HTML 预览与离屏截图；按目标像素尺寸输出，不叠加屏幕倍率，capturePage 回退也归一化尺寸；完全不透明结果编码为高质量 JPEG，透明及半透明结果保留 PNG；使用共享预览错误码。
- `html-preview.ts`：来源按账号、会话和文件隔离；刷新使用新地址，但保留该文件的 localStorage；CSP 图片来源额外仅允许本机 /files/ 受保护资源端点，不放开其他本机接口。
- `images.ts`：回复里的远程图片：渲染进程的 CSP 不放行外部来源，由主进程按用户点击抓取后以 data URL 交回。
- `index.ts`：装配桌面宿主、IPC、系统唤起、托盘与进程生命周期；仅主实例注册协议，Linux 主窗口就绪后检查安全存储；资源读取失败后接入原生重载与再次唤起恢复。
- `ipc.ts`：主进程对 renderer 的唯一入口：只接受我们自己创建的窗口主 frame 发来的请求。
- `locale.ts`：主进程没有 i18n 库：托盘菜单、下载通知这类原生文案只有中英两套，按 prefs.json 的 locale 选。
- `logging.ts`：将主进程与子进程日志写入 main.log 并按大小轮转；校验原生视口诊断白名单，记录窗口和遮挡来源。
- `office-preview-cache.ts`：Office 源字节临时缓存，按路径和指纹命中，负责过期淘汰与延迟删除。
- `office-preview-host.ts`：隔离文档预览视图；从 runtime 读取文件，经本机预览服务转换和展示。
- `office-preview-server.ts`：按需启动并监督本机 Office 预览服务，取得端点并在退出时回收。
- `paths.ts`：开发时从源码目录取，打包后由 electron-builder 的 extraResources 复制到 Resources/。
- `pptx-export.ts`：校验工作区导出路径，复用设计技能导出器，通过离屏窗口生成并保存可编辑 PPTX。
- `prefs.ts`：宿主设备身份来源；renderer 不可改写机器标识；设备偏好和稳定 machine_id。
- `preview-navigation.ts`：实现 preview-navigation 的模块边界；入口 preventPreviewNavigation。
- `preview-page-turn.ts`：实现 preview-page-turn 的模块边界；入口 previewPageTurn、consumePreviewPageTurn。
- `renderer-recovery.ts`：主窗口渲染进程消失（崩溃、OOM、被杀）后的自动恢复策略：崩了原地重载；紧接着又崩就退回首页。
- `restart-policy.ts`：运行时监督的重启策略：意外退出后按指数退避重新拉起，连续失败进入熔断。
- `runtime-bin.ts`：随包二进制的位置：打包后在 Resources/bin/；开发时是各 scripts/*.mjs 编到 resources/bin/<os>-<arch>/ 的那份；环境变量只能在未打包的开发版改写。
- `runtime-cli.ts`：驱动 runtime 登录与退出子命令；经 stdin 交数据密钥，按宿主能力传入 --desktop-return 的固定地址。
- `runtime.ts`：Electron 到 Go runtime 的宿主生命周期；运行时启动、停止和退出准备；重复停止共用收尾，退出期间禁止重新启动。
- `secure-storage-dialog.ts`：只读探测 Linux 组件和 D-Bus 服务；启动、登录与托盘共用分页指引，安装后重新检测会话。
- `secure-storage-help.ts`：生成中英文安装和恢复步骤；优先复用已知 D-Bus 会话，未知连接要求排查，KWallet 用户保留原钱包。
- `session-notifications.ts`：发送方校验由 ipc.handle 统一做；目标格式不对只是不弹，不算错误。
- `terminal-host.ts`：实现 terminal-host 的模块边界；入口 TerminalHost。
- `tray-menu.ts`：生成中英文托盘动作；更新入口按更新状态显示，安全存储入口由 Linux 宿主提供。
- `update-controller.ts`：协调更新状态、提醒与偏好持久化；下载就绪后交给宿主调度安装，沿用旧客户端兼容参数，由 Windows 安装器显示主动更新进度并自动重启。
- `updater.ts`：装配更新源、可信 IPC、定时检查与系统通知；覆盖更新地址时保持单段 Range；Windows 主动更新在 will-quit 阶段启动安装器。
- `web-payload.ts`：界面文件不可读时的原生文案与恢复策略；合并并发提示，提供重载、可用更新与退出，失败后再次唤起可重试。
- `web-protocol.ts`：主窗口本地资源传输；关键文件读取失败后有限重试，每次重新校验路径，记录失败路径与错误码，耗尽后通知原生恢复入口；错误响应不缓存。
- `web-security.ts`：校验界面来源、导航与真实路径边界；SPA 路由回落到 index.html，缺失结果保留底层文件错误供协议层诊断。
- `workspace-host.ts`：实现 workspace-host 的模块边界；入口 sessionWorkspace、setupWorkspaceHost。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
