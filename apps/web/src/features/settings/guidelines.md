# apps/web/src/features/settings/

> L2 | 父级: [guidelines.md](../../../guidelines.md)

成员清单：

- `ExpertAvatarFallback.tsx`：所有专家入口共用的淡彩默认头像；稳定 ID 经散列与位混合生成连续色相、饱和度和明度，复用共享主题函数校正明暗对比度；不保存配色记录，不读取名称、排序或偏好。固定 v2 算法与参数。
- `expert-avatar-fallback.css`：默认头像的局部尺寸与淡彩样式；按明暗模式选择组件注入的固定颜色，以 10% 当前色叠加主题底色，兼容 Chromium 108 的局部动态色，独立于全局强调色。
- `store.ts` 的会话资源快照先比较引擎配置修订，再比较同一执行器的状态计数；专家切换后不让旧角色的大计数覆盖新角色。

- `ResourceAvatar.tsx`：专家头像、连接器图标；通用助理和 `monkeyai-design` 使用 assets 内随包的原始透明 PNG 头像，不裁剪或重新编码，不请求远端；`variant="compact"` 将侧栏、输入框和专家选择列表的设计专家换为共用小图，默认入口保持原头像；其余经 runtime 取 data URL 并按账号和路径缓存，取不到时显示占位。
- `ResourceToggle.tsx`：资源和工具开关；可注入启用前检查，保存期间禁用并统一报错。
- `connector-context.ts`：筛选可用凭证并解析绑定；记住的绑定或唯一可用凭证只决定使用哪份凭证，不启用连接器；显式绑定失效不回退。
- `connector-setup.ts`：保存一次凭证配置请求及启用回调；菜单卸载后交给页面弹窗继续。
- `removed-skills.ts`：显示运行时的技能移除通知；按通知标识和时效去重。
- `localized.ts`：服务端资源多语言的展示投影与多语言检索文本；编辑、保存和命令名仍用原文。skillSlug 取技能命令名（缺省用未翻译名称），localizedNameWithSlug 只在显示名是翻译时补出原始标识，未翻译或没有标识时原样返回。
- `resource-library.ts`：资源列表的分类、检索、团队资源的标签筛选与分页；默认启用排序沿用本次进入分区的快照，开关与筛选读取实时状态，重进分区才按最新默认值置顶；showCreated 在创建成功后切换个人目录，清空搜索、默认启用和标签筛选并重置分页、滚动；账号切换时重置视图。
- `resources.ts`：资源归属、排序与摘要；归属规则复用协议层。
- `sections.ts`：设置分区标识、图标与分组顺序；更新分区与更新操作共用 RefreshIcon。存储分区放在常规组末尾，`settingsSections` 接收平台、能力与窗口目标，存储只在 Windows 本机窗口列出，浏览器控制按能力筛选；不读取全局宿主。
- `skill-library.ts`：构建技能索引（带命令名），按名称、命令名、标签、来源和实时默认启用筛选；querySkills 可接收排序快照，使开关更新不触发重排。
- `ServerLabelsProvider.tsx`：按配置视图提供「引擎服务名 → 连接名」，工具卡片据此显示连接名。
- `media-models.ts`：已核对后端的五类媒体接入预设；视频型号、模式默认值和约束随版本维护，提交仅包含管理 API 配置，不覆盖运行时目录能力。Agnes 两款视频预设开放文生、首帧、首尾帧和参考图四种模式，不提交服务端拒绝的单独尾帧模式。
- `store.ts`：专家来源类型与 runtime 的 user/server/builtin 投影一致。连接器凭据和授权归控制端账号代理；返回的本机配置不能覆盖远端执行视图。会话资源选择携带观察版本，冲突刷新但不重放；经 ACP 查询与保存配置；隔离账号响应，串行保存显式默认偏好，同步连接器目录并报告该目录的失败；连接器选择按服务键记，runtimeName 只用于对齐快照。技能导入失败优先取 data.reason 原因码，再退回错误文案。远程配置经数据通道读取，文本资源先持久记录再经数据通道写入；偏好计算先刷新视图，保存成功与显示同步失败分别报告。
- `useLocalized.ts`：组件取本地化配置和会话专家的 hooks，切换语言后跟着重算。
- `useResourceDefaultOrder.ts`：按账号记录本次进入分区时的默认启用排序依据，异步新增资源补录；重进分区、切换账号或目录清空后重建，避免连接重置前的旧配置污染新目录；不缓存开关或筛选结果。
- `useSettingsDialog.ts`：本机应用设置使用查询参数；远程工作台委托应用页面打开，关闭后返回原工作台。

专家 ZIP 的 `discoverExpert(path)` 只查询预览，`importExpert(path, sha256, connectors)` 经既有 mutate 返回完整结果（包括部分失败）。两者在 relay 窗口发起前拒绝，不发送本机路径到远端；复用 scoped 账号守卫，写入成功后的配置刷新失败只报告视图错误，不重放导入。

本机 MCP 的 `tls_insecure_skip_verify` 随配置读取、测试和保存透传，界面不自动开启。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
