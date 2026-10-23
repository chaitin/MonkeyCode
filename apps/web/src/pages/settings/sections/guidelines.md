# apps/web/src/pages/settings/sections/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `AboutSection.tsx`：官网、GitHub 仓库两行与素材列表同款行样式（地址取自 shared/links，官网带 UTM 来源），其下是第三方素材、权利人与许可原文入口；原文链接到权利人站点，分发副本在 public/licenses/。
- `AccountSection.tsx`：组合当前身份、服务器团队名称和本机账号操作；切换、移除、退出登录都先弹确认；品牌来自当前账号服务器。
- `BillingSection.tsx`：积分设置页，入口 BillingRefresh、BillingSection；积分只在这一页展示，页面打开期间挂载积分同步，关闭即停。
- `RemoteAccessSection.tsx`：本机远程访问开关与连接状态；经宿主调用，通知后重读，账号变化时丢弃旧结果；登录没有远程权限时提供退出并重新登录。
- `DeviceDirectorySection.tsx`：应用级设备目录与状态；远程设备只提供「打开设备」，默认在独立窗口打开，设置页保留，本机行只展示状态。不可执行、不兼容、离线或访问关闭时禁用入口；本机访问开关只在应用页面显示，丢弃旧账号回应；列表失败按原因码显示远程访问的文案。
- `ConnectionTest.tsx`：连接测试的两个入口共用这里：编辑弹窗按当前内容测试，以单行工具目录展示结果，完整名称和说明按需展开；列表菜单测试已保存的配置并用 toast 报结果。
- `ConnectorAccess.tsx`：读取凭证后同步连接器目录；工具条目固定单行、长名中间省略，展开查看完整名称和说明；配置与授权共用弹窗，目录失败可重试，启用可要求先选择可用凭证。
- `ConnectorDependencies.tsx`：实现 ConnectorDependencies 的模块边界；入口 ConnectorDependencies。
- `ConnectorDialogs.tsx`：分“基本信息”“认证设置”两组创建或编辑连接器；描述拦截密钥形态，新建请求头认证时内联保存首份凭证，已有凭证由 ConnectorAccess 配置。
- `ConnectorSetupDialog.tsx`：菜单外的凭证配置宿主；选择后启用当前对话，切换账号、页面或删除连接器时关闭。
- `DiagnosticsSection.tsx`：展示宿主环境、运行状态与日志目录，提供诊断信息复制及引擎重启动作。
- `ExpertsSection.tsx`：实现 ExpertsSection 的模块边界；入口 ExpertsSection。
- `LinuxDesktopEntrySection.tsx`：外观分区的 Linux Wayland 入口；只在 AppImage 缺 .desktop 时渲染创建按钮。
- `LocalToolDialog.tsx`：实现 LocalToolDialog 的模块边界；入口 LocalToolDialog。
- `ModelDialog.tsx`：个人模型对话/图片/视频共用同一 ResourceDialog 与类型选择器，切换只替换内部字段并保留各类型独立草稿，不通过重建弹窗或关闭动画规避闪烁；保留对话型号发现、批量创建和测试，媒体不发起隐式付费测试。
- `MediaModelDialog.tsx`：useMediaModelForm 保存图片/视频独立草稿，MediaModelFields 只渲染接入字段、不创建弹窗；型号下拉框按类型重建以隔离控件选项状态，但不影响父级弹窗和类型选择器。图片/视频统一为纯接入创建与编辑，只显示类型、接入预设、名称、上游型号、地址和密钥；不展示默认参数、能力勾选、高级设置或底部密钥/生成参数/计费说明，保留必要错误。创建自动提交预设完整能力，编辑保留已有开放范围、默认值、模式限制与留空密钥；不兼容的已有配置明确阻止保存，不静默重置。具体生成参数仍在创作入口调整。
- `ModelsSection.tsx`：模型目录与管理入口；已支持的个人媒体可编辑/共享，团队与收到的模型仅公开详情，未知类型不进入编辑器。
- `ResourceSharingDialog.tsx`：实现 ResourceSharingDialog 的模块边界；入口 ResourceSharingDialog。分组标签页打开即不带关键词取前 100 个分组（弹窗内只加载一次，失败可重试），按 parent_id 组成树展示：根组置顶、可勾选并说明等于共享给全部成员，已共享对象列表里以「根分组」标签区分，同级按名称排序，父组缺失的分组作顶层，已共享的置灰勾选，上级已共享的下级标「已随上级共享」仍可勾选；输入关键词改走服务端搜索、结果平铺，清空恢复树；服务端以 group_list_unsupported 拒绝时显示提示并保留关键词搜索，不报错。
- `RulesSection.tsx`：按资源归属展示服务端规则，个人规则编辑交给设置仓库；开关设置新会话默认值，必选规则不可关闭。
- `ServerExpertDialog.tsx`：实现 ServerExpertDialog 的模块边界；入口 ServerExpertDialog。
- `ShortcutsSection.tsx`：沿用设置页内容宽度，以平面列表展示应用绑定；点击按键录制新组合，改过的行显示恢复图标，保留冲突校验与全部恢复。终端复用平台标签，只读展示复制、粘贴、全选及 macOS 清屏；基础操作和画布、媒体的场景说明留在所属界面。
- `SkillImportDialog.tsx`：实现 SkillImportDialog 的模块边界；入口 SkillImportDialog。服务端拒绝包的 skill_package_rejected 原因码翻成 importRejected 固定提示，不写死服务端的限额数字。
- `SkillsSection.tsx`：按资源归属检索技能，提供预览、个人技能编辑与导入；包准备和资源写入委托设置仓库。开关设置新会话默认值，列表和详情的名称显示为「显示名 /命令名」。
- `StorageSection.tsx`：存储分区（只在 Windows 上列出）：数据文件夹、占用空间、上次迁移与旧数据删除状态；只有「更改位置…」一个入口（迁回系统盘也是选一次位置），空目标可选迁移现有数据或在那里重新开始（放不下现有数据时只能重新开始，重新开始不删原数据），确认时只回传主进程签发的计划 token，迁移在重启后执行。远程窗口直接渲染时也不查询本机数据位置。
- `ToolsSection.tsx`：连接器列表与默认开关；独立授权缺少可用凭证时保持关闭并打开配置引导。
- `UpdatesSection.tsx`：展示应用版本、自动下载偏好和日志入口；检查 / 查看更新复用账号菜单的 UpdateAction，图标、状态文案、红点和行为一致；名称块是桌面应用自己的名字（app.name，按界面语言百智办公 / MonkeyAI），不是团队品牌。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
