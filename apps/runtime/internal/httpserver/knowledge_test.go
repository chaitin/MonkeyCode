// [INPUT]: 依赖真实本机 HTTP 入口、知识库网关与隔离的服务端 MCP。
// [OUTPUT]: 验证 Host/Origin 检查、会话凭据隔离、撤销与跨会话独立性。
// [POS]: 知识库网关的路由集成回归；宿主 token 不能替代会话范围凭据。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package httpserver

import (
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/knowledge"
)

func TestKnowledgeRouteRequiresIndependentSessionScope(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer account-secret" {
			t.Error("upstream did not receive account credentials")
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"jsonrpc":"2.0","id":1,"result":{}}`)
	}))
	defer upstream.Close()
	gateway := knowledge.New(nil, "me")
	server, err := Start(Options{Token: "host-secret", Origins: []string{"app://monkeyai"}, Knowledge: gateway})
	if err != nil {
		t.Fatal(err)
	}
	defer server.Close()
	base := fmt.Sprintf("http://127.0.0.1:%d", server.Port)
	gateway.Attach(base)
	config := engine.MCPServer{URL: upstream.URL, Headers: map[string]string{"Authorization": "Bearer account-secret"}}
	first := gateway.Bind("first", "", config, []string{"10000000-0000-4000-8000-000000000001"})
	second := gateway.Bind("second", "", config, []string{"10000000-0000-4000-8000-000000000002"})
	check := func(path, authorization, origin, host string, want int) {
		t.Helper()
		req, err := http.NewRequest(http.MethodPost, base+path, strings.NewReader(`{"jsonrpc":"2.0","id":7,"method":"ping"}`))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Authorization", authorization)
		if origin != "" {
			req.Header.Set("Origin", origin)
		}
		if host != "" {
			req.Host = host
		}
		response, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer response.Body.Close()
		if response.StatusCode != want {
			t.Fatalf("%s: status %d, want %d", path, response.StatusCode, want)
		}
	}
	for _, token := range []string{"", "Bearer host-secret", "Bearer account-secret"} {
		check(knowledge.Path, token, "", "", http.StatusUnauthorized)
	}
	check(knowledge.Path, first.Headers["Authorization"], "", "", http.StatusOK)
	check(knowledge.Path, first.Headers["Authorization"], "app://monkeyai", "", http.StatusOK)
	check(knowledge.Path, first.Headers["Authorization"], "https://untrusted.invalid", "", http.StatusForbidden)
	check(knowledge.Path, first.Headers["Authorization"], "", "untrusted.invalid", http.StatusForbidden)
	check("/health", first.Headers["Authorization"], "", "", http.StatusUnauthorized)
	gateway.Forget("first")
	check(knowledge.Path, first.Headers["Authorization"], "", "", http.StatusUnauthorized)
	check(knowledge.Path, second.Headers["Authorization"], "", "", http.StatusOK)
}
