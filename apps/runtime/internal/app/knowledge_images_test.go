// [INPUT]: 依赖真实 ACP、知识库 HTTP 替身和账号资源图片缓存。
// [OUTPUT]: 验证知识库图标通过独立账号方法返回，跨账号与非法 ID 零请求，远程执行通道拒绝访问。
// [POS]: 知识库图标账号边界回归，不初始化会话执行连接。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/session"
	configsync "github.com/chaitin/MonkeyAI/runtime/internal/sync"
	"github.com/google/uuid"
)

func TestKnowledgeImageThroughAccountACP(t *testing.T) {
	id, user := uuid.NewString(), uuid.NewString()
	path := "/api/v1/kb/" + id + "/avatar?v=one"
	png, _ := base64.StdEncoding.DecodeString("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==")
	var requests atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		if r.Header.Get("Authorization") != "Bearer oauth" {
			t.Error("missing current account authentication")
		}
		switch r.URL.Path {
		case "/api/v1/kb/" + id:
			w.Header().Set("ETag", `"1"`)
			_ = json.NewEncoder(w).Encode(map[string]any{"id": id, "revision": 1, "avatar_path": path})
		case "/api/v1/kb/" + id + "/avatar":
			_, _ = w.Write(png)
		default:
			t.Errorf("unexpected request: %s", r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer server.Close()
	api := controlplane.New(server.URL, func(context.Context) (string, error) { return "oauth", nil })
	defer api.Stop()
	resources := configsync.NewResourceSync(configsync.ResourceOptions{API: api, UserID: user, ProfileDir: t.TempDir()})
	defer resources.Stop()
	a := &App{opts: Options{UserID: user}, api: api, resources: resources, router: jsonrpc.NewRouter(), clients: session.NewRegistry(nil)}
	a.resourceClient = controlplane.NewResourceClient(api, user)
	a.registerKnowledge()
	wire := newRemoteTestTransport()
	conn := a.Connect(t.Context(), wire, false)
	defer conn.Close()
	p := map[string]any{"serverUrl": server.URL, "userId": user, "id": id}
	for _, field := range []string{"serverUrl", "userId", "id"} {
		old := p[field]
		p[field] = "../other"
		if reply := wire.call(t, "_monkeyai/kb/image", p); reply.Error == nil {
			t.Fatalf("invalid %s accepted", field)
		}
		p[field] = old
	}
	if requests.Load() != 0 {
		t.Fatal("invalid image request reached server")
	}
	reply := wire.call(t, "_monkeyai/kb/image", p)
	if reply.Error != nil {
		t.Fatal(reply.Error)
	}
	var result map[string]any
	if err := json.Unmarshal(reply.Result, &result); err != nil || result["path"] != path || result["dataUrl"] != "data:image/png;base64,"+base64.StdEncoding.EncodeToString(png) || requests.Load() != 2 {
		t.Fatalf("invalid image receipt: %s err=%v requests=%d", reply.Result, err, requests.Load())
	}
	if _, allowed := remoteScope("_monkeyai/kb/image", nil); allowed {
		t.Fatal("execution connection can access account knowledge images")
	}
}
