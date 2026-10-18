# apps/web/src/services/host/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `index.ts`：导出宿主实例；启动时读取固定工作台目标；页面移动到另一窗口仍保持执行归属。
- `runtime-fetch.ts`：每次 HTTP 请求取当前票据并校验目标、连接与代理前缀，禁用 Cookie 和重定向。
- `runtime-read.ts`：数据通道的有界 JSON 应答读取；读取与资源写入共用取消、可配置期限、RPC 错误及设备身份校验，不自动重试。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
