//go:build windows

// [INPUT]: 依赖真实 WinPTY DLL/agent、模拟不握手的 agent、Job 进程表和线程控制。
// [OUTPUT]: 验证原生启动失败、agent 停顿和在途 resize 均在关闭预算内回收。
// [POS]: Windows 故障探针；只暂停当前测试 Job 中的 agent，不操作用户进程。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package pty

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

// 重命名后的测试程序只充当不握手的 agent；在 testing 解析 WinPTY 参数前进入。
func init() {
	file := os.Getenv("MONKEYAI_TEST_STALLED_AGENT_FILE")
	if file == "" || !strings.EqualFold(filepath.Base(os.Args[0]), "winpty-agent.exe") {
		return
	}
	if os.WriteFile(file, []byte(strconv.Itoa(os.Getpid())), 0600) != nil {
		os.Exit(91)
	}
	time.Sleep(30 * time.Second)
	os.Exit(92)
}

func TestWinPTYStartupTimeoutReapsAnAgentThatNeverHandshakes(t *testing.T) {
	directory := os.Getenv("MONKEYAI_TEST_WINPTY_DIR")
	if directory == "" {
		if New("").Name() == "winpty" || os.Getenv("MONKEYAI_TEST_WINPTY_REQUIRED") == "1" {
			t.Fatal("required WinPTY resources missing")
		}
		t.Skip("WinPTY startup fault probe requires locked resources")
	}
	root := cleanupRetryingDir(t)
	program, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	for name, source := range map[string]string{"winpty.dll": filepath.Join(directory, "winpty.dll"), "winpty-agent.exe": program} {
		data, err := os.ReadFile(source)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(root, name), data, 0700); err != nil {
			t.Fatal(err)
		}
	}
	pidFile := filepath.Join(root, "agent.pid")
	t.Setenv("MONKEYAI_TEST_STALLED_AGENT_FILE", pidFile)
	backend := &winPTYBackend{directory: root}
	started := time.Now()
	ctx, cancel := context.WithTimeout(t.Context(), CloseTimeout)
	defer cancel()
	p, startErr := backend.Start(ctx, Config{Shell: program, Cwd: root, Env: os.Environ(), Size: Size{80, 24}})
	if p != nil {
		t.Cleanup(func() {
			cleanup, cancel := context.WithTimeout(context.Background(), CloseTimeout)
			defer cancel()
			_ = p.Close(cleanup)
		})
	}
	elapsed := time.Since(started)
	data, err := os.ReadFile(pidFile)
	if err != nil {
		t.Fatalf("stalled agent was not reached: %v; startup=%v", err, startErr)
	}
	pid, err := strconv.ParseUint(string(data), 10, 32)
	if err != nil {
		t.Fatal(err)
	}
	handle, openErr := windows.OpenProcess(windows.SYNCHRONIZE|windows.PROCESS_TERMINATE, false, uint32(pid))
	if openErr == nil {
		defer windows.CloseHandle(handle)
		// TerminateJobObject 只设置终止标志，进程对象 signaled 是异步的：零超时检查会撞上这段延迟。
		// 给一个远小于 CloseTimeout 的预算，仍能在 agent 真的没被杀掉时失败。
		state, err := windows.WaitForSingleObject(handle, 2000)
		if err != nil || state != windows.WAIT_OBJECT_0 {
			_ = windows.TerminateProcess(handle, 1)
			_, _ = windows.WaitForSingleObject(handle, 3000)
			t.Fatalf("startup timeout left a live agent: state=%d err=%v startup=%v", state, err, startErr)
		}
	} else if openErr != windows.ERROR_INVALID_PARAMETER {
		t.Fatal(openErr)
	}
	if startErr == nil || elapsed > CloseTimeout {
		t.Fatalf("native startup budget: %v, %v", elapsed, startErr)
	}
}

// cleanupRetryingDir 返回一个在测试结束时带重试删除的临时目录。
// 进程终止后 Windows 还要释放被映射的 DLL，testing.TempDir 的 RemoveAll 抢在释放前
// 会报 `unlinkat ...winpty.dll: Access is denied`，把已经通过的用例拖成失败。
func cleanupRetryingDir(t *testing.T) string {
	t.Helper()
	directory, err := os.MkdirTemp("", "monkeyai-winpty-fault-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		deadline := time.Now().Add(10 * time.Second)
		for {
			err := os.RemoveAll(directory)
			if err == nil || time.Now().After(deadline) {
				if err != nil {
					t.Logf("could not remove %s: %v", directory, err)
				}
				return
			}
			time.Sleep(100 * time.Millisecond)
		}
	})
	return directory
}

