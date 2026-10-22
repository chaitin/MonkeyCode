# apps/web/src/app/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `ohos-titlebar-api.ts`：读取鸿蒙 preload 的窗口控制桥接并约定标题栏高度，不扩展通用 HostApi。
- `ohos-titlebar.tsx`：鸿蒙自绘窗口拖动区和三键；其他平台保留原生标题栏占位。

- `compose.ts`：接线会话、配置、账号和计费状态；远程工作台重新显示后同步目标资源目录，跨 feature 通知只在组合根注入。
- `legacy.ts`：仅在 Win7 入口补齐浏览器 URL.canParse。
- `main-win7.ts`：先安装浏览器补充，再加载共享 main.tsx。
- `main.tsx`：首帧前保留原生标题栏空间；加载宿主偏好与账号、初始化语言并设置默认窗口标题后挂载界面；启动失败时显示可重试页面。
- `window-chrome.ts`：首帧前为原生窗口按钮保留标题栏高度；按界面缩放换算 CSS 占位，原生按钮区域保持相同 DIP 高度。
- `providers.tsx`：装配主题、提示、编辑菜单、更新、反馈和通知容器；全局引入提示与运行指示样式。
- `router.tsx`：定义页面路由与登录守卫，按账号重建运行时连接；媒体工程编辑页直接挂在登录层下，不嵌入工作台分栏壳层。
- `styles.css`：工作台分栏、阅读列与 Markdown 样式；普通会话沿用完整圆角面板，页头只作内部分隔，单栏不预留拖动抓手；首页和会话共用内容区宽度规则。

子模块：

- [shell/guidelines.md](shell/guidelines.md)：工作台壳层、侧栏与全局快捷键。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
