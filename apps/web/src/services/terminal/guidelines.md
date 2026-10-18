# apps/web/src/services/terminal/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `client.ts`：明确创建和串行恢复；新实例重置视图绑定，解包配额错误，缓存过期只保留退出状态。
- `connection.ts`：独立 WebSocket、回放和输入确认；断线不重发，退出输出确认后释放附着，固定目标并使用最新票据。
- `index.ts`：将当前宿主的端点供给注入终端客户端，供 ACP 初始化绑定。

终端的显示器由界面注入，服务不依赖 React 或全局会话 store。
隐藏面板解除附着，保留有限显示缓存和终端引用。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
