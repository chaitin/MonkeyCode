# apps/desktop/scripts/

> L2 | 父级: [guidelines.md](../guidelines.md)

- `pairing.test.mjs`：验证配对 IPC 参数、runtime 方法映射和批准原因码透传。非法参数在主进程拒绝。

成员清单：

- `browser-annotation-empty-text.test.mjs`：生产空文本预览与装饰层验证零尺寸仍保留编辑定位和编号、继续输入与取消回滚、保存后编号重开、空白文字和滚动跟随；真正隐藏、离屏、删除及网页自行清空不误用保留区域。

- `browser-annotation-save.test.mjs`：生产表单验证评论输入即时更新保存按钮、全部属性控件未失焦即上报、十语属性标签、切换期间的焦点、未提交内容与错误显示、颜色选择器输入、属性还原、伪造事件拒绝和忙碌/字数门禁。

- `browser-annotation-space.test.mjs`：工具栏返回网页的焦点回归；仅真实指针悬入当前选取区可接回键盘，编辑中、提交中、隐藏、销毁和后台窗口均不抢焦点。

- `browser-annotation-targets.test.mjs`：运行生产目标采集和会话编排，验证表单/编辑区/隐藏内容不采集、摘要预算、Shadow DOM 定位、隔离世界回执校验及原生保存和编辑保真。

- `browser-annotation-theme-smoke.mjs`：真实生产批注浮层经偏好写入验证浅色、深色、世纪蓝、质感灰和系统主题；检查首次输入条、展开属性、原生下拉控件、提示及状态文字的对比度，以及八种预设/自定义按钮色的正常、悬停和禁用态；逐语切换编辑器、工具条和编号，核对焦点、草稿及按钮边界，保存明暗截图；--legacy 使用 Electron 22，不替代 Win7 实机。

- `browser-annotation-tooltips-smoke.mjs`：隔离真实批注会话及可信工具条；验证七个按钮悬浮提示、禁用发送、隐藏/显示文案、键盘焦点、Escape 仅收起提示、窄视口不裁切及按钮屏幕位置稳定；--legacy 使用 Electron 22，不访问用户网页。

- `browser-annotation-visibility.test.mjs`：运行生产隔离装饰层，暂停 RAF 后验证清洁底图捕获恢复与新编号同步定位；主动隐藏和离屏仍优先；真实工具条 DOM 验证成功提示不会被普通更新清除，切换语言会重译提示，定时结束只收起提示。

- `browser-annotation-capture.test.mjs`：相机按钮独立验证原图写入及原生工具条的“截图已复制到剪贴板”成功提示、同步/异步完成门禁、空图及写入异常、不重复采集、隐藏后的迟到取消，以及文字/属性和已有批注保留；不触碰系统剪贴板。

- `browser-annotation.test.mjs`：生产空格判定和会话编排的边界回归；组合键、输入法组合态、完整原生周期、失焦清理、纯属性草稿与末次回执、保存中退出、迟到恢复不复活编辑器、隐藏页面不抢焦点，以及目标消失后的说明保留和重选；已保存条目保留固定截图；独立编号验证输入同步、离屏、暂停、隐藏、原页比较及退出收起；截图反馈的新高度不得被旧边界覆盖，迟到显示不能复活已隐藏浮层。

- `browser-annotation-smoke.mjs`：`--space` 独立验证工具栏持有焦点后返回选取区、按住空格真实点击、松开恢复拦截和编辑时移动鼠标不抢焦点，可与 `--legacy` 组合。`--edit` 用真实 CDP 指针独立验证网页编号反复重开、附件关闭预览后返回原标签原生编辑与取消、截图编号回原网页、预览退场门禁、编辑不重载、原网页失效保留预览、同账号来源定位与跨账号拒绝、窄窗口输入和最后一条删除同步网页；不依赖系统窗口前台焦点，可与 `--legacy` 组合。隔离真实 Electron、本机动态 Canvas 和生产 React 组件，记录真实原生视口显示/遮挡来源以区分无关悬浮提示；主文档就绪后等待界面回显而不等待挂起资源；验证统一批注入口、两行提示、同一模式正反向拖选、轻微手抖仍选元素与 Space 临时操作；补验组合键不暂停、已有编号位置点击穿透、纯属性与已有条目编辑草稿退出恢复、预览只撤回未保存部分，以及目标消失后保留文字和属性说明重选；验证点选立即显示编号、截图等待期间仍可见且未保存/发送、连续批注、实际点击点、保存/发送失败重试、网页不刷新和明确发送门禁；补验编号回编辑、区域拖选、删除、滚动几何与窄视口；属性面板覆盖回显、白名单拒绝、文本不执行 HTML、字体/边框/尺寸/间距预览、比例锁定、原页比较、取消回滚及纯属性保存。--legacy 使用正式兼容构建和既有 CSS 转换运行 Electron 22，并验证提示的不透明底色和文字对比度；--display 验证挂起图片时已可批注、提示完全关闭后开启、真实编号像素、网页模态顶层和装饰层重挂，并验证截图按钮将当前网页画面写入真实剪贴板后在原生工具条提示成功、提示期间及结束后网页/已保存编号/输入条和当前编号均实际可见，整段视口报告不得进入隐藏或缓存状态、不创建批注或自动发送，以及未保存文字和固定底图保留；附加 --capture 直接开启批注并聚焦该截图路径，不覆盖入口悬浮提示；不要求系统前台焦点；组合捕获沿用平台捕获租约，旧内核的可信浮层等待首帧后取图，不等待网页资源；组合实际 WebContents 捕获用于界面检查，不冒充系统屏幕截图，不调用模型，结束时显式回收临时原生视图和窗口，不替代 Win7 实机。

- `remote-media.test.mjs`：实际文件 IPC、读取器与回环 HTTP 验证远程图片、音频、视频、MIME 和释放；跨设备与主动内容在网络前拒绝。

- `knowledge-windows.test.mjs`：经真实 preload 验证账号范围、UUID 校验、窗口复用、关窗重开、崩溃重载及切账号销毁；未保存关闭默认继续编辑，仅确认后放弃，干净草稿直接关闭。
- `knowledge-windows-smoke.mjs`：隔离账号夹具与真实 Electron 验证系统窗口身份、完整目录页、复用保留选择、关闭不影响主窗口和切账号清理，并保存截图。

