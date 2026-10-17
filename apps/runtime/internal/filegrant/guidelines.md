# apps/runtime/internal/filegrant/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `grant.go`：版本化 Ed25519 文件凭据；绑定设备、会话、精确路径和连接授权版本，严格解码并限制寿命。
- `context.go`：文件授权提供方与链接结果；仅由可信隧道入口注入 context。
- `grant_test.go`：签名、用途、精确范围、时间和编码边界；独立 Node 样例核对签名互通。

文件凭据只授权 GET/HEAD 的一个文件。
`Inspect` 的结果只供查找公钥，不提供身份信任。
中转还须实时核验当前授权，执行端还须检查真实工作区。
共享下载 origin 不执行 HTML。Desktop 在自己的产物 origin 中执行预览。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
