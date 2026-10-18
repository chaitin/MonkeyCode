//go:build windows

// [INPUT]: 依赖 Windows CreateFile 共享模式与句柄。
// [OUTPUT]: 提供平台 Lock、内容写入和释放。
// [POS]: filelock 的 Windows 实现；拒绝其他写句柄直到释放。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package filelock

import (
	"errors"
	"syscall"
)

// ERROR_SHARING_VIOLATION：别的句柄的共享模式不允许这次打开。
const errSharingViolation syscall.Errno = 32

// Lock 是拿到的锁；Release 之前句柄一直开着，别的持有者打不开它写。
type Lock struct {
	path   string
	handle syscall.Handle
}

// acquire 以读写访问、只共享读的方式打开锁文件：持有期间另一个 acquire（要写）会得到 ERROR_SHARING_VIOLATION，
// 而只读打开（读内容）照常；进程退出时句柄由系统关闭，锁随之释放。
func acquire(path string) (*Lock, error) {
	name, err := syscall.UTF16PtrFromString(path)
	if err != nil {
		return nil, err
	}
	handle, err := syscall.CreateFile(name, syscall.GENERIC_READ|syscall.GENERIC_WRITE, syscall.FILE_SHARE_READ, nil, syscall.OPEN_ALWAYS, syscall.FILE_ATTRIBUTE_NORMAL, 0)
	if err != nil {
		if errors.Is(err, errSharingViolation) {
			return nil, ErrBusy
		}
		return nil, err
	}
	return &Lock{path: path, handle: handle}, nil
}

// Write 把锁文件的内容换成 content（例如持有者的 PID，供别人报错时引用）。
func (l *Lock) Write(content string) error {
	if _, err := syscall.SetFilePointer(l.handle, 0, nil, syscall.FILE_BEGIN); err != nil {
		return err
	}
	if err := syscall.SetEndOfFile(l.handle); err != nil {
		return err
	}
	if _, err := syscall.Write(l.handle, []byte(content)); err != nil {
		return err
	}
	return syscall.FlushFileBuffers(l.handle)
}

// Release 关掉句柄，锁随之释放；重复调用无害。锁文件留着不删（见包注释）。
func (l *Lock) Release() {
	if l == nil || l.handle == syscall.InvalidHandle {
		return
	}
	_ = syscall.CloseHandle(l.handle)
	l.handle = syscall.InvalidHandle
}
