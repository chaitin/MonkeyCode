//go:build linux || darwin

package control

import (
	"context"
	"errors"
	"fmt"
	"os"
	"syscall"
	"time"
)

func WaitLock(ctx context.Context, path string) (func(), error) {
	return waitLock(ctx, path, syscall.LOCK_EX)
}
func WaitReadLock(ctx context.Context, path string) (func(), error) {
	return waitLock(ctx, path, syscall.LOCK_SH)
}
func waitLock(ctx context.Context, path string, mode int) (func(), error) {
	for {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		unlock, err := lock(path, mode)
		if !errors.Is(err, syscall.EWOULDBLOCK) {
			return unlock, err
		}
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(100 * time.Millisecond):
		}
	}
}
func Lock(path string) (func(), error) {
	return lock(path, syscall.LOCK_EX)
}
func lock(path string, mode int) (func(), error) {
	f, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR|syscall.O_NOFOLLOW, 0600)
	if err != nil {
		return nil, err
	}
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0077 != 0 {
		f.Close()
		return nil, fmt.Errorf("锁文件类型或权限无效")
	}
	if err := syscall.Flock(int(f.Fd()), mode|syscall.LOCK_NB); err != nil {
		f.Close()
		return nil, fmt.Errorf("另一个 engine 进程正在操作: %w", err)
	}
	return func() { _ = syscall.Flock(int(f.Fd()), syscall.LOCK_UN); _ = f.Close() }, nil
}
