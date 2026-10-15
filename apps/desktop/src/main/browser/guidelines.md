# apps/desktop/src/main/browser/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `setup.ts`：按宿主能力装配控制服务、桥接与 IPC；停用只公开不可用状态。
- `capability.ts`：将浏览器服务映射成 runtime 的能力清单和会话回调。
- `mcp-server.ts`：回环 MCP 的工具枚举与调用入口，校验浏览器凭据。
- `native-bridge.ts`：启动 Native Messaging 桥接进程，收发分帧消息。
- `native-registration.ts`：读取扩展标识、写入或删除各平台的本机宿主注册。
- `operations.ts`：按账号保存操作与产物记录。
- `research.ts`：在内置浏览器执行搜索和页面读取，跟随用户上报的可见状态。
- `service.ts`：协调浏览器会话、授权、操作和能力调用。
- `uploads.ts`：为获准的浏览器操作提供受限文件上传租约。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
