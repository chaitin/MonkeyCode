//go:build windows

// [INPUT]: 依赖当前测试程序、挂起创建的 Windows 子进程和真实 Job。
// [OUTPUT]: 验证成员列表扩容、退出句柄确认和超过期限后的回收重试。
// [POS]: Job 回收原生回归；终止命令成功或成员计数变化不代替进程退出。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package pty

import (
	"errors"
	"os"
	"os/exec"
	"syscall"
	"testing"
	"time"

	"golang.org/x/sys/windows"
)

func jobChildren(t *testing.T, count int) (windows.Handle, []windows.Handle) {
	t.Helper()
	job, err := newKillJob()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = windows.CloseHandle(job) })
	var handles []windows.Handle
	for range count {
		command := exec.Command(os.Args[0], "-test.run=^TestWindowsTerminalHelper$")
		command.Env = append(os.Environ(), "MONKEYAI_TEST_TERMINAL_HELPER=child")
		command.SysProcAttr = &syscall.SysProcAttr{CreationFlags: windows.CREATE_SUSPENDED}
		if err := command.Start(); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = command.Process.Kill(); _ = command.Wait() })
		handle, err := windows.OpenProcess(windows.SYNCHRONIZE|windows.PROCESS_SET_QUOTA|windows.PROCESS_TERMINATE, false, uint32(command.Process.Pid))
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = windows.CloseHandle(handle) })
		if err := windows.AssignProcessToJobObject(job, handle); err != nil {
			t.Fatal(err)
		}
		handles = append(handles, handle)
	}
	return job, handles
}

func TestJobCleanupConfirmsEveryProcessAfterListGrowth(t *testing.T) {
	job, handles := jobChildren(t, 17)
	ids, err := jobPIDs(job, time.Now().Add(CloseTimeout))
	if err != nil || len(ids) != len(handles) {
		t.Fatalf("incomplete Job snapshot: processes=%d error=%v", len(ids), err)
	}
	var cleanup jobCleanup
	if err := cleanup.stop(job, time.Now().Add(CloseTimeout)); err != nil {
		t.Fatal(err)
	}
	for _, handle := range handles {
		if state, err := windows.WaitForSingleObject(handle, 0); err != nil || state != windows.WAIT_OBJECT_0 {
			t.Fatalf("cleanup returned before process exit: state=%d error=%v", state, err)
		}
	}
}

func TestJobCleanupRetainsUnconfirmedHandlesForRetry(t *testing.T) {
	job, handles := jobChildren(t, 1)
	owned, err := liveJobHandles(job, time.Now().Add(CloseTimeout))
	if err != nil || len(owned) != 1 {
		t.Fatalf("missing process witness: handles=%d error=%v", len(owned), err)
	}
	cleanup := jobCleanup{pending: owned}
	t.Cleanup(func() {
		for _, handle := range cleanup.pending {
			_ = windows.CloseHandle(handle)
		}
	})
	if err := cleanup.stop(job, time.Now().Add(-time.Second)); !errors.Is(err, ErrCleanup) || len(cleanup.pending) != 1 {
		t.Fatalf("unconfirmed handle lost: pending=%d error=%v", len(cleanup.pending), err)
	}
	if err := cleanup.stop(job, time.Now().Add(CloseTimeout)); err != nil || len(cleanup.pending) != 0 {
		t.Fatalf("cleanup retry: pending=%d error=%v", len(cleanup.pending), err)
	}
	if state, err := windows.WaitForSingleObject(handles[0], 0); err != nil || state != windows.WAIT_OBJECT_0 {
		t.Fatalf("retry did not confirm exit: state=%d error=%v", state, err)
	}
}
