# apps/runtime/internal/discovery/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `discovery.go`：代理模型目录查询与最小试调用；校验接入地址并脱敏错误。
- `discovery_test.go`：验证模型协议、分页、响应限制和凭据边界。
- `probe.go`：执行 MCP 初始化与工具发现；统一 stdio、HTTP、SSE 和凭据脱敏。
- `probe_test.go`：用真实子进程及本地 HTTP 服务验证 MCP 协议、超时和回收；登录 shell 超时夹具为高负载下的进程启动预留余量。
- `probe_path_test.go`：验证子进程 PATH、Windows PATHEXT 和相对路径拒绝规则。
- `probe_unix.go`：Unix 的进程组、执行权限与区分大小写的环境变量规则。
- `probe_windows.go`：Windows 的隐藏窗口、进程终止与 PATHEXT 查找规则。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
