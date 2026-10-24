# apps/desktop/src/main/browser/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `capability.ts`：注册浏览器引擎服务和远程只读界面服务，同步能力生命周期。
- `mcp-server.ts`：回环 HTTP 与两种 MCP 路由，校验 bearer、Origin 和请求大小。
- `service.ts`：按账号和会话调度、记录及撤销浏览器操作；授权随连接存活，允许观察后恢复未知结果，允许先处理已观察弹窗再核对结果，保留独立的用户暂停状态。
- `embedded.ts`：复用扩展 CDP 执行器操作会话内页面及弹窗；支持关闭页面，撤权只解除调试器，不创建页面或切换系统焦点。
- `native-bridge.ts`：监督原生宿主并关联扩展请求与应答；异常退出退避重启，连续失败冷却，稳定运行后重置计数；主动停用取消恢复，不重放在途操作。
- `native-registration.ts`：按平台写入原生宿主登记，并保存本安装实例的标记。
- `operations.ts`：保存浏览器操作与产物，记录关联原工具调用。
- `research.ts`：通过内置页面检索百度、Bing、Google 并返回分页正文；按 WebContents 串行访问，前后台跟随用户选择。
- `setup.ts`：按宿主能力将浏览器接入账号、runtime 与桌面生命周期，停用仅公开不可用状态，按辅助进程事件同步恢复状态；网站权限重置复核当前登录账号；复制扩展路径统一等待剪贴板完成，兼容 Electron 44 异步与 Electron 22 同步返回。
- `uploads.ts`：将绝对路径或已选文件复制并校验摘要；文件句柄与页面持有分别计时；成功或结果未知时保留副本到撤权，确定失败的路径上传立即回收。
- `permissions.ts`：按账号、网站与权限保存原生询问的选择；当前账号可重置选择，重置或页面归属失效后丢弃迟到结果。
- `popups.ts`：保留原生弹窗与 opener 关系，按工作台、账号和会话列举、关闭及回收。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
