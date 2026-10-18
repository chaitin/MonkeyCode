# apps/web/src/pages/settings/sections/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `AboutSection.tsx`：展示第三方素材、权利人与许可原文入口；原文链接到权利人站点，分发副本在 public/licenses/。
- `AccountSection.tsx`：组合当前身份、服务器团队名称和本机账号操作；品牌来自当前账号服务器。
- `BillingSection.tsx`：积分设置页，入口 BillingRefresh、BillingSection；积分只在这一页展示，页面打开期间挂载积分同步，关闭即停。
- `RemoteAccessSection.tsx`：本机远程访问开关与连接状态；经宿主调用，通知后重读，账号变化时丢弃旧结果。
- `DeviceDirectorySection.tsx`：应用级设备目录、状态、同窗口选择和可选独立窗口；本机访问开关只在应用页面显示，丢弃旧账号回应。
- `ConnectionTest.tsx`：连接测试的两个入口共用这里：编辑弹窗里按当前填写的内容测并把结果摆在表单下面；列表行菜单里对已保存的配置测并用 toast 报结果。
- `ConnectorAccess.tsx`：读取凭证后同步连接器目录；配置与授权共用弹窗，目录失败可重试，启用可要求先选择可用凭证。
- `ConnectorDependencies.tsx`：实现 ConnectorDependencies 的模块边界；入口 ConnectorDependencies。
- `ConnectorDialogs.tsx`：分“基本信息”“认证设置”两组创建或编辑连接器；描述拦截密钥形态，新建请求头认证时内联保存首份凭证，已有凭证由 ConnectorAccess 配置。
- `ConnectorSetupDialog.tsx`：菜单外的凭证配置宿主；选择后启用当前对话，切换账号、页面或删除连接器时关闭。
- `DiagnosticsSection.tsx`：展示宿主环境、运行状态与日志目录，提供诊断信息复制及引擎重启动作。
- `ExpertsSection.tsx`：实现 ExpertsSection 的模块边界；入口 ExpertsSection。
- `LinuxDesktopEntrySection.tsx`：外观分区的 Linux Wayland 入口；只在 AppImage 缺 .desktop 时渲染创建按钮。
- `LocalToolDialog.tsx`：实现 LocalToolDialog 的模块边界；入口 LocalToolDialog。
- `ModelDialog.tsx`：实现 ModelDialog 的模块边界；入口 ModelDialog。
- `ModelsSection.tsx`：实现 ModelsSection 的模块边界；入口 ModelsSection。
- `ResourceSharingDialog.tsx`：实现 ResourceSharingDialog 的模块边界；入口 ResourceSharingDialog。分组标签页打开即不带关键词取前 100 个分组（弹窗内只加载一次，失败可重试），按 parent_id 组成树展示：根组置顶、可勾选并说明等于共享给全部成员，已共享对象列表里以「根分组」标签区分，同级按名称排序，父组缺失的分组作顶层，已共享的置灰勾选，上级已共享的下级标「已随上级共享」仍可勾选；输入关键词改走服务端搜索、结果平铺，清空恢复树；服务端以 group_list_unsupported 拒绝时显示提示并保留关键词搜索，不报错。
- `RulesSection.tsx`：实现 RulesSection 的模块边界；入口 RulesSection。
- `ServerExpertDialog.tsx`：实现 ServerExpertDialog 的模块边界；入口 ServerExpertDialog。
- `ShortcutsSection.tsx`：实现 ShortcutsSection 的模块边界；入口 ShortcutsSection。
- `SkillImportDialog.tsx`：实现 SkillImportDialog 的模块边界；入口 SkillImportDialog。服务端拒绝包的 skill_package_rejected 原因码翻成 importRejected 固定提示，不写死服务端的限额数字。
- `SkillsSection.tsx`：实现 SkillsSection 的模块边界；入口 SkillsSection。列表和详情弹窗的技能名显示成「显示名 /命令名」。
- `StorageSection.tsx`：存储分区（只在 Windows 上列出）：数据文件夹、占用空间、上次迁移与旧数据删除状态；只有「更改位置…」一个入口（迁回系统盘也是选一次位置），空目标可选迁移现有数据或在那里重新开始（放不下现有数据时只能重新开始，重新开始不删原数据），确认时只回传主进程签发的计划 token，迁移在重启后执行。远程窗口直接渲染时也不查询本机数据位置。
- `ToolsSection.tsx`：连接器列表与默认开关；独立授权缺少可用凭证时保持关闭并打开配置引导。
- `UpdatesSection.tsx`：实现 UpdatesSection 的模块边界；入口 UpdatesSection；名称块是桌面应用自己的名字（app.name，按界面语言百智办公 / MonkeyAI），不是团队品牌。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
