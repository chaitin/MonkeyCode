//go:build !windows

// [INPUT]: 依赖 Unix 文件权限和进程 UID。
// [OUTPUT]: 校验并创建独立运行的私有目录；已有不安全权限要求用户修正。
// [POS]: 安装密钥文件的 Unix 访问边界，不更改任意已有目录的权限。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package installation

import (
	"errors"
	"os"
	"syscall"
)

func privateDirectory(path string, create bool) error {
	info, err := os.Lstat(path)
	if create && errors.Is(err, os.ErrNotExist) {
		if err = os.MkdirAll(path, 0o700); err != nil {
			return err
		}
		info, err = os.Lstat(path)
	}
	if err != nil {
		return err
	}
	if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return ErrPermissions
	}
	return checkPrivate(path, info)
}

func checkPrivate(_ string, info os.FileInfo) error {
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !ok || stat.Uid != uint32(os.Geteuid()) || info.Mode().Perm()&0o077 != 0 {
		return ErrPermissions
	}
	return nil
}
