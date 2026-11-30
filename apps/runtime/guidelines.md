# apps/runtime/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `go.mod`：Go 模块及依赖约束；x/image 提供 ZIP 头像的 WebP 解码校验。
- `go.sum`：Go 依赖校验和。

子模块：

- [internal/delivery/guidelines.md](internal/delivery/guidelines.md)：单工具交付网关、逐项核验与安全回环探测。

- [internal/knowledge/guidelines.md](internal/knowledge/guidelines.md)：会话凭据、动态工具范围检查、工作区图片上传与既有 MCP 入口的 HTTP 代理。

- [cmd/monkeyai-runtime/guidelines.md](cmd/monkeyai-runtime/guidelines.md)
- [cmd/monkeyai-session-recover/guidelines.md](cmd/monkeyai-session-recover/guidelines.md) 旧客户端通用的离线会话恢复入口。
- [cmd/relay-fixture/guidelines.md](cmd/relay-fixture/guidelines.md)
- [internal/app/guidelines.md](internal/app/guidelines.md)
- [internal/atomicfile/guidelines.md](internal/atomicfile/guidelines.md)
- [internal/capability/guidelines.md](internal/capability/guidelines.md)
- [internal/access/guidelines.md](internal/access/guidelines.md)
- [internal/billing/guidelines.md](internal/billing/guidelines.md)：积分账户、消费类别筛选与反馈。
- [internal/controlplane/guidelines.md](internal/controlplane/guidelines.md)
- [internal/discovery/guidelines.md](internal/discovery/guidelines.md)
- [internal/device/guidelines.md](internal/device/guidelines.md)
- [internal/engine/guidelines.md](internal/engine/guidelines.md)
- [internal/filelock/guidelines.md](internal/filelock/guidelines.md)
- [internal/filegrant/guidelines.md](internal/filegrant/guidelines.md)
- [internal/host/guidelines.md](internal/host/guidelines.md)
- [internal/netdns/guidelines.md](internal/netdns/guidelines.md)
- [internal/hostaddr/guidelines.md](internal/hostaddr/guidelines.md)
- [internal/httpserver/guidelines.md](internal/httpserver/guidelines.md)
- [internal/identity/guidelines.md](internal/identity/guidelines.md)
- [internal/installation/guidelines.md](internal/installation/guidelines.md)
- [internal/bundledengine/guidelines.md](internal/bundledengine/guidelines.md)
- [internal/deployment/guidelines.md](internal/deployment/guidelines.md)
- [internal/distribution/guidelines.md](internal/distribution/guidelines.md)
- [internal/serverhttp/guidelines.md](internal/serverhttp/guidelines.md)：内置产品 CA、离线验链与仅限该 CA 的名称兼容。
- [internal/jsonrpc/guidelines.md](internal/jsonrpc/guidelines.md)
- [internal/models/guidelines.md](internal/models/guidelines.md)
- [internal/operation/guidelines.md](internal/operation/guidelines.md)
- [internal/profilelock/guidelines.md](internal/profilelock/guidelines.md)
- [internal/reporting/guidelines.md](internal/reporting/guidelines.md)
- [internal/session/guidelines.md](internal/session/guidelines.md)
- [internal/store/guidelines.md](internal/store/guidelines.md)
- [internal/sync/guidelines.md](internal/sync/guidelines.md)
- [internal/tunnel/guidelines.md](internal/tunnel/guidelines.md)
- [internal/terminal/guidelines.md](internal/terminal/guidelines.md)
- [internal/text/guidelines.md](internal/text/guidelines.md)
- [internal/upload/guidelines.md](internal/upload/guidelines.md)
- [internal/workspace/guidelines.md](internal/workspace/guidelines.md)
- [internal/relayfixture/guidelines.md](internal/relayfixture/guidelines.md)
- [internal/remote/guidelines.md](internal/remote/guidelines.md)

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
