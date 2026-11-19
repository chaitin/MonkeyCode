// [INPUT]: 本机 ACP、资源写入替身和可阻塞的控制面分页目录。
// [OUTPUT]: 验证四类资源的写入回执先于列表返回，连接器首份凭证只触发一次连接器目录读取。
// [POS]: 设置页与运行时的写入时序回归；测试目录与账号完全隔离。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"encoding/json"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	configsync "github.com/chaitin/MonkeyAI/runtime/internal/sync"
	"github.com/google/uuid"
)

func TestCatalogWriteReturnsWhileListIsBlocked(t *testing.T) {
	for _, kind := range []string{"model", "skill", "expert", "connector", "connectorWithCredential"} {
		t.Run(kind, func(t *testing.T) {
			inline := kind == "connectorWithCredential"
			resource := kind
			if inline {
				resource = "connector"
			}
			a, _ := configApp(t, access.ResourcesManage, access.SessionRead)
			id := uuid.NewString()
			directory := "/api/v1/" + resource + "s"
			gate := make(chan struct{})
			release := sync.OnceFunc(func() { close(gate) })
			defer release()
			published := make(chan struct{}, 4)
			var lists, writes atomic.Int32
			api := expertImportRPCBackend(t, a, func(w http.ResponseWriter, r *http.Request) {
				switch {
				case r.Method == "POST" && (r.URL.Path == directory || r.URL.Path == directory+"/"+id+"/credentials"):
					writes.Add(1)
					row := map[string]any{"id": id, "name": "audit", "revision": 1, "ownership_type": "user", "user": map[string]any{"id": a.opts.UserID}}
					if r.URL.Path != directory {
						row["id"], row["connector_id"] = uuid.NewString(), id
					}
					w.Header().Set("ETag", `"1"`)
					_ = json.NewEncoder(w).Encode(row)
				case r.Method == "GET" && (r.URL.Path == directory || inline && r.URL.Path == "/api/v1/experts"):
					if r.URL.Path == directory {
						lists.Add(1)
					}
					<-gate
					key := strings.TrimPrefix(r.URL.Path, "/api/v1/")
					_ = json.NewEncoder(w).Encode(map[string]any{"version": "v1", key: []any{}, "model_gateway": map[string]any{"authentication": "api_key", "base_url": "https://example.invalid/v1"}})
				case r.Method == "POST" && r.URL.Path == "/api/v1/api-keys":
					_ = json.NewEncoder(w).Encode(map[string]any{"id": "test", "api_key": "fixture"})
				default:
					t.Errorf("意外的请求 %s %s", r.Method, r.URL.Path)
					w.WriteHeader(http.StatusNotFound)
				}
			})
			a.resources = configsync.NewResourceSync(configsync.ResourceOptions{API: api, ProfileDir: a.opts.ProfileDir, UserID: a.opts.UserID})
			t.Cleanup(a.resources.Stop)
			a.configSync.OnStatus = func() { published <- struct{}{} }
			a.resources.OnStatus = a.configSync.OnStatus
			wire := expertImportLocalRPC(t, a)
			method := "_monkeyai/resources/save"
			input := map[string]any{"name": "audit", "prompt": "test", "url": "https://example.invalid", "authorization_mode": "none"}
			params := map[string]any{"kind": resource, "input": input}
			switch resource {
			case "skill":
				method = "_monkeyai/resources/skills/create"
				params = map[string]any{"name": "audit", "description": "test", "content": "test"}
			case "model":
				method = "_monkeyai/config/models/save"
				params = map[string]any{"input": map[string]any{"kind": "image", "provider": "agnes", "protocol": "image_generation", "model_id": "agnes-image-2.5-flash", "display_name": "test", "api_key": "fixture", "base_url": "https://example.invalid", "image_config": map[string]any{"qualities": []string{"1K"}, "aspect_ratios": []string{"1:1"}, "default_quality": "1K", "default_aspect_ratio": "1:1"}}}
			}
			mode := "background"
			if inline {
				mode = "afterCredential"
			}
			params["_meta"] = map[string]string{"catalogRefresh": mode}
			reply, _ := fileProjectionRPC(t, wire, method, params)
			if !strings.Contains(string(reply.Result), `"configRead"`) || writes.Load() != 1 {
				t.Fatalf("写入未确认或回执包含完整配置 %s", reply.Result)
			}
			if inline {
				fileProjectionRPC(t, wire, "_monkeyai/resources/connectors/credentials/create", map[string]any{
					"id": id, "input": map[string]any{"name": "test", "http_headers": map[string]string{"Authorization": "test"}},
					"_meta": map[string]string{"catalogRefresh": "background"},
				})
				if writes.Load() != 2 {
					t.Fatal("定义与凭证必须各保存一次")
				}
			}
			release()
			expected := 1
			if inline {
				expected = 2 // 连接器和引用它的专家各发布一次。
			}
			for range expected {
				select {
				case <-published:
				case <-time.After(3 * time.Second):
					t.Fatal("等待后台目录发布超时")
				}
			}
			if lists.Load() != 1 {
				t.Fatalf("本类目录读取次数 %d", lists.Load())
			}
		})
	}
}
