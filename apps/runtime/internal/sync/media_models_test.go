// [INPUT]: 个人媒体模型输入与控制面 HTTP 替身。
// [OUTPUT]: 验证五类接入、无密钥编辑、写入刷新、删除后旧列表晚到、共享以及所有权保护。
// [POS]: sync 个人媒体模型管理回归；不连接真实服务商。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package sync

import (
	"context"
	"encoding/json"
	"net/http"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/identity"
)

func mediaInput(kind, provider, modelID string) map[string]any {
	input := map[string]any{"kind": kind, "provider": provider, "model_id": modelID, "display_name": " Personal media ", "base_url": "https://upstream.example/v1/", "api_key": "private-key"}
	if kind == "image" {
		input["protocol"] = "image_generation"
		input["image_config"] = map[string]any{"qualities": []any{"1K", "2K"}, "aspect_ratios": []any{"1:1", "16:9"}, "default_quality": "2K", "default_aspect_ratio": "1:1"}
	} else {
		input["protocol"] = "video_generation"
		input["video_config"] = map[string]any{"modes": []any{"text_to_video"}, "defaults": map[string]any{"text_to_video": map[string]any{"resolution": "720p", "aspect_ratio": "16:9", "duration_seconds": float64(6)}}}
	}
	return input
}

func TestPersonalMediaModelInputs(t *testing.T) {
	for _, item := range []struct{ kind, provider, id string }{
		{"image", "openai_images", "gpt-image-2.5-sunburst"}, {"image", "openai_responses_image", "gpt-5"}, {"image", "xai", "grok-imagine-image-2.0"}, {"image", "agnes", "agnes-image-2.5-flash"},
		{"video", "xai", "grok-imagine-video-1.5"}, {"video", "minimax", "MiniMax-H3"}, {"video", "agnes", "agnes-video-2.5"}, {"video", "agnes", "agnes-video-2.5-flash"}, {"video", "volcengine", "doubao-seedance-2-0-260128"}, {"video", "volcengine", "doubao-seedance-2-5-260628"},
	} {
		t.Run(item.id, func(t *testing.T) {
			input := mediaInput(item.kind, item.provider, item.id)
			input["authorization"], input["credit_multiplier"] = map[string]any{"all_users": true}, float64(99)
			body, err := validateModelInput(input, true)
			if err != nil {
				t.Fatal(err)
			}
			if body["advanced_config"] != nil || body["authorization"] != nil || body["credit_multiplier"] != nil {
				t.Fatalf("unexpected privileged/text fields: %v", body)
			}
			if body["base_url"] != "https://upstream.example/v1" || body["display_name"] != "Personal media" {
				t.Fatalf("not normalized: %v", body)
			}
			delete(input, "api_key")
			if _, err := validateModelInput(input, false); err != nil {
				t.Fatalf("edit without new key: %v", err)
			}
			if _, err := validateModelInput(input, true); err == nil {
				t.Fatal("creation without key accepted")
			}
		})
	}
	input := mediaInput("video", "volcengine", "doubao-seedance-2-5-260628")
	defaults := input["video_config"].(map[string]any)["defaults"].(map[string]any)["text_to_video"].(map[string]any)
	defaults["duration_seconds"], defaults["generate_audio"] = float64(30), false
	if _, err := validateModelInput(input, true); err != nil {
		t.Fatalf("30 seconds/audio false rejected: %v", err)
	}
	for _, change := range []func(map[string]any){
		func(input map[string]any) { input["kind"] = "text" },
		func(input map[string]any) { input["provider"] = "other" },
		func(input map[string]any) { input["model_id"] = "unknown-model" },
		func(input map[string]any) { input["base_url"] = "https://host/v1?token=secret" },
		func(input map[string]any) { input["advanced_config"] = map[string]any{} },
		func(input map[string]any) { input["video_config"] = map[string]any{} },
	} {
		input := mediaInput("video", "xai", "grok-imagine-video-1.5")
		change(input)
		if _, err := validateModelInput(input, true); err == nil {
			t.Fatalf("invalid input accepted: %v", input)
		}
	}
}

