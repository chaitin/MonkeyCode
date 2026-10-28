//go:build windows

// [INPUT]: 依赖 Windows Job 成员列表、进程句柄和统一回收期限。
// [OUTPUT]: 创建 kill-on-close Job；逐个终止并确认成员退出，失败时保留未确认句柄供重试。
// [POS]: Windows PTY 的 Job 回收边界；PID 只用于取得句柄，终止前复核 Job 归属。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package pty

import (
	"errors"
	"fmt"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

var isProcessInJob = windows.NewLazySystemDLL("kernel32.dll").NewProc("IsProcessInJob")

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

func processInJob(process, job windows.Handle) (bool, error) {
	var member int32
	ok, _, err := isProcessInJob.Call(uintptr(process), uintptr(job), uintptr(unsafe.Pointer(&member)))
	if ok == 0 {
		return false, fmt.Errorf("IsProcessInJob: %w", err)
	}
	return member != 0, nil
}

// 统计只供诊断与测试，不能代替进程句柄的退出信号。
func jobActive(job windows.Handle) (uint32, error) {
	var info struct {
		TotalUser, TotalKernel, PeriodUser, PeriodKernel                 int64
		PageFaults, TotalProcesses, ActiveProcesses, TerminatedProcesses uint32
	}
	err := windows.QueryInformationJobObject(job, windows.JobObjectBasicAccountingInformation, uintptr(unsafe.Pointer(&info)), uint32(unsafe.Sizeof(info)), nil)
	return info.ActiveProcesses, err
}

func jobPIDs(job windows.Handle, deadline time.Time) ([]uint32, error) {
	// JOBOBJECT_BASIC_PROCESS_ID_LIST：两个 DWORD 头部，后接 ULONG_PTR 数组。
	const word = int(unsafe.Sizeof(uintptr(0)))
	const headerWords = 8 / word
	for capacity := 16; ; {
		if !time.Now().Before(deadline) {
			return nil, ErrCleanup
		}
		buffer := make([]uintptr, headerWords+capacity)
		header := (*struct{ assigned, count uint32 })(unsafe.Pointer(&buffer[0]))
		err := windows.QueryInformationJobObject(job, windows.JobObjectBasicProcessIdList, uintptr(unsafe.Pointer(&buffer[0])), uint32(len(buffer)*word), nil)
		if errors.Is(err, windows.ERROR_MORE_DATA) {
			capacity = max(capacity*2, int(header.assigned))
			continue
		}
		if err != nil {
			return nil, err
		}
		if header.count > uint32(capacity) {
			return nil, ErrCleanup
		}
		ids := make([]uint32, header.count)
		for i := range ids {
			ids[i] = uint32(buffer[headerWords+i])
		}
		return ids, nil
	}
}

func liveJobHandles(job windows.Handle, deadline time.Time) (handles []windows.Handle, err error) {
	ids, err := jobPIDs(job, deadline)
	if err != nil {
		return nil, err
	}
	defer func() {
		if err != nil {
			for _, handle := range handles {
				_ = windows.CloseHandle(handle)
			}
			handles = nil
		}
	}()
	for _, id := range ids {
		if !time.Now().Before(deadline) {
			return handles, ErrCleanup
		}
		handle, openErr := windows.OpenProcess(windows.SYNCHRONIZE|windows.PROCESS_TERMINATE|windows.PROCESS_QUERY_LIMITED_INFORMATION, false, id)
		if errors.Is(openErr, windows.ERROR_INVALID_PARAMETER) {
			continue // 枚举后已退出。
		}
		if openErr != nil {
			return handles, fmt.Errorf("open Job member %d: %w", id, openErr)
		}
		member, memberErr := processInJob(handle, job)
		if memberErr != nil || !member {
			_ = windows.CloseHandle(handle)
			if memberErr != nil {
				return handles, fmt.Errorf("query Job member %d: %w", id, memberErr)
			}
			continue // PID 已复用，不碰 Job 外的进程。
		}
		state, waitErr := windows.WaitForSingleObject(handle, 0)
		if waitErr != nil || state == windows.WAIT_OBJECT_0 {
			_ = windows.CloseHandle(handle)
			if waitErr != nil {
				return handles, waitErr
			}
			continue
		}
		handles = append(handles, handle)
	}
	return handles, nil
}

// closeTracker 保证串行调用；超时后继续持有未确认退出的句柄。
type jobCleanup struct{ pending []windows.Handle }

func (c *jobCleanup) stop(job windows.Handle, deadline time.Time) error {
	if job == 0 {
		return ErrCleanup // 空 Job 在查询 API 中表示当前进程所属 Job，不能用作回收目标。
	}
	for {
		if len(c.pending) == 0 {
			handles, err := liveJobHandles(job, deadline)
			if err != nil {
				return err
			}
			if len(handles) == 0 {
				return nil
			}
			c.pending = handles
		}
		// 先取得整批句柄再发终止请求，避免 Job 提前移除成员后失去退出依据。
		var terminateErr error
		for _, handle := range c.pending {
			if !time.Now().Before(deadline) {
				return errors.Join(ErrCleanup, terminateErr)
			}
			state, err := windows.WaitForSingleObject(handle, 0)
			if err != nil {
				terminateErr = errors.Join(terminateErr, err)
				continue
			}
			if state != windows.WAIT_OBJECT_0 {
				if err := windows.TerminateProcess(handle, 1); err != nil {
					// 进程可能已在退出；是否成功以随后的句柄等待为准。
					terminateErr = errors.Join(terminateErr, err)
				}
			}
		}
		for len(c.pending) > 0 {
			remaining := time.Until(deadline)
			if remaining <= 0 {
				return errors.Join(ErrCleanup, terminateErr)
			}
			handle := c.pending[0]
			state, err := windows.WaitForSingleObject(handle, uint32((remaining+time.Millisecond-1)/time.Millisecond))
			if err != nil || state != windows.WAIT_OBJECT_0 {
				return errors.Join(ErrCleanup, terminateErr, err)
			}
			_ = windows.CloseHandle(handle)
			c.pending = c.pending[1:]
		}
		// 再枚举一次，覆盖前一批进程在收到终止请求之前创建的子进程。
	}
}
