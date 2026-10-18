//go:build windows

// [INPUT]: 依赖 WinPTY 资源路径、父进程 ID、进程创建时间和受控启动串行器。
// [OUTPUT]: 追踪原生 open 尚未返回句柄时创建的 agent，确认回收后解除启动保护。
// [POS]: WinPTY 的部分启动边界；仅匹配本进程、指定映像和本次新建实例。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package pty

import (
	"context"
	"errors"
	"path/filepath"
	"strings"
	"sync"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

// 同一进程的不同 Backend 也共用保护，避免失败清理误认另一个并发启动。
var winPTYStarting = make(chan struct{}, 1)

type startupProcess struct {
	pid     uint32
	created windows.Filetime
	handle  windows.Handle
}

type winPTYStartup struct {
	image   string
	before  map[uint32]windows.Filetime
	exclude uint32
	once    sync.Once
}

func guardWinPTYStartup(ctx context.Context, directory string) (*winPTYStartup, error) {
	select {
	case winPTYStarting <- struct{}{}:
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	image, err := filepath.EvalSymlinks(filepath.Join(directory, "winpty-agent.exe"))
	if err != nil {
		<-winPTYStarting
		return nil, err
	}
	guard := &winPTYStartup{image: executablePathKey(image), before: map[uint32]windows.Filetime{}}
	processes, err := guard.processes(false)
	if err != nil {
		guard.unlock()
		return nil, err
	}
	for _, process := range processes {
		guard.before[process.pid] = process.created
		_ = windows.CloseHandle(process.handle)
	}
	return guard, nil
}

func executablePathKey(path string) string {
	path = filepath.Clean(path)
	if strings.HasPrefix(path, `\\?\UNC\`) {
		path = `\\` + path[len(`\\?\UNC\`):]
	} else {
		path = strings.TrimPrefix(path, `\\?\`)
	}
	return strings.ToLower(path)
}

func (g *winPTYStartup) unlock() { g.once.Do(func() { <-winPTYStarting }) }

func (g *winPTYStartup) processes(terminate bool) (result []startupProcess, resultErr error) {
	snapshot, err := windows.CreateToolhelp32Snapshot(windows.TH32CS_SNAPPROCESS, 0)
	if err != nil {
		return nil, err
	}
	defer windows.CloseHandle(snapshot)
	defer func() {
		if resultErr != nil {
			for _, process := range result {
				_ = windows.CloseHandle(process.handle)
			}
			result = nil
		}
	}()
	entry := windows.ProcessEntry32{Size: uint32(unsafe.Sizeof(windows.ProcessEntry32{}))}
	parent := windows.GetCurrentProcessId()
	for err = windows.Process32First(snapshot, &entry); err == nil; err = windows.Process32Next(snapshot, &entry) {
		if entry.ParentProcessID != parent || !strings.EqualFold(windows.UTF16ToString(entry.ExeFile[:]), "winpty-agent.exe") {
			continue
		}
		access := uint32(windows.PROCESS_QUERY_INFORMATION | windows.SYNCHRONIZE)
		if terminate {
			access |= windows.PROCESS_TERMINATE
		}
		handle, err := windows.OpenProcess(access, false, entry.ProcessID)
		if err == windows.ERROR_INVALID_PARAMETER {
			continue
		}
		if err != nil {
			return result, err
		}
		// 快照中的 PID 可能已经复用；用稳定进程句柄再次确认父进程。
		var basic windows.PROCESS_BASIC_INFORMATION
		if err := windows.NtQueryInformationProcess(handle, windows.ProcessBasicInformation, unsafe.Pointer(&basic), uint32(unsafe.Sizeof(basic)), nil); err != nil {
			_ = windows.CloseHandle(handle)
			return result, err
		}
		if basic.InheritedFromUniqueProcessId != uintptr(parent) {
			_ = windows.CloseHandle(handle)
			continue
		}
		var created, exit, kernel, user windows.Filetime
		if err := windows.GetProcessTimes(handle, &created, &exit, &kernel, &user); err != nil {
			_ = windows.CloseHandle(handle)
			return result, err
		}
		buffer := make([]uint16, 32768)
		length := uint32(len(buffer))
		if err := windows.QueryFullProcessImageName(handle, 0, &buffer[0], &length); err != nil {
			_ = windows.CloseHandle(handle)
			return result, err
		}
		image, err := filepath.EvalSymlinks(windows.UTF16ToString(buffer[:length]))
		if err != nil {
			_ = windows.CloseHandle(handle)
			return result, err
		}
		if executablePathKey(image) != g.image {
			_ = windows.CloseHandle(handle)
			continue
		}
		result = append(result, startupProcess{pid: entry.ProcessID, created: created, handle: handle})
	}
	if err != windows.ERROR_NO_MORE_FILES {
		return result, err
	}
	return result, nil
}

// cleanup 保留保护直到所有本次未知 agent 都已退出；失败交回 Process 继续重试。
func (g *winPTYStartup) cleanup(ctx context.Context) error {
	processes, err := g.processes(true)
	if err != nil {
		return errors.Join(ErrCleanup, err)
	}
	defer func() {
		for _, process := range processes {
			_ = windows.CloseHandle(process.handle)
		}
	}()
	for _, process := range processes {
		if process.pid == g.exclude {
			continue
		}
		if previous, ok := g.before[process.pid]; ok && previous == process.created {
			continue
		}
		if state, err := windows.WaitForSingleObject(process.handle, 0); err != nil {
			return errors.Join(ErrCleanup, err)
		} else if state == windows.WAIT_OBJECT_0 {
			continue
		}
		if err := windows.TerminateProcess(process.handle, 1); err != nil {
			return errors.Join(ErrCleanup, err)
		}
		for {
			if state, err := windows.WaitForSingleObject(process.handle, 0); err != nil {
				return errors.Join(ErrCleanup, err)
			} else if state == windows.WAIT_OBJECT_0 {
				break
			}
			select {
			case <-ctx.Done():
				return errors.Join(ErrCleanup, ctx.Err())
			case <-time.After(5 * time.Millisecond):
			}
		}
	}
	g.unlock()
	return nil
}
