# apps/web/src/app/shell/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `AppShell.tsx`：按宿主能力挂载浏览器控制，组合工作台布局、账号订阅与菜单外的凭证配置弹窗；独立同步窗口标题。普通任务打开工作区时，对话与工作区呈圆角分块，设计会话保持自身布局。
- `WorkspaceChatDock.tsx`：把普通任务的对话卡片拖到工作区左侧或右侧，并按会话记住停靠侧。
- `AppSidebar.tsx`：会话导航、项目操作与批量选择；新建与搜索固定在列表上方，不随列表滚动；折叠的项目和归档文件夹把其下任务的状态圆点合成到行尾；品牌与项目重命名表单委托给子组件。
- `GlobalHotkeys.tsx`：绑定工作台导航、设置和上下文面板快捷键。
- `NameDialog.tsx`：项目名称表单；接收保存动作，不读取业务 store。
- `SidebarBrand.tsx`：展示侧栏产品名与团队名；长名称截断，保留完整提示。
- `sidebar.css`：定义侧栏折叠、悬停、菜单与会话行、项目行状态槽位样式；当前会话用主题色浅底，左侧竖条只表示多选。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
