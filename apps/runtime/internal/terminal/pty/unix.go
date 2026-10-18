//go:build darwin || linux

// [INPUT]: 依赖 creack/pty、Unix 会话和进程枚举，及单写入者调用约束。
// [OUTPUT]: 提供 Unix Backend 和真实控制终端的 Process。
// [POS]: 平台适配；I/O 取消只影响本次写入，关闭回收仍属于本终端会话的进程。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package pty

import (
	"context"
	"errors"
	"io"
	"os"
	"os/exec"
	"sync/atomic"
	"syscall"
	"time"

	creack "github.com/creack/pty"
	"golang.org/x/sys/unix"
)

type unixBackend struct{}

func New(_ string) Backend           { return unixBackend{} }
func (unixBackend) Name() string     { return "unix" }
func (unixBackend) Available() error { _, err := liveProcessIDs(); return err }

func (unixBackend) Start(ctx context.Context, cfg Config) (Process, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if err := cfg.validate(); err != nil {
		return nil, err
	}
	cmd := exec.Command(cfg.Shell, cfg.Args...)
	cmd.Dir, cmd.Env = cfg.Cwd, cfg.Env
	raw, err := creack.StartWithSize(cmd, &creack.Winsize{Cols: uint16(cfg.Size.Cols), Rows: uint16(cfg.Size.Rows)})
	if err != nil {
		return nil, err
	}
	// NewFile 需要在创建时看到 O_NONBLOCK，才能注册 netpoll 并支持 deadline。
	// 不再调用主描述符的 Fd，防止 Go 把描述符切回阻塞模式。
	fd, err := unix.Dup(int(raw.Fd()))
	if err == nil {
		err = unix.SetNonblock(fd, true)
	}
	if err != nil {
		if fd >= 0 {
			_ = unix.Close(fd)
		}
		return abortStart(newUnixProcess(raw, cmd), err)
	}
	unix.CloseOnExec(fd)
	master := os.NewFile(uintptr(fd), "terminal-master")
	_ = raw.Close()
	p := newUnixProcess(master, cmd)
	if err := ctx.Err(); err != nil {
		return abortStart(p, err)
	}
	return p, nil
}

type unixProcess struct {
	file    *os.File
	output  *outputStream
	cmd     *exec.Cmd
	pid     int
	exited  chan struct{}
	code    int
	waitErr error
	closing atomic.Bool
	closer  closeTracker
}

func newUnixProcess(master *os.File, cmd *exec.Cmd) *unixProcess {
	p := &unixProcess{file: master, cmd: cmd, pid: cmd.Process.Pid, exited: make(chan struct{})}
	p.output = newOutput(readerFunc(p.readNative))
	go p.wait()
	return p
}

func (p *unixProcess) wait() {
	err := p.cmd.Wait()
	p.code = -1
	if state := p.cmd.ProcessState; state != nil {
		p.code = state.ExitCode()
		if status, ok := state.Sys().(syscall.WaitStatus); ok && status.Signaled() {
			p.code = 128 + int(status.Signal())
		}
	}
	var exit *exec.ExitError
	if err != nil && !errors.As(err, &exit) {
		p.waitErr = err
	}
	close(p.exited)
}

func (p *unixProcess) Read(data []byte) (int, error) { return p.output.Read(data) }

func (p *unixProcess) readNative(data []byte) (int, error) {
	n, err := p.file.Read(data)
	if errors.Is(err, unix.EIO) {
		err = io.EOF
	}
	return n, err
}

func (p *unixProcess) Write(ctx context.Context, data []byte) (int, error) {
	if err := ctx.Err(); err != nil {
		return 0, err
	}
	if p.closing.Load() {
		return 0, os.ErrClosed
	}
	deadline := time.Now().Add(WriteTimeout)
	if end, ok := ctx.Deadline(); ok && end.Before(deadline) {
		deadline = end
	}
	if err := p.file.SetWriteDeadline(deadline); err != nil {
		return 0, err
	}
	cancelled := make(chan struct{})
	stop := context.AfterFunc(ctx, func() { _ = p.file.SetWriteDeadline(time.Now()); close(cancelled) })
	n, err := p.file.Write(data)
	if !stop() {
		<-cancelled
	}
	_ = p.file.SetWriteDeadline(time.Time{})
	if err != nil && ctx.Err() != nil {
		err = ctx.Err()
	} else if errors.Is(err, os.ErrDeadlineExceeded) {
		err = context.DeadlineExceeded
	}
	return n, err
}

func (p *unixProcess) Resize(size Size) error {
	if !size.Valid() {
		return ErrSize
	}
	if p.closing.Load() {
		return os.ErrClosed
	}
	raw, err := p.file.SyscallConn()
	if err != nil {
		return err
	}
	var resizeErr error
	err = raw.Control(func(fd uintptr) {
		resizeErr = unix.IoctlSetWinsize(int(fd), unix.TIOCSWINSZ, &unix.Winsize{Col: uint16(size.Cols), Row: uint16(size.Rows)})
	})
	return errors.Join(err, resizeErr)
}

func (p *unixProcess) Wait() (int, error) { <-p.exited; return p.code, p.waitErr }

func (p *unixProcess) Close(ctx context.Context) error {
	p.closing.Store(true)
	return p.closer.wait(ctx, p.shutdown)
}

func (p *unixProcess) members() ([]int, error) {
	pids, err := liveProcessIDs()
	if err != nil {
		return nil, err
	}
	members := make([]int, 0)
	for _, pid := range pids {
		if sid, err := unix.Getsid(pid); err == nil && sid == p.pid {
			members = append(members, pid)
		}
	}
	return members, nil
}

func (p *unixProcess) shutdown() error {
	// 会话内的前台和后台作业可有不同进程组，不能只 kill(-shellPID)。
	deadline := time.Now().Add(CloseTimeout)
	defer func() {
		ctx, cancel := context.WithDeadline(context.Background(), deadline.Add(-50*time.Millisecond))
		defer cancel()
		p.output.finish(ctx, func() { _ = p.file.Close() })
	}()
	grace := time.Now().Add(200 * time.Millisecond)
	for {
		members, err := p.members()
		if err != nil {
			return errors.Join(ErrCleanup, err)
		}
		if len(members) == 0 {
			select {
			case <-p.exited:
				return nil
			case <-time.After(time.Until(deadline)):
				return ErrCleanup
			}
		}
		signal := unix.SIGHUP
		if time.Now().After(grace) {
			signal = unix.SIGKILL
		}
		for _, pid := range members {
			if sid, err := unix.Getsid(pid); err == nil && sid == p.pid {
				_ = unix.Kill(pid, signal)
			}
		}
		if time.Now().After(deadline) {
			return ErrCleanup
		}
		time.Sleep(10 * time.Millisecond)
	}
}
