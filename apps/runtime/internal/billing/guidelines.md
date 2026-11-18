# apps/runtime/internal/billing/

> L2 | 父级: [guidelines.md](../../guidelines.md)

- `billing.go`：读取余额和计费策略，解析明细和反馈回执，上传反馈附件。
- `entries.go`：校验时间、分页和类别，按账号查询消费与退款明细。
- `billing_test.go`：使用 HTTP 替身验证读写、缓存、错误与账号账务投影。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
