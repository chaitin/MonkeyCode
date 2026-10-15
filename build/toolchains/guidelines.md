# build/toolchains/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `LICENSE.go`：Go 工具链许可原文。
- `go-win7.lock.json`：XTLS patched-1.27.1 各宿主归档与补丁前后摘要。
- `go-win7-root-removeall.patch`：Win7 rooted 删除修正；与锁文件共同校验。
- `electron-win7.lock.json`：Electron 22.3.27 Windows x64 归档及执行区域摘要。
- `node-pty-win7.lock.json`：WinPTY 原生模块与辅助程序摘要。
- `powershell-win7.lock.json`：PowerShell 2.0 编码、工具说明与剪贴板 overlay。
- `office-win7.lock.json`：固定 nightly 日期、官方清单摘要和 tier 3 Win7 目标。
- `ripgrep-win7.lock.json`：ripgrep 源码、Cargo.lock 和原始嵌入资源摘要；Rust 构建记录另校验。

不沿用来源未经证明的旧 SDK 归档；Windows Rust 构建使用 MSVC。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
