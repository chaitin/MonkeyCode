# apps/desktop/src/main/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `accounts.ts`：串行协调账号变更并通知 runtime；协议可用时由浏览器确认返回，缺失时登录后恢复窗口；仅显式登录请求安全存储恢复指引，公开品牌 IPC 无需凭据；数据位置迁移后据各账号数据密钥能否解开决定是否删旧数据。
- `app-menu.ts`：应用菜单照抄 Electron 默认结构与 role（快捷键靠它们），macOS 应用菜单里 About / Hide / Quit 的产品名按语言取（默认菜单用 app.name 拼，不跟 Bundle 本地化名走）；Help 只留系统搜索框。
- `app-links.ts`：安装版注册 monkeyai，macOS/Windows 开发版注册 monkeyai-dev；只唤起所属实例，返回地址交给 runtime。
- `attachments.ts`：实现 attachments 的模块边界；入口 previewAttachment、fileAttachment、fileAttachments、PastedAttachments。
- `browser-host.ts`：通过平台按窗口、账号与会话托管浏览器视图；校验标签标识，生成不重名的下载路径并通知宿主。挂在窗口上的视图一加载网页，就把窗口内部的键盘输入交给它（窗口本身不失焦，用户只看到输入框光标消失），所以只有用户看得见的页面才挂载，后台页面留在窗口外：未挂载的页面照常加载和读内容，不参与绘制与输入分配。
- [browser/guidelines.md](browser/guidelines.md)：浏览器工具、MCP 与网页检索；Agent 无 visible 参数或面板可见性工具，旧调用直接拒绝。前后台只跟随客户端上报的用户状态，默认后台，用户收起后剩余查询继续后台执行，检索通知不改变面板开关。
- `capture.ts`：反馈用的窗口截图：整窗按设备像素抓；太宽先缩到上限，PNG 超过反馈单张上限时改用 JPEG。
- `chrome-login.ts`：调用时加载 SQLite，只从最近使用的档案导入；失败不跨档案回退，跳过 CHIPS Cookie，兼容旧版无分区列数据库；Windows 的 DPAPI 密钥由宿主注入解密函数。
- `credentials.ts`：使用 safeStorage 封装 profile 数据密钥；检测 WSL 与存储可用性，失败只返回错误，不触发界面；OAuth 凭据归 runtime。
- `data-location.ts`：数据存储位置的纯逻辑：数据目录之外、落盘后改名写入的位置记录，数据目录、未完成（记着已挪到位的条目）与删除中标识，复制暂存目录，ready 前的启动模式解析（不为缺失位置建目录，不在删到一半或没复制完的目录上启动），按真实路径与内容归属的迁移目标校验（保留位置双向比较、按实际操作试写、含符号链接能力），恢复界面指定已有数据时的同一套检查，目录统计。
- `data-migration.ts`：迁移与位置不可用两种启动模式：前者用目标盘上的临时 userData 显示进度并复制（直接使用已有数据、重新开始时只切换）、切换后重启，取消按钮经页面标题通知，失败按原因说明；后者让用户重试、重新指定（与设置里同一套检查）或改用默认位置（默认位置本身不能用时不提供），决定记进接下来要用的数据目录；AppImage 按原文件重启。
- `data-storage.ts`：正常模式的存储位置 IPC（只在 Windows 上接受更改）；计划由主进程签发 token（标明目标放不放得下现有数据），确认时可选迁移或在空目标里重新开始（重新开始不删原数据），写待迁移任务并重启，记录读不出来时不覆盖，正在删除的旧位置不能切过去，数据目录不能包住位置记录与恢复用的临时目录；启动后为默认位置补写标识、确认迁移已提交后去掉残留的未完成标识、收一次失败迁移的残留（含回滚没删干净的半截副本），这些收拾都不碰当前数据目录及包着它的目录，只在迁移目标上且数据密钥能解开时删旧数据。
- `data-transfer.ts`：迁移的文件操作：等发起迁移的实例退出（发起已久则不等）、复制前复查目标、经暂存目录复制并逐项核对（只读目录、链接按最终位置改指）、核对完把顶层条目挪到位、逐项删除、只按暂存目录和记下的条目清掉半截副本、执行迁移（复制、直接使用、重新开始三种方式）并写回记录（记录切过去后才删未完成标识，复制成功时把之前的待删登记带到新目标），以及先标记删除中、带安全检查的旧数据删除。
- `desktop-entry.ts`：Linux Wayland 的窗口图标靠 .desktop 的 Icon= 解析；缺入口或 Exec 指向旧的 AppImage 时提示，并写入用户级 `.desktop` 与 hicolor 图标；入口带 Name[zh]=百智办公（XDG 按 lang 回退，简繁都命中），与 deb 那份一致；已指向当前 AppImage 的旧入口启动时静默补这一行（只看主组），成功后在 prefs 记一次，失败下次启动再试，用户删掉不再加回；入口文件独占创建同目录随机临时文件后原子替换，只清理本次临时文件；可写 fd 上恢复已有权限位后 fsync；链接目标中的 .. 原样交给原生文件 API，现存文件取真实路径，悬空链尾按原路径创建，循环报错不动；只有 ENOENT 按缺失处理，权限和目录类型错误直接返回；半截写入失败保留原入口，静默补名跳过符号链接。
- `design-provider.ts`：入口路径由宿主注入的设计能力进程（apps/design-provider，docs/RUNTIME-ARCHITECTURE.md 第 6 节）：随应用启动，自己连 runtime 注册设计能力。
- `dpapi.ts`：与随包 DPAPI 解密程序（monkeyai-dpapi，仅 Windows）的进程边界：密文经 stdin 交出、明文从 stdout 读回，不弹窗口，失败一律带 chrome_import_unavailable。
- `edit-commands.ts`：右键菜单画在渲染层（和终端那套菜单同一套样式），但动作留在原生。
- `env.d.ts`：实现 env.d 的模块边界。
- `files.ts`：可信主窗口经原生保存对话框保存导出二进制，主进程写入完成后才返回成功；取消不写入，不接收 renderer 指定路径，也不经 Chromium 下载队列。
- `fonts.ts`：枚举并缓存系统字体；Windows 使用 PowerShell 2.0 语法，输出仍按行解析。
- `hotkeys.ts`：内嵌浏览器和 HTML 预览是独立的 WebContentsView，焦点在里面时主窗口的页面收不到任何键盘事件。
- `html-preview-host.ts`：通过平台隔离 HTML 预览与离屏截图；按目标像素尺寸输出，不叠加屏幕倍率，capturePage 回退也归一化尺寸；完全不透明结果编码为高质量 JPEG，透明及半透明结果保留 PNG；使用共享预览错误码。
- `html-preview.ts`：来源按账号、会话和文件隔离；刷新使用新地址，但保留该文件的 localStorage；CSP 图片来源额外仅允许本机 /files/ 受保护资源端点，不放开其他本机接口。
- `images.ts`：回复里的远程图片：渲染进程的 CSP 不放行外部来源，由主进程按用户点击抓取后以 data URL 交回。
- `index.ts`：依赖已安装平台装配桌面宿主、IPC、系统唤起、托盘与进程生命周期；ready 前按位置记录定下数据目录，迁移与位置不可用时只进入对应的启动模式；仅主实例注册协议，Linux 主窗口就绪后检查安全存储；资源读取失败后接入原生重载与再次唤起恢复。
- `ipc.ts`：只接受自有窗口主 frame 的请求；用两代共有的 frame 属性检查存活状态，广播跳过崩溃或销毁的页面。
- `locale.ts`：主进程没有 i18n 库：托盘菜单、下载通知这类原生文案只有中英两套，按 prefs.json 的 locale 选；产品名也按语言取（中文「百智办公」、英文 MonkeyAI），托盘提示用它，标识符仍是 MonkeyAI。
- `logging.ts`：将主进程与子进程日志写入 main.log 并按大小轮转；校验原生视口诊断白名单，记录窗口和遮挡来源。
- `office-preview-cache.ts`：Office 源字节临时缓存，按路径和指纹命中，负责过期淘汰与延迟删除。
- `office-preview-host.ts`：通过平台隔离文档预览视图并按来源放行导航；从 runtime 读取文件，经本机预览服务转换和展示。
- `office-preview-server.ts`：按需启动并监督本机 Office 预览服务，取得端点并在退出时回收。
- `paths.ts`：开发时从源码目录取，打包后由 electron-builder 的 extraResources 复制到 Resources/。
- `pptx-export.ts`：校验工作区导出路径，复用设计技能导出器，通过离屏窗口生成并保存可编辑 PPTX。
- `prefs.ts`：宿主设备身份来源；renderer 不可改写机器标识；设备偏好和稳定 machine_id。
- `preview-page-turn.ts`：实现 preview-page-turn 的模块边界；入口 previewPageTurn、consumePreviewPageTurn。
- `renderer-recovery.ts`：主窗口渲染进程消失（崩溃、OOM、被杀）后的自动恢复策略：崩了原地重载；紧接着又崩就退回首页。
- `restart-policy.ts`：运行时监督的重启策略：意外退出后按指数退避重新拉起，连续失败进入熔断。
- `runtime-bin.ts`：随包二进制的位置：打包后在 Resources/bin/；开发时是各 scripts/*.mjs 编到 resources/bin/<os>-<arch>/ 的那份；环境变量只能在未打包的开发版改写。
- `runtime-cli.ts`：驱动 runtime 登录与退出子命令；经 stdin 交数据密钥，按宿主能力传入 --desktop-return 的固定地址。
- `runtime.ts`：从装配入口取得 WebSocket；Electron 到 Go runtime 的宿主生命周期；运行时启动、停止和更新暂停／失败恢复；重复停止共用收尾，退出期间禁止重新启动。
- `secure-storage-dialog.ts`：只读探测 Linux 组件和 D-Bus 服务；启动、登录与托盘共用分页指引，安装后重新检测会话。
- `secure-storage-help.ts`：生成中英文安装和恢复步骤；优先复用已知 D-Bus 会话，未知连接要求排查，KWallet 用户保留原钱包。
- `session-notifications.ts`：发送方校验由 ipc.handle 统一做；目标格式不对只是不弹，不算错误。
- `terminal-host.ts`：实现 terminal-host 的模块边界；入口 TerminalHost。
- `tray-menu.ts`：生成中英文托盘动作；更新入口按更新状态显示，安全存储入口由 Linux 宿主提供。
- `update-controller.ts`：协调更新状态、提醒与偏好持久化；下载就绪后交给宿主调度安装，沿用旧客户端兼容参数，由 Windows 安装器显示主动更新进度并自动重启。
- `updater.ts`：读取发布者配置，接入可选验签与锁内安装；装配更新源、可信 IPC、定时检查与系统通知；覆盖更新地址时保持单段 Range；Windows 主动更新在 will-quit 阶段启动安装器；迁移数据位置的重启不在退出时安装更新。
- `web-payload.ts`：界面文件不可读时的原生文案与恢复策略；合并并发提示，提供重载、可用更新与退出，失败后再次唤起可重试。
- `web-protocol.ts`：主窗口本地资源传输；关键文件读取失败后有限重试，每次重新校验路径，记录失败路径与错误码，耗尽后通知原生恢复入口；错误响应不缓存。
- `web-security.ts`：校验界面来源、导航与真实路径边界；SPA 路由回落到 index.html，缺失结果保留底层文件错误供协议层诊断。
- `workspace-host.ts`：实现 workspace-host 的模块边界；入口 sessionWorkspace、setupWorkspaceHost。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
