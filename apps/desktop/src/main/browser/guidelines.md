# apps/desktop/src/main/browser/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `capability.ts`：注册浏览器引擎服务和远程只读界面服务，同步能力生命周期。
- `mcp-server.ts`：回环 HTTP 与两种 MCP 路由，校验 bearer、Origin 和请求大小。
- `service.ts`：浏览器会话授权、执行与只读查询，按账号和会话隔离。
- `embedded.ts`：复用扩展 CDP 执行器操作会话内的既有页面；授权和调试器按页面回收，不创建页面或切换系统焦点。
- `native-bridge.ts`：接收原生宿主连接，关联浏览器扩展请求与应答。
- `native-registration.ts`：按平台写入原生宿主登记，并保存本安装实例的标记。
- `operations.ts`：保存浏览器操作与产物，记录关联原工具调用。
- `research.ts`：通过内嵌浏览器检索和读取页面，使用已登记的本机工作台接收事件，协调用户可见性与会话作用域。
- `setup.ts`：按宿主能力将浏览器接入账号、runtime 与桌面生命周期，停用仅公开不可用状态；复制扩展路径统一等待剪贴板完成，兼容 Electron 44 异步与 Electron 22 同步返回。
- `uploads.ts`：为浏览器上传暂存副本，按会话限制生命周期并回收。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
