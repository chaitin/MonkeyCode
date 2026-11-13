// [INPUT]: 依赖真实 ACP 连接、账号身份和知识库 HTTP 替身。
// [OUTPUT]: 验证旧账号零请求、远程禁用和旧服务器能力错误。
// [POS]: 知识库账号代理的权限回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/session"
	"github.com/google/uuid"
)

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
