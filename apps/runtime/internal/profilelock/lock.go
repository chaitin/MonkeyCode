// [INPUT]: 依赖 filelock 的操作系统互斥和锁文件 PID。
// [OUTPUT]: 提供立即取得的进程锁及持有者诊断。
// [POS]: 执行目录与独立安装的长持有锁；不替代 identity 的短事务锁。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
//
// Package profilelock 让同一个 profile 目录同一时刻只有一个 serve 在跑：两个运行时同时读改写会话、草稿与凭据文件会互相覆盖。
// 锁由操作系统持有（internal/filelock），进程没了（包括被强杀）就自动释放，不怕 PID 复用。
// 文件里写着持有者的 PID，只用于日志与报错。
package profilelock

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/chaitin/MonkeyAI/runtime/internal/filelock"
)

// FileName 是 profile 目录里锁文件的名字。
const FileName = "runtime.lock"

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

// Lock 是拿到的 profile 锁。
type Lock = filelock.Lock

// Acquire 拿 profile 目录的锁，不等；被占用时返回 *LockedError。目录要已经存在。
func Acquire(profileDir string) (*Lock, error) {
	path := filepath.Join(profileDir, FileName)
	lock, err := filelock.TryLock(path)
	if err != nil {
		if errors.Is(err, filelock.ErrBusy) {
			return nil, &LockedError{PID: holder(path)}
		}
		return nil, err
	}
	// 写不进 PID 只影响报错里的数字，锁本身已经拿到
	_ = lock.Write(strconv.Itoa(os.Getpid()) + "\n")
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
