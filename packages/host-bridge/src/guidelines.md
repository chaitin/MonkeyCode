# packages/host-bridge/src/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：


- `theme-background.ts`：本地自定义背景契约；新上传默认 25% 界面透明度、3px 模糊和居中，不包含默认图片。前端和桌面宿主共用有界内嵌位图或本机壁纸引用（`wallpaper:image|video:<uuid>`）、透明度、模糊及位置校验，拒绝外部地址、SVG 和非法引用；动图和视频字节不进偏好 JSON。静图可选保存 0/90/180/270 度方向，旧偏好未设置时不旋转。历史 x/y 字段保留原契约，渲染固定居中，不再提供位置设置。

- `ui-scale.ts`：设备级界面缩放的六个百分比、100% 默认值、校验和菜单步进；设置页与两代桌面宿主共用。

- `account.ts`：只读成员资源策略走控制端账号通道。 桌面账号代理准入个人模型与资源编辑详情、技能清单、专家详情、头像、连接器图标和三类资源标签。知识库图标及正文图片读取、读写授权和重新学习仅走账号通道；包含知识库（含移动与批量操作）、资源共享、用户和分组搜索及云电脑控制面（含规格、系统镜像、授权宿主和运行时）的账号请求白名单与错误信封，供主进程准入和 Web 账号服务共同使用。账号请求包含知识库原件与导入接口。 本人草稿和分享审核记录走同一账号作用域。
- `branding.ts`：无凭据读取公开品牌名称与 PNG Logo，图片转为 data URL；禁用 HTTP 缓存，限制响应与超时，HTTP 错误响应取消后返回 null；宿主识别的 certificate_untrusted 原样透传。按语言给默认品牌（zh 开头为「百智办公」，其余 MonkeyAI，同一语言复用同一对象）；服务器产品名留空原样返回，由界面按语言兜底。
- `browser-control.ts`：定义浏览器连接、授权、控制与状态订阅接口，包含当前账号网站权限重置。
- `browser-url.ts`：使用共享长度上限校验编码后的浏览器 URL，将 POSIX 与 Windows 盘符绝对路径按文件名编码为本机 file:// 地址，拒绝 UNC 与协议相对地址；实际工作目录与临时目录边界由内置宿主逐请求复核。
- `design-csp.ts`：生成 web 内容的响应头 CSP；内置 hub 与匿名公开目录（design-prompt）的 origin 静态放行，服务端下发的设计资源 origin 只加入 img/media/connect，不放开脚本与默认来源。
- `hotkeys.ts`：以物理键位规范化快捷键；宿主与前端共用匹配规则。
- `index.ts`：工作台激活事件区分普通显示与从应用设置返回。可选 knowledgeBases.open 以账号范围和库 ID 打开独立原生窗口；可选 openDirectory 只请求本机目录打开，旧宿主可缺省；导出 HostApi、可选宿主能力范围、账号、手机配对、设备目录、改名及移除、Linux x64/arm64 安装选择与下载回执、原生文件保存、视口诊断与存储位置契约；会话读取诊断只传阶段、标识、计数和固定错误类别；ACP 超时诊断只传方法、会话、传输类型和耗时，两类接口均允许旧宿主省略。附件携带设备引用，长期 OAuth 不进入界面；saveFile 等待选址与写入，取消返回 saved:false，浏览器版不支持；saveWorkspaceVideo 只传会话/路径/取消标识，由原生流式保存，不传大文件字节；品牌查询复用 branding.ts，迁移确认只回传主进程签发的 token。固定目标端点支持票据重验；工作台选择、应用设置、账号请求和偏好广播使用独立宿主入口。原生窗口和页面共用 36px 标题栏高度，页面按界面缩放换算占位。演示文稿生成与预览按内容校验复用；独立 saveSlideDeck 只另存会话工作区已有 presentation.pptx，不重新生成或校验、不依赖排版结果，取消返回 saved:false，缺失不回退导出。品牌读取保留 certificate_untrusted 错误。设备页可按架构读取已核验的独立发行版本。
- `workspace.ts`：批注 annotate 的 locate 命令只读返回原网页会话和标签；edit 仍须等待原生视图恢复，定位不导航或创建页面。browser.openExternal 只请求打开该标签当前地址，本地范围与 HTML 类型由宿主复核，不扩展通用 openExternal 的协议；BrowserAnnotationCapture 可携带点选时的有界目标快照，独立于截图和批注正文；批注事件 captured 仅在宿主截图写入剪贴板完成后发送，成功提示由原生工具条显示，界面按当前账号/会话/标签消费该事件，不经过保存或发送回执；BrowserBounds.squareTop 区分工具栏下沿与外框圆角；BrowserState.documentReady 区分主文档可交互与资源仍在加载，批注不等待动画或挂起图片；定义浏览器、HTML/Office 预览接口（终端由 runtime 提供，见 protocol 的 terminal.ts），以及视图边界、状态和结构化遮挡诊断；HTML capture 采集可见预览缓存，隐藏或最小化时拒绝，后台导出使用独立 render；browser.restore 在同进程只读恢复同工作台/账号/会话的已有标签，重启后按持久网址后台重建；BrowserState.activate 与 closed 是一次性的选中及关闭通知，不持久保存；关闭通知让界面移除标签，不重放页面导航；BrowserState.userOpened 区分普通新页与隐藏检索页，BrowserState.navigation 记录已消费导航，避免重建刷新页面。可选 createOriginal 使用账号范围和内存原件创建预览。 htmlPreview.createKnowledge 接受账号范围和已读取的正文。 runScripts 缺省时禁用脚本。
- `uploads.ts`：原生上传和可选 Blob 有界暂存契约；prepare/send/release 复用来源，renderer 不能指定路径、网络地址或凭据。
- `pairing.ts`：手机配对的会话、设备摘要、状态与宿主接口；配对 secret 只用于内存中的二维码展示。
- `runtime-install.ts`：Linux x64/arm64 目标类型、安装可用状态和下载摘要；成功下载回执携带按实际名称生成的离线命令，不传控制端文件路径或长期凭据。
- `files.ts`：签名文件、保存计划、可撤销媒体代理及原生链接请求；链接保留资源/下载用途，界面不能指定原生保存路径。

