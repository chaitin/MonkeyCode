//go:build darwin || linux

// [INPUT]: 依赖 creack/pty、Unix 会话和进程枚举，及单写入者调用约束。
// [OUTPUT]: 提供 Unix Backend 和真实控制终端的 Process；启动输出泵前确定读取方式，鸿蒙上读主端改为轮询。
// [POS]: 平台适配；I/O 取消只影响本次写入，关闭回收仍属于本终端会话的进程。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package pty

import (
	"context"
	"errors"
	"io"
	"os"
	"os/exec"
	"strings"
	"sync/atomic"
	"syscall"
	"time"

	creack "github.com/creack/pty"
	"golang.org/x/sys/unix"
)

type unixBackend struct{ pollRead bool }

func New(_ string) Backend           { return unixBackend{pollRead: IsHarmonyOS()} }
func (unixBackend) Name() string     { return "unix" }
func (unixBackend) Available() error { _, err := liveProcessIDs(); return err }

func (backend unixBackend) Start(ctx context.Context, cfg Config) (Process, error) {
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
		return abortStart(newUnixProcess(raw, cmd, -1, false), err)
	}
	unix.CloseOnExec(fd)
	master := os.NewFile(uintptr(fd), "terminal-master")
	_ = raw.Close()
	// 鸿蒙的 pty master 不会把可读事件投给 epoll（libuv 调 uv_tty_init/uv_pipe_open 同样失败），
	// os.File.Read 会永远等不到唤醒。读写分开取道：读改用直接 poll，写仍走 netpoll。
	p := newUnixProcess(master, cmd, fd, backend.pollRead)
	if err := ctx.Err(); err != nil {
		return abortStart(p, err)
	}
	return p, nil
}

type unixProcess struct {
	file     *os.File
	output   *outputStream
	cmd      *exec.Cmd
	pid      int
	exited   chan struct{}
	code     int
	waitErr  error
	closing  atomic.Bool
	closer   closeTracker
	fd       int
	pollRead bool
}

// ReadPollInterval 是鸿蒙上读 master 的轮询间隔：pty 没有可用的就绪通知，只能主动取。
const ReadPollInterval = 10 * time.Millisecond

func newUnixProcess(master *os.File, cmd *exec.Cmd, fd int, pollRead bool) *unixProcess {
	p := &unixProcess{file: master, cmd: cmd, pid: cmd.Process.Pid, exited: make(chan struct{}), fd: fd, pollRead: pollRead}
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
	if p.pollRead {
		return p.readPolled(data)
	}
	n, err := p.file.Read(data)
	if errors.Is(err, unix.EIO) {
		err = io.EOF
	}
	return n, err
}

// IsHarmonyOS 按内核 sysname 判断。鸿蒙内核对 uname -s 返回 HarmonyOS 而不是 Linux，
// 所以 linux/arm64 的二进制仍能在运行时分辨平台。
// 终端配置与读取路径共用这一个判断，避免两处结论不一致。
func IsHarmonyOS() bool {
	var uts unix.Utsname
	if err := unix.Uname(&uts); err != nil {
		return false
	}
	name := make([]byte, 0, len(uts.Sysname))
	for _, char := range uts.Sysname {
		if char == 0 {
			break
		}
		name = append(name, byte(char))
	}
	return strings.EqualFold(string(name), "HarmonyOS")
}

// readPolled 直接对 master 描述符做非阻塞读，绕开 netpoll。
// 不能在关闭标志置位时提前返回：退出前还要把尾部输出排空，描述符关闭后的 EBADF
// 才是读取的终点。
func (p *unixProcess) readPolled(data []byte) (int, error) {
	for {
		n, err := unix.Read(p.fd, data)
		switch {
		case err == nil:
			return n, nil
		case errors.Is(err, unix.EAGAIN), errors.Is(err, unix.EINTR):
			time.Sleep(ReadPollInterval)
		case errors.Is(err, unix.EIO):
			return n, io.EOF
		case errors.Is(err, unix.EBADF):
			return n, os.ErrClosed
		default:
			return n, err
		}
	}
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
