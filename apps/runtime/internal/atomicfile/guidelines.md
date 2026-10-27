# apps/runtime/internal/atomicfile/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `write.go`：同目录临时文件替换原语；普通写入不要求目录同步，持久写入复用同一替换流程。
- `write_test.go`：验证失败保留原文件、清理临时文件，并发读取只见完整版本。

依赖只指向标准库与 UUID。
业务 JSON 编码保留在调用方。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
