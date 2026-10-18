//go:build windows

// [INPUT]: 依赖随包的 WinPTY C ABI、受限 DLL 路径、Windows Job 与可取消命名管道。
// [OUTPUT]: 提供无 cgo 的 WinPTY 后端；agent 绑定 Job 后才创建用户 shell。
// [POS]: Win7 执行适配；与 Electron 和 Node ABI 无关，兼容资源仍由发行流程校验。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package pty

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

// 启动与控制 RPC 共用原生超时；关闭另通过 Job 终止 agent 打断在途调用。
const winPTYAgentTimeoutMS = 1000

type winPTYAPI struct {
	module                                           windows.Handle
	configNew, configFree, configSize, configTimeout uintptr
	open, free, agent, inputName, outputName         uintptr
	spawnConfigNew, spawnConfigFree, spawn, resize   uintptr
	errorCode, errorFree                             uintptr
}

type winPTYBackend struct {
	directory string
	once      sync.Once
	api       winPTYAPI
	err       error
}

func (b *winPTYBackend) Name() string { return "winpty" }
func (b *winPTYBackend) Available() error {
	b.once.Do(func() { b.err = b.load() })
	return b.err
}

func (b *winPTYBackend) load() error {
	if runtime.GOARCH != "amd64" || !filepath.IsAbs(b.directory) {
		return ErrUnavailable
	}
	for _, name := range []string{"winpty.dll", "winpty-agent.exe"} {
		info, err := os.Lstat(filepath.Join(b.directory, name))
		if err != nil {
			return errors.Join(ErrUnavailable, err)
		}
		if !info.Mode().IsRegular() {
			return ErrUnavailable
		}
	}
	// Win7 基础系统未必具有新增的 SEARCH_* 标志。绝对 DLL 路径及其同目录
	// agent 由安装资源白名单提供，WinPTY 的系统依赖使用系统 KnownDLL。
	module, err := windows.LoadLibraryEx(filepath.Join(b.directory, "winpty.dll"), 0, windows.LOAD_WITH_ALTERED_SEARCH_PATH)
	if err != nil {
		return errors.Join(ErrUnavailable, err)
	}
	b.api.module = module
	functions := []struct {
		name string
		out  *uintptr
	}{
		{"winpty_config_new", &b.api.configNew}, {"winpty_config_free", &b.api.configFree},
		{"winpty_config_set_initial_size", &b.api.configSize}, {"winpty_config_set_agent_timeout", &b.api.configTimeout},
		{"winpty_open", &b.api.open}, {"winpty_free", &b.api.free}, {"winpty_agent_process", &b.api.agent},
		{"winpty_conin_name", &b.api.inputName}, {"winpty_conout_name", &b.api.outputName},
		{"winpty_spawn_config_new", &b.api.spawnConfigNew}, {"winpty_spawn_config_free", &b.api.spawnConfigFree},
		{"winpty_spawn", &b.api.spawn}, {"winpty_set_size", &b.api.resize},
		{"winpty_error_code", &b.api.errorCode}, {"winpty_error_free", &b.api.errorFree},
	}
	for _, fn := range functions {
		*fn.out, err = windows.GetProcAddress(module, fn.name)
		if err != nil {
			_ = windows.FreeLibrary(module)
			return errors.Join(ErrUnavailable, err)
		}
	}
	// 每个 Backend 只加载一次，进程存活期间保留模块，避免在途原生调用失去代码。
	return nil
}

func (a *winPTYAPI) failure(stage string, native uintptr) error {
	var code uintptr
	if native != 0 {
		code, _, _ = syscall.SyscallN(a.errorCode, native)
		syscall.SyscallN(a.errorFree, native)
	}
	return fmt.Errorf("%w: winpty %s (%d)", ErrUnavailable, stage, code)
}