- `os-info.test.mjs`：以纯解析函数和 Electron 桩验证鸿蒙版本串与回退顺序。

- `server-certificates-smoke.mjs`：真实 Electron HTTPS/WSS 回归；--legacy 使用 Electron 22 适配器；Go overlay 只为临时二进制嵌入测试 CA。验证响应暂停与恢复、图片拒绝/超限/取消断连、本机/设备图片、同来源刷新及切换；第三方请求、浏览器、更新及跨来源跳转保留系统验证。

- `powershell-environment.mjs`：复制 Windows PowerShell 子进程环境，移除所有大小写的 `PSModulePath`，避免经 Node 中转继承 PowerShell 7 模块路径；安装器的界面观察与 ACL 查询共用。
- `powershell-environment.test.mjs`：真实子进程验证模块路径隔离与父环境不变；Windows 必须在清理后的环境中读出目录 ACL，未清理环境的成败仅作诊断。
- `ui-scale.test.mjs`：默认 100%、六档恢复、跨工作台和预览同步、导航重新应用、重复注册与销毁回收。
- `ui-scale-smoke.mjs`：真实 Electron 22/现代版在六档缩放和三种模拟 DPI 下核对标题栏占位、原生视图边界和逻辑视口、新页面恢复、导出分区隔离；命令为 `node apps/desktop/scripts/ui-scale-smoke.mjs`，仅写临时目录，本机内核结果不替代 Win7 实机验收。

- `runtime-installer.test.mjs`：实际单公钥的 x64/arm64 索引与版本文件验签；两种架构共用 shell 和 IPC 回归，错误架构不执行，root 不调用 sudo，普通用户仍通过 sudo；发现使用所选服务器 CA，发行请求含同源下载仍保持系统验证；真实 shell 验证改名、空格、引号和换行，篡改不执行；IPC 回传实际保存名对应的命令。独立查版验证公共来源及拒绝 HEAD 时的单字节探测，与 Go 共用签名清单边界用例。
- `runtime-env.test.mjs`：验证鸿蒙 shell 注入与显式覆盖、额外环境变量合并，其他平台不复制宿主环境。
- `server-addresses.test.mjs`：验证鸿蒙同时下发系统 DNS 服务器与服务端地址覆盖、优先用 Chromium 解析、node 兜底、IPv4 优先与 60 秒缓存；netdns.node 缺失或 DNS 列表为空时仍下发地址覆盖并留诊断日志（含原生返回码）；字面量地址与其他平台不解析。

- `native-view-corners.test.mjs`：验证原生网页直接收到圆角，尺寸变化、模式切换和清除同步裁切，隐藏后重挂不丢失；不扩大或上移网页，不把替身断言当作像素验收。
- `modern-platform-fixture.mjs`：加载真实现代适配器，向宿主测试注入原生替身；向烟测临时目录写入同一平台实现。
- `platform-boundary.test.mjs`：按 TypeScript 符号禁止业务直用版本敏感 API，含 WebFrameMain.isDestroyed；验证两版工作台的预览归属、移动、捕获计数和回收；嵌套截图失败与销毁仍释放各自状态。被主进程 fork 出来的实例（IPC 通道加 ELECTRON_RUN_AS_NODE）直接退出，以同名结尾的深链不受影响。
- `platform-smoke.mjs`：验证顶部直角时裁切层延伸而网页尺寸不变，恢复四角裁切；真实 Electron 验证协议、网络、分区、导航、frame 规则和异步视图释放。

- `device-workbenches.test.mjs`：验证 Windows 托盘单次唤起时按恢复后的尺寸布局并请求重绘，临时空尺寸保留原布局。验证本机与当前设备的渲染进程崩溃后独立恢复，本机资源重试与崩溃重载互斥。覆盖工作台与预览复用、页面移动、设置返回、通知定位、账号清理及 IPC 来源隔离。
- `device-workbenches-smoke.mjs`：真实 Electron 验证关窗隐藏后单次唤起时的页面尺寸、绘制像素与草稿。隐藏期间让远程渲染进程崩溃，验证单次唤起重载原地址并保留本机草稿。另覆盖本机设置、远程设置往返、页面移动、存储恢复及 IPC 隔离。macOS 可启用原生鼠标点击，捕捉原生视图遮挡。
- `account-requests.test.mjs`：账号代理白名单、执行方法拒绝和业务错误信封。 验证视觉模型查询和文件上传原样通过 IPC。

