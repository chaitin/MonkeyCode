# apps/runtime/internal/distribution/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `release.go`：验证内嵌下载源、公钥和平台 latest.json；按运行架构只接受版本绑定的 Linux x64/arm64 文件名，不发送业务凭据。
- `download.go`：下载到调用方提供的私有目录，按签名长度、摘要和运行架构校验 ELF；失败删除临时文件。
- `release_test.go`：Node/Go 签名互通与真实 HTTP 索引下载；拒绝跨架构清单、错误 ELF、旧布局、版本名不符、过期、重定向和损坏字节。

- `release-validation.json`：桌面端和 Go 共用的清单字段、日历日期与有效期边界用例。Go 测试嵌入用例以支持容器独立运行。

与 Node 发行脚本共用信封和清单格式。服务启停及版本切换由 deployment 负责。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
