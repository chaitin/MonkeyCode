/**
 * [INPUT]: 依赖 ConfigSync、分页模型目录 HTTP 替身与无默认对话/媒体模型的本机偏好替身。
 * [OUTPUT]: 验证暂时连接失败、鉴权与目录读取状态，验证未知档位提示保留对话模型、非对话模型保留展示、视频能力校验，以及只有对话模型可选。
 * [POS]: sync 模型目录同步的回归测试。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package sync

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/identity"
	"github.com/chaitin/MonkeyAI/runtime/internal/models"
)

type staticKeys struct{ key *identity.GatewayKey }

func (s *staticKeys) Key() *identity.GatewayKey       { return s.key }
func (s *staticKeys) SetKey(key *identity.GatewayKey) { s.key = key }

type noDefault struct{}

func (noDefault) DefaultModel() string            { return "" }
func (noDefault) DefaultMediaModel(string) string { return "" }

func chatModel(id string) map[string]any {
	return map[string]any{"id": id, "model": id, "display_name": id, "protocol": "openai_chat_completions", "ownership_type": "system", "context_window_tokens": 128000.0, "max_output_tokens": 4096.0, "supports_vision": false, "credit_multiplier": 1.0}
}

func otherModel(id, kind, protocol string) map[string]any {
	return map[string]any{"id": id, "model": id, "display_name": id, "kind": kind, "protocol": protocol, "ownership_type": "system", "context_window_tokens": 0.0, "max_output_tokens": 0.0, "supports_vision": false, "credit_multiplier": 1.0}
}

func validVideoModelConfig() map[string]any {
	return map[string]any{
		"modes": []any{"text_to_video", "image_to_video"},
		"defaults": map[string]any{
			"text_to_video": map[string]any{"resolution": "720p", "aspect_ratio": "16:9", "duration_seconds": float64(6)},
		},
		"params": []any{
			map[string]any{"name": "resolution", "type": "string", "choices": []any{"480p", "720p"}},
			map[string]any{"name": "duration_seconds", "type": "integer", "min": float64(1), "max": float64(15)},
		},
		"references":            []any{},
		"reference_modes":       []any{},
		"prompt_max_characters": float64(2000),
	}
}

func TestModelDirectoryKeepsChatWithUnknownReasoningFormat(t *testing.T) {
	model := chatModel("existing")
	model["reasoning"] = map[string]any{"supported_efforts": []string{"future"}, "default_effort": "future"}
	model["supports_reasoning"] = "future"
	c := &ConfigSync{}
	dir, err := c.validateDirectory(controlplane.Document{
		"version": "new", "models": []any{model},
		"model_gateway": map[string]any{"base_url": "https://gateway.test", "authentication": "api_key"},
	})
	if err != nil {
		t.Fatal(err)
	}
	rows := dir["models"].([]any)
	if len(rows) != 1 {
		t.Fatalf("档位格式不应使对话模型消失: %+v", rows)
	}
	row := rows[0].(map[string]any)
	if row["id"] != "existing" || row["reasoning"] != nil || row["supports_reasoning"] != nil || model["reasoning"] == nil {
		t.Fatalf("只应在运行时视图中忽略未知的可选字段: %+v", row)
	}
}

func TestModelDirectoryKeepsNonChatKindsForDisplayWithoutMakingThemSelectable(t *testing.T) {
	rows := make([]any, 0, 108)
	for i := 0; i < 100; i++ {
		rows = append(rows, chatModel(fmt.Sprintf("chat-%d", i)))
	}
	// 第二页：服务端新增的类型、将来可能出现的类型、桌面端不认识的对话协议——都保留给设置页展示
	video := otherModel("video-1", "video", "video_generation")
	video["video_config"] = validVideoModelConfig()
	video["video_pricing"] = map[string]any{"rates": []any{}}
	rows = append(rows, video)
	rows = append(rows, otherModel("audio-1", "audio", "audio_generation"))
	rows = append(rows, otherModel("future-chat", "text", "some_new_chat_protocol"))
	rows = append(rows, otherModel("image-1", "image", "image_generation"))
	// 老服务端不带 kind 的生图模型：按协议归一成 image
	legacyImage := otherModel("legacy-image", "", "image_generation")
	delete(legacyImage, "kind")
	rows = append(rows, legacyImage)
	// 这些仍然只跳过那一条：生图类型与协议不成对、对话模型容量非法、积分倍率缺失
	rows = append(rows, otherModel("image-bad", "image", "openai_chat_completions"))
	broken := chatModel("chat-broken")
	broken["context_window_tokens"] = 0.0
	rows = append(rows, broken)
	noRate := otherModel("video-no-rate", "video", "video_generation")
	delete(noRate, "credit_multiplier")
	rows = append(rows, noRate)
	api := packageAPI(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v1/models" {
			w.WriteHeader(404)
			return
		}
		page, _ := strconv.Atoi(r.URL.Query().Get("page"))
		start, end := (page-1)*100, page*100
		if end > len(rows) {
			end = len(rows)
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"version": "v1", "page": page, "page_size": 100, "total_count": len(rows),
			"model_gateway": map[string]any{"authentication": "api_key", "base_url": "https://gateway.example"},
			"models":        rows[start:end],
		})
	})
	var logs []string
	c := New(Options{API: api, UserID: "owner", Keys: &staticKeys{key: &identity.GatewayKey{ID: "k", APIKey: "sk", KeyPrefix: "sk"}}, Log: func(line string) { logs = append(logs, line) }})
	t.Cleanup(c.Stop)
	c.RefreshModels(context.Background())
	if status := c.Status(); status.Error != nil {
		t.Fatalf("directory refresh failed: %s", *status.Error)
	}
	kinds := map[string]string{}
	for _, m := range c.Models() {
		kinds[m.ID] = m.Kind
	}
	if len(kinds) != 105 {
		t.Fatalf("got %d models, want 100 chat + video + audio + future-chat + 2 image", len(kinds))
	}
	for _, id := range []string{"video-1", "audio-1", "future-chat", "image-1", "legacy-image"} {
		if _, ok := kinds[id]; !ok {
			t.Fatalf("%s must stay in the directory for display", id)
		}
	}
	if kinds["legacy-image"] != "image" {
		t.Fatalf("legacy image model kind = %q, want image", kinds["legacy-image"])
	}
	for _, id := range []string{"image-bad", "chat-broken", "video-no-rate"} {
		if _, ok := kinds[id]; ok {
			t.Fatalf("%s must be skipped", id)
		}
	}
	// 只有对话模型能选来发消息
	registry := models.NewRegistry(noDefault{}, c)
	chat := registry.ChatModels()
	if len(chat) != 100 {
		t.Fatalf("got %d chat models, want 100", len(chat))
	}
	for _, m := range chat {
		if m.Kind != "" {
			t.Fatalf("%s (kind %q) must not be selectable", m.ID, m.Kind)
		}
	}
	if image := c.ImageModel(); image == nil || image.ID != "image-1" {
		t.Fatalf("image model = %+v", image)
	}
	// 指定 ID 时取对应模型而不是第一个；未知 ID 不回落
	if image := c.ImageModelByID("legacy-image"); image == nil || image.ID != "legacy-image" {
		t.Fatalf("image model by id = %+v", image)
	}
	if c.ImageModelByID("missing") != nil {
		t.Fatal("unknown image model must not fall back to default")
	}
	joined := strings.Join(logs, "\n")
	for _, want := range []string{"模型目录跳过 image-bad：kind/protocol image/openai_chat_completions", "模型目录跳过 chat-broken：capabilities context_window_tokens", "模型目录跳过 video-no-rate：credit_multiplier"} {
		if !strings.Contains(joined, want) {
			t.Fatalf("missing log %q in:\n%s", want, joined)
		}
	}
	if strings.Contains(joined, "video-1") || strings.Contains(joined, "audio-1") {
		t.Fatalf("kept models must not be reported as skipped:\n%s", joined)
	}
}

func TestConfigSyncAcceptsVideoModel(t *testing.T) {
	directory := controlplane.Document{
		"version":       "video-v1",
		"model_gateway": map[string]any{"base_url": "https://gateway.example/v1", "authentication": "api_key"},
		"models": []any{map[string]any{
			"id": "video-1", "model": "grok-imagine-video-1.5@video-1", "display_name": "Video", "ownership_type": "system",
			"kind": "video", "protocol": "video_generation", "video_config": validVideoModelConfig(), "video_pricing": map[string]any{"rates": []any{}},
			"credit_multiplier": float64(1), "context_window_tokens": float64(0), "max_output_tokens": float64(0),
		}},
	}
	syncer := New(Options{})
	validated, err := syncer.validateDirectory(directory)
	if err != nil {
		t.Fatal(err)
	}
	if rows, _ := validated["models"].([]any); len(rows) != 1 {
		t.Fatalf("models=%v", validated["models"])
	}
	syncer.directory.Seed(validated)
	model := syncer.VideoModel()
	if model == nil || model.ID != "video-1" || model.Protocol != "video_generation" || len(model.VideoConfig) == 0 {
		t.Fatalf("video model=%+v", model)
	}
	if selected := syncer.VideoModelByID("video-1"); selected == nil || selected.ID != "video-1" {
		t.Fatalf("selected video model=%+v", selected)
	}
	if syncer.VideoModelByID("missing") != nil {
		t.Fatal("unknown video model must not fall back to default")
	}
	if syncer.ImageModel() != nil || model.IsChat() {
		t.Fatal("video model leaked into image or chat selection")
	}
}

func TestConfigSyncRejectsMalformedVideoCapabilities(t *testing.T) {
	directory := controlplane.Document{
		"version":       "video-v1",
		"model_gateway": map[string]any{"base_url": "https://gateway.example/v1", "authentication": "api_key"},
		"models": []any{map[string]any{
			"id": "video-1", "model": "video@video-1", "display_name": "Video", "ownership_type": "system",
			"kind": "video", "protocol": "video_generation", "video_config": map[string]any{"modes": []any{}},
			"credit_multiplier": float64(1), "context_window_tokens": float64(0), "max_output_tokens": float64(0),
		}},
	}
	syncer := New(Options{})
	validated, err := syncer.validateDirectory(directory)
	if err != nil {
		t.Fatal(err)
	}
	if rows, _ := validated["models"].([]any); len(rows) != 0 {
		t.Fatalf("malformed video model was retained: %v", rows)
	}
}

func TestModelSyncIdentifiesRecoverableConnectionErrors(t *testing.T) {
	var responseCode atomic.Int32
	api := packageAPI(t, func(w http.ResponseWriter, r *http.Request) {
		statusCode := int(responseCode.Load())
		w.WriteHeader(statusCode)
		if statusCode == http.StatusOK {
			_ = json.NewEncoder(w).Encode(map[string]any{
				"version": "1", "models": []any{}, "model_gateway": map[string]any{"authentication": "api_key", "base_url": "https://example.invalid"},
			})
		}
	})
	c := New(Options{API: api, Keys: &staticKeys{key: &identity.GatewayKey{APIKey: "test"}}})
	t.Cleanup(c.Stop)
	for _, code := range []int{401, 403, 503, 200, 429} {
		responseCode.Store(int32(code))
		c.RefreshModels(t.Context())
		status := c.Status()
		if status.ConnectionError != (code == 401 || code == 503 || code == 429) {
			t.Fatalf("HTTP %d: incorrect recovery flag: %+v", code, status)
		}
		if (status.FetchedAt != nil) != (code == 200 || code == 429) {
			t.Fatalf("HTTP %d: incorrect last successful catalog read", code)
		}
	}
}
