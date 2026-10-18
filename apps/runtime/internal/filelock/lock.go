// [INPUT]: 依赖平台文件句柄与单调等待期限。
// [OUTPUT]: 提供 TryLock、Acquire 和 ErrBusy。
// [POS]: 凭据、设备身份和 profile 共用的跨进程互斥边界。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
//
// Package filelock 是由操作系统持有的文件锁：unix 用 flock，Windows 用只共享读的独占打开。
// 持有者进程没了（包括被强杀）锁就释放，不会像 PID 文件那样留下假的"已锁定"。
// 锁跟打开的文件走，不跟进程走：同一进程里两次加锁也互斥，所以既挡别的进程，也挡本进程里别的持有者。
// 锁文件放完不删：删了会让已经打开同一个文件等锁的人与之后新建文件的人各拿到一把锁。
package filelock

import (
	"errors"
	"time"
)

// ErrBusy 表示锁被别的持有者占着。
var ErrBusy = errors.New("file lock is held by another holder")

// TryLock 不等：被占着返回 ErrBusy。锁文件不存在就建；所在目录要已经存在。
func TryLock(path string) (*Lock, error) {
	return acquire(path)
}

// Acquire 等到拿到为止，最多等 wait；到时还被占着返回 ErrBusy。
// 只用于锁内只做几毫秒本机文件读写的短事务：轮询从 5 毫秒起翻倍，最长 50 毫秒一次。
func Acquire(path string, wait time.Duration) (*Lock, error) {
	deadline := time.Now().Add(wait)
	delay := 5 * time.Millisecond
	for {
		lock, err := acquire(path)
		if !errors.Is(err, ErrBusy) {
			return lock, err
		}
		if !time.Now().Before(deadline) {
			return nil, ErrBusy
		}
		time.Sleep(delay)
		if delay < 50*time.Millisecond {
			delay *= 2
		}
	}
}
