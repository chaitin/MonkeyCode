# apps/web/src/app/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `compose.ts`：接线会话、配置、账号和计费状态，跨 feature 的通知只在组合根注入。
- `legacy.ts`：仅在 Win7 入口补齐浏览器 URL.canParse。
- `main-win7.ts`：先安装浏览器补充，再加载共享 main.tsx。
- `main.tsx`：加载宿主偏好与账号、初始化语言后挂载界面，挂载前按语言设默认窗口标题；启动失败时显示可重试页面。
- `providers.tsx`：装配主题、提示、编辑菜单、更新、反馈和通知容器。
- `router.tsx`：定义页面路由与登录守卫，按账号重建运行时连接；媒体工程编辑页直接挂在登录层下，不嵌入工作台分栏壳层。
- `styles.css`：工作台分栏、阅读列与 Markdown 样式；首页和会话共用内容区宽度规则。

子模块：

- [shell/guidelines.md](shell/guidelines.md)：工作台壳层、侧栏与全局快捷键。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
