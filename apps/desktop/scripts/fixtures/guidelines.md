# apps/desktop/scripts/fixtures/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `locale-composer.ts`：为隔离目录提供两份凭据，在安装包的模型与连接器菜单切换十语，核对共享归属、凭据书写方向和草稿选择。

- `locale-package.ts`：当前与兼容版 Electron 共用十语冒烟流程，入口注入对应的协议和文件读取函数。三个阶段共用宿主偏好，核对已安装菜单的标签、角色和自定义快捷键、页面方向及八组已登录流程的写入次数。
- `locale-feedback.ts`：工作台窗口截取本地草稿预览，隔离宿主模拟提交冲突和成功。核对窄窗十语切换时的正文、错误与附件，以及手动重试的请求键。
- `locale-update.ts`：在窄窗口跨语言核对下载进度、安装说明、按钮与发行日志。通过包内 preload 验证稍后提醒和安装请求。
- `runtime-supervisor.mjs`：加载按账号交付设备 ID 的启动握手，提供监督器与更新测试共享的子进程、IPC、真实 NSIS SDK 夹具。安装调用由测试记录，退出时核对运行时已结束。
- `locale-workspaces.ts`：两个独立 runtime 供隔离账号打开四个窗口。用错误编码和混排 TXT 验证知识库导入只修改草稿。十语切换后核对字节用量、知识库冲突、会话权限和执行设备上的计划。云电脑启动确认保持同一实例，核对单价、时区和取消后零写入。计划编辑器覆盖阿拉伯数字时刻、入职附件名、设备间列表隔离、暂停与删除。同名账号移除确认核对邮箱、服务器、十语按钮、取消动画与最终 IPC 的账号和删除选项。 更新窗口使用隔离提醒和安装 IPC。远端目录返回 503 后，设置窗口切换十语，设备窗口保持一次进行中的重试。

- `browser-local-files.ts`：真实内核验证工作目录及 /tmp 文件、相对资源、工具交互与读取；越界图片/脚本/iframe 和临时目录符号链接被拦截；旧内核只验文件及 CDP 读取，现代内核另外验证点击和截图。

- `browser-mention-peer.ts`、`browser-mention-runner.mjs`：独立 Electron 配置与测试版 Chrome 共用浏览器服务，核对同名订单与断线行为。

- `browser-tabs.ts`：真实现代与 Electron 22 内核在设备工作台内验证普通链接、脚本与 rel=opener 回调、具名登录、POST 原文、自关闭通知、重复回收及退出后页签恢复；旧内核保留原生弹窗。

- `server-certificates.ts`：真实私服响应验证停止消费时有界缓存，恢复后正文完整，取消与图片拒绝/超限立即断连；本机/设备工作台覆盖私服图片、HTTPS/WSS、名称兼容、同源刷新及切换隔离；其他请求保留系统验证。

- `browser-focus.ts`：真实可见 Electron 窗口验证点击/输入/按键/截图及立即、延迟导航的聊天焦点，面板收起后不反复聚焦，其他窗口前台时不激活宿主；仅建立测试条件时显式激活临时窗口。
- `browser-embedded-downloads.ts`：现代与实际 Electron 22 内核的独立下载验收；带登录 Cookie 的本机下载、重定向、完整文件、重名、进度、HTTP 404/网络失败及恢复后重试、取消和撤权，仅写临时目录。
- `browser-embedded.ts`：真实 Electron 内置浏览器自动化夹具；带 Cookie 的下载与重定向仅写临时目录，覆盖文件内容、重名避让、进度、取消和撤权；临时本机网页覆盖普通链接创建页签、显式 opener 通信、后台发现、密码填写、iframe、原生弹窗与 opener、关闭、截图、对话框、脚本普通异常后继续交互、普通后台新页签、会话隔离及撤权后状态还原。
- `browser-workspace-restart.ts`：两次真实 Electron 进程共用临时 profile，验证页签与选中页、导航消费记录、登录和网站草稿恢复；后台恢复不挂载视图，不重放旧提交。
- `fake-runtime-cli.mjs`：runtime CLI 进程替身；按场景模拟登录、退出、超时与保存握手。
- `installer-launch-probe.nsi`：安装烟测的原生应用替身；仅向所在目录追加启动参数，用于检查自动启动次数；被当作旧版卸载程序启动时，从参数末尾的 _?= 取安装目录（exehead 只在卸载程序里解析 _?=，替身是普通安装程序），把继承到的临时目录写进去；按需带文件版本（安装器据此核对装上的 exe），或以指定退出码替身失败的旧版卸载程序。
- `installer-state-probe.nsi`：原生执行正式扩展，验证安装范围、提权前后的显示模式和日志对错误标志的隔离；不修改注册表或提权。每次 .onInit 追加一行轨迹到 probe-init.log（参数、安装范围、提权与静默状态），进程重启后可看出两个进程的状态差异。
- `installer-ui-probe.ps1`：通过原子文件握手接收 PID；wizard 逐页确认，update 检查完成文案、满进度及响应，error 匹配正文后仅点击唯一可见且启用的操作按钮。Confirm-InstallerErrorDialog 使用枚举到的实际 ID 和 HWND，发送成功后仍等待弹窗消失；日志保留控件标识、状态及操作失败原因，输出使用 UTF-8。破损产物由退出码与 install.log 判定。窗口归属按相同可执行路径或握手 PID 的祖先链判定，兼容安装器重启后 PID 与路径变化。文件保留 UTF-8 BOM，供 Windows PowerShell 5.1 正确读取中文。
- `remote-device-connections.mjs`：真实 Desktop 票据缓存经中转重开窗口与读取旧会话；验证撤销后重新核验并恢复，不打印凭据。
- `remote-upload.mjs`：真实 Desktop 快照和分块发送器；Go 测试经 stdin 提供隔离文件与已授权 HTTP 入口。
- `remote-file-read.mjs`：真实 Desktop 文件消费；使用 Go 签发的链接、轮换 ticket 和测试 CA，经设备代理预览并保存；另一连接的 ticket 不能复用原 grant。
- `large-video.ts`：真实 Electron/preload/主进程文件入口的完整大视频保存、并发和取消夹具；临时选址、账号作用域与磁盘/网络故障注入，不连接用户账号。
- `remote-files.ts`：真实 Electron 平台与 RemoteFiles 读取仅开放 /api/v1 文件代理的 HTTP 服务；验证 ticket、中文路径、预览、下载、HEAD、Range、断连与拒绝重定向；只写临时目录。
- `remote-mcp.mjs`：真实 MCP SDK 的提供方和控制端；验证只读代理、会话别名、通知及终止。
- `updater-http.cjs`：真实 Electron 更新下载夹具；验证 AppImage 差分、macOS 独立 blockmap 与全量回退。Windows 以新 SDK 实例验证缓存恢复，文件或元数据缺失、损坏与版本变化不擅自下载；同进程索引换版替换旧缓存，旧下载按钮直接下载最新包；覆盖索引失败、包 404、校验失败和恢复重试，不调用安装器。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
