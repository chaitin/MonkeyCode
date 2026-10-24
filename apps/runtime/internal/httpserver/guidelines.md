# apps/runtime/internal/httpserver/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `server.go`：回环 HTTP 与 Host/Origin/token 检查；按路径升级 ACP 或终端，退出取消所有连接。
- `features.go`：绑定 endpoint 功能快照与终端子协议，功能协商独立于访问权限。
- `remote.go`：隧道专用入口；分别核对会话读取、资源管理及交互控制权限，验签与实时租约通过后移除内部凭据头再交给业务。
- `remote_capabilities.go`：只读 MCP 白名单、连接绑定的会话别名和 SSE 转发；提供方变化取消旧流，控制端凭据不进入提供方。
- `remote_files.go`：通过工作区根句柄返回获准文件及弱 ETag；支持 Range 与流读取，共享 origin 的活动内容按下载交付。
- `remote_files_test.go`：文件范围、大小和活动内容响应检查；替换为工作区外链接后拒绝读取。
- `remote_test.go`：真实 HTTP/WebSocket 验证签名、实时核验、权限、内部头隔离以及撤销和到期断流。
- `files.go`：受限文件链接、发布 HTML 和能力代理；本机 HMAC，媒体不沿用文档整文件预算，原生单段/尾部 Range、弱 ETag 和 attachment；打开后复核文件身份与非媒体预算。
- `large_media_test.go`：大媒体 HEAD/尾部 Range/下载与非媒体预算回归，复核打开时文件替换和增长；手动环境变量启动真实浏览器验收服务。
- `files_test.go`：文件授权、路径越界、内容类型与代理行为回归。
- `close_test.go`：关闭活动连接与 HTTP 服务的退出期限回归。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
