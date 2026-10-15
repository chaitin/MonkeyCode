# apps/web/src/entities/session-task/

> L2 | 父级: [guidelines.md](../../../guidelines.md)

成员清单：

- `TaskList.tsx`：按类型和运行状态展示任务；动作由上层注入，展开输出时轮询。
- `task-list.css`：列表行悬停取弹层前景变量；输出失败时仍使用自身文字色生成背景。

TaskList 当前只在 SubagentMenu 的 PopoverContent 中使用。
列表行继承 --popover-foreground，任务状态色只应用于后代。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
