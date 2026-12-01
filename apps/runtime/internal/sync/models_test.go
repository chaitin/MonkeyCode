// [INPUT]: 个人对话模型的写入参数。
// [OUTPUT]: 验证老目录回退、普通编辑保留开关，以及单项与批量保存的档位、审核单与缺失回执。
// [POS]: sync 模型写入边界的容量回归。 覆盖首版脱敏地址、草稿推理开关与过期审核单。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package sync

import (
	"context"
	"encoding/json"
	"net/http"
	"reflect"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/identity"
	"github.com/chaitin/MonkeyAI/runtime/internal/models"
)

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

func TestEditPreservesCurrentReasoning(t *testing.T) {
	const id = "11111111-1111-4111-8111-111111111111"
	var enabled, readFails bool
	var writes int
	api := packageAPI(t, func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == "GET" && r.URL.Path == modelPath(id):
			if readFails {
				http.Error(w, "unavailable", http.StatusForbidden)
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"id": id, "user": map[string]any{"id": "owner"}, "ownership_type": "user",
				"advanced_config": map[string]any{"supports_reasoning": enabled}})
		case r.Method == "PUT" && r.URL.Path == modelPath(id):
			var body struct {
				Caps map[string]any `json:"advanced_config"`
			}
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.Caps["supports_reasoning"] != enabled {
				t.Errorf("PUT caps=%v err=%v", body.Caps, err)
			}
			if _, present := body.Caps["reasoning"]; present {
				t.Error("普通编辑不应写入档位")
			}
			writes++
			_ = json.NewEncoder(w).Encode(map[string]any{"id": id})
		case r.Method == "GET" && r.URL.Path == "/api/v1/models":
			_ = json.NewEncoder(w).Encode(map[string]any{"models": []any{}, "version": "v1"})
		default:
			t.Errorf("unexpected %s %s", r.Method, r.URL.Path)
		}
	})
	c := New(Options{API: api, UserID: "owner", Keys: &staticKeys{key: &identity.GatewayKey{ID: "key", APIKey: "gateway"}}})
	t.Cleanup(c.Stop)
	input := map[string]any{"protocol": "anthropic", "model_id": "chat", "display_name": "renamed", "base_url": "https://example.test",
		"advanced_config": map[string]any{"context_window_tokens": 4096.0, "max_output_tokens": 2048.0, "supports_vision": false}}
	for _, current := range []bool{true, false} {
		enabled = current
		if _, err := c.SaveModel(context.Background(), id, "", input, false); err != nil {
			t.Fatal(err)
		}
	}
	readFails = true
	if _, err := c.SaveModel(context.Background(), id, "", input, false); err == nil || writes != 2 {
		t.Fatalf("详情失效后不能继续 PUT: writes=%d err=%v", writes, err)
	}
}

func TestResubmitFirstModelDraftPreservesRedactedAddressAndReasoning(t *testing.T) {
	const id = "11111111-1111-4111-8111-111111111111"
	const ticket = "22222222-2222-4222-8222-222222222222"
	approval := ticket
	writes := 0
	api := packageAPI(t, func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodGet && r.URL.Path == modelPath(id):
			_ = json.NewEncoder(w).Encode(map[string]any{"id": id, "ownership_type": "user", "has_effective_content": false, "review_status": "rejected", "approval_id": approval,
				"draft": map[string]any{"base_url_redacted": true, "advanced_config": map[string]any{"supports_reasoning": true}}})
		case r.Method == http.MethodPut && r.URL.Path == modelPath(id):
			writes++
			var body map[string]any
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				t.Error(err)
				return
			}
			caps, _ := body["advanced_config"].(map[string]any)
			if _, sent := body["base_url"]; sent || body["api_key"] != nil || caps["supports_reasoning"] != true {
				t.Errorf("unexpected draft update: %v", body)
			}
			w.WriteHeader(http.StatusAccepted)
			_ = json.NewEncoder(w).Encode(map[string]any{"id": id, "resource_id": id, "approval_id": ticket})
		case r.Method == http.MethodGet && r.URL.Path == "/api/v1/models":
			_ = json.NewEncoder(w).Encode(map[string]any{"models": []any{}, "version": "v1"})
		default:
			t.Errorf("unexpected %s %s", r.Method, r.URL.Path)
		}
	})
	c := New(Options{API: api, UserID: "owner", Keys: &staticKeys{key: &identity.GatewayKey{ID: "key", APIKey: "gateway"}}})
	t.Cleanup(c.Stop)
	input := map[string]any{"protocol": "anthropic", "model_id": "chat", "display_name": "修改后的名称",
		"advanced_config": map[string]any{"context_window_tokens": 4096.0, "max_output_tokens": 2048.0, "supports_vision": false}}
	result, err := c.SaveModel(t.Context(), id, ticket, input, false)
	if err != nil || result["approval_id"] != ticket {
		t.Fatalf("draft resubmit: %v, %v", result, err)
	}
	approval = id
	if _, err := c.SaveModel(t.Context(), id, ticket, input, false); err == nil || writes != 1 {
		t.Fatalf("stale draft: writes=%v err=%v", writes, err)
	}
}

