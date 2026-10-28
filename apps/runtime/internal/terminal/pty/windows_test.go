//go:build windows

// [INPUT]: 依赖真实 Windows 控制台、当前测试程序及显式提供的 WinPTY 资源。
// [OUTPUT]: 验证两种原生后端、中文 I/O、异步生效的尺寸、退出码、Job 回收与阻塞管道取消。
// [POS]: Windows 执行探针；交叉编译不等同于这些用例已执行。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package pty

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"

	"golang.org/x/sys/windows"
)

func TestWindowsTerminalHelper(t *testing.T) {
	mode := os.Getenv("MONKEYAI_TEST_TERMINAL_HELPER")
	if mode == "" {
		return
	}
	switch mode {
	case "child":
		time.Sleep(30 * time.Second)
	case "tree":
		child := exec.Command(os.Args[0], "-test.run=^TestWindowsTerminalHelper$")
		child.Env = append(os.Environ(), "MONKEYAI_TEST_TERMINAL_HELPER=child")
		if err := child.Start(); err != nil {
			os.Exit(91)
		}
		fmt.Printf("CHILD:%d\n", child.Process.Pid)
		_ = child.Wait()
	case "interactive":
		handle, _ := windows.GetStdHandle(windows.STD_OUTPUT_HANDLE)
		initial, ok := consoleWindowSize(handle)
		if !ok {
			os.Exit(93)
		}
		fmt.Print("READY\n")
		line, err := bufio.NewReader(os.Stdin).ReadString('\n')
		if err != nil {
			os.Exit(92)
		}
		// ResizePseudoConsole 只向 conhost 的信号线程投递尺寸，可能晚于输入线程交付这一行；
		// 轮询到尺寸改变再回答，resize 从未生效时仍会报告初始尺寸。
		size := initial
		for deadline := time.Now().Add(2 * time.Second); size == initial && time.Now().Before(deadline); {
			time.Sleep(10 * time.Millisecond)
			if size, ok = consoleWindowSize(handle); !ok {
				os.Exit(93)
			}
		}
		fmt.Printf("SIZE:%d,%d\nANSWER:%s\n", size.Cols, size.Rows, strings.TrimSpace(line))
		os.Exit(7)
	}
	os.Exit(0)
}

func consoleWindowSize(handle windows.Handle) (Size, bool) {
	var screen windows.ConsoleScreenBufferInfo
	if err := windows.GetConsoleScreenBufferInfo(handle, &screen); err != nil {
		return Size{}, false
	}
	return Size{Cols: int(screen.Window.Right-screen.Window.Left) + 1, Rows: int(screen.Window.Bottom-screen.Window.Top) + 1}, true
}

func windowsBackends(t *testing.T) []Backend {
	t.Helper()
	var backends []Backend
	if New("").Name() == "conpty" {
		backends = append(backends, conPTYBackend{})
	}
	directory := os.Getenv("MONKEYAI_TEST_WINPTY_DIR")
	if directory != "" {
		backends = append(backends, &winPTYBackend{directory: directory})
	} else if New("").Name() == "winpty" || os.Getenv("MONKEYAI_TEST_WINPTY_REQUIRED") == "1" {
		t.Fatal("required WinPTY resources are missing: MONKEYAI_TEST_WINPTY_DIR")
	}
	return backends
}

func startWindowsHelper(t *testing.T, backend Backend, mode string) Process {
	t.Helper()
	if err := backend.Available(); err != nil {
		t.Fatal(err)
	}
	program, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	p, err := backend.Start(context.Background(), Config{
		Shell: program, Args: []string{"-test.run=^TestWindowsTerminalHelper$"}, Cwd: t.TempDir(),
		Env: append(os.Environ(), "MONKEYAI_TEST_TERMINAL_HELPER="+mode), Size: Size{80, 24},
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), CloseTimeout+time.Second)
		defer cancel()
		if err := p.Close(ctx); err != nil {
			t.Errorf("close: %v", err)
		}
	})
	return p
}

func TestWindowsInputResizeAndExit(t *testing.T) {
	for _, backend := range windowsBackends(t) {
		t.Run(backend.Name(), func(t *testing.T) {
			p := startWindowsHelper(t, backend, "interactive")
			output := readOutput(t, p)
			output.until("READY")
			if err := p.Resize(Size{100, 35}); err != nil {
				t.Fatal(err)
			}
			ctx, cancel := context.WithTimeout(context.Background(), time.Second)
			defer cancel()
			if _, err := p.Write(ctx, []byte("你好 terminal\r")); err != nil {
				t.Fatal(err)
			}
			output.until("ANSWER:你好 terminal")
			if !strings.Contains(output.text, "SIZE:100,35") {
				t.Fatalf("resize not applied: %q", output.text)
			}
			if code, err := p.Wait(); code != 7 || err != nil {
				t.Fatalf("exit: %d %v", code, err)
			}
		})
	}
}

func TestWindowsCloseKillsJobChildren(t *testing.T) {
	for _, backend := range windowsBackends(t) {
		t.Run(backend.Name(), func(t *testing.T) {
			p := startWindowsHelper(t, backend, "tree")
			output := readOutput(t, p)
			text := output.until("\n")
			index := strings.Index(text, "CHILD:")
			if index < 0 {
				t.Fatalf("missing child: %q", text)
			}
			var pid uint32
			if _, err := fmt.Sscanf(text[index:], "CHILD:%d", &pid); err != nil {
				t.Fatal(err)
			}
			child, err := windows.OpenProcess(windows.SYNCHRONIZE|windows.PROCESS_QUERY_LIMITED_INFORMATION, false, pid)
			if err != nil {
				t.Fatal(err)
			}
			defer windows.CloseHandle(child)
			if member, err := processInJob(child, p.(*windowsProcess).job); err != nil || !member {
				t.Fatalf("child is not in the terminal Job: member=%v error=%v", member, err)
			}
			ctx, cancel := context.WithTimeout(context.Background(), CloseTimeout+time.Second)
			defer cancel()
			if err := p.Close(ctx); err != nil {
				t.Fatal(err)
			}
			if state, err := windows.WaitForSingleObject(child, 0); err != nil || state != windows.WAIT_OBJECT_0 {
				t.Fatalf("child survived: %d %v", state, err)
			}
		})
	}
}

func TestWindowsPipeWriteCancellation(t *testing.T) {
	input, peer, err := conPTYStream(true)
	if err != nil {
		t.Fatal(err)
	}
	defer input.Close()
	defer windows.CloseHandle(peer)
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	start := time.Now()
	_, err = input.Write(ctx, bytes.Repeat([]byte("a"), 1024*1024))
	if !errors.Is(err, context.DeadlineExceeded) || time.Since(start) > time.Second {
		t.Fatalf("blocked write: %v", err)
	}
	input.mu.Lock()
	closed := input.closing
	input.mu.Unlock()
	if closed {
		t.Fatal("cancelled write closed the input pipe")
	}
}
