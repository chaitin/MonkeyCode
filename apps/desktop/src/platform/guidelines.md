# apps/desktop/src/platform/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `index.ts`：平台、视图与工作台契约；显式安装一次，业务按需读取，未安装即报错；受保护安装可附加只给验签进程和安装器的环境。
- `modern.ts`：现代 Electron 实现；按逻辑工作台归属组合页面与预览，整体隐藏和移动；绑定窗口与分区、回收视图，转发导航、协议、网络与 frame 保护；Windows 终端默认用 node-pty 自带的 ConPTY（MONKEYAI_CONPTY_DLL=0 回退系统 ConPTY）。
- `install-modern.ts`：安装现代实现的副作用模块；现代入口先求值本模块再求值业务；被主进程 fork 出来的实例（RunAsNode 关闭后会启动成完整应用，带 IPC 通道与 ELECTRON_RUN_AS_NODE，例如 node-pty 的查询代理）在这里直接退出，深链等正常启动没有 IPC 通道不受影响。
- `frame-navigation.ts`：两版共用的子 frame 地址判定；现代事件保留主 frame 导航，子 frame 仅允许 about:blank/srcdoc。
- `preload-modern.ts`：将 webUtils 文件路径读取能力交给 preload 入口注入。

协议接口接受完整 Request/Response 处理器。资源重试与取消由业务维护。
显式 frame 谓词校验所有 frame。HTML 传入恒假谓词，Office 校验来源。
createView 的 detachWhenHidden 策略用于浏览器：隐藏时摘下，避免后台加载抢走键盘输入；预览保留既有挂载策略。
平台不依赖 main 或 preload。能力、产品身份、Web 产物目录与传输构造器由各宿主提供；现代安装模块另注入设计进程入口。更新安全策略和终端选项由宿主提供，现代版保留默认安装与后端选择。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