func TestReasoningWriteReceipts(t *testing.T) {
	const id = "11111111-1111-4111-8111-111111111111"
	const approval = "22222222-2222-4222-8222-222222222222"
	requested := map[string]any{"supported_efforts": []any{"low", "high"}, "default_effort": "high"}
	input := map[string]any{
		"protocol": "anthropic", "model_id": "upstream-chat", "display_name": "Chat",
		"api_key": "test-key", "base_url": "https://example.test", "advanced_config": map[string]any{
			"context_window_tokens": 4096.0, "max_output_tokens": 2048.0, "supports_vision": false,
			"supports_reasoning": true, "reasoning": requested,
		},
	}
	admin := chatModel("admin")
	admin["supports_reasoning"] = true
	admin["reasoning"] = requested
	legacy := chatModel("legacy")
	legacy["supports_reasoning"] = true
	disabled := chatModel("deepseek-v4-pro")
	disabled["supports_reasoning"] = false
	rows := []any{disabled}
	version := "old-server"
	writes := 0
	responses := []struct {
		method, path string
		status       int
		payload      map[string]any
	}{
		{"POST", "/api/v1/models", 201, map[string]any{"id": id, "advanced_config": map[string]any{"supports_reasoning": true}}},
		{"PUT", "/api/v1/models/" + id, 200, map[string]any{"id": id, "advanced_config": map[string]any{"supports_reasoning": true, "reasoning": map[string]any{"supported_efforts": []any{"high", "low"}, "default_effort": "high"}}}},
		{"POST", "/api/v1/models", 202, map[string]any{"id": id, "resource_id": id, "approval_id": approval}},
		{"POST", "/api/v1/models", 403, map[string]any{"error": "forbidden"}},
		{"POST", "/api/v1/models", 202, map[string]any{"id": id, "resource_id": id}},
	}
	api := packageAPI(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "GET" && r.URL.Path == "/api/v1/models" {
			_ = json.NewEncoder(w).Encode(map[string]any{"models": rows, "version": version, "page": 1, "page_size": 100, "total_count": len(rows), "model_gateway": map[string]any{"authentication": "api_key", "base_url": "https://gateway.test"}})
			return
		}
		if writes >= len(responses) {
			t.Errorf("unexpected extra write: %s %s", r.Method, r.URL.Path)
			http.Error(w, "extra write", 400)
			return
		}
		want := responses[writes]
		writes++
		var body map[string]any
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Error(err)
		}
		caps, _ := body["advanced_config"].(map[string]any)
		if r.Method != want.method || r.URL.Path != want.path || !reflect.DeepEqual(caps, input["advanced_config"]) || body["thinking_efforts"] != nil {
			t.Errorf("unexpected write: %s %s capabilities=%v", r.Method, r.URL.Path, caps)
		}
		w.WriteHeader(want.status)
		_ = json.NewEncoder(w).Encode(want.payload)
	})
	c := New(Options{API: api, UserID: "owner", Keys: &staticKeys{key: &identity.GatewayKey{ID: "key", APIKey: "gateway"}}})
	t.Cleanup(c.Stop)
	registry := models.NewRegistry(noDefault{}, c)
	saved := &engine.Thinking{Enabled: true, Effort: "high"}
	c.RefreshModels(context.Background())
	if m := c.Models()[0]; m.SupportsReasoning != nil {
		t.Fatal("旧服务端默认回传的 false 不应删除已选的 high")
	}
	rows, version = []any{admin, legacy, disabled}, "v1"
	for _, target := range []string{"", id} {
		got, err := c.SaveModel(context.Background(), target, "", input, false)
		if err != nil || !reflect.DeepEqual(got, map[string]any{"id": id, "reasoning_saved": target != ""}) {
			t.Fatalf("save(%q): receipt=%v err=%v", target, got, err)
		}
	}
	if cfg, err := registry.RuntimeConfig("deepseek-v4-pro", saved); err != nil || *cfg.Thinking != *saved {
		t.Fatal("目录默认关闭时应保留原先选择的 high", cfg, err)
	}
	for resource, expected := range map[string]string{"admin": "high", "legacy": "medium"} {
		config, err := registry.RuntimeConfig(resource, nil)
		if err != nil || config == nil || config.Thinking.Effort != expected {
			t.Fatalf("directory model %s config=%+v err=%v", resource, config, err)
		}
	}
	items, err := c.CreateModels(context.Background(), []any{input, input, input}, false)
	if err != nil || len(items) != 3 || !reflect.DeepEqual(items[0], map[string]any{"index": 0, "id": id, "approval_id": approval}) || items[1]["error"] == nil || items[2]["error"] != nil || items[2]["id"] != nil || writes != len(responses) {
		t.Fatalf("batch: receipts=%v writes=%d err=%v", items, writes, err)
	}
	rows, version = []any{disabled}, "all-disabled"
	c.RefreshModels(context.Background())
	if m := c.Models()[0]; m.SupportsReasoning == nil || *m.SupportsReasoning {
		t.Fatal("关闭最后一个模型后，不能重新开放旧档位")
	}
}
