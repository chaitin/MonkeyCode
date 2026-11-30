// [INPUT]: 个人对话模型的写入参数。
// [OUTPUT]: 验证最大输出必须给输入至少留出一个 Token。
// [POS]: sync 模型写入边界的容量回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package sync

import (
	"encoding/json"
	"net/http"
	"reflect"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/identity"
	"github.com/chaitin/MonkeyAI/runtime/internal/models"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

// 账号端从不回显思考能力，两台执行设备看到相同资源、不同本机配置。
func TestLocalEffortsWithoutServerDeclaration(t *testing.T) {
	const id = "00000000-0000-0000-0000-000000000001"
	api := packageAPI(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case "POST", "PUT":
			var body map[string]any
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				t.Error(err)
			}
			if _, ok := body["local_thinking_efforts"]; ok {
				t.Error("设备偏好被上传")
			}
			if _, ok := body["advanced_config"].(map[string]any)["thinking_efforts"]; ok {
				t.Error("强度被上传到账号服务")
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"id": id})
		case "GET":
			_ = json.NewEncoder(w).Encode(map[string]any{"version": "constant", "page": 1, "page_size": 100, "total_count": 1, "models": []any{chatModel(id)}, "model_gateway": map[string]string{"base_url": "https://gateway.example", "authentication": "api_key"}})
		default:
			http.NotFound(w, r)
		}
	})
	open := func(dir string) *ConfigSync {
		c := New(Options{API: api, UserID: "u", Keys: &staticKeys{key: &identity.GatewayKey{APIKey: "fixture"}}, Local: store.NewLocalConfig(dir, nil, false)})
		t.Cleanup(c.Stop)
		c.RefreshModels(t.Context())
		if len(c.Models()) != 1 {
			t.Fatalf("目录读取失败: %+v", c.Status())
		}
		return c
	}
	check := func(c *ConfigSync, want []string) {
		t.Helper()
		levels := c.Models()[0].ThinkingEfforts
		if want == nil {
			if levels != nil {
				t.Fatalf("expected inherited levels, got %v", *levels)
			}
			return
		}
		if levels == nil || !reflect.DeepEqual(*levels, want) {
			t.Fatalf("expected %v, got %v", want, levels)
		}
		cfg, err := models.NewRegistry(noDefault{}, c).RuntimeConfig(id, nil)
		if err != nil || cfg == nil || !reflect.DeepEqual(cfg.ThinkingEfforts, levels) {
			t.Fatalf("engine did not receive levels: %v", err)
		}
	}
	dir := t.TempDir()
	device := open(dir)
	input := map[string]any{"protocol": "openai_chat_completions", "model_id": "private-vllm", "display_name": "private", "base_url": "https://example.test", "api_key": "fixture", "advanced_config": map[string]any{"supports_vision": false, "context_window_tokens": 4096.0, "max_output_tokens": 1024.0}, "local_thinking_efforts": []any{"low", "high"}}
	results, err := device.CreateModels(t.Context(), []any{input}, false)
	if err != nil || len(results) != 1 || results[0]["id"] != id {
		t.Fatalf("create: %v %v", results, err)
	}
	check(device, []string{"low", "high"})
	device = open(dir)
	check(device, []string{"low", "high"})
	check(open(t.TempDir()), nil)
	delete(input, "local_thinking_efforts")
	if _, err := device.SaveModel(t.Context(), id, input, false); err != nil {
		t.Fatal(err)
	}
	check(device, []string{"low", "high"})
	input["local_thinking_efforts"] = []any{}
	if _, err := device.SaveModel(t.Context(), id, input, false); err != nil {
		t.Fatal(err)
	}
	check(open(dir), []string{})
	input["local_thinking_efforts"] = nil
	if _, err := device.SaveModel(t.Context(), id, input, false); err != nil {
		t.Fatal(err)
	}
	check(device, nil)
}

func TestWriteThinkingEfforts(t *testing.T) {
	caps := map[string]any{"context_window_tokens": 4096.0, "max_output_tokens": 1024.0, "supports_vision": false}
	input := map[string]any{"protocol": "openai_chat_completions", "model_id": "private", "display_name": "Private", "base_url": "https://example.test", "advanced_config": caps}
	for _, tc := range []struct {
		raw   any
		want  []string
		valid bool
	}{
		{[]any{}, []string{}, true}, {[]any{"low", "max"}, []string{"low", "max"}, true}, {[]any{"high", "high"}, nil, false}, {[]any{"turbo"}, nil, false}, {nil, nil, true}, {"low", nil, false},
	} {
		input["local_thinking_efforts"] = tc.raw
		body, err := validateModelInput(input, false)
		if (err == nil) != tc.valid {
			t.Fatalf("%#v: %v", tc.raw, err)
		}
		if tc.valid && !reflect.DeepEqual(body["local_thinking_efforts"], tc.want) {
			t.Fatalf("lost efforts: %#v", body)
		}
	}
}

func TestChatModelOutputLimit(t *testing.T) {
	limits := map[string]any{"context_window_tokens": 4096.0, "max_output_tokens": 4096.0, "supports_vision": false}
	input := map[string]any{
		"protocol": "anthropic", "model_id": "chat", "display_name": "Chat",
		"api_key": "test-key", "base_url": "https://example.test", "advanced_config": limits,
	}
	for _, output := range []float64{4095, 4096, 4097} {
		limits["max_output_tokens"] = output
		_, err := validateModelInput(input, true)
		if (err == nil) != (output < 4096) {
			t.Errorf("context 4096, output %.0f: unexpected validation result: %v", output, err)
		}
	}
}
