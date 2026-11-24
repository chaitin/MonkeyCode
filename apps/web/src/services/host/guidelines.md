# apps/web/src/services/host/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `index.ts`：导出宿主实例；启动时读取固定工作台目标；页面移动到另一窗口仍保持执行归属。
- `runtime-fetch.ts`：每次 HTTP 请求取当前票据并校验目标、连接与代理前缀，禁用 Cookie 和重定向；按 Fetch 的 signal 覆盖规则取消票据等待，迟到票据不发请求，阶段回调标记开始网络等待。
- `runtime-read.ts`：数据通道有界 JSON、取消、期限与 RPC 错误共用读取器；普通信封另校验设备，MCP 由调用方校验协议与操作记录。远程会话读取遇到正文前断流或 503 device_offline 时，按原期限和原请求正文重试一次。每次重验目标与票据，写入不重发。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