UpdateStatus.installPending 表示主动安装已受理、正在复检或等待宿主调度。
界面在该阶段禁用取消和稍后安装，避免关闭弹窗却继续安装。

`getRuntimeEndpoint` 允许在远程建连前核验当前票据及文件域名，核验失败不回退缓存端点。

`index.ts` 的 login 与 switchAccount 可接收 LoginRequest。支持页面菜单的宿主通过 listLoginBrowsers 返回候选应用与默认状态。chooseLoginBrowser 接收当前链接和所选应用标识，使用系统选择器时可省略标识。
requestId 将授权链接回调与取消绑定到同一次请求。
回调只交付本次临时授权链接，供本机浏览器手动登录。
链接不含 token；调用方在登录结束后清除链接。
cancelLogin 省略 requestId 时保留旧调用方的全局取消语义。

公开品牌使用 `GET /api/auth/v1/branding`。
名称字段为 `product_name` 和 `workspace_name`，后者是团队名称而不是文件系统工作区。
可选 `logo_url` 指向公开 PNG；宿主沿用连接地址和部署前缀，只复用返回的版本参数。
图片固定读取 `/api/auth/v1/branding/logo`，同样禁用缓存、凭据和重定向。
名称限 64 KiB，图片限 8 MiB，共用五秒时限；图片失败仍返回名称。
PNG 类型与签名通过后转成 `logoDataUrl`，界面不直连图片地址，不扩展 CSP。
Electron 由主进程请求，渲染进程只经 HostApi 查询。
该接口不依赖账号、OAuth 或运行时。

SlideDeckExportRequest 的可选 language 标记生成报告的窗口语言。SlideDeckValidationIssue 可携带 imageFailure；排版校验不可用与 PPTX 已生成分别表达。

uploads.cancel 只终止指定来源的在途发送；release 仍只关闭空闲句柄。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
