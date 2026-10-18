//go:build !windows

// [INPUT]: 依赖 Unix flock 和文件句柄。
// [OUTPUT]: 提供平台 Lock、内容写入和释放。
// [POS]: filelock 的 Unix 实现；锁文件保留以维持互斥范围。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package filelock

import (
	"errors"
	"os"
	"syscall"
)

// Lock 是拿到的锁；Release 之前文件一直开着，flock 随之保持。
type Lock struct {
	path string
	file *os.File
}

func acquire(path string) (*Lock, error) {
	file, err := os.OpenFile(path, os.O_RDWR|os.O_CREATE, 0o600)
	if err != nil {
		return nil, err
	}
	if err := syscall.Flock(int(file.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		_ = file.Close()
		if errors.Is(err, syscall.EWOULDBLOCK) || errors.Is(err, syscall.EAGAIN) {
			return nil, ErrBusy
		}
		return nil, err
	}
	return &Lock{path: path, file: file}, nil
}

// Write 把锁文件的内容换成 content（例如持有者的 PID，供别人报错时引用）。
func (l *Lock) Write(content string) error {
	if err := l.file.Truncate(0); err != nil {
		return err
	}
	if _, err := l.file.WriteAt([]byte(content), 0); err != nil {
		return err
	}
	return l.file.Sync()
}

// Release 放开锁；重复调用无害。锁文件留着不删（见包注释）。
func (l *Lock) Release() {
	if l == nil || l.file == nil {
		return
	}
	_ = syscall.Flock(int(l.file.Fd()), syscall.LOCK_UN)
	_ = l.file.Close()
	l.file = nil
}
