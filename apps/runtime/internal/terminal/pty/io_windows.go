//go:build windows

// [INPUT]: 依赖 Windows 命名管道、Overlapped I/O 和 CancelIoEx。
// [OUTPUT]: 提供可取消读写和等待在途 I/O 结束后释放的管道句柄。
// [POS]: ConPTY 与 WinPTY 共用的字节传输；取消输入不关闭整个 PTY。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package pty

import (
	"context"
	"errors"
	"io"
	"os"
	"runtime"
	"sync"

	"github.com/google/uuid"
	"golang.org/x/sys/windows"
)

type windowsPipe struct {
	handle  windows.Handle
	mu      sync.Mutex
	closing bool
	active  sync.WaitGroup
	once    sync.Once
}

func (p *windowsPipe) transfer(ctx context.Context, data []byte, write bool) (int, error) {
	if err := ctx.Err(); err != nil {
		return 0, err
	}
	p.mu.Lock()
	if p.closing {
		p.mu.Unlock()
		return 0, os.ErrClosed
	}
	p.active.Add(1)
	p.mu.Unlock()
	defer p.active.Done()
	event, err := windows.CreateEvent(nil, 1, 0, nil)
	if err != nil {
		return 0, err
	}
	defer windows.CloseHandle(event)
	over := &windows.Overlapped{HEvent: event}
	var n uint32
	p.mu.Lock()
	if p.closing {
		p.mu.Unlock()
		return 0, os.ErrClosed
	}
	if write {
		err = windows.WriteFile(p.handle, data, &n, over)
	} else {
		err = windows.ReadFile(p.handle, data, &n, over)
	}
	p.mu.Unlock()
	if errors.Is(err, windows.ERROR_IO_PENDING) {
		cancelled := make(chan struct{})
		stop := context.AfterFunc(ctx, func() { _ = windows.CancelIoEx(p.handle, over); close(cancelled) })
		err = windows.GetOverlappedResult(p.handle, over, &n, true)
		if !stop() {
			<-cancelled
		}
	}
	runtime.KeepAlive(data)
	if err != nil && ctx.Err() != nil {
		return int(n), ctx.Err()
	}
	if !write && (errors.Is(err, windows.ERROR_BROKEN_PIPE) || errors.Is(err, windows.ERROR_HANDLE_EOF)) {
		err = io.EOF
	}
	if !write && n == 0 && err == nil && len(data) > 0 {
		err = io.EOF
	}
	return int(n), err
}

func (p *windowsPipe) Read(data []byte) (int, error) {
	return p.transfer(context.Background(), data, false)
}
func (p *windowsPipe) Write(ctx context.Context, data []byte) (int, error) {
	ctx, cancel := context.WithTimeout(ctx, WriteTimeout)
	defer cancel()
	return p.transfer(ctx, data, true)
}

func (p *windowsPipe) Close() error {
	p.once.Do(func() {
		p.mu.Lock()
		p.closing = true
		_ = windows.CancelIoEx(p.handle, nil)
		p.mu.Unlock()
		p.active.Wait()
		_ = windows.CloseHandle(p.handle)
	})
	return nil
}

func openWindowsPipe(name string, access uint32) (*windowsPipe, error) {
	path, err := windows.UTF16PtrFromString(name)
	if err != nil {
		return nil, err
	}
	h, err := windows.CreateFile(path, access, 0, nil, windows.OPEN_EXISTING, windows.FILE_FLAG_OVERLAPPED, 0)
	if err != nil {
		return nil, err
	}
	return &windowsPipe{handle: h}, nil
}

// host 端使用 Overlapped，交给 ConPTY 的另一端保持同步句柄。
func conPTYStream(input bool) (*windowsPipe, windows.Handle, error) {
	name, _ := windows.UTF16PtrFromString(`\\.\pipe\monkeyai-terminal-` + uuid.NewString())
	mode, access := uint32(windows.PIPE_ACCESS_INBOUND), uint32(windows.GENERIC_WRITE)
	if input {
		mode, access = windows.PIPE_ACCESS_OUTBOUND, windows.GENERIC_READ
	}
	host, err := windows.CreateNamedPipe(name, mode|windows.FILE_FLAG_OVERLAPPED|windows.FILE_FLAG_FIRST_PIPE_INSTANCE, windows.PIPE_TYPE_BYTE|windows.PIPE_WAIT|windows.PIPE_REJECT_REMOTE_CLIENTS, 1, 64*1024, 64*1024, 0, nil)
	if err != nil {
		return nil, 0, err
	}
	peer, err := windows.CreateFile(name, access, 0, nil, windows.OPEN_EXISTING, 0, 0)
	if err != nil {
		_ = windows.CloseHandle(host)
		return nil, 0, err
	}
	// CreateFile 已连接本进程刚创建的唯一管道实例。
	return &windowsPipe{handle: host}, peer, nil
}
