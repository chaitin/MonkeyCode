# apps/web/src/features/settings/

> L2 | 父级: [guidelines.md](../../../guidelines.md)

成员清单：

- `ResourceAvatar.tsx`：专家头像、连接器图标；经 runtime 取 data URL 并按账号和路径缓存，取不到时显示占位。
- `ResourceToggle.tsx`：资源和工具开关；可注入启用前检查，保存期间禁用并统一报错。
- `connector-context.ts`：可用凭证、默认启用与绑定解析规则；显式绑定失效不回退。
- `connector-setup.ts`：保存一次凭证配置请求及启用回调；菜单卸载后交给页面弹窗继续。
- `removed-skills.ts`：显示运行时的技能移除通知；按通知标识和时效去重。
- `localized.ts`：服务端资源多语言的展示投影与多语言检索文本；编辑、保存和命令名仍用原文。
- `resource-library.ts`：资源列表的分类、检索、团队资源的标签筛选与分页；账号切换时重置视图。
- `resources.ts`：资源归属、排序与摘要；归属规则复用协议层。
- `sections.ts`：设置分区标识、图标与分组顺序；存储分区放在常规组末尾，`settingsSections` 接收平台与能力，存储只在 Windows 上列出，浏览器控制按能力筛选；不读取全局宿主。
- `skill-library.ts`：构建技能索引（带命令名），按名称、命令名、标签、来源和默认启用筛选。
- `ServerLabelsProvider.tsx`：按配置视图提供「引擎服务名 → 连接名」，工具卡片据此显示连接名。
- `store.ts`：经 ACP 查询与保存配置；隔离账号响应，串行保存和固定默认偏好，同步连接器目录并报告该目录的失败；连接器选择按服务键记，runtimeName 只用于对齐快照。技能导入失败优先取 data.reason 原因码，再退回错误文案。
- `useLocalized.ts`：组件取本地化配置和会话专家的 hooks，切换语言后跟着重算。
- `useSettingsDialog.ts`：通过查询参数打开设置，保留工作台和会话挂载；给出当前平台可用的分区，平台没有的分区回到账号。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
