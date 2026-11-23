# apps/runtime/internal/discovery/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `discovery.go`：代理模型目录查询与最小试调用；校验接入地址并脱敏错误。草稿直连和网关试调用均发送随包 OhMyAgent 的 User-Agent。
- `discovery_test.go`：验证模型协议、试调用及重试的 User-Agent、分页、响应限制和凭据边界。
- `probe.go`：执行 MCP 初始化与工具发现；统一 stdio、HTTP、SSE 和凭据脱敏；本机配置的 TLS 开关用于独立探测客户端，结束时回收连接池。
- `probe_tls_test.go`：真实 HTTPS 验证 JSON/SSE 探测使用显式 TLS 开关，默认探测和其他客户端仍拒绝不可信证书。
- `probe_test.go`：用真实子进程及本地 HTTP 服务验证 MCP 协议、超时和回收；登录 shell 超时夹具为高负载下的进程启动预留余量。
- `probe_path_test.go`：验证子进程 PATH、Windows PATHEXT 和相对路径拒绝规则。
- `probe_unix.go`：Unix 的进程组、执行权限与区分大小写的环境变量规则。
- `probe_windows.go`：Windows 的隐藏窗口、进程终止与 PATHEXT 查找规则。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
