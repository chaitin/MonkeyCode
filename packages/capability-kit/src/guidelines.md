# packages/capability-kit/src/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `index.ts`：公开能力连接、MCP 服务与工具结果接口。
- `host.ts`：经调用方必传的 WebSocket 连接 runtime；注册能力，应答会话请求并退避重连；设备状态与账号切换通知按连接代次丢弃，后者交给调用方作废按旧身份派生的缓存。
- `mcp.ts`：在回环地址提供 MCP；校验来源与 bearer，分别托管有会话和无会话服务。

现代桌面与设计进程显式传全局 WebSocket。工具包不选择默认实现。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