// 返回的名字属于 DLL 的内存。通过系统 API 有界复制，不把原生地址伪装成 Go 指针。
func nativePipeName(address uintptr) (string, error) {
	if address == 0 {
		return "", ErrUnavailable
	}
	var chars []uint16
	for offset := uintptr(0); offset < 1024; offset += 2 {
		var pair [2]byte
		var read uintptr
		if err := windows.ReadProcessMemory(windows.CurrentProcess(), address+offset, &pair[0], 2, &read); err != nil || read != 2 {
			return "", ErrUnavailable
		}
		char := uint16(pair[0]) | uint16(pair[1])<<8
		if char == 0 {
			name := windows.UTF16ToString(chars)
			if !strings.HasPrefix(name, `\\.\pipe\`) {
				return "", ErrUnavailable
			}
			return name, nil
		}
		chars = append(chars, char)
	}
	return "", ErrUnavailable
}

func (b *winPTYBackend) Start(ctx context.Context, cfg Config) (result Process, err error) {
	if err = ctx.Err(); err != nil {
		return nil, err
	}
	if err = cfg.validate(); err != nil {
		return nil, err
	}
	if err = b.Available(); err != nil {
		return nil, err
	}
	a := &b.api
	startup, err := guardWinPTYStartup(ctx, b.directory)
	if err != nil {
		return nil, err
	}
	p := newWindowsProcess()
	p.startupCleanup = startup.cleanup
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
	var nativeError uintptr
	config, _, _ := syscall.SyscallN(a.configNew, 0, uintptr(unsafe.Pointer(&nativeError)))
	if config == 0 {
		return nil, a.failure("config", nativeError)
	}
	defer syscall.SyscallN(a.configFree, config)
	syscall.SyscallN(a.configSize, config, uintptr(cfg.Size.Cols), uintptr(cfg.Size.Rows))
	syscall.SyscallN(a.configTimeout, config, winPTYAgentTimeoutMS)
	wp, _, _ := syscall.SyscallN(a.open, config, uintptr(unsafe.Pointer(&nativeError)))
	if wp == 0 {
		return nil, a.failure("open", nativeError)
	}
	p.release = func() { syscall.SyscallN(a.free, wp) }
	p.resize = func(size Size) error {
		var nativeError uintptr
		ok, _, _ := syscall.SyscallN(a.resize, wp, uintptr(size.Cols), uintptr(size.Rows), uintptr(unsafe.Pointer(&nativeError)))
		if ok == 0 {
			return a.failure("resize", nativeError)
		}
		return nil
	}
	agent, _, _ := syscall.SyscallN(a.agent, wp)
	// DLL 持有原始 agent 句柄；复制一份用于失败启动的等待和强制收尾。
	if err = windows.DuplicateHandle(windows.CurrentProcess(), windows.Handle(agent), windows.CurrentProcess(), &p.process, 0, false, windows.DUPLICATE_SAME_ACCESS); err != nil {
		// 句柄耗尽时保留 DLL 的原句柄，必须在 free 之前等 agent 退出。
		p.process, p.borrowedProcess = windows.Handle(agent), true
		return nil, err
	}
	// Win7 不支持嵌套 Job，失败必须返回；不设置 BREAKAWAY 绕过父 Job。
	if err = windows.AssignProcessToJobObject(p.job, windows.Handle(agent)); err != nil {
		return nil, err
	}
	startup.exclude, err = windows.GetProcessId(windows.Handle(agent))
	if err != nil {
		return nil, err
	}
	cleanupContext, cancelCleanup := context.WithTimeout(ctx, CloseTimeout)
	err = startup.cleanup(cleanupContext)
	cancelCleanup()
	if err != nil {
		return nil, err
	}
	p.startupCleanup = nil
	inputAddress, _, _ := syscall.SyscallN(a.inputName, wp)
	outputAddress, _, _ := syscall.SyscallN(a.outputName, wp)
	inputName, err := nativePipeName(inputAddress)
	if err != nil {
		return nil, err
	}
	outputName, err := nativePipeName(outputAddress)
	if err != nil {
		return nil, err
	}
	if p.input, err = openWindowsPipe(inputName, windows.GENERIC_WRITE); err != nil {
		return nil, err
	}
	if p.output, err = openWindowsPipe(outputName, windows.GENERIC_READ); err != nil {
		return nil, err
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
	const autoShutdownAndExit = 3
	spawnConfig, _, _ := syscall.SyscallN(a.spawnConfigNew, autoShutdownAndExit, uintptr(unsafe.Pointer(app)), uintptr(unsafe.Pointer(command)), uintptr(unsafe.Pointer(cwd)), uintptr(unsafe.Pointer(&env[0])), uintptr(unsafe.Pointer(&nativeError)))
	runtime.KeepAlive(env)
	if spawnConfig == 0 {
		return nil, a.failure("spawn config", nativeError)
	}
	defer syscall.SyscallN(a.spawnConfigFree, spawnConfig)
	if err = ctx.Err(); err != nil {
		return nil, err
	}
	var process windows.Handle
	var createError uint32
	ok, _, _ := syscall.SyscallN(a.spawn, wp, spawnConfig, uintptr(unsafe.Pointer(&process)), 0, uintptr(unsafe.Pointer(&createError)), uintptr(unsafe.Pointer(&nativeError)))
	if ok == 0 {
		return nil, a.failure("spawn", nativeError)
	}
	_ = windows.CloseHandle(p.process)
	p.process = process
	return p, nil
}
