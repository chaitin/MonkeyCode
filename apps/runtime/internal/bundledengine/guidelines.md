# apps/runtime/internal/bundledengine/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `bundle.go`：校验内嵌引擎清单、公开更新源、摘要和长度，原子释放到安装器提供的版本目录；不下载、不生成设备身份。
- `data.go`：普通 Desktop 构建没有内嵌引擎，继续使用已有显式引擎路径。
- `data_bundled.go`：bundled 构建嵌入锁定引擎、清单和许可；输入由组包脚本生成并清理。
- `bundle_test.go`：验证损坏、截断、越界长度、路径替换和重复释放行为。

`payload/` 仅保存构建时生成的输入，不提交二进制。
单文件是分发形式，执行仍沿用 OMA 子进程及 stdio 协议。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