func jobProcesses(t *testing.T, job windows.Handle) []uint32 {
	t.Helper()
	var list struct {
		Assigned, Count uint32
		IDs             [16]uintptr
	}
	if err := windows.QueryInformationJobObject(job, windows.JobObjectBasicProcessIdList, uintptr(unsafe.Pointer(&list)), uint32(unsafe.Sizeof(list)), nil); err != nil {
		t.Fatal(err)
	}
	if list.Count > uint32(len(list.IDs)) {
		t.Fatal("unexpected test Job size")
	}
	ids := make([]uint32, list.Count)
	for index := range ids {
		ids[index] = uint32(list.IDs[index])
	}
	return ids
}

func suspendProcessThreads(t *testing.T, pid uint32) {
	t.Helper()
	snapshot, err := windows.CreateToolhelp32Snapshot(windows.TH32CS_SNAPTHREAD, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer windows.CloseHandle(snapshot)
	suspend := windows.NewLazySystemDLL("kernel32.dll").NewProc("SuspendThread")
	if err := suspend.Find(); err != nil {
		t.Fatal(err)
	}
	entry := windows.ThreadEntry32{Size: uint32(unsafe.Sizeof(windows.ThreadEntry32{}))}
	count := 0
	for err := windows.Thread32First(snapshot, &entry); err == nil; err = windows.Thread32Next(snapshot, &entry) {
		if entry.OwnerProcessID != pid {
			continue
		}
		thread, err := windows.OpenThread(windows.THREAD_SUSPEND_RESUME, false, entry.ThreadID)
		if err != nil {
			t.Fatal(err)
		}
		value, _, err := suspend.Call(uintptr(thread))
		if uint32(value) == ^uint32(0) {
			windows.CloseHandle(thread)
			t.Fatal(err)
		}
		count++
		t.Cleanup(func() { _, _ = windows.ResumeThread(thread); _ = windows.CloseHandle(thread) })
	}
	if count == 0 {
		t.Fatal("test did not suspend any agent thread")
	}
}

func TestWinPTYUnresponsiveAgentDoesNotBlockCloseOrResizeCleanup(t *testing.T) {
	ran := false
	for _, backend := range windowsBackends(t) {
		if backend.Name() != "winpty" {
			continue
		}
		ran = true
		for _, resize := range []bool{false, true} {
			t.Run(fmt.Sprintf("resize=%v", resize), func(t *testing.T) {
				p := startWindowsHelper(t, backend, "interactive").(*windowsProcess)
				readOutput(t, p).until("READY")
				root, err := windows.GetProcessId(p.process)
				if err != nil {
					t.Fatal(err)
				}
				var agent uint32
				for _, pid := range jobProcesses(t, p.job) {
					if pid != root {
						if agent != 0 {
							t.Fatal("unexpected extra process in agent probe")
						}
						agent = pid
					}
				}
				if agent == 0 {
					t.Fatal("agent did not join the terminal Job")
				}
				handle, err := windows.OpenProcess(windows.SYNCHRONIZE, false, agent)
				if err != nil {
					t.Fatal(err)
				}
				defer windows.CloseHandle(handle)
				suspendProcessThreads(t, agent)
				resized := make(chan error, 1)
				if resize {
					go func() { resized <- p.Resize(Size{Cols: 101, Rows: 37}) }()
					select {
					case err := <-resized:
						t.Fatalf("resize did not reach the stalled agent: %v", err)
					case <-time.After(50 * time.Millisecond):
					}
				}
				started := time.Now()
				ctx, cancel := context.WithTimeout(t.Context(), CloseTimeout)
				defer cancel()
				if err := p.Close(ctx); err != nil {
					t.Fatalf("stalled agent cleanup: %v", err)
				}
				if time.Since(started) > CloseTimeout {
					t.Fatal("cleanup exceeded native budget")
				}
				// 同 TestWinPTYStartupTimeoutReapsAnAgentThatNeverHandshakes：终止是异步的，
				// 零超时会偶发读到 WAIT_TIMEOUT，用有界预算区分「内核还在收尾」与「真的没杀」。
				if result, err := windows.WaitForSingleObject(handle, 2000); err != nil || result != windows.WAIT_OBJECT_0 {
					t.Fatalf("agent survived cleanup: %d %v", result, err)
				}
				if resize {
					select {
					case err := <-resized:
						if err == nil {
							t.Fatal("stalled resize unexpectedly succeeded")
						}
					case <-time.After(250 * time.Millisecond):
						t.Fatal("cleanup returned with a native call still active")
					}
				}
			})
		}
	}
	if !ran {
		t.Skip("WinPTY resources not requested; forced WinPTY CI executes this probe")
	}
}
