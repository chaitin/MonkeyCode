package main

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/schedule"
	"github.com/google/uuid"
)

func TestBackgroundServeColdStartChecksOwnerBeforeStarting(t *testing.T) {
	const server = "http://127.0.0.1:1"
	device := uuid.NewString()
	dir := t.TempDir()
	bin, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	owner, _ := json.Marshal([]string{server, "A", device})
	s, err := schedule.Open(filepath.Join(dir, "runtime"), string(owner))
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	spec := schedule.Spec{Name: "明日提醒", Prompt: "提醒", Rule: "daily", Clock: now.Add(time.Hour).Format("15:04"), Zone: "UTC", Notice: "none", Effort: "default", NewChat: true}
	if err := s.Save(uuid.NewString(), 0, spec, true, now); err != nil {
		t.Fatal(err)
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	for _, user := range []string{"B", "A"} {
		c := run(t, serve, "--profile-dir", dir, "--engine-bin", bin)
		c.write(t, map[string]any{"type": "init", "serverUrl": server, "machineId": device, "userId": user, "desktopScopes": true, "scheduleBackground": true, "token": "unpublished", "dataKey": base64.StdEncoding.EncodeToString(make([]byte, 32)), "credentials": map[string]any{"server": server, "tokens": map[string]string{"accessToken": "fixture", "refreshToken": "fixture", "expiresAt": "2030-01-01T00:00:00Z"}}})
		event := c.event(t)
		if user == "B" {
			if event["event"] != "scheduleIdle" {
				t.Fatal(event)
			}
		} else {
			if event["event"] != "ready" || event["desktopScopes"] != true {
				t.Fatal(event)
			}
			req, _ := http.NewRequestWithContext(t.Context(), "GET", fmt.Sprintf("http://127.0.0.1:%d/health", int(event["port"].(float64))), nil)
			req.Header.Set("Authorization", "Bearer unpublished")
			res, err := http.DefaultClient.Do(req)
			if err != nil {
				t.Fatal(err)
			}
			res.Body.Close()
			if res.StatusCode != 401 {
				t.Fatal("后台启动暴露窗口", res.StatusCode)
			}
			c.write(t, map[string]any{"type": "desktopScope", "seq": 1, "token": ""})
			ack := c.event(t)
			if ack["event"] != "desktopScope" || ack["work"] != true {
				t.Fatal(ack)
			}
		}
		c.stdin.Close()
		if code := c.exit(t); code != 0 {
			t.Fatal(user, code)
		}
	}
}

func TestManagedServeChangesWindowScopeWithoutRestart(t *testing.T) {
	bin, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	c := run(t, serve, "--profile-dir", t.TempDir(), "--engine-bin", bin)
	c.write(t, map[string]any{"type": "init", "desktopScopes": true, "token": "old", "dataKey": base64.StdEncoding.EncodeToString(make([]byte, 32))})
	c.write(t, map[string]any{"type": "desktopScope", "token": "", "seq": 1})
	ready := c.event(t)
	if ready["event"] != "ready" || ready["desktopScopes"] != true {
		t.Fatal(ready)
	}
	port := int(ready["port"].(float64))
	ack := c.event(t)
	if ack["event"] != "desktopScope" || ack["work"] != false || ack["seq"] != float64(1) {
		t.Fatal(ack)
	}
	idle := c.event(t)
	if idle["event"] != "scheduleIdle" || idle["seq"] != float64(1) {
		t.Fatal(idle)
	}
	check := func(token string, want int) {
		t.Helper()
		req, _ := http.NewRequestWithContext(t.Context(), "GET", fmt.Sprintf("http://127.0.0.1:%d/health", port), nil)
		req.Header.Set("Authorization", "Bearer "+token)
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		if res.StatusCode != want {
			t.Fatal(res.StatusCode, want)
		}
	}
	check("old", 401)
	newToken := strings.Repeat("z", 43)
	c.write(t, map[string]any{"type": "desktopScope", "token": newToken, "seq": 2})
	ack = c.event(t)
	if ack["work"] != true || ack["seq"] != float64(2) {
		t.Fatal(ack)
	}
	check("old", 401)
	check(newToken, 200)
	c.stdin.Close()
	if code := c.exit(t); code != 0 {
		t.Fatal(code)
	}
}
