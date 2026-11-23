// [INPUT]: 依赖 Linux 单文件发行物、配对引擎、设备授权与中转夹具，以及验收入口给定的注册时限。
// [OUTPUT]: 验证独立程序启动设计子进程、远程模型选择、单次生成及通过中转读取原图。
// [POS]: 单文件发行验收入口，直接执行产品二进制，可用前一版验证存量会话的升级和回退。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/bundledengine"
	"github.com/chaitin/MonkeyAI/runtime/internal/installation"
)

func TestCloudDesignImagePackage(t *testing.T) {
	binary := os.Getenv("MONKEYAI_DESIGN_SMOKE_RUNTIME")
	client, engine := os.Getenv("MONKEYAI_DESIGN_SMOKE_CLIENT"), os.Getenv("MONKEYAI_STANDALONE_ENGINE_BIN")
	if client == "" || engine == "" || binary == "" {
		t.Skip("需要 Linux 单文件 runtime、引擎和验收客户端")
	}
	f := newStandaloneFixture(t, "files:read", "files:write", "resources:manage")
	var generated atomic.Int32
	f.mu.Lock()
	f.beforeHTTP = func(w http.ResponseWriter, r *http.Request) bool {
		snapshot := map[string]any{"publisher_id": "fixture", "release_id": "r1", "schema_version": 1, "digest_schema": "design-content-v1"}
		var data any
		switch r.URL.Path {
		case "/api/v1/models":
			data = map[string]any{"version": "v1", "model_gateway": map[string]any{"base_url": f.http.URL + "/model/v1", "authentication": "api_key"}, "models": []any{
				map[string]any{"id": "standalone-model", "model": "fixture-model", "display_name": "Fixture", "protocol": "openai_chat_completions", "ownership_type": "system", "context_window_tokens": 32000, "max_output_tokens": 1024, "supports_vision": false, "credit_multiplier": 1},
				map[string]any{"id": "smoke-image", "model": "image-router@smoke", "display_name": "Smoke image", "protocol": "image_generation", "kind": "image", "credit_multiplier": 1, "ownership_type": "system", "image_config": map[string]any{"operations": []string{"generate", "edit"}, "qualities": []string{"1K"}, "aspect_ratios": []string{"1:1"}, "default_quality": "1K", "default_aspect_ratio": "1:1"}, "image_pricing": map[string]any{"base_credits_per_image": "1"}},
			}}
		case "/api/v1/design-resources/config":
			data = map[string]any{"schema_version": 1, "respub": nil, "monkeyai": map[string]any{"base_url": f.http.URL + "/design", "available": true, "snapshot": snapshot}}
		case "/design/catalog/snapshot":
			data = snapshot
		case "/design/catalog/templates":
			data = map[string]any{"items": []any{map[string]any{"id": "poster", "name": "测试海报", "mode": "image", "content_digest": "sha256:" + strings.Repeat("a", 64)}}, "total": 1}
		case "/model/v1/images/generations":
			generated.Add(1)
			var req map[string]any
			if r.Header.Get("X-Api-Key") != "fixture-gateway" || json.NewDecoder(r.Body).Decode(&req) != nil || req["model"] != "image-router@smoke" {
				w.WriteHeader(400)
				return true
			}
			data = map[string]any{"id": "image-task", "status": "succeeded", "outputs": []any{map[string]any{"url": "/result.png", "mime_type": "image/png"}}}
		case "/result.png":
			png, _ := base64.StdEncoding.DecodeString("iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADklEQVQImWNgYGD4DwIADvoE/LLwHd0AAAAASUVORK5CYII=")
			w.Header().Set("Content-Type", "image/png")
			_, _ = w.Write(png)
			return true
		default:
			if !strings.HasPrefix(r.URL.Path, "/design/catalog/") {
				return false
			}
			data = map[string]any{"items": []any{}, "total": 0}
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(data)
		return true
	}
	f.mu.Unlock()
	root := filepath.Join(t.TempDir(), "state")
	previous := os.Getenv("MONKEYAI_DESIGN_SMOKE_PREVIOUS")
	installer := binary
	if previous != "" {
		installer = previous
	}
	login := observeRuntimeChild(t, exec.Command(installer, "login", "--device-code", "--state-dir", root, "--server", f.http.URL, "--name", "图片设备"))
	login.event(t, "done")
	login.wait(t, true)
	i, err := installation.Read(root)
	if err != nil {
		t.Fatal(err)
	}
	start := func(program string) *runtimeChild {
		t.Helper()
		enginePath := filepath.Join(filepath.Dir(program), "ohmyagent")
		raw, err := exec.Command(program, "bundle-info").Output()
		var info bundledengine.Info
		if err != nil || json.Unmarshal(raw, &info) != nil || bundledengine.VerifyFile(enginePath, info.EngineSHA256, info.EngineSize) != nil {
			t.Fatalf("运行程序与准备的引擎不匹配: %s", program)
		}
		child := observeRuntimeChild(t, exec.Command(program, "serve", "--state-dir", root, "--engine-bin", enginePath))
		child.event(t, "ready")
		child.waitOnline(t)
		f.waitDeviceStatus(t, i.MachineID, "online")
		return child
	}
	var originalSession string
	if previous != "" {
		before := start(previous)
		originalSession = f.readRemoteSession(t, i.MachineID, "")
		before.stop(t)
		f.waitDeviceStatus(t, i.MachineID, "offline")
	}
	child := start(binary)
	if originalSession != "" {
		f.readRemoteSession(t, i.MachineID, originalSession)
	}
	request, _ := http.NewRequest(http.MethodPost, f.http.URL+"/api/v1/endpoints/"+i.MachineID+"/connections", strings.NewReader("{}"))
	request.Header.Set("Authorization", "Bearer "+f.controller)
	response, err := f.http.Client().Do(request)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	var ticket struct {
		Base  string `json:"http_base"`
		Token string `json:"ticket"`
	}
	if response.StatusCode != 200 || json.NewDecoder(response.Body).Decode(&ticket) != nil || ticket.Token == "" {
		t.Fatal("签发测试连接失败")
	}
	registrationTimeout := 25 * time.Second
	if raw := os.Getenv("MONKEYAI_DESIGN_SMOKE_REGISTRATION_TIMEOUT"); raw != "" {
		registrationTimeout, err = time.ParseDuration(raw)
		if err != nil || registrationTimeout.Milliseconds() < 1 {
			t.Fatalf("无效的设计注册时限 %q", raw)
		}
	}
	config, _ := json.Marshal(map[string]any{"base": ticket.Base, "token": ticket.Token, "workspace": t.TempDir(), "runtimePID": child.cmd.Process.Pid, "registrationTimeoutMs": registrationTimeout.Milliseconds()})
	// 首次注册和重启各有一次等待，另给生图和重连预留时间。
	ctx, cancel := context.WithTimeout(t.Context(), 2*registrationTimeout+30*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, filepath.Join(filepath.Dir(client), "monkeyai-node"), client)
	cmd.Stdin = bytes.NewReader(config)
	cmd.Stdout, cmd.Stderr = os.Stdout, os.Stderr
	if err := cmd.Run(); err != nil {
		_, cacheErr := os.Stat(filepath.Join(root, "design-cache", "design.cjs"))
		t.Fatalf("设计验收控制端 %v（等待上下文 %v，设计入口已解压 %t）", err, ctx.Err(), cacheErr == nil)
	}
	if generated.Load() != 1 {
		t.Fatalf("期望网关收到一次生成请求，实际 %d", generated.Load())
	}
	child.stop(t)
	if previous != "" {
		f.waitDeviceStatus(t, i.MachineID, "offline")
		restored := start(previous)
		f.readRemoteSession(t, i.MachineID, originalSession)
		restored.stop(t)
	}
}
