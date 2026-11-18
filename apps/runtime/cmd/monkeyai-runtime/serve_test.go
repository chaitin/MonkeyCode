// [INPUT]: 依赖托管 serve/logout、宿主管道和真实 profile 锁。
// [OUTPUT]: 验证重复进程拒绝、运行中退出拒绝、凭据落盘回执及就绪前的诊断阶段与采样。
// [POS]: 托管 CLI 的兼容回归，与 standalone 子进程测试互补。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package main

import (
	"context"
	"encoding/base64"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/app"
	"github.com/chaitin/MonkeyAI/runtime/internal/profilelock"
)

func TestStartupDiagnosticsBeforeReady(t *testing.T) {
	bin, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	var phases []string
	opts := app.Options{ProfileDir: t.TempDir(), EngineBin: bin, Log: func(line string) {
		if strings.HasPrefix(line, "startup: ") {
			phases = append(phases, line)
		}
	}}
	var stack string
	code := runRuntime(ctx, opts, "test-token", "", func(*app.App, int) error {
		sampled := make(chan string)
		go func() { sampled <- runtimeStartupStack() }()
		stack = <-sampled
		cancel()
		return nil
	}, nil)
	if code != 0 || !strings.Contains(stack, ".runRuntime:") || strings.Contains(stack, opts.ProfileDir) {
		t.Fatalf("exit=%d startup stack=%q", code, stack)
	}
	want := []string{"setting up terminals", "selecting terminal PTY backend", "checking terminal PTY backend=",
		"checking terminal VT parser pty_ms=", "terminal checks completed vt_ms=", "registering RPC methods",
		"starting background reporting", "refreshing local resource catalogs"}
	for _, phase := range phases {
		if len(want) > 0 && strings.HasPrefix(phase, "startup: "+want[0]) {
			want = want[1:]
		}
	}
	if len(want) > 0 {
		t.Fatalf("missing startup phases %q in %q", want, phases)
	}
}

// 同一个 profile 已经有运行时在跑（哪怕是正在退出的旧进程）：serve 报 profile_locked 退出，由宿主退避重试，不会两个进程同时改一份数据
func TestServeRefusesAProfileHeldByAnotherRuntime(t *testing.T) {
	dir := t.TempDir()
	lock, err := profilelock.Acquire(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer lock.Release()
	c := run(t, serve, "--profile-dir", dir, "--engine-bin", "/nonexistent/ohmyagent")
	c.write(t, map[string]any{"type": "init", "serverUrl": "", "userId": "", "deviceName": "test", "dataKey": base64.StdEncoding.EncodeToString(make([]byte, 32)), "token": "token-1", "clientVersion": "test", "platform": "desktop", "webOrigin": "app://monkeyai"})
	event := c.event(t)
	if event["event"] != "error" || event["reason"] != "profile_locked" {
		t.Fatalf("event: %v", event)
	}
	if pid, _ := event["pid"].(float64); int(pid) != os.Getpid() {
		t.Fatalf("holder pid %v, want %d", event["pid"], os.Getpid())
	}
	if code := c.exit(t); code != 1 {
		t.Fatalf("exit code %d", code)
	}
}

// profile 还有 serve 在跑（runtime.lock 被占）时 logout 子命令不替它收尾：报 runtime_running 退出；锁放开后照常
func TestLogoutRefusesWhileAServeHoldsTheProfile(t *testing.T) {
	dir := t.TempDir()
	lock, err := profilelock.Acquire(dir)
	if err != nil {
		t.Fatal(err)
	}
	init := map[string]any{"type": "init", "dataKey": base64.StdEncoding.EncodeToString(make([]byte, 32))}
	c := run(t, logout, "--profile-dir", dir)
	c.write(t, init)
	event := c.event(t)
	if event["event"] != "error" || event["reason"] != "runtime_running" {
		t.Fatalf("event: %v", event)
	}
	if pid, _ := event["pid"].(float64); int(pid) != os.Getpid() {
		t.Fatalf("holder pid %v, want %d", event["pid"], os.Getpid())
	}
	if code := c.exit(t); code != 1 {
		t.Fatalf("exit code %d", code)
	}
	lock.Release()
	c = run(t, logout, "--profile-dir", dir)
	c.write(t, init)
	if event := c.event(t); event["event"] != "done" {
		t.Fatalf("after release: %v", event)
	}
	if code := c.exit(t); code != 0 {
		t.Fatalf("exit code %d", code)
	}
}

// init 交来的凭据有没有写进凭据文件，ready 行如实报出：宿主只在 saved 时删自己的旧副本
func TestServeReportsWhetherHandedOverCredentialsWereSaved(t *testing.T) {
	engineBin := filepath.Join(t.TempDir(), "ohmyagent")
	if err := os.WriteFile(engineBin, []byte("#!/bin/sh\nexit 0\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	ready := func(t *testing.T, blockCredentials bool) map[string]any {
		t.Helper()
		dir := t.TempDir()
		if blockCredentials {
			// 凭据文件的位置被一个非空目录占着：写不进去
			if err := os.MkdirAll(filepath.Join(dir, "credentials.enc.json", "keep"), 0o700); err != nil {
				t.Fatal(err)
			}
		}
		c := run(t, serve, "--profile-dir", dir, "--engine-bin", engineBin)
		c.write(t, map[string]any{
			"type": "init", "serverUrl": "http://127.0.0.1:1", "userId": "user-1", "deviceName": "test",
			"dataKey": base64.StdEncoding.EncodeToString(make([]byte, 32)), "token": "token-1", "clientVersion": "test", "platform": "desktop", "webOrigin": "app://monkeyai",
			"credentials": map[string]any{"server": "http://127.0.0.1:1", "tokens": map[string]any{"accessToken": "a", "refreshToken": "r", "expiresAt": "2030-01-01T00:00:00Z"}},
		})
		event := c.event(t)
		_ = c.stdin.Close()
		if code := c.exit(t); code != 0 {
			t.Fatalf("serve exited with %d", code)
		}
		return event
	}
	if event := ready(t, false); event["event"] != "ready" || event["credentials"] != "saved" {
		t.Fatalf("writable profile: %v", event)
	}
	if event := ready(t, true); event["event"] != "ready" || event["credentials"] != "unsaved" {
		t.Fatalf("credentials file blocked: %v", event)
	}
}
