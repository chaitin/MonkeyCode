// Package profilelock 让同一个 profile 目录同一时刻只有一个 serve 在跑：两个运行时同时读改写会话、草稿与凭据文件会互相覆盖。
// 锁由操作系统持有（unix 用 flock，Windows 用独占的共享模式打开），进程没了（包括被强杀）就自动释放，
// 不会像 PID 文件那样留下假的"已锁定"，也不怕 PID 被复用。文件里写着持有者的 PID，只用于日志与报错。
package profilelock

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

// FileName 是 profile 目录里锁文件的名字。
const FileName = "runtime.lock"

var errBusy = errors.New("busy")

// LockedError 表示 profile 被另一个活着的运行时占着；PID 读不到时为 0。
type LockedError struct {
	PID int
}

func (e *LockedError) Error() string {
	if e.PID > 0 {
		return fmt.Sprintf("profile_locked (pid %d)", e.PID)
	}
	return "profile_locked"
}

// Acquire 拿 profile 目录的锁；被占用时返回 *LockedError。目录要已经存在。
func Acquire(profileDir string) (*Lock, error) {
	path := filepath.Join(profileDir, FileName)
	lock, err := acquire(path)
	if err != nil {
		if errors.Is(err, errBusy) {
			return nil, &LockedError{PID: holder(path)}
		}
		return nil, err
	}
	// 写不进 PID 只影响报错里的数字，锁本身已经拿到
	_ = lock.writePID(strconv.Itoa(os.Getpid()))
	return lock, nil
}

// holder 读锁文件里的 PID；读不到或不是数字时为 0。
func holder(path string) int {
	data, err := os.ReadFile(path)
	if err != nil {
		return 0
	}
	pid, err := strconv.Atoi(strings.TrimSpace(string(data)))
	if err != nil || pid <= 0 {
		return 0
	}
	return pid
}
