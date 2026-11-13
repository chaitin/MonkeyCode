//go:build darwin || linux

// [INPUT]: 依赖真实 Unix PTY、sh、stty 和受限测试生命周期。
// [OUTPUT]: 验证尺寸与输入输出、启动前确定的轮询读取、退出码、写入取消和关联进程回收。
// [POS]: 平台回归；不用假进程替代控制终端和 OS 阻塞行为。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package pty

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"strings"
	"testing"
	"time"
)

func startShell(t *testing.T, script string) *unixProcess {
	t.Helper()
	return startShellWithBackend(t, New(""), script)
}

func startShellWithBackend(t *testing.T, backend Backend, script string) *unixProcess {
	t.Helper()
	if err := backend.Available(); err != nil {
		t.Fatal(err)
	}
	p, err := backend.Start(context.Background(), Config{
		Shell: "/bin/sh", Args: []string{"-c", script}, Cwd: t.TempDir(),
		Env: []string{"PATH=/usr/bin:/bin", "TERM=xterm-256color"}, Size: Size{80, 24},
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), CloseTimeout+time.Second)
		defer cancel()
		if err := p.Close(ctx); err != nil {
			t.Errorf("cleanup: %v", err)
		}
	})
	return p.(*unixProcess)
}

func TestUnixInputResizeAndExit(t *testing.T) {
	p := startShell(t, `stty -echo; printf 'READY\n'; IFS= read -r line; stty size; printf 'ANSWER:%s\n' "$line"; exit 7`)
	out := readOutput(t, p)
	out.until("READY")
	if err := p.Resize(Size{120, 41}); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	input := []byte("你好 terminal\n")
	if n, err := p.Write(ctx, input); err != nil || n != len(input) {
		t.Fatalf("write: %d %v", n, err)
	}
	out.until("ANSWER:你好 terminal")
	if !strings.Contains(out.text, "41 120") {
		t.Fatalf("PTY size not propagated: %q", out.text)
	}
	if code, err := p.Wait(); code != 7 || err != nil {
		t.Fatalf("exit: %d %v", code, err)
	}
}

// 鸿蒙上 pty master 不会唤醒 netpoll，读取改走直接轮询。这里强制打开同一分支，
// 确认轮询读取仍能拿到输出、正常退出并完成尾部排空。
func TestUnixPolledReadDeliversOutput(t *testing.T) {
	p := startShellWithBackend(t, unixBackend{pollRead: true}, `printf 'POLLED\n'; exit 3`)
	out := readOutput(t, p)
	out.until("POLLED")
	code, err := p.Wait()
	if code != 3 || err != nil {
		t.Fatalf("exit: %d %v", code, err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), CloseTimeout+time.Second)
	defer cancel()
	if err := p.Close(ctx); err != nil {
		t.Fatalf("close: %v", err)
	}
}

func TestUnixBlockedWriteCancellationKeepsProcess(t *testing.T) {
	p := startShell(t, `stty raw -echo; printf 'READY\n'; sleep 30`)
	out := readOutput(t, p)
	out.until("READY")
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	data := bytes.Repeat([]byte("a"), 1024*1024)
	start := time.Now()
	n, err := p.Write(ctx, data)
	if !errors.Is(err, context.DeadlineExceeded) && !errors.Is(err, context.Canceled) {
		t.Fatalf("write should cancel, wrote=%d error=%v", n, err)
	}
	if n >= len(data) || time.Since(start) > time.Second {
		t.Fatalf("write was not interrupted: %d", n)
	}
	select {
	case <-p.exited:
		t.Fatal("write cancellation killed the shell")
	default:
	}
	if err := p.Resize(Size{90, 30}); err != nil {
		t.Fatalf("write cancellation closed the PTY: %v", err)
	}
}

func TestUnixCloseKillsBackgroundJobIgnoringHangup(t *testing.T) {
	p := startShell(t, `trap '' HUP; sleep 30 & printf 'CHILD:%s\n' "$!"; wait`)
	out := readOutput(t, p)
	text := out.until("\n")
	var child int
	if _, err := fmt.Sscanf(strings.TrimSpace(text), "CHILD:%d", &child); err != nil {
		t.Fatalf("child: %q %v", text, err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), CloseTimeout+time.Second)
	defer cancel()
	if err := p.Close(ctx); err != nil {
		t.Fatal(err)
	}
	pids, err := liveProcessIDs()
	if err != nil {
		t.Fatal(err)
	}
	for _, pid := range pids {
		if pid == child || pid == p.pid {
			t.Fatalf("process %d survived terminal close", pid)
		}
	}
	if err := p.Close(ctx); err != nil {
		t.Fatalf("repeated close: %v", err)
	}
}

func TestUnixRejectedStartDoesNotSpawn(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if p, err := New("").Start(ctx, Config{Shell: "/bin/sh"}); p != nil || !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled start: %v %v", p, err)
	}
	if p, err := New("").Start(context.Background(), Config{Shell: "/bin/sh", Cwd: t.TempDir(), Size: Size{1, 24}}); p != nil || !errors.Is(err, ErrSize) {
		t.Fatalf("invalid size: %v %v", p, err)
	}
}

func TestUnixExitedOutputSurvivesClose(t *testing.T) {
	p := startShell(t, `i=0; while [ "$i" -lt 200 ]; do printf 'TAIL:%04d\n' "$i"; i=$((i+1)); done; exit 9`)
	if code, err := p.Wait(); code != 9 || err != nil {
		t.Fatalf("exit: %d %v", code, err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), CloseTimeout+time.Second)
	defer cancel()
	if err := p.Close(ctx); err != nil {
		t.Fatal(err)
	}
	output, err := io.ReadAll(p)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Contains(output, []byte("TAIL:0199")) || bytes.Count(output, []byte("TAIL:")) != 200 {
		t.Fatalf("exit lost buffered output: %q", output)
	}
}
