# apps/desktop/src/main/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `os-info.ts`：读取系统名称、版本和设备名；鸿蒙调用随包 deviceinfo.node 并解析厂商版本，失败沿用明确的回退值，诊断与设备登记共用。

- `ui-scale.ts`：在实际承载工作台、浏览器和 HTML/Office 预览的 WebContents 上恢复并同步界面缩放；仅使用 Electron 22 已有接口，导航重新应用、销毁释放监听。HTML 离屏导出使用独立 session，防止同源缩放影响产物尺寸；菜单缩放与设置共用偏好。

- `runtime-env.ts`：仅鸿蒙启动子进程时补充 shell 环境，普通平台继承现有环境。
- `ohos-file-access.ts`：鸿蒙 picker 返回后固定目录授权；本机 runtime 就绪后恢复项目与会话目录授权。
- `titlebar-ohos.ts`：鸿蒙标题栏的拖动、窗口按钮与最大化状态通道；按可信主 frame 查找窗口。
- `titlebar-colors.ts`：Windows / Linux 标题栏按钮区颜色；浅色和深色对齐侧栏绘制结果，冰川蓝与磨砂灰在 Linux 上透出页面颗粒背景，Windows 保留颗粒后的平均纯色，system 才跟随系统明暗。

- `account-requests.ts`：按白名单代理控制端账号业务，保留 RPC 错误信封；拒绝执行和宿主管理方法。
- `workbench-owner.ts`：原生页面宿主与登记契约；工作台身份与操作系统窗口分开，本机应用身份由宿主指定。
- `device-workbench.ts`：通过平台将本机与远程页面及预览归入各自工作台；移动视图不重建主 frame 或存储分区。
- `device-workbenches.ts`：同窗口设备切换、可选独立窗口、应用设置返回和账号清理；一设备复用一份页面。

