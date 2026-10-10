# apps/web/src/pages/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `CanvasBrowserPreview.tsx`：读取画布页面并发布本机预览地址，供内置浏览器导航。
- `DesignArtifactPreview.tsx`：读取设计产物和引用资源，组合页面预览。
- `DesignBrowserSurface.tsx`：组合设计浏览器与幻灯片列表，保留返回画布入口。
- `DesignChatDock.tsx`：拖动设计对话栏，提交停靠方向和宽度。
- `DesignSessionCanvas.tsx`：组合设计画布与浏览器视图，按会话归属调用宿主，并恢复上次停留的表面。
- `HomePage.tsx`：收集初始偏好并创建会话；按任务选择输入外观，标记展开面板的内容区。
- `LoginPage.tsx`：填写服务器地址或选择本机账号登录；品牌跟随待登录账号或输入草稿，支持添加账号返回。
- `NotFoundPage.tsx`：显示未知路由与返回首页入口。
- `RouteErrorPage.tsx`：展示路由错误并提供恢复入口，避免整页空白。
- `SessionPage.tsx`：组合消息、队列与任务输入；按设计状态选择外观，标记展开内容区，恢复停靠与工作区开关。
- `SlidePageThumb.tsx`：缺少保存预览图时，以页面内容生成缩略预览。
- `deck-slide-order.ts`：读取幻灯片页码标记并推导展示顺序。
- `fit-slide-preview.ts`：向固定尺寸幻灯片注入缩放脚本，适配预览视口。
- `guard-web-preview.ts`：为网页预览补齐视口与溢出恢复脚本。
- `home.css`：首页标题、输入卡片与窄屏布局；复用会话阅读列，三行输入自然撑高卡片，两侧留白保持对称。

子模块：

- [settings/guidelines.md](settings/guidelines.md)：设置弹窗、资源列表与具体分区。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
