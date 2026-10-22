//go:build windows

// [INPUT]: 依赖 os.FileInfo 契约。
// [OUTPUT]: Windows 不接受 Linux 安装目录归属。
// [POS]: 仅保持跨平台构建，系统安装由非 Linux 分支拒绝。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package deployment

import "os"

func owned(os.FileInfo, int, int) bool { return false }