- `accounts.ts`：串行协调账号变更并通知 runtime；协议可用时由浏览器确认返回，缺失时登录后恢复窗口；仅显式登录请求安全存储恢复指引，公开品牌 IPC 无需凭据；数据位置迁移后据各账号数据密钥能否解开决定是否删旧数据。
- `app-menu.ts`：应用菜单照抄 Electron 默认结构与 role（快捷键靠它们），macOS 应用菜单里 About / Hide / Quit 的产品名按语言取（默认菜单用 app.name 拼，不跟 Bundle 本地化名走）；Help 放产品官网入口（与设置页「关于」同一地址，带 UTM 来源参数），系统搜索框由 role 自带。编辑菜单保留撤销、剪切、复制、粘贴等 role；全选不再用默认 role，改打到当前真正有焦点的页面，避免点进预览后菜单全选落到主窗口。 View 菜单的放大、缩小和实际大小改为写入设备级 uiScale，使用共享六档步进。
- `app-links.ts`：安装版注册 monkeyai，macOS/Windows 开发版注册 monkeyai-dev；只唤起所属实例，返回地址交给 runtime。
- `attachments.ts`：实现 attachments 的模块边界；入口 previewAttachment、fileAttachment、fileAttachments、PastedAttachments。
- `browser-host.ts`：按窗口、账号与会话托管浏览器视图；restore 只读取已展示页面与最后选中标签，不创建/导航/显示视图；显式导航消费记录随原生页保存，面板重挂载不重放旧 URL；导航开始记录聊天焦点，原生 focus 事件在下一轮按需归还，覆盖工具返回后的延迟导航；用户鼠标/按键取消旧归还意图，失焦窗口和已摘下视图不执行 focus，面板显隐也不重复聚焦。校验标签标识，生成不重名的下载路径并通知宿主。原生弹窗保留 opener，权限申请按账号与网站询问并记忆。挂在窗口上的视图一加载网页，就把窗口内部的键盘输入交给它（窗口本身不失焦，用户只看到输入框光标消失），所以只有用户看得见的页面才挂载，后台页面留在窗口外：未挂载的页面照常加载和读内容，不参与绘制与输入分配。
- `browser/`：浏览器工具、MCP 与网页检索；`embedded.ts` 将会话内前后台 HTTP(S) 页面和原生弹窗接入工具，复用扩展 CDP 执行器，支持密码、结构化表单、键鼠、脚本、分页读取、frame 和绝对路径上传。页面发现不创建/导航视图，面板收起后仍操作原页面，撤权只解除调试器不关闭用户页；检索、打开与交互按真实 WebContents 共用队列，逐次导航前检查暂停/接管/未知结果/撤权，暂停及会话停止会中断正在等待的检索；status.builtinAvailable 独立于扩展安装/注册状态；输入仅模拟页面焦点并关闭授权期间的后台节流，不唤起窗口。Agent 无 visible 参数或面板可见性工具，旧调用直接拒绝。前后台只跟随客户端上报的用户状态，默认后台，用户收起后剩余查询继续后台执行，检索通知不改变面板开关。
- `upload-selections.ts`：远程窗口选择文件后保存按账号和目标隔离的本机快照；草稿只取得引用，重启后可恢复。
- `upload-transfer.ts`：准备快照句柄并按当前目标票据分块发送，每块确认后回调累计字节；沿用端点 HTTP/HTTPS 协议，限制句柄与块大小，窗口销毁取消读取。
- `uploads.ts`：原生附件选择、预览和上传 IPC 的组合根，分块进度经 `uploads:progress` 推给发起窗口；每次异步返回核对窗口目标与账号代次。
- `remote-files.ts`：预览、下载、Office、HTML 与媒体统一经设备代理读取，逐次取得 ticket；媒体按 4 MiB 分段并续签，核对范围与指纹，活动下载不受选址计划闲置期限影响；非媒体保留大小预算。原子保存、取消清理与诊断脱敏不变。
- `files.ts`：远程文件、媒体代理与本机视频流式保存 IPC；本机每窗口最多两项，原生对话框决定位置，账号切换、导航、崩溃与销毁回收读取；资源和下载用途逐次校验精确设备文件引用。
- `file-link-requests.ts`：原生预览或媒体分段向所属 ACP 连接申请精确引用与用途的链接；等待有界，取消或关闭回收请求。
- `media-save.ts`：媒体流分块写同目录独占临时文件；核对长度、读取超时与作用域，完成后原子替换；取消、磁盘错误与不完整响应不覆盖原件。
- `media-proxy.ts`：随机 256 位能力地址的回环代理，精确 Host、GET/HEAD 与背压转发；撤销中止在途流，不向网页暴露设备票据。
- `html-resources.ts`：HTML 相对资源的目录和类型边界；拒绝路径逃逸与编码分隔符。
- `capture.ts`：反馈用的窗口截图：整窗按设备像素抓；太宽先缩到上限，PNG 超过反馈单张上限时改用 JPEG。
- `chrome-login.ts`：调用时加载 SQLite，只从最近使用的档案导入；失败不跨档案回退，跳过 CHIPS Cookie，兼容旧版无分区列数据库；Windows 的 DPAPI 密钥由宿主注入解密函数。
- `credentials.ts`：使用 safeStorage 封装 profile 数据密钥；检测 WSL 与存储可用性，失败只返回错误，不触发界面；OAuth 凭据归 runtime。
- `data-location.ts`：数据存储位置的纯逻辑：数据目录之外、落盘后改名写入的位置记录，数据目录、未完成（记着已挪到位的条目）与删除中标识，复制暂存目录，ready 前的启动模式解析（不为缺失位置建目录，不在删到一半或没复制完的目录上启动），按真实路径与内容归属的迁移目标校验（保留位置双向比较、按实际操作试写、含符号链接能力），恢复界面指定已有数据时的同一套检查，目录统计。
- `data-migration.ts`：迁移与位置不可用两种启动模式：前者用目标盘上的临时 userData 显示进度并复制（直接使用已有数据、重新开始时只切换）、切换后重启，取消按钮经页面标题通知，失败按原因说明；后者让用户重试、重新指定（与设置里同一套检查）或改用默认位置（默认位置本身不能用时不提供），决定记进接下来要用的数据目录；AppImage 按原文件重启。
- `data-storage.ts`：正常模式的存储位置 IPC（只在 Windows 上接受更改）；计划由主进程签发 token（标明目标放不放得下现有数据），确认时可选迁移或在空目标里重新开始（重新开始不删原数据），更新正在安装时拒绝选择与确认（设置完新文件夹权限、置位之前再查一次），写待迁移任务并重启（导出 migrationScheduled 供更新器拒绝安装），记录读不出来时不覆盖，正在删除的旧位置不能切过去，数据目录不能包住位置记录与恢复用的临时目录；启动后为默认位置补写标识、确认迁移已提交后去掉残留的未完成标识、收一次失败迁移的残留（含回滚没删干净的半截副本），这些收拾都不碰当前数据目录及包着它的目录，只在迁移目标上且数据密钥能解开时删旧数据。
- `data-transfer.ts`：迁移的文件操作：等发起迁移的实例退出（发起已久则不等）、复制前复查目标、经暂存目录复制并逐项核对（只读目录、链接按最终位置改指）、核对完把顶层条目挪到位、逐项删除、只按暂存目录和记下的条目清掉半截副本、执行迁移（复制、直接使用、重新开始三种方式）并写回记录（记录切过去后才删未完成标识，复制成功时把之前的待删登记带到新目标），以及先标记删除中、带安全检查的旧数据删除。
- `desktop-entry.ts`：Linux Wayland 的窗口图标靠 .desktop 的 Icon= 解析；缺入口或 Exec 指向旧的 AppImage 时提示，并写入用户级 `.desktop` 与 hicolor 图标；入口带 Name[zh]=百智办公（XDG 按 lang 回退，简繁都命中），与 deb 那份一致；已指向当前 AppImage 的旧入口启动时静默补这一行（只看主组），成功后在 prefs 记一次，失败下次启动再试，用户删掉不再加回；入口文件独占创建同目录随机临时文件后原子替换，只清理本次临时文件；可写 fd 上恢复已有权限位后 fsync；链接目标中的 .. 原样交给原生文件 API，现存文件取真实路径，悬空链尾按原路径创建，循环报错不动；只有 ENOENT 按缺失处理，权限和目录类型错误直接返回；半截写入失败保留原入口，静默补名跳过符号链接。
- `design-provider.ts`：入口路径由宿主注入的设计能力进程（apps/design-provider，docs/RUNTIME-ARCHITECTURE.md 第 6 节）：随应用启动，自己连 runtime 注册设计能力。
- `dpapi.ts`：与随包 DPAPI 解密程序（monkeyai-dpapi，仅 Windows）的进程边界：密文经 stdin 交出、明文从 stdout 读回，不弹窗口，失败一律带 chrome_import_unavailable。
- `device-windows.ts`：主进程按工作台页面保存设备与账号代次，拒绝目标替换和迟到连接结果；旧服务端保留明确的本机作用域。
- `device-connections.ts`：按设备串行申请和续期；握手拒绝当前票据时沿原连接重新核验，迟到失败不覆盖新票据；关窗暂停续期，失效连接经服务端确认后丢弃。
- `device-directory.ts`：可信设备选择、同窗口工作台与独立窗口入口；账号、设置与结构化读取诊断独立准入，本机执行及访问开关仍隔离；列表失败把原因码交给界面。
- `device-session.ts`：按账号和完整设备键生成短分区目录，首次打开原子迁移旧目录并保留恢复记录；冲突或迁移失败拒绝空分区回退。协议走平台，控制面 HTTP/WS 来源写入响应头 CSP，不改 HTML 正文；仅未打包且同源的开发页面按实际内联脚本哈希授权 React Refresh，HTML 导航去除缓存校验头且响应不缓存，避免 304 丢失 CSP；打包页面保持 script-src 'self'；账号删除覆盖新旧目录。
- `design-provider.ts`：设计能力进程的启动与重启；init 消息带 `debug: !app.isPackaged`，打包构建下 provider 不读取 respub 调试 secret。
- `design-csp.ts`：保存渲染进程上报的设计资源 origin，为 HTML 响应生成唯一的响应头 CSP；页面 meta CSP 已删除，data:/blob: 与远程 origin 只进 img/media/connect。
- `device-access.ts`：本机远程访问的可信 IPC 与状态通知；休眠前暂停、恢复后重建授权，事件按顺序提交。
- `edit-commands.ts`：右键菜单画在渲染层（和终端那套菜单同一套样式），但动作留在原生。
- `env.d.ts`：实现 env.d 的模块边界。
- `file-save.ts`：可信主窗口经原生保存对话框保存二进制，写入完成才返回成功。saveSlideDeck 只取得工作区已有 presentation.pptx 快照并原样另存，不读取清单/报告、不生成或校验排版；拒绝越界链接，文件缺失不自动生成。取消不写入，不接收 renderer 指定落盘路径，也不经 Chromium 下载队列。
- `fonts.ts`：枚举并缓存系统字体；Windows 使用 PowerShell 2.0 语法，输出仍按行解析。
- `hotkeys.ts`：内嵌浏览器和 HTML 预览是独立的 WebContentsView，焦点在里面时主窗口的页面收不到任何键盘事件。
- `html-preview-host.ts`：通过平台隔离 HTML 预览与离屏截图；按目标像素尺寸输出，不叠加屏幕倍率，capturePage 回退也归一化尺寸；完全不透明结果编码为高质量 JPEG，透明及半透明结果保留 PNG；使用共享预览错误码。海报合成截图先按实际使用字族注入随包字体，并核对原文本节点的实际字形来源；字体核验未完成时超时不降级截图，避免把默认字体当艺术字体交付。
- `poster-fonts.ts`：海报截图字体核验的纯逻辑与页面脚本：按已计算字体和实际文本收集目标，用独立探针确认字库名称后再核对原文本节点，拒绝未加载、缺字回退或被其他样式覆盖；探针和标记在结束或失败后清理；字体字节跨轮次缓存，避免 Jury 重试重复读盘。
- `poster-font-assets.ts`：只暴露随包海报字体与 MiSans 切片，按目标文字和 unicode-range 选择资源并内联为 data URL，限制单页字体总量，不开放任意文件读取。
- `html-preview.ts`：按账号、设备、会话和文件隔离产物 origin；使用共享 HTML 字节预算，本机图片仅允许受保护 /files/，远程相对资源由授权读取器返回。
- `images.ts`：远程图片（用户点击的回复图片、账号头像）：渲染进程的 CSP 不放行外部来源，由主进程抓取后以 data URL 交回。
- `index.ts`：通过平台装配原生窗口与设备工作台、IPC、托盘和进程生命周期；新设备窗口相对当前窗口优先向右下错开 32 像素，空间不足时使用可用偏移，跟随所在屏幕并限制在工作区内；主窗口居中。Windows / Linux 标题栏按钮区按宿主平台与当前主题取色，Linux 的冰川蓝、磨砂灰透出页面背景；主题偏好变化时同步，不只等系统明暗通知。窗口底层页面保持空白，加载、重载和恢复均定位工作台页面。ready 前按位置记录定下数据目录；迁移与位置不可用时只进入对应启动模式。仅主实例注册协议，Linux 主窗口就绪后检查安全存储。工作台关闭回收预览并释放目标，显示切换保留页面。窗口收到 Windows 会话结束时这次退出不装更新（只有 close-app 原因时不算）；更新安装与数据位置迁移互相拒绝。
- `ipc.ts`：只接受窗口或登记工作台的主 frame；用共有属性检查存活，异步来源捕获对象、进程号和路由号，防止 Electron 22 复用对象后交付旧回执。
- `locale.ts`：主进程没有 i18n 库：托盘菜单、下载通知这类原生文案只有中英两套，按 prefs.json 的 locale 选；产品名也按语言取（中文「百智办公」、英文 MonkeyAI），托盘提示用它，标识符仍是 MonkeyAI。
- `logging.ts`：主进程与子进程日志先写 main.log 再回显，并按大小轮转；同步与异步断管只停用失效的控制台流，写入和轮转失败的回显也经过保护；其他异常仍按默认规则处理。校验视口和会话读取诊断白名单；读取日志只接收受限标识、阶段、计数和固定错误类别。
- `office-preview-cache.ts`：按账号、设备、会话、路径和指纹缓存 Office 源字节；过期淘汰、账号回收及延迟删除。
- `office-preview-host.ts`：通过平台托管本机与远程 Office 预览视图；远程源由已授权下载提供，不回退本机 runtime。
- `office-preview-server.ts`：按需启动并监督本机 Office 预览服务，取得端点并在退出时回收。
- `paths.ts`：开发时从源码目录取，打包后由 electron-builder 的 extraResources 复制到 Resources/。
- `pptx-delivery-cache.ts`：按清单、页面 HTML、实际读取的图片/CSS/字体、导出器与运行时版本、输出内容摘要复用交付；报告摘要单独验证，报告变化或丢失不使未变的 PPTX 失效，校验报告绑定输出 SHA-256；仅在输入和产物完整命中后继承原资源摘要，避免复检提前失败丢失依赖，不继承旧报告或未命中的旧摘要；输入或校验后产物变化时拒绝提交，记录原子落盘且重启仍可复用，不读取导出根之外的资源。
- `pptx-export.ts`：校验工作区导出路径，保存快照变更使用共享 pptxValidationStale 错误码；整稿导出一次后检查全部页，内容未变时复用同一 PPTX 及报告，不创建离屏窗口；改页只使内容缓存失效，不自动导出；只读预览显式复用未变产物，报告缺失/检查不可用也不重复导出或复检；主动校对仍检查报告有效性；用户下载另走 file-save.ts，不经过本导出/校验流程。检查异常、报告/缓存记录失败仍返回已生成文件及未核实状态，不阻止预览。导出接口自带的保存门禁仍拒绝硬错误/检查未完成，疑似差异只接受显式提交的同一文件摘要，不弹原生警告；用户下载不再调用该保存门禁。保存框结束后校验并写入同一份不可变字节快照，防止产物被替换。
- `pptx-layout-check.ts`：对原稿/实际 PPTX 的文字、页面比例、位置/换行、越界和位图差异做纯判断；原生图表区域跳过像素及文字匹配，结构仍由导出器验证；像素差异是疑似问题，不直接判损坏。
- `pptx-layout-validation.ts`：内部失败使用可读诊断，只通过校验结果返回失败状态，不冒充跨 IPC 错误码；仅通过本机 Office 服务转换实际 PPTX 字节，隔离 Chromium/PDF.js 逐页渲染并与安全 HTML 原稿对照；扫描全部问题页，单页失败继续，未完成不标通过；写入带页码与对照图的 HTML/JSON 报告，说明批量修复、每轮统一复检及最多3轮；回收仅本轮窗口/预览会话。
- `prefs.ts`：保存设备偏好与稳定 machine_id；向所有工作台广播界面偏好，renderer 不可改写机器标识。renderer 可写的键有白名单，自定义主题色 customAccent 仅收六位十六进制色号，自定义背景沿用共享有界位图校验，仅写本机；侧栏宽度 `sidebarWidth` 只收 200–480 像素，与 apps/web 的范围一致；`renderUserMarkdown` 只收布尔值；设计对话栏 `designChatSide` 收上、下、左、右，`designChatHeight` 只收 220–720 像素。
- `preview-page-turn.ts`：实现 preview-page-turn 的模块边界；入口 previewPageTurn、consumePreviewPageTurn。
- `renderer-recovery.ts`：主窗口渲染进程消失（崩溃、OOM、被杀）后的自动恢复策略：崩了原地重载；紧接着又崩就退回首页。
- `restart-policy.ts`：运行时监督的重启策略：意外退出后按指数退避重新拉起，连续失败进入熔断。
- `runtime-bin.ts`：定位 runtime、引擎、Office 预览及 DPAPI 程序；安装版从 Resources/bin/ 读取，鸿蒙使用固定 libs/arm64 目录；开发版从 resources/bin/<os>-<arch>/ 读取且允许环境变量覆盖。
- `runtime-cli.ts`：驱动 runtime 登录与退出子命令；经 stdin 交数据密钥，按宿主能力传入 --desktop-return 的固定地址。
- `runtime.ts`：从装配入口取得 WebSocket，按平台准备子进程环境与系统信息；本机 runtime 监督（烟测用 stopRuntime 收尾）、页面端点、控制端账号业务代理与原生传输作用域；runtimeReasonError 把 runtime 信封里的原因码转成 Error 以便跨 IPC；按固定目标换票，握手失败可提交原票据重新核验；异步返回复核账号和 IPC 捕获的 frame 身份，账号变化清理绑定；重复停止共用收尾，退出期间禁止启动。
- `secure-storage-dialog.ts`：只读探测 Linux 组件和 D-Bus 服务；启动、登录与托盘共用分页指引，安装后重新检测会话；剪贴板兼容同步/异步返回，实际完成后才提示复制成功，异步失败仍保留手动指引。
- `secure-storage-help.ts`：生成中英文安装和恢复步骤；优先复用已知 D-Bus 会话，未知连接要求排查，KWallet 用户保留原钱包。
- `session-notifications.ts`：系统通知绑定工作台；同名会话跨设备互不替换，点击显示原工作台，页面关闭或重载回收提醒。
- `terminal-host.ts`：实现 terminal-host 的模块边界；入口 TerminalHost。
- `tray-menu.ts`：生成中英文托盘动作；更新入口按更新状态显示，安全存储入口由 Linux 宿主提供。
- `update-controller.ts`：协调更新状态、提醒与偏好持久化；下载就绪后交给宿主调度安装，宿主给出的前置条件不满足时拒绝并保留已下载状态；沿用旧客户端兼容参数，由 Windows 安装器显示主动更新进度并自动重启。
- `updater.ts`：装配更新源、可信 IPC、定时检查与系统通知；两版 Windows 都走 electron-updater 的标准下载与安装，兼容版在 Win7 上不核对安装包签名（electron-updater 自己会跳过），只靠 HTTPS 与 sha512；覆盖更新地址时保持单段 Range；Windows 主动更新在 will-quit 阶段启动安装器；迁移排定时拒绝安装，托盘入口用原生对话框说明；迁移数据位置的重启不在退出时安装；Windows 会话结束时撤掉排队的主动安装与退出时安装，新的安装请求以 update_session_ending 拒绝，过了宽限期进程还在就恢复。安装器换临时目录的事由安装器自己做（scripts/windows-update-temp.nsh）。
- `web-payload.ts`：界面文件不可读时的原生文案与恢复策略；合并并发提示，提供重载、可用更新与退出，失败后再次唤起可重试。
- `web-protocol.ts`：主窗口本地资源传输；关键文件读取失败后有限重试，每次重新校验路径，记录失败路径与错误码，耗尽后通知原生恢复入口；错误响应不缓存。
- `web-security.ts`：校验界面来源、导航与真实路径边界；SPA 路由回落到 index.html，缺失结果保留底层文件错误供协议层诊断。
- `workspace-host.ts`：装配工作区原生 IPC，向 runtime 确认会话目录；按工作台、会话及账号释放视图，删除账号数据时清理浏览器、预览与设备分区。演示文稿导出可要求只写入工作区或只保存已有文件。

子模块：

- [browser/guidelines.md](browser/guidelines.md)：浏览器授权、执行、产物和能力服务。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
