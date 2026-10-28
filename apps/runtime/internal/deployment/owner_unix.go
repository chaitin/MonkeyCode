//go:build !windows

// [INPUT]: 依赖 Unix stat 的稳定 UID/GID。
// [OUTPUT]: 检查安装文件的操作系统归属。
// [POS]: 部署文件校验的 Unix 分支，也供隔离目录测试使用。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package deployment

import (
	"os"
	"syscall"
)

func owned(info os.FileInfo, uid, gid int) bool {
	stat, ok := info.Sys().(*syscall.Stat_t)
	return ok && stat.Uid == uint32(uid) && stat.Gid == uint32(gid)
}
