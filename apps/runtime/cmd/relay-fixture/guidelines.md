# apps/runtime/cmd/relay-fixture/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `main.go`：从 stdin 取得测试授权，启动回环 TLS 中转并发布公开证书，EOF/信号时收尾。

测试二进制不进入 Desktop 正式发行物，也不修改真实账号或生产服务。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
