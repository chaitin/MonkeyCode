# scripts/fixtures/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `win7-root-probe.go`：独立临时目录内验证专家资源读写、目录遍历与摘要；检查 Root 读取、截断和删除的目录联接及竞争替换边界。
- `win7-installed-smoke.cjs`：读取安装资源，验证 Go/Office 鉴权、搜索、runtime 终端及旧 Node WinPTY，分别记录两种进程归属。
- `terminal-service-smoke.cjs`：直接验证包内 runtime 的 ACP 与终端 WebSocket，覆盖中文文件、尺寸、中断、断开保活和结束；profile 写死（随 Win7 验收工具包分发，不能 import TS 常量），由 `terminal-vt.mjs --check` 守住与锁文件一致。
- `win7-terminal-native.cjs`：运行锁定工具链生成的 Go PTY、VT 与生命周期套件；保存退出码和日志，跳过不能算通过。
- `win7-acceptance.cjs`：验证工具包摘要，核对安装主程序执行节，汇总系统补丁和自动探针，不代替人工验收。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
