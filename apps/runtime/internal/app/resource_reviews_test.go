// [INPUT]: 依赖真实 ACP 连接和可记录路径与账号令牌的 HTTP 替身。
// [OUTPUT]: 验证六类审核查询的账号隔离、分页、参数拒绝与旧服务端兼容。
// [POS]: 管理页审核查询的端到端传输回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/session"
)

func TestMemberResourceReviewLists(t *testing.T) {
	const id = "74567ef2-8619-4c87-a76c-42d142db87b4"
	for _, route := range []string{"mine", "share-history"} {
		method := "_monkeyai/resources/" + route
		if _, allowed := remoteScope(method, nil); allowed {
			t.Fatal("account review exposed to execution device")
		}
		for _, kind := range []string{"model", "skill", "rule", "expert", "connector", "kb"} {
			t.Run(route+"/"+kind, func(t *testing.T) {
				status := http.StatusOK
				body := ""
				calls := 0
				server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					calls++
					q := r.URL.Query()
					if r.Method != "GET" || r.Header.Get("Authorization") != "Bearer oauth" || q.Get("resource_type") != kind {
						t.Errorf("unexpected request %v", r.URL)
					}
					if route == "mine" && (q.Get("page") != "2" || q.Get("page_size") != "100" || r.URL.Path != "/api/v1/resources/mine") {
						t.Error(r.URL)
					}
					if route == "share-history" && (q.Get("resource_id") != id || r.URL.Path != "/api/v1/resources/shares") {
						t.Error(r.URL)
					}
					w.WriteHeader(status)
					if status == 200 {
						_, _ = io.WriteString(w, `{"ok":true}`)
					} else {
						_, _ = io.WriteString(w, body)
					}
				}))
				defer server.Close()
				api := controlplane.New(server.URL, func(context.Context) (string, error) { return "oauth", nil })
				defer api.Stop()
				a := &App{opts: Options{UserID: "me"}, api: api, router: jsonrpc.NewRouter(), clients: session.NewRegistry(nil)}
				a.registerResources()
				wire := newRemoteTestTransport()
				conn := a.Connect(t.Context(), wire, false)
				defer conn.Close()
				p := params{"serverUrl": server.URL, "userId": "other", "kind": kind}
				if route == "mine" {
					p["page"] = 2
				} else {
					p["id"] = id
				}
				if r := wire.call(t, method, p); r.Error == nil || calls != 0 {
					t.Fatal("request escaped account scope")
				}
				p["userId"] = "me"
				if r := wire.call(t, method, p); r.Error != nil || string(r.Result) != `{"ok":true}` {
					t.Fatalf("lost result %s %v", r.Result, r.Error)
				}
				status = 404
				if r := wire.call(t, method, p); r.Error != nil || string(r.Result) != `{"unsupported":true}` {
					t.Fatal("did not recognize unavailable endpoint")
				}
				if route == "share-history" {
					body = `{"error":{"code":"not_found"}}`
					if r := wire.call(t, method, p); r.Error == nil {
						t.Fatal("missing resource was treated as an old server")
					}
				}
				status = 403
				if r := wire.call(t, method, p); r.Error == nil {
					t.Fatal("permission failure was hidden")
				}
				if route == "mine" {
					p["page"] = 1.5
				} else {
					p["id"] = "invalid"
				}
				before := calls
				if r := wire.call(t, method, p); r.Error == nil || calls != before {
					t.Fatal("invalid parameters reached server")
				}
			})
		}
	}
}
