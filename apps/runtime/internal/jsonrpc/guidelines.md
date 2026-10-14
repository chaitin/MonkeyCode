# apps/runtime/internal/jsonrpc/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `conn.go`：传输无关的请求分发与应答等待；连接 context 在关闭清理开始时取消。
- `message.go`：定义消息、错误码和错误转换，保留请求的原始 ID；自带原因码的错误（引擎没回复之类）交出原因码，原文不进界面。
- `message_test.go`：验证带原因码的错误（含包装过的）转成界面认识的原因码，普通错误与协议错误保持原样。
- `normalize.go`：复制出站值并将 nil 切片转为空数组；保留字节与自定义 JSON 编码。
- `normalize_test.go`：验证数组规范化、嵌入字段及自定义编码不改变原始值。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
