// [INPUT]: 依赖原始 MCP 权限回执、服务端状态码和既有 MCP 入口的 HTTP 替身。
// [OUTPUT]: 验证错误与批量失败原样透传、写入不重试、不改用其他路径及不跟随跳转。
// [POS]: 薄代理的拒绝边界回归；服务端承担工具权限与文档版本校验。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package knowledge

import (
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
)

func TestGatewayPreservesServerErrorsWithoutReplay(t *testing.T) {
	for _, status := range []int{200, 400, 401, 403, 404, 412, 428, 503} {
		t.Run(fmt.Sprint(status), func(t *testing.T) {
			var calls atomic.Int32
			body := "{\"jsonrpc\":\"2.0\",\"id\":7,\"result\":{\"isError\":true,\"structuredContent\":{\"code\":\"document_revision_conflict\",\"references\":{\"revision\":9007199254740993}}}}"
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				raw, _ := io.ReadAll(r.Body)
				if strings.Contains(string(raw), `"method":"tools/list"`) {
					writeCatalog(w, fixtureCatalog)
					return
				}
				calls.Add(1)
				if r.URL.Path != "/mcp/kb" {
					t.Error("configured endpoint changed")
				}
				w.Header().Set("Content-Type", "application/json")
				w.Header().Set("WWW-Authenticate", "Bearer")
				w.Header().Set("Retry-After", "5")
				w.WriteHeader(status)
				_, _ = io.WriteString(w, body)
			}))
			defer upstream.Close()
			gateway := localGateway(t)
			bound := gateway.Bind("session", "", engine.MCPServer{URL: upstream.URL + "/mcp/kb"}, []string{kbA})
			discover(t, bound)
			response := gatewayRequest(t, bound, http.MethodPost, rpcBody("tools/call", map[string]any{"name": "future_single", "arguments": map[string]any{"kb_id": kbA, "ids": []string{"doc"}}}), nil)
			if response.StatusCode != status || responseText(t, response) != body || response.Header.Get("WWW-Authenticate") != "Bearer" || response.Header.Get("Retry-After") != "5" {
				t.Fatal("server error was hidden or rewritten", response.StatusCode)
			}
			if calls.Load() != 1 {
				t.Fatal("write was retried or discovery added", calls.Load())
			}
		})
	}
}

func TestGatewayDoesNotFallBackOrFollowRedirects(t *testing.T) {
	for _, status := range []int{404, 405, 307, 308} {
		t.Run(fmt.Sprint(status), func(t *testing.T) {
			var calls, unrestricted atomic.Int32
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls.Add(1)
				if r.URL.Path != "/mcp/kb" {
					unrestricted.Add(1)
					w.WriteHeader(200)
					return
				}
				w.Header().Set("Location", "/different")
				w.WriteHeader(status)
				_, _ = io.WriteString(w, "endpoint unavailable")
			}))
			defer upstream.Close()
			gateway := localGateway(t)
			bound := gateway.Bind("session", "", engine.MCPServer{URL: upstream.URL + "/mcp/kb"}, []string{kbA})
			response := gatewayRequest(t, bound, http.MethodPost, rpcBody("ping", nil), nil)
			want := status
			if status >= 300 && status < 400 {
				want = http.StatusBadGateway
			}
			if response.StatusCode != want || calls.Load() != 1 || unrestricted.Load() != 0 {
				t.Fatal("unsupported scope downgraded or redirected", response.StatusCode, calls.Load(), unrestricted.Load())
			}
		})
	}
}

func TestGatewayClosesLocalSessionWithoutForwardingDeletion(t *testing.T) {
	var calls atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		w.WriteHeader(http.StatusNoContent)
	}))
	defer upstream.Close()
	gateway := localGateway(t)
	bound := gateway.Bind("session", "", engine.MCPServer{URL: upstream.URL + "/mcp/kb"}, []string{kbA})
	headers := http.Header{}
	headers.Set("Mcp-Session-Id", "remote-session")
	response := gatewayRequest(t, bound, http.MethodDelete, "", headers)
	if response.StatusCode != http.StatusNoContent || calls.Load() != 0 {
		t.Fatal("local deletion reached account endpoint")
	}
}
