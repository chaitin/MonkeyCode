//go:build !windows

package profilelock

import (
	"errors"
	"os"
	"syscall"
)

// Lock 是拿到的 profile 锁；Release 之前文件一直开着，flock 随之保持。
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
			return nil, errBusy
		}
		return nil, err
	}
	return &Lock{path: path, file: file}, nil
}

func (l *Lock) writePID(pid string) error {
	if err := l.file.Truncate(0); err != nil {
		return err
	}
	if _, err := l.file.WriteAt([]byte(pid+"\n"), 0); err != nil {
		return err
	}
	return l.file.Sync()
}

// Release 放开锁。锁文件留着不删：删了会让已经打开同一个文件等锁的进程与之后新建文件的进程各拿到一把锁。
func (l *Lock) Release() {
	if l == nil || l.file == nil {
		return
	}
	_ = syscall.Flock(int(l.file.Fd()), syscall.LOCK_UN)
	_ = l.file.Close()
	l.file = nil
}