func TestPersonalMediaSaveAndSharing(t *testing.T) {
	const id = "11111111-1111-4111-8111-111111111111"
	const recipient = "22222222-2222-4222-8222-222222222222"
	owner := "owner"
	var posted, shared map[string]any
	refreshes := 0
	detail := map[string]any{"id": id, "kind": "image", "protocol": "image_generation", "ownership_type": "user", "user": map[string]any{"id": owner}}
	api := packageAPI(t, func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/api/v1/models" && r.Method == "POST":
			_ = json.NewDecoder(r.Body).Decode(&posted)
			_ = json.NewEncoder(w).Encode(detail)
		case r.URL.Path == "/api/v1/models" && r.Method == "GET":
			refreshes++
			_ = json.NewEncoder(w).Encode(map[string]any{"version": "v1", "page": 1, "page_size": 100, "total_count": 0, "models": []any{}, "model_gateway": map[string]any{"authentication": "api_key", "base_url": "https://gateway.example/v1"}})
		case r.URL.Path == "/api/v1/models/"+id:
			current := map[string]any{}
			for key, value := range detail {
				current[key] = value
			}
			current["user"] = map[string]any{"id": owner}
			_ = json.NewEncoder(w).Encode(current)
		case r.URL.Path == "/api/v1/resources/shares":
			_ = json.NewDecoder(r.Body).Decode(&shared)
			w.WriteHeader(http.StatusNoContent)
		default:
			w.WriteHeader(404)
		}
	})
	c := New(Options{API: api, UserID: owner, Keys: &staticKeys{key: &identity.GatewayKey{ID: "key", APIKey: "gateway-key"}}})
	t.Cleanup(c.Stop)
	if _, err := c.SaveModel(context.Background(), "", "", mediaInput("image", "agnes", "agnes-image-2.5-flash"), false); err != nil {
		t.Fatal(err)
	}
	if posted["kind"] != "image" || posted["provider"] != "agnes" || refreshes != 1 {
		t.Fatalf("save/refresh: %v %d", posted, refreshes)
	}
	if err := c.ShareModel(context.Background(), id, []string{recipient}, nil); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(shared["user_ids"], []any{recipient}) || refreshes != 2 {
		t.Fatalf("sharing: %v %d", shared, refreshes)
	}
	shared = nil
	owner = "someone-else"
	if err := c.ShareModel(context.Background(), id, []string{recipient}, nil); err == nil {
		t.Fatal("recipient reshared owner's model")
	}
	if shared != nil {
		t.Fatal("unauthorized sharing reached write endpoint")
	}
}

func TestDeleteModelKeepsConfirmedRemovalWhenListReturnsLate(t *testing.T) {
	const id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
	gate := make(chan struct{})
	release := sync.OnceFunc(func() { close(gate) })
	defer release()
	api := packageAPI(t, func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodDelete && r.URL.Path == modelPath(id):
			w.WriteHeader(http.StatusNoContent)
		case r.Method == http.MethodGet && r.URL.Path == "/api/v1/models":
			<-gate
			_ = json.NewEncoder(w).Encode(map[string]any{"version": "v1", "models": []any{chatModel(id), chatModel("keep")}, "model_gateway": map[string]any{"authentication": "api_key", "base_url": "https://gateway.example/v1"}})
		default:
			t.Errorf("意外的请求 %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	})
	c := New(Options{API: api, UserID: "owner", Keys: &staticKeys{key: &identity.GatewayKey{ID: "k", APIKey: "sk"}}})
	t.Cleanup(c.Stop)
	c.directory.Seed(map[string]any{"version": "v1", "models": []any{chatModel(id), chatModel("keep")}})
	if len(c.Models()) != 2 {
		t.Fatal("模型目录未初始化")
	}
	published := make(chan struct{}, 1)
	c.OnStatus = func() { published <- struct{}{} }
	if err := c.DeleteModel(t.Context(), strings.ToUpper(id), true); err != nil {
		t.Fatal(err)
	}
	check := func() {
		t.Helper()
		if rows := c.Models(); len(rows) != 1 || rows[0].ID != "keep" {
			t.Fatalf("删除后的目录 %v", rows)
		}
	}
	check()
	release()
	select {
	case <-published:
		check()
	case <-time.After(3 * time.Second):
		t.Fatal("后台模型目录未发布")
	}
}
