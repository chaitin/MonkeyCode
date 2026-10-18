//go:build windows

// [INPUT]: 依赖平台启动阶段登记的进程、Job、输入输出管道和控制回调。
// [OUTPUT]: 提供 Windows Process，持续排空输出并在关闭时终止整个 Job。
// [POS]: ConPTY 与 WinPTY 共用的进程监督；原生释放与 I/O 取消互不持锁等待。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package pty

import (
	"context"
	"errors"
	"os"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

type windowsProcess struct {
	borrowedProcess bool
	input, output   *windowsPipe
	process, job    windows.Handle
	resize          func(Size) error
	release         func()
	startupCleanup  func(context.Context) error
	control         sync.Mutex
	closing         atomic.Bool
	stream          *outputStream
	exited          chan struct{}
	code            int
	waitErr         error
	releaseOnce     sync.Once
	closer          closeTracker
}

func newWindowsProcess() *windowsProcess { return &windowsProcess{exited: make(chan struct{})} }

// 启动阶段只有一个所有者；所有成功或失败出口均完成登记后再交出进程。
func (p *windowsProcess) seal() {
	if p.output != nil {
		p.stream = newOutput(p.output)
	} else {
		p.stream = newOutput(strings.NewReader(""))
	}
	if p.process == 0 {
		p.code = -1
		close(p.exited)
		return
	}
	go func() {
		defer close(p.exited)
		_, p.waitErr = windows.WaitForSingleObject(p.process, windows.INFINITE)
		var code uint32
		if p.waitErr == nil {
			p.waitErr = windows.GetExitCodeProcess(p.process, &code)
		}
		p.code = int(code)
	}()
}

func (p *windowsProcess) Read(data []byte) (int, error) { return p.stream.Read(data) }

func (p *windowsProcess) Write(ctx context.Context, data []byte) (int, error) {
	if p.closing.Load() {
		return 0, os.ErrClosed
	}
	return p.input.Write(ctx, data)
}

func (p *windowsProcess) Resize(size Size) error {
	if !size.Valid() {
		return ErrSize
	}
	p.control.Lock()
	defer p.control.Unlock()
	if p.closing.Load() {
		return os.ErrClosed
	}
	return p.resize(size)
}

func (p *windowsProcess) Wait() (int, error) { <-p.exited; return p.code, p.waitErr }

func (p *windowsProcess) Close(ctx context.Context) error {
	p.closing.Store(true)
	return p.closer.wait(ctx, p.shutdown)
}

func (p *windowsProcess) shutdown() error {
	deadline := time.Now().Add(CloseTimeout)
	// shell 已退出时，给 WinPTY 的控制台轮询留出尾部刷新时间再终止 agent。
	select {
	case <-p.exited:
		tail := time.NewTimer(200 * time.Millisecond)
		select {
		case <-p.stream.done:
		case <-tail.C:
		}
		tail.Stop()
	default:
	}
	// 没有观察者时也必须排空原生输出。超过尾部排空预算后明确标记截断。
	drain := time.AfterFunc(time.Second, p.stream.discardUnread)
	defer drain.Stop()
	if p.job != 0 {
		if err := windows.TerminateJobObject(p.job, 1); err != nil {
			return errors.Join(ErrCleanup, err)
		}
	}
	// 部分创建可能尚未完成 Job 绑定；仍持有的根进程句柄也必须明确收尾。
	if p.process != 0 {
		if state, err := windows.WaitForSingleObject(p.process, 0); err != nil {
			return errors.Join(ErrCleanup, err)
		} else if state != windows.WAIT_OBJECT_0 {
			_ = windows.TerminateProcess(p.process, 1)
		}
	}
	if p.input != nil {
		_ = p.input.Close()
	}
	if p.startupCleanup != nil {
		ctx, cancel := context.WithDeadline(context.Background(), deadline)
		err := p.startupCleanup(ctx)
		cancel()
		if err != nil {
			return errors.Join(ErrCleanup, err)
		}
		p.startupCleanup = nil
	}
	select {
	case <-p.exited:
	case <-time.After(time.Until(deadline)):
		return ErrCleanup
	}
	p.releaseOnce.Do(func() {
		p.control.Lock()
		defer p.control.Unlock()
		if p.release != nil {
			p.release()
		}
	})
	outputDeadline, cancelOutput := context.WithDeadline(context.Background(), deadline.Add(-50*time.Millisecond))
	p.stream.finish(outputDeadline, func() {
		if p.output != nil {
			_ = p.output.Close()
		}
	})
	cancelOutput()
	// 等待 Job 中所有普通关联进程退出，不能只检查 shell。
	for p.job != 0 {
		active, err := jobActive(p.job)
		if err != nil {
			return errors.Join(ErrCleanup, err)
		}
		if active == 0 {
			break
		}
		if time.Now().After(deadline) {
			return ErrCleanup
		}
		time.Sleep(10 * time.Millisecond)
	}
	if p.process != 0 && !p.borrowedProcess {
		_ = windows.CloseHandle(p.process)
	}
	if p.job != 0 {
		_ = windows.CloseHandle(p.job)
	}
	return nil
}

func newKillJob() (windows.Handle, error) {
	job, err := windows.CreateJobObject(nil, nil)
	if err != nil {
		return 0, err
	}
	info := windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION{}
	info.BasicLimitInformation.LimitFlags = windows.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
	_, err = windows.SetInformationJobObject(job, windows.JobObjectExtendedLimitInformation, uintptr(unsafe.Pointer(&info)), uint32(unsafe.Sizeof(info)))
	if err != nil {
		_ = windows.CloseHandle(job)
		return 0, err
	}
	return job, nil
}

func jobActive(job windows.Handle) (uint32, error) {
	// JOBOBJECT_BASIC_ACCOUNTING_INFORMATION 的固定 Windows ABI。
	var info struct {
		TotalUser, TotalKernel, PeriodUser, PeriodKernel                 int64
		PageFaults, TotalProcesses, ActiveProcesses, TerminatedProcesses uint32
	}
	err := windows.QueryInformationJobObject(job, windows.JobObjectBasicAccountingInformation, uintptr(unsafe.Pointer(&info)), uint32(unsafe.Sizeof(info)), nil)
	return info.ActiveProcesses, err
}

func environmentBlock(env []string) ([]uint16, error) {
	items := append([]string(nil), env...)
	sort.SliceStable(items, func(i, j int) bool { return strings.ToUpper(items[i]) < strings.ToUpper(items[j]) })
	var result []uint16
	for _, entry := range items {
		if !strings.Contains(entry, "=") {
			return nil, errors.New("invalid terminal environment")
		}
		text, err := windows.UTF16FromString(entry)
		if err != nil {
			return nil, err
		}
		result = append(result, text...)
	}
	if len(result) == 0 {
		result = append(result, 0)
	}
	return append(result, 0), nil
}
