// [INPUT]: 依赖真实 ACP 连接、账号身份和知识库 HTTP 替身。
// [OUTPUT]: 验证全部可访问库的真实 ACP 查询、旧账号零请求、远程禁用和旧服务器能力错误。
// [POS]: 知识库账号代理的权限回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/session"
	"github.com/google/uuid"
)

func TestKnowledgeListAllThroughACP(t *testing.T) {
	id, user := uuid.NewString(), uuid.NewString()
	requests := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests++
		if r.Method != http.MethodGet || r.URL.Path != "/api/v1/kb" || r.URL.Query().Get("owner") != "all" || r.URL.Query().Get("q") != "产品" {
			t.Errorf("unexpected knowledge query: %s %s", r.Method, r.URL)
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"knowledge_bases": []any{map[string]any{"id": id, "name": "产品文档", "enabled": true}}, "total_count": 1, "page": 1, "page_size": 20, "version": "fixture"})
	}))
	defer server.Close()
	api := controlplane.New(server.URL, func(context.Context) (string, error) { return "oauth", nil })
	defer api.Stop()
	a := &App{opts: Options{UserID: user}, api: api, router: jsonrpc.NewRouter(), clients: session.NewRegistry(nil)}
	a.registerKnowledge()
	wire := newRemoteTestTransport()
	conn := a.Connect(t.Context(), wire, false)
	defer conn.Close()
	p := map[string]any{"serverUrl": server.URL, "userId": user, "owner": "all", "page": 1, "page_size": 20, "q": "产品"}
	reply := wire.call(t, "_monkeyai/kb/list", p)
	if reply.Error != nil {
		t.Fatalf("all knowledge query rejected before listing: %+v", reply.Error)
	}
	var result map[string]any
	if err := json.Unmarshal(reply.Result, &result); err != nil {
		t.Fatal(err)
	}
	items := result["knowledge_bases"].([]any)
	if len(items) != 1 || items[0].(map[string]any)["id"] != id || requests != 1 {
		t.Fatalf("unexpected knowledge list: %+v (requests=%d)", result, requests)
	}
	p["owner"] = "invalid"
	if rejected := wire.call(t, "_monkeyai/kb/list", p); rejected.Error == nil || requests != 1 {
		t.Fatal("invalid owner was not rejected before HTTP")
	}
}

func TestKnowledgeAccountScopeAndOldServer(t *testing.T) {
	requests := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { requests++; w.WriteHeader(404) }))
	defer server.Close()
	api := controlplane.New(server.URL, func(context.Context) (string, error) { return "oauth", nil })
	defer api.Stop()
	user := uuid.NewString()
	a := &App{opts: Options{UserID: user}, api: api, router: jsonrpc.NewRouter(), clients: session.NewRegistry(nil)}
	a.registerKnowledge()
	wire := newRemoteTestTransport()
	conn := a.Connect(t.Context(), wire, false)
	defer conn.Close()
	p := map[string]any{"serverUrl": server.URL, "userId": user, "owner": "team", "page": 1, "page_size": 20}
	for _, field := range []string{"serverUrl", "userId"} {
		old := p[field]
		p[field] = "other"
		if reply := wire.call(t, "_monkeyai/kb/list", p); reply.Error == nil {
			t.Fatal("old account accepted")
		}
		p[field] = old
	}
	if requests != 0 {
		t.Fatal("old account reached server")
	}
	if reply := wire.call(t, "_monkeyai/kb/list", p); reply.Error == nil || reply.Error.Data.(map[string]any)["reason"] != "knowledge_unavailable" {
		t.Fatal(reply.Error)
	}
	for _, action := range []string{"list", "get", "save", "delete", "documents/list", "documents/get", "documents/save", "documents/delete"} {
		if _, allowed := remoteScope("_monkeyai/kb/"+action, nil); allowed {
			t.Fatal("remote execution can access account knowledge")
		}
	}
}
