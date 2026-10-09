# apps/runtime/internal/engine/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `ohmyagent.go`：客户端引擎适配器；显式会话 ID 先预分配目录；新建与恢复共享 120 秒初始化预算，调用方 context 可更早取消；转发生命周期事件。
- `rpc.go`：ohmyagent --stdio 的 NDJSON JSON-RPC 2.0 客户端：一行一个 JSON，请求带 id，通知没有 id。
- `rpc_test.go`：显式同步首次管道写入，验证阻塞写入的取消、写锁等待的超时及回复与取消的唯一交付。
- `settings.go`：MaterializeSettings 写 <engineDir>/settings.json（只有权限模式和额外目录）。模型不写进来：每个会话内联传 model_config。
- `types.go`：引擎适配层的共享数据边界；模型配置、资源、轮次与事件类型。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
