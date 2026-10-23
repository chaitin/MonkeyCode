# apps/web/src/services/host/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `index.ts`：导出宿主实例；启动时读取固定工作台目标；页面移动到另一窗口仍保持执行归属。
- `runtime-fetch.ts`：每次 HTTP 请求取当前票据并校验目标、连接与代理前缀，禁用 Cookie 和重定向；按 Fetch 的 signal 覆盖规则取消票据等待，迟到票据不发请求，阶段回调标记开始网络等待。
- `runtime-read.ts`：数据通道的有界 JSON 应答读取；共用取消、可配置期限、RPC 错误及身份校验，不自动重试；保留 Chromium 正文取消前的超时原因；可选进度回调区分票据、响应头、正文与解析，报告累计字节。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
