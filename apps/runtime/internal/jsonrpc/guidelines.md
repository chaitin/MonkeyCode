# apps/runtime/internal/jsonrpc/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `conn.go`：传输无关的请求分发与应答等待；连接 context 在关闭清理开始时取消。
- `message.go`：定义消息、错误码和错误转换，保留请求的原始 ID。
- `normalize.go`：复制出站值并将 nil 切片转为空数组；保留字节与自定义 JSON 编码。
- `normalize_test.go`：验证数组规范化、嵌入字段及自定义编码不改变原始值。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
