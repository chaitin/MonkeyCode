# .github/workflows/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `ci.yml`：PR 与 main 的 Linux、Windows 校验；统一执行脚本测试，强制运行真实引擎与浏览器场景。
- `desktop.yml`：四平台 tag 构建；安装依赖前预检发行配置，预检和打包复用同一环境映射，产物只上传 artifact。

更新地址优先读取 Secret，兼容同名 Variable。
macOS 发行要求正式签名，Windows 签名可选。
签名与公证值仅交给预检和打包步骤。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
