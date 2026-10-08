package main

import (
	"encoding/base64"
	"os"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/profilelock"
)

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
