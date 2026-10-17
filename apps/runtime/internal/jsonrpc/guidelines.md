# apps/runtime/internal/jsonrpc/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `conn.go`：传输无关的请求分发与应答等待；通知可检查参数字节预算；ACP 与 HTTP 共用数组和 WTF-8 编码。
- `message.go`：定义消息、错误码和错误转换，保留请求的原始 ID；自带原因码的错误（引擎没回复之类）交出原因码，原文不进界面。
- `message_test.go`：验证带原因码的错误（含包装过的）转成界面认识的原因码，普通错误与协议错误保持原样。
- `write_queue.go`：远程按连接顺序写出；字节和帧预算包含在途数据，超限或超时关闭该连接。
- `write_queue_test.go`：慢写、顺序、数据副本、共享预算与关闭后的请求回收。
- `normalize.go`：复制出站值并将 nil 切片转为空数组；保留字节与自定义 JSON 编码。
- `normalize_test.go`：验证数组规范化、嵌入字段及自定义编码不改变原始值。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
