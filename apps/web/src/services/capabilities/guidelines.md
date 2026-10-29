# apps/web/src/services/capabilities/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `index.ts`：MCP 客户端、工具调用、通知恢复和重试；每次 HTTP 请求从宿主取当前票据，正常轮换保持同一客户端；单次请求错误不触发共享客户端关闭，HTTP 413 显示请求过大，通知流瞬断交给 SDK 重连，仅会话失效或重连耗尽时换客户端。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
