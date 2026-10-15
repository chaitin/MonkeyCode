# apps/desktop/src/platform/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `index.ts`：平台与视图契约；显式安装一次，业务按需读取，未安装即报错。
- `modern.ts`：现代 Electron 实现；绑定窗口与分区、回收视图，转发导航、协议、网络与 frame 保护。
- `install-modern.ts`：安装现代实现的副作用模块；现代入口先求值本模块再求值业务。
- `frame-navigation.ts`：主窗口默认 frame 规则；主 frame 保持业务导航，子 frame 仅允许 about:blank/srcdoc。
- `preload-modern.ts`：将 webUtils 文件路径读取能力交给 preload 入口注入。

协议接口接受完整 Request/Response 处理器。资源重试与取消由业务维护。
显式 frame 谓词校验所有 frame。HTML 传入恒假谓词，Office 校验来源。
createView 的 detachWhenHidden 策略用于浏览器：隐藏时摘下，避免后台加载抢走键盘输入；预览保留既有挂载策略。
平台不依赖 main 或 preload。能力开关与 Win7 实现留给后续阶段。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
