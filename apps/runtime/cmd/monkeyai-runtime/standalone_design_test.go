// [INPUT]: 依赖 Linux 镜像组件、真实引擎、现有 standalone 设备授权与中转夹具。
// [OUTPUT]: 验证独立程序启动设计子进程、远程模型选择、单次生成及通过中转读取原图。
// [POS]: 镜像发行验收入口。仅在传入镜像测试控制端和真实引擎时运行。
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

	"github.com/chaitin/MonkeyAI/runtime/internal/installation"
)

func TestCloudDesignImagePackage(t *testing.T) {
	client, engine := os.Getenv("MONKEYAI_DESIGN_SMOKE_CLIENT"), os.Getenv("MONKEYAI_STANDALONE_ENGINE_BIN")
	if client == "" || engine == "" {
		t.Skip("需要 Linux 镜像内的发行组件和验收客户端")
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
	login := startRuntimeChild(t, "login", "--device-code", "--state-dir", root, "--server", f.http.URL, "--name", "图片设备")
	login.event(t, "done")
	login.wait(t, true)
	i, err := installation.Read(root)
	if err != nil {
		t.Fatal(err)
	}
	child := startRuntimeChild(t, "serve", "--state-dir", root, "--engine-bin", engine)
	child.event(t, "ready")
	child.waitOnline(t)
	f.waitDeviceStatus(t, i.MachineID, "online")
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
	config, _ := json.Marshal(map[string]any{"base": ticket.Base, "token": ticket.Token, "workspace": t.TempDir(), "runtimePID": child.cmd.Process.Pid})
	ctx, cancel := context.WithTimeout(t.Context(), 80*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, filepath.Join(designDirectory, "monkeyai-node"), client)
	cmd.Stdin = bytes.NewReader(config)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("控制端 %v: %s", err, out)
	}
	if generated.Load() != 1 {
		t.Fatalf("期望网关收到一次生成请求，实际 %d", generated.Load())
	}
	child.stop(t)
}
