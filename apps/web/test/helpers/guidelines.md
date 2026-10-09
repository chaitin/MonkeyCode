# apps/web/test/helpers/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `fake-websocket.ts`：可控 WebSocket；测试显式触发握手、消息和断开，记录发送帧。
- `load-source.ts`：把 TS/TSX 编译后加载；解析源码别名，允许替换指定依赖。
- `markdown-dom.ts`：安装隔离 DOM 与布局、可见性替身；测试结束时恢复全局对象。
- `preview-runtime.ts`：浏览器预览的 ACP 与 MCP 传输替身；提供请求应答、SSE 能力通知，保留其他 Fetch 请求。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
