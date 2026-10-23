# apps/browser-native-host/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `main.go`：Native Messaging 帧编解码与多连接转发；校验扩展来源与桥接协议 4，不解释浏览器命令；版本与 TypeScript 协议由回归测试核对。
- `main_test.go`：验证帧长度、UTF-8、部分写入与扩展来源边界。
- `namespace.go`：按程序名隔离开发、测试与发行版的每用户端点。
- `ipc_windows.go`：读取当前用户 SID，限定命名管道权限；显式打开并关闭进程令牌。
- `ipc_unix.go`：创建每用户 Unix socket，校验目录权限与所有者，按 inode 清理。
- `go.mod`：声明 go-winio、x/sys 依赖与统一 Go 工具链。
- `go.sum`：锁定 Go 依赖校验和。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
