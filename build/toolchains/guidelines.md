# build/toolchains/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `LICENSE.go`：锁定 Librazy Go SDK 内的许可原文。
- `go-win7.lock.json`：Librazy v1.27.3-1 的发布提交、五种宿主归档、解包布局与兼容源码摘要；SDK 自带 Root/Openat/目录枚举回退。
- `electron-win7.lock.json`：Electron 22.3.27 Windows x64 归档及执行区域摘要。
- `node-pty-win7.lock.json`：runtime 所用 WinPTY 的来源归档（node-pty npm 包）、DLL 与 agent 摘要及许可摘要；不含 Node 绑定。
- `terminal-vt.lock.json`：内嵌 xterm、Unicode 提供方、解析配置及滚动历史上限；校验两端版本、常量与资源摘要。
- `powershell-win7.lock.json`：锁定源码与输出摘要的 PowerShell 2.0 编码、工具说明与剪贴板 overlay；保留上游共享命令发现指引。
- `office-win7.lock.json`：固定 nightly 日期、官方清单摘要和 tier 3 Win7 目标。
- `msvc-win7.lock.json`：微软 HTTPS 清单实际摘要、37 个 CRT/SDK 安装包及 xwin 0.7.0，供 LLVM 交叉编译。
- `ripgrep-win7.lock.json`：ripgrep 源码、Cargo.lock 和原始嵌入资源摘要；Rust 构建记录另校验。

不沿用来源未经证明的旧 SDK 归档；Windows 使用 MSVC，其他主机从锁定的微软安装包生成 SDK。

- `node-linux.lock.json`：Node 24.22.0 官方 Linux x64/arm64 归档、二进制与许可摘要；供图片和设计进程独立执行。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
