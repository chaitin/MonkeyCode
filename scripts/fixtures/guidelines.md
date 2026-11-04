# scripts/fixtures/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `runtime-systemd.Dockerfile`：Linux x64/arm64 验收环境；BSD csh 验证安装前拒绝，bash 与 tcsh 验证完整生命周期；暂存独立于开机清理的 /tmp，不安装 Go、Node 或 Desktop。

- `win7-root-probe.go`：验证资源摘要、三类分批目录读取、元数据和空目录，以及 Root 读写删除边界；支持指定磁盘或共享目录，仅目录模式不要求支持联接。
- `win7-installed-smoke.cjs`：读取安装资源，验证 Go/Office 鉴权、搜索与 runtime 终端；终端只由 runtime 持有。
- `tls.d.mts`：tls.mjs 的 PEM 字符串类型声明。
- `tls.mjs`：公开测试私钥、自签名证书和独立 CA 签发的有效/错误证书；供 WebDAV、桌面和设计进程回归复用，无需 OpenSSL，不包含产品 CA 私钥。
- `terminal-service-smoke.cjs`：直接验证包内 runtime 的 ACP 与终端 WebSocket，覆盖中文文件、尺寸、中断、断开保活和结束；profile 写死（随 Win7 验收工具包分发，不能 import TS 常量），由 `terminal-vt.mjs --check` 守住与锁文件一致。
- `win7-terminal-native.cjs`：运行锁定工具链生成的 Go PTY、VT 与生命周期套件；保存退出码和日志，跳过不能算通过。
- `win7-acceptance.cjs`：验证工具包摘要（在 Electron 的 Node 模式下用 original-fs 读原始字节，官方包里的 default_app.asar 才不会被当成归档），核对安装主程序执行节，汇总系统补丁和自动探针，不代替人工验收。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
