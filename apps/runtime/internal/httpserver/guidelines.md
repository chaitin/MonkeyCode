# apps/runtime/internal/httpserver/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `desktop_scope_test.go`：切后台时断开旧窗口和终端，切回也不恢复旧 token 或签名链接；内部知识库通道独立鉴权。

- `deliveries_test.go`：经真实 HTTP 验证旧 `/deliverables/mcp` 路由已移除，保留 Host/Origin 与宿主 token 防护。

`/knowledge/mcp` 复用 Host/Origin 校验，由知识库网关验证独立会话凭据；宿主总 token 不授予知识库访问。

- `knowledge_test.go`：真实 HTTP 验证知识库路由、Host/Origin 与凭据隔离，撤销一段会话不影响其他会话。

- `preview_trace_test.go`：验证截图转发阶段、上游状态、客户端关联与正文/凭据隔离。
- `server.go`：截图能力转发记录请求接收、连接、请求写入、响应开始及返回；只接受固定格式诊断客户端标识；回环 HTTP 与 Host/Origin/token 检查；按路径升级 ACP 或终端，退出取消所有连接。
- `features.go`：绑定 endpoint 功能快照与终端子协议，功能协商独立于访问权限。
- `remote.go`：隧道专用入口；分别核对会话读取、资源管理及交互控制权限，验签与实时租约通过后移除内部凭据头再交给业务。隧道监听退出记录通道名与脱敏原因。
- `remote_capabilities.go`：逐工具 MCP 权限与持久命令分流；20 MiB 命令由 App 受理，普通 JSON 保持 1 MiB、可信观察者、完整授权代次绑定的会话别名和 SSE 转发；普通票据续期复用会话，权限收窄不能复用旧观察；POST 快照至多 64 MiB，提供方变化取消旧流。
- `remote_files.go`：通过工作区或获准临时根句柄返回获准文件及弱 ETag；支持 Range 与流读取，共享 origin 的活动内容按下载交付。
- `remote_files_test.go`：文件范围、大小和活动内容响应检查；替换为工作区外链接后拒绝读取。
- `remote_test.go`：真实 HTTP/WebSocket 验证签名、实时核验、权限、内部头隔离以及撤销和到期断流。
- `files.go`：受限文件链接、发布 HTML 和能力代理；仅本机设计二进制 POST 放行三个上传头，提供方登记头仍优先；通过请求上下文记录截图代理的上游响应状态与连接失败，不记录上游 URL/凭据；本机 HMAC，文件身份预检与读取复用同一 Root，避免 Windows 延迟身份查询；保留媒体流、单段/尾部 Range、弱 ETag、下载及打开后的预算复核。
- `large_media_test.go`：大媒体 HEAD/尾部 Range/下载与非媒体预算回归；通过真实根句柄验证文件替换和增长，并在完整本机入口拒绝相同大小和时间的替换；手动环境变量启动浏览器验收服务。
- `temporary_files_test.go`：验证临时报告本机与远程 HTTP 的真实字节、GET/HEAD/Range、删除、伪造根和符号链接替换拒绝。
- `files_test.go`：文件授权、路径越界、内容类型与代理行为回归。
- `media_upload_test.go`：真实本机入口验证二进制字节不变、上传鉴权及预检；只有 /cap/monkeyai-design/mcp 的二进制 POST 放行会话/上传头，JSON、Agent 和其他能力仍隔离。
- `close_test.go`：关闭活动连接与 HTTP 服务的退出期限回归。

- `remote_design_test.go`：真实远程 HTTP 验证读写分流、四项权限、普通票据续期、权限收窄后的会话隔离、可信观察者、超限块及内部头隔离。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
