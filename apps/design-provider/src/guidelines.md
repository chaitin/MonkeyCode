# apps/design-provider/src/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `background.ts`：临时会话归属到发起任务的设计会话；临时消除背景 Agent 的执行入口。
- `capability.ts`：设计进程组合根；凭据只在能力进程使用；设计能力及媒体依赖组装。
- `index.ts`：设计能力进程入口（docs/RUNTIME-ARCHITECTURE.md 第 6 节）。main 用 utilityProcess 拉起，经 parentPort 交来。
- `layers.ts`：临时会话归属到发起任务的设计会话；临时图层 Agent 的执行入口。
- `sessions.ts`：设计会话的上下文：工作目录与创建时的负载由 runtime 保存（session/new 的 _meta.capabilities.design，creating 时补上画布）。
- `ui.ts`：给界面的工具（MCP 服务 monkeyai-design，经 runtime 的 /cap 转发）：替代原来的 _monkeyai/design/* ACP 方法，参数同形。

子模块：

- [media/guidelines.md](media/guidelines.md)

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
