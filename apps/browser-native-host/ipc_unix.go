//go:build !windows

// [INPUT]: 依赖 Unix socket、文件权限与 bridgeName。
// [OUTPUT]: 提供本地连接、监听与按 inode 清理。
// [POS]: 浏览器桥接的 Unix 传输；拒绝非当前用户持有的目录和 socket。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package main

import (
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"syscall"
	"time"
)

func localPath() string {
	return filepath.Join("/tmp", fmt.Sprintf("%s-%d", bridgeName(), os.Getuid()), "control.sock")
}
func dialLocal(timeout time.Duration) (net.Conn, error) {
	return net.DialTimeout("unix", localPath(), timeout)
}
func owned(info os.FileInfo) bool {
	stat, ok := info.Sys().(*syscall.Stat_t)
	return ok && stat.Uid == uint32(os.Getuid())
}
func listenLocal() (net.Listener, func(), error) {
	path := localPath()
	dir := filepath.Dir(path)
	if err := os.Mkdir(dir, 0700); err != nil && !errors.Is(err, os.ErrExist) {
		return nil, nil, err
	}
	info, err := os.Lstat(dir)
	if err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 || info.Mode().Perm() != 0700 || !owned(info) {
		return nil, nil, errors.New("unsafe browser bridge directory")
	}
	if old, err := os.Lstat(path); err == nil {
		if old.Mode()&os.ModeSocket == 0 || !owned(old) {
			return nil, nil, errors.New("unsafe browser bridge socket")
		}
		if conn, err := net.DialTimeout("unix", path, 200*time.Millisecond); err == nil {
			conn.Close()
			return nil, nil, errors.New("browser bridge already running")
		}
		if err := os.Remove(path); err != nil {
			return nil, nil, err
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return nil, nil, err
	}
	listener, err := net.ListenUnix("unix", &net.UnixAddr{Name: path, Net: "unix"})
	if err != nil {
		return nil, nil, err
	}
	listener.SetUnlinkOnClose(false)
	if err := os.Chmod(path, 0600); err != nil {
		listener.Close()
		os.Remove(path)
		return nil, nil, err
	}
	created, err := os.Lstat(path)
	if err != nil {
		listener.Close()
		return nil, nil, err
	}
	return listener, func() {
		if current, err := os.Lstat(path); err == nil && os.SameFile(created, current) {
			_ = os.Remove(path)
		}
	}, nil
}
