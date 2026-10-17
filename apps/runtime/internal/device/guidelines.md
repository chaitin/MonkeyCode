# apps/runtime/internal/device/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `identity.go`：设备身份、目标和文件引用的解析及规范设备键；server/user/machine 构成完整作用域。
- `decode.go`：有界且严格的字符串对象解码，拒绝重复字段、字段别名和无效 Unicode。
- `identity_test.go`：使用契约仓内共享向量验证 Go 与 TypeScript 的相同输入边界。

标识校验不授予访问权限，调用者仍需验证凭据和目标归属。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