- `branding.test.mjs`：验证公开品牌与 PNG 路径、部署别名和前缀、版本更新、无凭据读取、超时、有界读取、图片独立回退及证书错误透传；按语言的默认品牌与产品名留空时的兜底。
- `branding-http-smoke.mjs`：真实 Electron 网络回归；验证名称与 Logo 刷新、PNG 解码、删除回退、Cookie 隔离与错误响应取消，仅使用临时 profile。
- `accounts-state.test.mjs`：验证候选查询和选定应用绑定当前请求，并发查询和打开分别共用进行中的操作，登录结束后拒绝迟到的查询结果。核对新目录和旧明文目录的设备 ID。验证账号缓存、新账号与明文旧目录初始化、旧密钥迁移及并发退出；用真实 AES-GCM 校验重登和保留数据后的密钥不变，并注入删除中断、失钥和路径不可读验证原文件保留；迁移清理拒绝解封后为空的密钥。
- `accounts.test.mjs`：覆盖目录打开与普通文件、相对路径拒绝；验证账号凭据生命周期、确认返回及窗口恢复；验证授权链接交付耗时日志；授权链接与取消按请求及主 frame 隔离，覆盖排队取消、旧请求迟到取消及导航失效；覆盖默认协议应用查询失败、系统接受请求、同步及异步唤起失败；失败日志保留错误码并移除授权参数，临时链接仍可回传。preload 请求结束后退订；登录发现与存储失败显示中英文提示且不建立登录态；地址变化使用真实设备绑定模块验证监督器重启，后台密钥重试静默。证书错误保留共享原因码。 隔离磁盘验证退出和默认移除后保留草稿；删除账号数据再登录时校验新设备 ID，并核对其他账号的设备 ID、草稿和外部项目。
- `app-menu.test.mjs`：在 macOS、Windows 与 Linux 菜单模板中逐语核对文件、撤销及每个动作的显式标签，检查关闭、退出和窗口缩放的原生 role。另验全选、界面大小快捷键与官网回调。
- `locale-package-smoke.mjs`：接收十语资源目录，验证匿名切换、离线重启和隔离账号的四窗口同步。默认用当前 Electron，加 `--legacy` 时用 Electron 22、对应的协议适配和调用方给定的兼容版资源。
- `app-links.test.mjs`：验证安装版与开发版的独立协议、固定入口和冷启动；核对 Go 页面与启动包声明。
- `attachments.test.mjs`：验证 attachments 的行为。
- `upload-transfer.test.mjs`：真实附件快照、重启恢复、目标隔离、HTTP/HTTPS 分块字节、逐块换票与进度回调（监听器抛错不中断传输）和关闭中断。
- `media-save.test.mjs`：真实目录验证媒体流原始字节、长度核验、取消、HTTP 错误和无长度卡住流的超时竞态，失败保留原件并清理临时文件。
- `media-proxy.test.mjs`：真实回环 HTTP 验证能力地址、Host/方法边界、HEAD/Range、错误映射、撤销和在途取消。
- `large-video-smoke.mjs`：隔离真实 Electron/preload/文件 IPC，以完整大视频验证原子保存散列、选址取消、并发、账号/导航回收与磁盘故障；账号作用域和故障明确注入。
- `large-video-remote.mjs`：本机模拟远程设备，实际 RemoteFiles/MediaProxy/Chromium 读取真实大视频，验证 4 MiB 续签下载散列、解码/跳转、票据隔离、取消与文件变化；不替代跨设备真机验收。
- `remote-files.test.mjs`：HTTP/HTTPS 签发链接归一到可信设备代理；验证 ticket 轮换、拒绝向外部地址发送凭据、范围与大小、下载原子替换、关闭中断及诊断脱敏；多图预览复用资源队列，保持 8 路并发上限。
- `remote-files-smoke.mjs`：真实 Electron 文件网络回归；服务只开放带 ticket 的 /api/v1 代理，验证中文路径、预览、下载、HEAD、Range、Cookie 隔离、拒绝重定向及失败诊断。
- `file-link-requests.test.mjs`：原生预览链接请求的关联、容量、超时、取消与窗口失效回归。
- `html-resources.test.mjs`：产物目录、编码路径、资源类型、来源与预览关闭的边界回归。 覆盖知识库页面的独立来源、账号隔离与内嵌资源策略。 区分默认 CSP 与用户授权后的内嵌脚本策略。
- `browser-agent.test.mjs`：真引擎 + Go 运行时 + main 验证父子代理共享页面授权，默认代码模式用真实 ToolSearch 发现完整截图 Schema 再在程序里调用，图片进入模型、回执及产物独立且宿主凭据不落盘；可指定测试引擎二进制。
- `browser-capability.test.mjs`：补充截图服务启停、并发排队、失败释放与日志隐私验证；验证注入的 WebSocket 构造器实际参与连接；main 作为能力进程连真实的 runtime（Go 内核 + 假引擎）：经 WebSocket 注册浏览器能力，界面经 runtime 的 /cap 读浏览器状态并收通知；。
- `browser-appimage-extension.test.mjs`：验证 AppImage 扩展复制到用户数据目录、版本刷新和目标目录归属。
- `browser-mention-identity.test.mjs`：验证同名页面可区分、分页枚举完整，标签页换序后引用稳定、关闭后失效。
- `browser-mentions.test.mjs`：用三个同标题、同网址、同原生页编号的环境核对订单数量、失效停用、跨会话隔离和显式打开不改变默认目标。
- `browser-control.test.mjs`：验证父子代理共享页面与实时授权、独立回执产物及串行队列；验证浏览器控制及 MCP 不枚举/拒绝面板可见性工具与 visible 参数；内置页无扩展也可发现/操作，沿用会话隔离、工具开关、暂停/恢复及持久回执去重；检索/打开不可绕过暂停、接管、未知结果和撤权，与点击共用页面队列，独立后台页不被误拦；覆盖浏览器选择持久化、内置新页不覆盖表单、引擎切换的迟到新页不附加控制、明确脚本失败不锁页、未知操作编号与省略编号恢复；覆盖路径上传的成功、确定失败和结果未知生命周期，大段填写、长期授权与弹窗处理后的观察恢复，用户暂停不能被 Agent 解除。
- `browser-embedded-downloads.test.mjs`：验证下载状态、完成后路径、跨授权取消拒绝、迟到事件撤销、失败和页面销毁清理，以及三个下载工具的真实适配器派发。
- `browser-embedded-focus.test.mjs`：CDP 命令挂起时模拟真实鼠标、按键及离开/返回窗口，验证旧焦点补偿不会覆盖新用户意图或重复聚焦聊天框。
- `browser-external-open.test.mjs`：真实文件与生产宿主验证当前页归属、编码路径、HTML 类型、越界链接、默认浏览器查询后的失效和文件复核，以及三平台无 shell 参数派发及启动错误；不实际打开系统浏览器。
- `browser-local-files.test.mjs`：真实文件与工具服务覆盖工作目录、/tmp、中文路径、相邻目录、编码穿越、符号链接、子资源和会话失效；外部扩展与下载保持原边界。
- `browser-viewport-smoke.mjs`：临时 profile 中对照独立窗口与生产 BrowserHost 工作台视图的尺寸、顶部和长页底部；默认定向投递渲染器滚轮，`--native` 在 macOS 使用已授权的系统事件验证原生命中，`--url` 只读对照待检查网页并保存两份页面捕获，不修改网页。
- `browser-embedded-smoke.mjs`：`--local-files` 验证真实文件文档、CSS/脚本/图片/iframe、工具读取/点击/截图，以及越界资源和符号链接拦截；可加 `--legacy` 验证 Electron 22 的文件加载、快照、读取及边界，不覆盖旧内核的离屏点击与截图。`--downloads` 独立验证真实下载及 HTTP 404、网络失败、失败后重试，加 `--legacy` 使用实际 Electron 22 和现有兼容补丁，不混入两代离屏视图布局差异；`--tabs` 验证真实新页生命周期，加 `--legacy` 使用实际 Electron 22 和旧平台适配器，覆盖 opener、原生弹窗、POST、自关闭通知和重复回收；`--restart` 分两次真实进程启动验证页签、选中页、登录与网站草稿恢复，旧提交不重放；`--focus` 使用可见临时窗口验证原生焦点、延迟导航及其他窗口前台；默认真实 Electron 加载内置浏览器与共享 CDP 执行器，验证带登录态及重定向的下载、文件完整性、重名避让、查询、取消与撤权清理，验证普通链接创建页签、显式 opener 通信、后台发现、原生弹窗、关闭、frame、截图及撤权；只用临时 profile 和本机网页。
- `browser-research-visibility.test.mjs`：验证 Agent 无面板控制入口，搜索/读取跟随用户状态，同次检索中关闭后持续后台、三种搜索引擎与长查询、会话隔离及成功/失败后不自动收起；真实页面访问守卫必须在呈现/导航/读取之前执行，每条查询重新取得访问权。
- `browser-downloads.test.mjs`：用 POSIX、Windows 路径验证下载重名避让、在途路径预留、结束时切换十语的通知和混排文件定位；存在文件集合与被测路径规则一致。
- `browser-host.test.mjs`：覆盖同站子域慢读取、同址重载、往返导航及迟到导入确认；现代网页链接创建会话页签，区分前后台选中通知；旧内核保留原生弹窗，避免重载 URL 丢失 opener；自关闭同步移除并保存，重复清理和旧销毁事件不影响替换页；内置浏览器视图按窗口、账号、会话保存；同进程只读恢复已有标签/选中页/导航消费记录，跨宿主持久化重建，坏文件与会话隔离、删除和关闭不复活，背景检索不混入；加载不结束时发现仍能返回；窗口主页面重新加载后要能整体藏起来，再打开时接着用同一个页面。
- `browser-native-bridge.test.mjs`：验证真实 helper 连接、首次握手、同一连接切换语言和多个浏览器的十语广播、崩溃恢复、Native Messaging 大结果分块与请求归属；可控时钟覆盖退避冷却、稳定重置、启动失败、主动停用、并发重连及不重放在途操作。 普通桌面装配显式隔离鸿蒙依赖。
- `browser-registration.test.mjs`：验证 browser-registration 的行为。
- `browser-smoke.mjs`：用真实 Chrome、扩展和 Native Host 验证扩展工具及控制界面；宿主内置工具不计入扩展覆盖断言；明确完成的脚本异常保持 page_script_failed，不锁页，也不用 browser_recover 解锁。
- `browser-uploads.test.mjs`：验证文件副本不可变、租约、过期、撤权、路径和手选上传后延迟读取、句柄到期与页面生命周期隔离，以及取消、撤权后的回收。
- `browser-permissions.test.mjs`：验证网站权限首次询问、账号与来源隔离、选择重置，以及重置和导航后的迟到结果丢弃。
- `browser-setup.test.mjs`：验证启动与偏好变更时桌面语言传入浏览器服务；验证网站权限重置 IPC 的当前账号、账号切换和登录状态边界。 模拟普通桌面和鸿蒙退出，验证按平台创建内置服务并完整释放已启用的浏览器服务。
- `browser-harmony-bridge.test.mjs`：验证鸿蒙桥接握手与请求归属、扩展导出与目录限制；Unix socket 使用短路径临时目录，仅在非 Windows 主机验证传输，其他平台继续验证扩展文件。
- `capture.test.mjs`：假的 NativeImage：记录 resize 调用，PNG 和 JPEG 的字节数由用例指定。
- `chrome-login.test.mjs`：验证缺少 SQLite 时仍可加载模块、Cookie 解密与过期时间；固定最近档案，失败不跨档案回退，跳过 CHIPS Cookie 并兼容旧版数据库。
- `credentials.test.mjs`：验证后端选择、写入前置检查与旧密钥迁移；使用隔离的 safeStorage。 校验 WSL、Linux 与其他平台在实际不可用后端上的错误码。
- `data-location-smoke.mjs`：在隔离的 appData 中用 Electron 验证复制、取消、空目录重新开始、切到已有数据和位置不可用时的恢复。通过正式启动入口核对十语首启错误、换盘重试、受损记录备份和手动重开。核对暂存副本、原文件、重启后的目录与语言、取消按钮及决定日志。普通 POSIX 账号另验德语只读目录拒绝。发行构建只在 Windows 上调用此脚本。
- `data-location.test.mjs`：验证启动解析（含删到一半的目录、默认位置上没复制完的副本）、目标校验（别名路径、系统杂项、半截副本、用户后放进去的文件、变成链接的目标、位置记录与恢复目录、同名空文件夹、试写不留痕迹、写不进去的已有数据）、恢复界面指定数据时的检查、缓存跳过、只读目录与链接（挪到位后指向最终位置）、等旧实例退出（发起已久不等）、迁移成败后的位置记录（记录写不进去时下次重来、待删登记随复制带走）、复制中用户放进目标的文件不被覆盖或删除、重新开始（不读不删原数据、先清掉半截副本）、回滚失败时的未完成标识与记下的清理范围，以及旧数据删除的安全检查与删除中标识；macOS 上用不可变标志模拟被占用的文件。
- `data-storage.test.mjs`：后台清理按条件等待，允许全量并行调度且超时明确失败；用 Electron 与账号替身验证存储位置 IPC：计划 token 只用一次、确认前复查目标、重新开始只用于空目标且不删原数据、放不下现有数据时仍可重新开始、位置记录所在文件夹不能选、记录损坏不覆盖、环境变量锁定、Windows 以外不能更改、只在迁移目标上且密钥确认后才删旧数据、确认迁移取消待删、迁移已提交时才去掉残留的未完成标识、启动后的收拾不碰当前数据、失败残留只收一次、回滚没删干净的半截副本按记下的范围接着删；更新正在安装时拒绝选择与确认且不用掉这次选择，确认途中开始安装也拒绝并收掉新建的目标，排定迁移后对更新器可见。
- `desktop-entry.test.mjs`：临时 XDG 目录验证 Linux + Wayland + AppImage 的入口检测、十语菜单简介、旧入口主组与自定义文案保留、图标安装和提示开关；覆盖原子替换失败及重试、权限保留、既有 .tmp 文件或链接隔离、悬空与循环链接，以及目录链接和 .. 的组合；缺失父目录、非目录组件和权限错误不能导致无关文件被覆盖。
- `dropped-files.test.mjs`：验证 dropped-files 的行为。
- `device-access.test.mjs`：用电源替身验证无窗口接电待命、断网保持、拔电、暂停、撤销、发布被拒及身份错误终止重试时释放，覆盖休眠恢复顺序和平台差异。真实 CapabilityHost 验证首次连接、重连和迟到连接的状态重读边界。
- `device-windows.test.mjs`：窗口固定设备、账号代次、旧服务端本机作用域与不可变绑定的回归。
- `device-connections.test.mjs`：票据串行申请、失败重验、迟到失败隔离、暂时故障保留连接，以及关窗复用、闲置到期与账号隔离。
- `device-directory.test.mjs`：验证改名与移除的身份透传和远程页面隔离、别名字节校验与原因码；验证二进制导出与远程下载的独立 IPC 契约；窗口目标、复用与账号关闭；真实 preload 验证图片交互，远程页面只准入视口及读取诊断，本机执行操作仍隔离。
- `device-session.test.mjs`：短路径适配 Win7，旧分区迁移保留记录，冲突和链接拒绝覆盖并核对预期日志；完整设备键隔离存储，账号清理覆盖新旧分区；通过文件 URL 加载真实 React 插件，验证 preamble 哈希、换行、缓存隔离、控制面切换，以及打包和外部来源限制。
- `device-session-smoke.mjs`：真实 Electron 三次启动验证 localStorage、操作和上传 IndexedDB、旧目录迁移及账号清理；--legacy 使用 Electron 22。React 插件经文件 URL 加载，CSP 读取协议源码中的设计来源常量；生产与开发页面实际访问 HTTP/WS，临时 Vite 页面经 web 测试的 vite-server 运行在系统分配端口上，验证 preamble、保留状态的热更新及深链接加载，CSP 继续拦截额外内联脚本。
- `dev-app.mjs`：macOS 开发启动包缓存；独立目录签名后原子发布并注册 monkeyai-dev，冷启动入口指向当前工程。
- `dev-app.test.mjs`：验证开发模式、冷启动、失败重试与并发缓存隔离；不修改系统协议。
- `dev.mjs`：pnpm dev 的桌面启动器；Linux 先准备锁定的独立 Node；为 electron-vite 提供开发可执行文件，转发参数和退出信号。
- `dpapi.test.mjs`：DPAPI 解密程序的进程边界：密文只经 stdin、明文只从 stdout 读回，不开控制台窗口，缺程序、超时、非零退出和超长输入都带 chrome_import_unavailable。
- `edit-commands-smoke.mjs`：page (apps/web 的 EditContextMenu); what has to hold here is that the native commands behind it act。
- `electron-environment.mjs`：为冒烟测试移除 ELECTRON_RUN_AS_NODE；资源、payload 与数据位置 smoke 共用启动参数，仅 MONKEYAI_TEST_NO_SANDBOX=1 显式添加 --no-sandbox，供受限 CI 容器测试使用，默认保留 sandbox，不供产品入口使用。另提供 `electronBinary()`：设了 `ELECTRON_OVERRIDE_DIST_PATH` 时按平台直接拼 `Electron.app/Contents/MacOS/Electron` 并检查存在；不能直接 `require("electron")`——那个入口依赖 postinstall 写的 `path.txt`，缺失或为空时它会退化成 `<override>/electron`，spawn 直接 ENOENT（实测 mac-x64）。
- `electron-environment.test.mjs`：以真实子进程验证环境清理、默认及显式 sandbox 开关参数、含空格入口和输入不变性；另验证 `electronBinary()` 在 override 目录下的 macOS、Windows、Linux 路径解析与缺失报错；无 override 的回退使用可恢复的模块缓存替身，不依赖真实 Electron 二进制或触发自动下载。
- `error-codes.test.mjs`：主进程抛给 renderer 的错误只传 message，所以 snake_case 的错误码必须来自 packages/protocol 的 ErrorCode；显式区分仅内部记录或经 ImageWorkerController 转为结构化能力错误的原生 worker 诊断。
- `files.test.mjs`：原生二进制保存的参数/发送方校验、用户选址与取消、等待写入、失败传播和目标文件可读；PPTX 原样另存不依赖清单、报告或导出器，保留原件，选址期间输出变化仍保存所选快照，缺失/非文件与越界链接拒绝，不自动生成。
- `files-smoke.mjs`：真实 Electron 将内联协议常量的共享桥接与现代路径适配合成沙箱 preload，经 IPC 保存 16 MiB 二进制，验证写入完成才返回、字节完整及取消不写入；仅使用临时目录和 profile。
- `hotkeys.test.mjs`：验证 hotkeys 的行为。
- `browser-preview.test.mjs`：驱动替身验证浏览器选择、沙箱/临时资料、单次软件重试、清理失败不重试、预取消/启动迟到/执行取消与挂起超时；有本机 Chrome/Edge 时真实核验尺寸、透明/半透明、进程退出、无限循环页面取消后恢复、srcdoc 字体及缺字拒绝，不可用时明确跳过真实内核用例。
- `render-timeout.test.mjs`：真实 HTTP 验证排队/总超时、排队及执行中断连取消、服务关闭、并发上限和后续恢复。
- `html-preview-host.test.mjs`：覆盖原生取图/字体挂起后销毁、后续截图恢复，CDP 各阶段及备用截图挂起时的有界回退、错误阶段与调试器脱离、取消、会话释放、账号切换、进程退出及构造失败撤销文档；补充截图阶段关联、回退、加载/字体失败及进程状态诊断验证；覆盖预览视图生命周期与窗口上限；窗口隐藏、最小化和视图隐藏均拒绝原生截图，等待绘制期间隐藏也须复查，重新显示后复用原页面；预览空图重试有上限且保留失败原因；验证 DPR 1/2 下正常截图及各回退路径的目标尺寸，完全不透明结果为 JPEG，透明及半透明结果为 PNG。
- `html-preview-smoke.mjs`：真实 Electron 验证相对资源、模块与跨设备存储；打包当前宿主源码及 Vite 资源语法（playwright-core 留在外部，由宿主按需加载），页面响应头使用共享 CSP；翻页保留完整按键周期，受保护 /files/ 图片可读，其余本机请求仍由 CSP 拒绝。 在真实原生视图中核对知识库报价表的样式和内嵌计算。 检查缺省静态报价与显式启用的交互报价。
- `html-preview.test.mjs`：验证隔离预览地址、存储来源、大小边界及 CSP 本机图片权限仅限 /files/ 路径。
- `installer-fixtures.test.mjs`：守护 Windows 夹具的编码和退出码；标准版和兼容版按实际提示核对十语词条及变量，共享品牌宏覆盖 electron-builder 的全部语言，两版安装器分别传入中英文显示名，快捷方式与卸载条目引用同一 LangString，安装标识保持独立；安装扩展挂靠的上游钩子、宏、变量与安装段顺序仍在（customInit 在 initMultiUser 之后，旧版卸载程序由 ExecWait 启动），customCheckAppRunning 不落在安装器专用块里；卸载程序运行失败才中止并照上游弹窗（不带 /SD、带退出码），编译期脚本拿到 exe 文件名；核对通过后、标记已校验之前只追加安装目录的 S-1-15-2-2 可继承读取与执行（不重置、不删除、不加 /T，失败不中止）；两版安装器更新时在 customInit 换临时目录、customInstall 先还原，共享脚本只在安装器里展开，按卷 GUID 比较、守住 MAX_PATH、只收拾 NSIS 命名的条目，烟测开关只跳过同卷判断。
- `installer-ui-probe.test.mjs`：PowerShell 执行真实按钮确认函数，覆盖实际 ID/完整句柄、歧义和禁用拒绝及发送失败；窗口 API 替身执行完整探针并验证关闭确认。Windows 另跑真实 MessageBox；非 Windows 可通过 MONKEYAI_TEST_POWERSHELL 指定本机 PowerShell 运行逻辑回归，不替代原生 UI 验证。
- `installer-payload-defines.mjs`：windows-installer.nsh 编译期经 !system 调用；参数按名字严格解析，拼错就失败；按本架构 7z 包所在的输出目录找到应用目录，从本次构建的 exe 读出完整文件版本（带预发布后缀的版本号写进 exe 的不是字面三段），算出 app.asar 的 SHA-256；多架构按版本号推前三段，带后缀时跳过版本比较；单架构找不到应用目录、exe 或版本资源，或应用目录版本不符时失败，打包随之中止；入口判断用 scripts/is-main.mjs，经软链调用也执行；MONKEYAI_INSTALLER_APP_DIR 供烟测指定替身目录。
- `installer-payload-defines.test.mjs`：等待 asar 写流真正完成再读取夹具，验证版本拆分与上限、应用目录推断、从真实 Windows 二进制读出完整版本（含预发布版本号）、真实 asar 的版本读取与哈希、残留旧目录与缺目录、缺 exe 或版本资源时失败、多架构的回退、命令行（含经软链调用）的输出与退出码，拼错的参数名直接失败。
- `ipc.test.mjs`：拒绝未知窗口、子视图与子 frame 请求；验证 Electron 22 存活筛选、空 URL、销毁与恢复，以及 frame 对象复用后的编号失效。
- `logging.test.mjs`：验证日志回显、轮转及视口、读取和 ACP 超时诊断经 preload 落盘；诊断重建白名单字段并拒绝非法标识与耗时。隔离控制台故障并通过真实子进程断管验证持续落盘和正常退出，覆盖同步与异步失败及磁盘故障。使用真实协议导出核对字段脱敏，两类路径规则独立覆盖，真实权限检查仅适用于 POSIX。
- `office-preview-cache.test.mjs`：验证源字节缓存的指纹匹配、闲置过期、LRU 淘汰与临时文件延迟删除。
- `office-preview-host.test.mjs`：验证文件拉取、缓存与上传，核对预览首屏语言、跨窗口偏好和销毁时的监听释放，同时覆盖视图隔离、撤销和数量上限。覆盖知识库内存原件预览和窗口重载回收。
- `office-preview-locale-smoke.cjs`：在真实 Electron 中加载随包转换服务，逐语核对 PDF 页码和选区、工作表控件、损坏文件及重新加载。
- `office-preview-server.test.mjs`：验证预览子进程就绪、崩溃退避、停止回收与随包字体配置。
- `pptx-export.test.mjs`：验证隐藏窗口在创建后设置实际幻灯片内容尺寸。验证页面同步/异步求值、产物/报告摘要独立失效与校对后只读预览复用；报告丢失且复检提前失败仍保留 CSS/图片/字体依赖，检查期间资源变动拒绝提交，缓存未命中不继承旧摘要；覆盖错误/未完成检查阻止保存、疑似差异默认拒绝且不弹原生警告，仅接受客户端明确确认的同一摘要，旧摘要及硬错误/未完成不能绕过门禁，以及保存框期间产物替换不能交付；排版检查/报告写入异常仍保留文件与预览，拒绝越界符号链接。
- `pptx-layout-validation.test.mjs`：十语报告共用原始诊断、文件摘要与对照图，渲染服务校验可选语言。验证缺字/越界/换行及像素判断、一次上传实际 PPTX 后完整扫描全部页、单页失败继续、服务不可用不假通过；覆盖整稿问题报告和本机隔离，以及工作流导出回执自动推进、修复后先检查清单、最多3轮修复、每轮仅一次整稿导出、任一轮通过立即结束，三轮耗尽或质量检查不可用转带问题交付而不是生成失败。
- `pptx-export-smoke.mjs`：对同一份可编辑文件逐语复检，在窄窗离线读取十份报告及各自四张对照图。切换语言时复用同一报告，新报告采用新的生成语言。真实 Electron 和本机 Office 服务导出/渲染两页，使用正式图片操作归一化逐页截图，中英文标题正文保留原生文字；未修改及重载后文件/报告复用且不创建离屏窗口，校对后预览及报告缺失/检查不可用时不重导出或重复复检，主动校对恢复报告但不重导出，HTML/CSS/图片修改或输出丢失后重新生成；多页批量修改期间不导出，统一请求只重导出一次；注入检查异常仍返回真实可编辑文件，报告失效且复检提前失败后修改 CSS/图片仍重导出并验证真实文字新色值，恢复检查不重复生成，只用临时工作区和 profile。
- `prefs.test.mjs`：覆盖设备偏好 JSON 损坏时的只读回退与原文件保留。验证 prefs 的持久化、renderer 白名单与原生主题同步；统一工作区四边停靠与宽高保存，越界补丁整体拒绝；本地背景保存/重启/广播/移除、不合法位图、非法壁纸引用和越界参数整体拒绝，合法 `wallpaper:` 引用可以保存；预设主题色校验标识形状，自定义色仅接受六位色号并验证重启恢复、广播与非法补丁整体拒绝，不改原生外观；侧栏宽度越界或不是数字的补丁整体拒绝；用户气泡 Markdown 开关只收布尔值，非法值不覆盖已保存的开关。
- `titlebar-colors.test.mjs`：验证现代透明与 Win7 实色策略、符号色和悬停明暗；使用真实兼容平台与 app-window 工厂源码覆盖启动、主题切换、system 跟随系统明暗、壁纸修改无需原生重绘和关窗退订，并确认三平台沿用共享标题栏高度、macOS 保留系统按钮颜色且不订阅主题重绘；对照页面 CSS 色值，原生合成效果仍需目标系统实测。
- `poster-fonts.test.mjs`：补充字体协议失败、清理挂起总预算、解绑/探针清理阶段与文本隐私诊断验证；验证字体声明解析不把中文显示名当字族，unicode-range 能区分中文与拉丁切片，声明残缺时直接失败。
- `poster-fonts.browser.mjs`：真实 Chromium 验证海报字体按实际文本注入后在原文本节点生效；缺字回退、字体未加载和普通系统字体不被误判，核验探针清理干净。
- `preview-navigation.test.mjs`：验证 platform/frame-navigation 的默认 frame 导航例外。
- `preview-page-turn.test.mjs`：验证 preview-page-turn 的行为。
- `renderer-recovery.test.mjs`：每隔十分钟 OOM 一次：每次都是新的一轮，永远原地重载，而不是白屏。
- `windows-renderer-startup.test.mjs`：回放 Windows 首屏连续断点、重启后的软件渲染及原生错误，校验沙箱参数、同版偏好、换版和重复事件。
- `resource-runtime-smoke.mjs`：真实 Electron 验证资源配置、逐轮规则启停和来源隔离；main 经 stdin 发送 init，从 stdout 读取 ready，再以无 Origin 的本机客户端经 WebSocket 连 /acp。按本轮用户内容定位模型请求，允许追加提醒，历史提问不能替代缺失请求；缺请求明确失败，临时目录清理有限重试。
- `restart-policy.test.mjs`：验证 restart-policy 的行为。
- `runtime-cli.test.mjs`：真实子进程模拟 login/logout；验证页面选项、保存握手、取消与超时。
- `runtime-supervisor.test.mjs`：覆盖三平台监督、重复退出、启动竞态和每个子进程的慢启动日志；使用 Electron 22 形状的 frame 验证端点、设备和状态查询，验证本机 UUID 大小写不同仍识别为本机，重载或销毁拒绝迟到凭据，签票被拒时端点错误保留原因码。远程状态核对后台读取、失败保留、请求乱序及账号和进程隔离；串联真实监督器、设备访问和 IPC，验证通知触发页面重读时，账号停用仍提前释放防休眠且不重启旧进程。
- `secure-storage-backend.test.mjs`：验证密钥库后端白名单、桌面识别及启动与菜单入口的 password-store 选择；不加载 Electron 或真实密钥库。
- `secure-storage-help.test.mjs`：验证十语指引引用实际退出按钮。覆盖 KWallet 和 GNOME 后端选择、显式 basic 参数、安装命令、D-Bus 会话复用和分页。剪贴板测试覆盖同步返回、异步成功和失败。安装后重新检测不可达地址与旧控制 socket。
- `session-notifications.test.mjs`：验证系统通知的窗口归属、跨设备同名隔离、旧点击和页面重载回收。
- `tray-menu.test.mjs`：核对十语托盘的下载进度、菜单动作、语言解析与按语言的产品名，以及安装复检期间的更新入口禁用。
- `updater-http-smoke.mjs`：真实 Electron 验证发行配置、单段 Range 差分、进度与校验；macOS 加验独立 blockmap 和全量回退；Windows 用真实 SDK 缓存验证重启恢复、损坏、版本变化与同进程缓存替换，旧下载按钮按最新索引取包。索引失败保留旧包，包下载或校验失败禁止旧包安装，恢复后可重试；不调用安装器。
- `updater-freshness.test.mjs`：版本推进、下载前刷新、待安装复检与安装前追新；覆盖包身份、稍后选择、重复点击、偏好写入与网络失败、并发下载、取消和销毁。安装复检至调度广播等待状态并拒绝后台检查覆盖；等待交接时取消不再检查，已下载包断网仍兑现到期提醒。
- `mac-updater.test.mjs`：真实 SDK 与本机 HTTP 验证下载不提前交接系统、连续换版后仅明确安装最新包；覆盖原生失败与重试后的旧监听清理。原生就绪与错误由替身发出，不调用系统安装器。
- `updater.test.mjs`：验证更新状态、提醒、偏好与可信 IPC；缓存恢复期间禁止并行下载，恢复保留稍后选择。安装覆盖重复点击、入队前后取消、旧回调失效、前置条件变化与重试。通过 SDK 退出钩子验证 Windows 普通退出及关机不安装，重启恢复后仍须明确确认；会话结束拒绝新请求，宽限期后可主动重试；迁移排定时拒绝安装且托盘入口弹原生说明。 后台通知和迁移提示逐语核对。真实 NSIS SDK 验证主动安装等待 runtime 收尾，普通退出保留已下载的更新。
- `web-payload-smoke.mjs`：真实 Electron 复用正式协议与恢复策略；验证持续缺失通知、再次唤起重载，以及首页和模块脚本延迟可读时自动恢复。
- `web-payload.test.mjs`：验证原生重载、再次唤起恢复、并发提示合并与失败后可再次恢复。
- `web-protocol.test.mjs`：验证资源延迟可读、持续缺失、读取异常、取消和重试时的真实路径边界；失败日志保留路径与错误码。
- `web-security.test.mjs`：验证界面来源、SPA 回落、真实路径边界及文件错误诊断；Origin 由 smoke:resources 在真实 Electron 核对。
- `win-sign.cjs`：electron-builder 的 win.signtoolOptions.sign 钩子；每个要签的 Windows 文件经公司签名平台签名（实现在 scripts/win-sign.mjs），已带签名的文件和没配平台时跳过。
- `win-sign.test.mjs`：验证钩子没配平台时跳过、已签名文件不再上传、配了对每个文件只签一次并带描述、签名失败让打包失败。
- `windows-branding.nsh`：把 electron-builder 的 26 种 NSIS 安装语言映射到品牌名和十语文案。简繁中文使用中文品牌，其余使用英文品牌。卸载程序只编入品牌名。
- `windows-installer.nsh`：NSIS 主动更新显示独立活动进度；文件校验通过后填满进度条，完成提示停留 1.2 秒再自动启动一次；全用户安装保留上游提权错误提示，升级不追加目录名，后台更新静默；耗时日志保留调用方错误标志；包住上游进程检查写阶段日志与十语文案（关闭、移除、复制、检查）；更新时在 customInit 经 windows-update-temp.nsh 换临时目录（日志 update-temp），所有卸载做完后还原；旧版卸载程序运行后返回非零即中止并照上游弹窗（静默安装也弹，带退出码，文案用上游各语言的 uninstallFailed、中文单独给），启动不了时照上游继续；装上的 exe 文件版本（完整四段，从本次构建的 exe 读出）与 app.asar 哈希须等于编译期由 installer-payload-defines.mjs 记下的值，不符时结束残留进程、从 7z 包重解一次，仍不符报错退出、不启动；核对通过后经 nsExec 用 icacls 给安装目录追加 S-1-15-2-2 的可继承读取与执行（不加 /T，由系统传播；不删、不重置已有条目），自选目录缺这条或带残留 S-1-15-2-* 条目时 Chromium 的 GPU 沙箱进程读不到程序文件、启动即退出，失败只记日志 sandbox-acl；调用共享品牌宏提供「百智办公」和 MonkeyAI，electron-builder.yml 的 shortcutName / uninstallDisplayName 引用它，快捷方式与卸载条目由上游处理；更新进度文案同样用它；exe 与目录名不动。
- `windows-update-copy.nsh`：标准版 Windows 安装器的十语 LangString，覆盖更新阶段、文件校验、恢复启动、卸载失败和日志位置。
- `windows-update-temp.nsh`：两版安装器共用、只在安装器里展开；更新时安装目录与临时目录不同卷（按卷 GUID 比较，网络位置不换）就把本进程的 TMP、TEMP 换到安装目录真实位置旁边的 _<产品名>-update-temp，旧版卸载程序继承它，挪旧文件是同卷改名；挪过去的路径会超过 MAX_PATH 时不换；换之前与还原之后只收拾 NSIS 命名的条目，目录空了就删；MONKEYAI_UPDATE_TEMP_FORCE_REDIRECT 只给烟测，同卷也换。
- `windows-installer-smoke.mjs`：真实 NSIS 编译隔离安装包（「旧版」替身不带扩展脚本，连带去掉引用其 LangString 的 shortcutName / uninstallDisplayName）；应用替身按版本编译并带文件版本，MONKEYAI_INSTALLER_APP_DIR 指向替身目录；Windows 验证首次安装向导（按 SID 读出中文空格目录上显式可继承的 S-1-15-2-2 读取与执行，目录里的 exe 继承到它）、旧包升级、可见更新（同卷不换临时目录）、后台更新、阶段日志顺序、破损产物、exe 与本次构建不符（编译期读另一份应用目录，重解后仍拒绝）、旧版卸载程序返回失败（点掉带退出码的错误框）与卸载程序不见了时的退出码与日志状态；用只给烟测的编译开关在同卷上也换临时目录，核对替身卸载程序继承到的目录、真卸载程序在其中挪文件、装完删掉目录，以及深层文件让路径超过 MAX_PATH 时不换；应用目录覆盖只在每次构建期间设置；原子文件握手让探针先就绪再启动安装器，核对可见完成状态、停留时间、中文空格目录和单次启动，结束后卸载唯一测试应用；失败时打印 install.log 与探针轨迹并保留临时目录，成功才清理（退出码本身不说明失败原因）。
- `workspace-host.test.mjs`：加载实际窗口工厂，验证 macOS 全屏关窗、动画期间再次关闭、重新唤起及应用退出时的隐藏顺序。覆盖多显示器、屏幕边缘和小屏偏移，核对页面重载、关窗和账号移除时的资源释放。
- `workspace-smoke.mjs`：安装现代平台后验证内嵌浏览器的视图、历史、账号隔离与缩放边界（终端由 runtime 持有，不在这里测）；临时目录的工作区包解析仍有基线故障。

