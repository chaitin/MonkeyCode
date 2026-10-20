//go:build windows

// [INPUT]: 依赖动态 ConPTY API、同步控制台管道与挂起创建的 Windows 进程。
// [OUTPUT]: 提供 ConPTY 后端；低于 build 18309 报告不可用，清空子进程标准句柄，恢复子进程前绑定 kill-on-close Job。
// [POS]: 现代 Windows 平台适配；不在加载包时解析 ConPTY，不替 Win7 选择后端。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package pty

import (
	"context"
	"errors"
	"fmt"
	"runtime"
	"unsafe"

	"golang.org/x/sys/windows"
)

type conPTYBackend struct{}

// node-pty 与 VS Code 同样只从 build 18309 起启用 ConPTY；1809 的实现存在输出、尺寸与关闭挂起缺陷。
const minConPTYBuild = 18309

func (conPTYBackend) Name() string { return "conpty" }
func (conPTYBackend) Available() error {
	if version := windows.RtlGetVersion(); version.BuildNumber < minConPTYBuild {
		return fmt.Errorf("%w: windows build %d is older than %d", ErrUnavailable, version.BuildNumber, minConPTYBuild)
	}
	dll := windows.NewLazySystemDLL("kernel32.dll")
	for _, name := range []string{"CreatePseudoConsole", "ResizePseudoConsole", "ClosePseudoConsole"} {
		if err := dll.NewProc(name).Find(); err != nil {
			return errors.Join(ErrUnavailable, err)
		}
	}
	return nil
}

func (b conPTYBackend) Start(ctx context.Context, cfg Config) (result Process, err error) {
	if err = ctx.Err(); err != nil {
		return nil, err
	}
	if err = cfg.validate(); err != nil {
		return nil, err
	}
	if err = b.Available(); err != nil {
		return nil, err
	}
	p := newWindowsProcess()
	defer func() {
		p.seal()
		if err == nil {
			err = ctx.Err()
		}
		if err != nil {
			result, err = abortStart(p, err)
		} else {
			result = p
		}
	}()
	if p.job, err = newKillJob(); err != nil {
		return nil, err
	}
	var inputPeer, outputPeer windows.Handle
	if p.input, inputPeer, err = conPTYStream(true); err != nil {
		return nil, err
	}
	defer windows.CloseHandle(inputPeer)
	if p.output, outputPeer, err = conPTYStream(false); err != nil {
		return nil, err
	}
	defer windows.CloseHandle(outputPeer)
	var console windows.Handle
	p.release = func() {
		if console != 0 {
			windows.ClosePseudoConsole(console)
		}
	}
	p.resize = func(size Size) error {
		return windows.ResizePseudoConsole(console, windows.Coord{X: int16(size.Cols), Y: int16(size.Rows)})
	}
	if err = windows.CreatePseudoConsole(windows.Coord{X: int16(cfg.Size.Cols), Y: int16(cfg.Size.Rows)}, inputPeer, outputPeer, 0, &console); err != nil {
		return nil, err
	}
	attributes, err := windows.NewProcThreadAttributeList(1)
	if err != nil {
		return nil, err
	}
	defer attributes.Delete()
	// 此属性要求 HPCON 的句柄值，不是 Go 指针，也不是句柄变量的地址。
	update := windows.NewLazySystemDLL("kernel32.dll").NewProc("UpdateProcThreadAttribute")
	ok, _, updateErr := update.Call(uintptr(unsafe.Pointer(attributes.List())), 0, windows.PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE, uintptr(console), unsafe.Sizeof(console), 0, 0)
	if ok == 0 {
		return nil, updateErr
	}
	app, err := windows.UTF16PtrFromString(cfg.Shell)
	if err != nil {
		return nil, err
	}
	command, err := windows.UTF16PtrFromString(windows.ComposeCommandLine(append([]string{cfg.Shell}, cfg.Args...)))
	if err != nil {
		return nil, err
	}
	cwd, err := windows.UTF16PtrFromString(cfg.Cwd)
	if err != nil {
		return nil, err
	}
	env, err := environmentBlock(cfg.Env)
	if err != nil {
		return nil, err
	}
	startup := windows.StartupInfoEx{}
	startup.Cb = uint32(unsafe.Sizeof(startup))
	startup.ProcThreadAttributeList = attributes.List()
	// 不声明此标志时，Windows 会把 runtime 自己的非控制台标准句柄（桌面端传入的 stdio 管道）复制给 shell，
	// shell 的输出随之绕过伪控制台写进 runtime 的 stdout。三个句柄留空，子进程只能取得伪控制台的句柄。
	startup.Flags = windows.STARTF_USESTDHANDLES
	var pi windows.ProcessInformation
	err = windows.CreateProcess(app, command, nil, nil, false, windows.EXTENDED_STARTUPINFO_PRESENT|windows.CREATE_UNICODE_ENVIRONMENT|windows.CREATE_SUSPENDED, &env[0], cwd, &startup.StartupInfo, &pi)
	runtime.KeepAlive(env)
	if err != nil {
		return nil, err
	}
	p.process = pi.Process
	defer windows.CloseHandle(pi.Thread)
	if err = windows.AssignProcessToJobObject(p.job, pi.Process); err != nil {
		return nil, err
	}
	if err = ctx.Err(); err != nil {
		return nil, err
	}
	if _, err = windows.ResumeThread(pi.Thread); err != nil {
		return nil, err
	}
	return p, nil
}
