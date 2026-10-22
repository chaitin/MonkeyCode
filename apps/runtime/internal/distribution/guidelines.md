# apps/runtime/internal/distribution/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `release.go`：验证内嵌下载源、公钥及有界签名频道；只接受固定 Linux x64 产物路径，不发送业务凭据。
- `download.go`：下载到调用方提供的私有目录，按签名长度和摘要校验 ELF；失败删除临时文件。
- `release_test.go`：Node/Go 签名互通与真实 HTTP 验证；拒绝过期、跨路径、重定向和损坏下载。

与 Node 发行脚本共用信封和清单格式。服务启停及版本切换由 deployment 负责。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
