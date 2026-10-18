//go:build windows

// [INPUT]: 依赖隔离的测试子进程、Windows Job、真实 PTY 后端和进程句柄。
// [OUTPUT]: 验证宿主异常退出后的子进程回收，以及既有 Job 中的启动行为。
// [POS]: Windows 生命周期探针；Win7 明确拒绝嵌套 Job，不放宽回收要求。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package pty

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"os/exec"
	"testing"
	"time"

	"golang.org/x/sys/windows"
)

type ownerProbeResult struct {
	Rejected bool     `json:"rejected"`
	PIDs     []uint32 `json:"pids"`
}

// 父测试先把 helper 放入指定 Job，再允许它进入真实后端。
func TestWindowsTerminalOwnerHelper(t *testing.T) {
	mode := os.Getenv("MONKEYAI_TEST_TERMINAL_OWNER")
	if mode == "" {
		return
	}
	var gate [1]byte
	if _, err := io.ReadFull(os.Stdin, gate[:]); err != nil {
		t.Fatal(err)
	}
	var backend Backend = conPTYBackend{}
	if os.Getenv("MONKEYAI_TEST_TERMINAL_BACKEND") == "winpty" {
		backend = &winPTYBackend{directory: os.Getenv("MONKEYAI_TEST_WINPTY_DIR")}
	}
	program, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	p, startErr := backend.Start(t.Context(), Config{
		Shell: program, Args: []string{"-test.run=^TestWindowsTerminalHelper$"}, Cwd: t.TempDir(),
		Env: append(os.Environ(), "MONKEYAI_TEST_TERMINAL_HELPER=tree"), Size: Size{80, 24},
	})
	if p != nil {
		t.Cleanup(func() {
			ctx, cancel := context.WithTimeout(context.Background(), CloseTimeout)
			defer cancel()
			if err := p.Close(ctx); err != nil {
				t.Errorf("cleanup: %v", err)
			}
		})
	}
	version := windows.RtlGetVersion()
	if mode == "job" && version.MajorVersion == 6 && version.MinorVersion <= 1 {
		if !errors.Is(startErr, windows.ERROR_ACCESS_DENIED) || p != nil {
			t.Fatalf("Win7 nested Job must fail with confirmed cleanup: process=%v error=%v", p != nil, startErr)
		}
		_ = json.NewEncoder(os.Stdout).Encode(ownerProbeResult{Rejected: true})
		return
	}
	if startErr != nil {
		t.Fatal(startErr)
	}
	readOutput(t, p).until("CHILD:")
	pids := jobProcesses(t, p.(*windowsProcess).job)
	if len(pids) < 2 {
		t.Fatalf("missing shell child: %v", pids)
	}
	if mode == "job" {
		ctx, cancel := context.WithTimeout(t.Context(), CloseTimeout)
		defer cancel()
		if err := p.Close(ctx); err != nil {
			t.Fatal(err)
		}
	}
	if err := json.NewEncoder(os.Stdout).Encode(ownerProbeResult{PIDs: pids}); err != nil {
		t.Fatal(err)
	}
	if mode == "crash" {
		// 必须由父测试杀掉持有 Job 句柄的进程，不能用正常 Close 冒充崩溃。
		time.Sleep(30 * time.Second)
		t.Fatal("owner was not terminated")
	}
}

func TestWindowsOwnerCrashAndExistingJob(t *testing.T) {
	for _, backend := range windowsBackends(t) {
		for _, mode := range []string{"crash", "job"} {
			t.Run(backend.Name()+"/"+mode, func(t *testing.T) {
				program, err := os.Executable()
				if err != nil {
					t.Fatal(err)
				}
				ctx, cancel := context.WithTimeout(t.Context(), 12*time.Second)
				defer cancel()
				command := exec.CommandContext(ctx, program, "-test.run=^TestWindowsTerminalOwnerHelper$")
				command.Env = append(os.Environ(), "MONKEYAI_TEST_TERMINAL_OWNER="+mode, "MONKEYAI_TEST_TERMINAL_BACKEND="+backend.Name())
				command.Stderr = os.Stderr
				input, err := command.StdinPipe()
				if err != nil {
					t.Fatal(err)
				}
				output, err := command.StdoutPipe()
				if err != nil {
					t.Fatal(err)
				}
				if err := command.Start(); err != nil {
					t.Fatal(err)
				}
				waited := false
				t.Cleanup(func() {
					_ = input.Close()
					if !waited {
						_ = command.Process.Kill()
						_ = command.Wait()
					}
				})
				var outer windows.Handle
				if mode == "job" {
					outer, err = newKillJob()
					if err != nil {
						t.Fatal(err)
					}
					t.Cleanup(func() { _ = windows.TerminateJobObject(outer, 1); _ = windows.CloseHandle(outer) })
					handle, err := windows.OpenProcess(windows.PROCESS_SET_QUOTA|windows.PROCESS_TERMINATE, false, uint32(command.Process.Pid))
					if err != nil {
						t.Fatal(err)
					}
					err = windows.AssignProcessToJobObject(outer, handle)
					_ = windows.CloseHandle(handle)
					if err != nil {
						t.Fatalf("probe could not establish the parent Job: %v", err)
					}
				}
				if _, err := input.Write([]byte{1}); err != nil {
					t.Fatal(err)
				}
				line, err := bufio.NewReader(output).ReadBytes('\n')
				if err != nil {
					t.Fatalf("owner did not become ready: %q %v", line, err)
				}
				var result ownerProbeResult
				if err := json.Unmarshal(line, &result); err != nil {
					t.Fatalf("owner result: %q %v", line, err)
				}
				if mode == "job" {
					err := command.Wait()
					waited = true
					if err != nil {
						t.Fatal(err)
					}
					if active, err := jobActive(outer); err != nil || active != 0 {
						t.Fatalf("parent Job retained children: %d %v", active, err)
					}
					t.Logf("parent Job: rejected=%v", result.Rejected)
					return
				}
				handles := make([]windows.Handle, 0, len(result.PIDs))
				t.Cleanup(func() {
					for _, handle := range handles {
						_ = windows.TerminateProcess(handle, 1)
						_, _ = windows.WaitForSingleObject(handle, 3000)
						_ = windows.CloseHandle(handle)
					}
				})
				for _, pid := range result.PIDs {
					handle, err := windows.OpenProcess(windows.SYNCHRONIZE|windows.PROCESS_TERMINATE, false, pid)
					if err != nil {
						t.Fatal(err)
					}
					handles = append(handles, handle)
				}
				if err := command.Process.Kill(); err != nil {
					t.Fatal(err)
				}
				_ = command.Wait()
				waited = true
				deadline := time.Now().Add(CloseTimeout)
				for _, handle := range handles {
					for {
						state, err := windows.WaitForSingleObject(handle, 0)
						if err != nil {
							t.Fatal(err)
						}
						if state == windows.WAIT_OBJECT_0 {
							break
						}
						if time.Now().After(deadline) {
							t.Fatal("a terminal process survived the owner crash")
						}
						time.Sleep(5 * time.Millisecond)
					}
				}
			})
		}
	}
}