子模块：

- [fixtures/guidelines.md](fixtures/guidelines.md)：隔离进程夹具与本地更新源。

- `image-worker.test.mjs`：验证隔离预检、探测期与运行期的数量/字节预算、取消/超时释放预算、重建时保留队列、退出回收、冻结基线与原像素算法；已退出 PID 不安排信号。

- `image-bundle.test.mjs`：按正式配置在临时目录构建；验证 main 无原生图片加载、设计注册不加载原生模块和 worker 独立报告不兼容。

workspace-host.test.mjs 的宿主夹具显式隔离字体查询，继续验证远程窗口预览清理和本机生命周期。

upload-transfer.test.mjs 验证设计 Blob 暂存、用途限额、窗口关闭清理以及既有 PUT 发送器的真实字节。

- `native-worker.test.mjs`：真实 Electron/Node 验证跨 V8 字节传输；覆盖开发与安装路径、环境过滤、启动失败、非法消息和断连时挂起清理的有界回收；其他平台保留 utilityProcess。
- `native-images-smoke.mjs`：构建所用的 Electron 经 JSON IPC 向独立 Node 发请求，验证真实构建入口的 PNG、PPT 和设计 MCP；--resources 仅加载包内 Node、worker 与依赖，默认模式使用开发产物。

数据位置冒烟脚本使用隔离配置在 Chromium 检查迁移与切换位置页面。安全存储测试按桌面语言核对生成的命令和 WSL 总线。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
