# apps/desktop/src/platform/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `index.ts`：平台、视图与工作台契约；windowsRendererStartupRecovery 由标准 Windows 宿主启用；updateTargetPath 为组件更新根提供平台目录；writeClipboardImage 接收 PNG 并统一等待系统写入完成；NativeView.setBorderRadius 支持保留顶部直角，setBackgroundColor 为可信浮层提供透明背景；NativeViewOptions 接收新页创建参数，supportsWindowOpenView 区分新页接入与旧内核原生弹窗路径；withFrameCapture 维持截图状态，调用方负责可见性与期限；标题栏按钮默认透明，旧宿主可明确选择主题实色；显式安装一次，业务按需读取，未安装即报错。
- `modern.ts`：原生视图拆分命中范围、圆角裁切层与网页内容；squareTop 将外层裁切层向上延伸，网页仍保持原尺寸和位置。网页必须单独同步原生圆角，不能只依赖外壳裁切；当前内核的网页四角采用同一半径，尺寸变化和清除时一并更新。现代 Electron 实现；图片剪贴板通过 ClipboardItem 与 image/png Blob 异步原子写入；新标签接入 Chromium 已创建的 WebContents，保留 opener、来源策略及安全设置；保存 WebContents 引用，在页面自行销毁后安全摘下视图，重复回收不重复关闭；按逻辑工作台归属组合页面与预览，整体隐藏和移动；截图捕获状态由现代 Electron 维护；绑定窗口与分区、回收视图，转发导航、协议、网络与 frame 保护。网络请求可指定 session；手动跳转复用 network.ts。
- `install-modern.ts`：安装现代实现的副作用模块；现代入口先求值本模块再求值业务；被主进程 fork 出来的实例（RunAsNode 关闭后会启动成完整应用，带 IPC 通道与 ELECTRON_RUN_AS_NODE）在这里直接退出，深链等正常启动没有 IPC 通道不受影响。
- `network.ts`：两代共用的 net.request 适配，保留分区、正文、取消、缓存和凭据策略；响应缓冲满时暂停原生流，继续消费时恢复。返回手动跳转响应，供业务逐跳选择证书范围。
- `frame-navigation.ts`：两版共用的子 frame 地址判定；现代事件保留主 frame 导航，子 frame 仅允许 about:blank/srcdoc。
- `preload-modern.ts`：将 webUtils 文件路径读取能力交给 preload 入口注入。

协议接口接受完整 Request/Response 处理器。fetch 接受可选 session，用于隔离私有服务器网络策略。资源重试与取消由业务维护。
显式 frame 谓词校验所有 frame。HTML 传入恒假谓词，Office 校验来源。
createView 的 detachWhenHidden 策略用于浏览器：隐藏时摘下，避免后台加载抢走键盘输入；预览保留既有挂载策略。
平台不依赖 main 或 preload。能力、产品身份、Web 产物目录与传输构造器由各宿主提供；现代安装模块另注入设计进程入口。终端由 runtime 持有，平台不再提供终端选项。

现代安装模块同时注入设计进程和图片 worker 路径。imageWorkerEntry 为可选字段，兼容版不注入原生图片入口。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
