# apps/web/src/widgets/capabilities/

> L2 | 父级: [guidelines.md](../../../guidelines.md)

成员清单：

- `CapabilityPickers.tsx`：能力选择面板；技能显示成「显示名 /命令名」；列表和详情开关共用凭证检查，有凭证可选却没定的进详情把凭证列出来就地选，没有可用凭证时才提供配置入口。
- `ConversationCapabilities.tsx`：组合 composer 菜单；配置凭证不写全局开关，启用动作只写当前草稿或会话，凭证请求交给工作台弹窗；只有没凭证可用时才在面板顶部给修复入口。
- `ExpertChip.tsx`：输入框工具栏的专家标识，有头像时显示头像，名称按界面语言；悬停浮层给出角色、简介和改回通用助理的提示，窄栏只剩头像时靠它认角色；新对话可改回通用助理，已有会话只读，设计任务不显示。
- `capability-choices.ts`：资源选择和工具目录投影；服务端连接器默认关闭，保留显式选择，专家必需依赖强制开启；保留失效绑定，按所选凭证隔离工具；技能带命令名，`/` 命令带上显示名（title）、未启用技能的 enableId、未下载技能的 resolveId。
- `usePrepareSkillCommand.ts`：`/` 选中未启用或未下载技能时为当前对话启用、按需下载，并读出包里的命令名。
- `useSessionSkillCommands.ts`：从会话资源推导斜杠命令；首次就绪时读取资源状态。

菜单关闭会卸载本模块的视图。
凭证配置请求保存在 settings 功能层。
工作台弹窗在菜单外完成配置和会话启用。
composer 配置凭证不写全局开关。
未明确选择的服务端连接器默认关闭。
确认启用时只写当前草稿或会话的凭证绑定。
runtime 建会话或切换后记住凭证绑定，这里只读。
记住的凭证不启用之后的新会话。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
