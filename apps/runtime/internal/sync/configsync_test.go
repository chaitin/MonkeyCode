/**
 * [INPUT]: 依赖 ConfigSync 与分页模型目录 HTTP 替身。
 * [OUTPUT]: 验证模型目录对不认识的模型类型只跳过那一行。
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
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/identity"
)

type staticKeys struct{ key *identity.GatewayKey }

func (s *staticKeys) Key() *identity.GatewayKey       { return s.key }
func (s *staticKeys) SetKey(key *identity.GatewayKey) { s.key = key }

func chatModel(id string) map[string]any {
	return map[string]any{"id": id, "model": id, "display_name": id, "protocol": "openai_chat_completions", "ownership_type": "system", "context_window_tokens": 128000.0, "max_output_tokens": 4096.0, "supports_vision": false, "credit_multiplier": 1.0}
}

func TestModelDirectorySkipsUnknownKindWithoutLosingTheRest(t *testing.T) {
	rows := make([]any, 0, 101)
	for i := 0; i < 100; i++ {
		rows = append(rows, chatModel(fmt.Sprintf("chat-%d", i)))
	}
	// 服务端新增了视频模型，落在第二页：桌面端不认识它，但其余模型必须照常可用
	video := chatModel("video-1")
	video["kind"] = "video"
	video["protocol"] = "video_generation"
	rows = append(rows, video)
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
	status := c.Status()
	if status.Error != nil {
		t.Fatalf("directory refresh failed: %s", *status.Error)
	}
	if got := len(c.Models()); got != 100 {
		t.Fatalf("got %d models, want the 100 chat models", got)
	}
	for _, m := range c.Models() {
		if m.ID == "video-1" {
			t.Fatal("unknown kind must be skipped, not published")
		}
	}
	skipped := false
	for _, line := range logs {
		if line == "模型目录跳过 video-1：kind video" {
			skipped = true
		}
	}
	if !skipped {
		t.Fatalf("expected the video model to be reported as skipped, logs %q", logs)
	}
}
