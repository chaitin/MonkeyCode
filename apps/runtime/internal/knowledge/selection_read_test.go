// [INPUT]: 依赖同一 gateway 的授权失败、kb_get 开关与可取消 HTTP 读取。
// [OUTPUT]: 验证聚合查询不回退 OAuth，保留 gateway 错误、拒绝错库回执并随会话撤权取消。
// [POS]: selection_read.go 的鉴权回归；证明列表和标签与普通工具共享出站权限。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package knowledge

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
)

func TestSelectionGatewayFailuresNeverFallBackToOAuth(t *testing.T) {
	for _, test := range []struct {
		name   string
		status int
		reply  string
		want   int
	}{
		{"key-revoked", 401, `{"jsonrpc":"2.0","id":null,"error":{"code":-32000,"message":"invalid_key"}}`, 401},
		{"forbidden", 403, `{"jsonrpc":"2.0","id":null,"error":{"code":-32000,"message":"forbidden"}}`, 403},
		{"unavailable", 503, "temporarily unavailable", 503},
		{"tool-error", 200, `{"jsonrpc":"2.0","id":$ID,"result":{"isError":true,"structuredContent":{"code":"kb_not_found","revision":9007199254740993}}}`, 200},
		{"rpc-error", 200, `{"jsonrpc":"2.0","id":$ID,"error":{"code":-32601,"message":"disabled","data":{"revision":9007199254740993}}}`, 200},
		{"malformed", 200, "not JSON", 502},
		{"missing-data", 200, `{"jsonrpc":"2.0","id":$ID,"result":{}}`, 502},
		{"wrong-request", 200, `{"jsonrpc":"2.0","id":"other","result":{"structuredContent":{"id":"` + kbA + `","enabled":true}}}`, 502},
		{"wrong-library", 200, `{"jsonrpc":"2.0","id":$ID,"result":{"structuredContent":{"id":"` + kbC + `","enabled":true,"name":"secret-library"}}}`, 200},
		{"disabled-library", 200, `{"jsonrpc":"2.0","id":$ID,"result":{"structuredContent":{"id":"` + kbA + `","enabled":false,"name":"secret-library"}}}`, 200},
		{"redirect", 307, "", 502},
	} {
		t.Run(test.name, func(t *testing.T) {
			var reads, oauth atomic.Int32
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.RequestURI() != "/gateway-entry?configured=1" || r.Header.Get("Authorization") != "Bearer gateway-key" {
					t.Error("gateway was bypassed", r.URL)
				}
				var input struct {
					ID     json.RawMessage
					Method string
					Params struct {
						Name      string
						Arguments map[string]any
					}
				}
				_ = json.NewDecoder(r.Body).Decode(&input)
				if input.Method == "tools/list" {
					writeCatalog(w, fixtureCatalog)
					return
				}
				reads.Add(1)
				if input.Params.Name != "kb_get" || input.Params.Arguments["kb_id"] != kbA {
					t.Error("unscoped helper call", input)
				}
				for _, name := range []string{"Cookie", "Origin", "X-Untrusted"} {
					if r.Header.Get(name) != "" {
						t.Error("caller header leaked", name)
					}
				}
				if r.Header.Get("Mcp-Session-Id") != "remote-session" || r.Header.Get("Mcp-Protocol-Version") != "2025-11-25" {
					t.Error("MCP protocol headers lost")
				}
				w.Header().Set("Content-Type", "application/json")
				w.Header().Set("WWW-Authenticate", `Bearer error="invalid_token"`)
				w.Header().Set("Retry-After", "5")
				w.Header().Set("Set-Cookie", "private=server")
				w.Header().Set("Location", "/fallback")
				w.WriteHeader(test.status)
				_, _ = io.WriteString(w, strings.ReplaceAll(test.reply, "$ID", string(input.ID)))
			}))
			defer upstream.Close()
			g := New(func(_ context.Context, id string) (map[string]any, error) {
				oauth.Add(1)
				return map[string]any{"id": id, "enabled": true}, nil
			}, "me")
			local := httptest.NewServer(g)
			defer local.Close()
			g.Attach(local.URL)
			bound := g.Bind("s", "", engine.MCPServer{URL: upstream.URL + "/gateway-entry?configured=1", Headers: map[string]string{"Authorization": "Bearer gateway-key"}}, []string{kbA})
			discover(t, bound)
			headers := http.Header{"Mcp-Session-Id": {"remote-session"}, "Mcp-Protocol-Version": {"2025-11-25"}, "Cookie": {"caller=secret"}, "Origin": {"https://invalid.example"}, "X-Untrusted": {"caller"}}
			for _, name := range []string{"kb_list", "kb_list_tags"} {
				body := `{"jsonrpc":"2.0","id":9007199254740993,"method":"tools/call","params":{"name":"` + name + `","arguments":{}}}`
				response := gatewayRequest(t, bound, http.MethodPost, body, headers)
				data := responseText(t, response)
				if response.StatusCode != test.want || strings.Contains(data, "secret-library") || response.Header.Get("Set-Cookie") != "" {
					t.Fatal("gateway failure not preserved", response.StatusCode, data)
				}
				if test.status >= 400 || test.name == "tool-error" || test.name == "rpc-error" {
					if response.Header.Get("Retry-After") != "5" || response.Header.Get("WWW-Authenticate") == "" {
						t.Fatal("gateway error headers lost")
					}
				}
				if strings.Contains(data, `"jsonrpc"`) {
					var result map[string]any
					decoder := json.NewDecoder(strings.NewReader(data))
					decoder.UseNumber()
					if decoder.Decode(&result) != nil || result["id"] != json.Number("9007199254740993") {
						t.Fatal("outer request ID lost", data)
					}
					if test.name == "tool-error" && result["result"].(map[string]any)["isError"] != true {
						t.Fatal("tool error flattened", data)
					}
					if test.name == "tool-error" && result["result"].(map[string]any)["structuredContent"].(map[string]any)["revision"] != json.Number("9007199254740993") {
						t.Fatal("tool error precision lost", data)
					}
					if test.name == "rpc-error" && result["error"].(map[string]any)["data"].(map[string]any)["revision"] != json.Number("9007199254740993") {
						t.Fatal("RPC error precision lost", data)
					}
				}
			}
			if reads.Load() != 2 || oauth.Load() != 0 {
				t.Fatal("failed reads retried or fell back to OAuth", reads.Load(), oauth.Load())
			}
		})
	}
}

func TestSelectionRequiresEnabledGatewayGet(t *testing.T) {
	for _, mode := range []string{"disabled", "missing", "filtered"} {
		t.Run(mode, func(t *testing.T) {
			var reads atomic.Int32
			catalog := fixtureCatalog
			if mode == "missing" {
				catalog = strings.ReplaceAll(catalog, `"name":"kb_get"`, `"name":"another_tool"`)
			}
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				data, _ := io.ReadAll(r.Body)
				if strings.Contains(string(data), `"method":"tools/list"`) {
					writeCatalog(w, catalog)
					return
				}
				reads.Add(1)
			}))
			defer upstream.Close()
			g := localGateway(t)
			server := engine.MCPServer{URL: upstream.URL}
			if mode == "disabled" {
				server.ToolStates = map[string]bool{"kb_get": false}
			}
			if mode == "filtered" {
				server.ToolFilter = &engine.ToolFilter{Whitelist: []string{"kb_list", "kb_list_tags"}}
			}
			bound := g.Bind("s", "", server, []string{kbA})
			discover(t, bound)
			for _, name := range []string{"kb_list", "kb_list_tags"} {
				if out := callTool(t, bound, name, map[string]any{}); out["error"] == nil {
					t.Fatal("disabled dependency bypassed", out)
				}
			}
			if reads.Load() != 0 {
				t.Fatal("disabled helper reached gateway")
			}
		})
	}
}

func TestSelectionGatewayReadCancelledWithSession(t *testing.T) {
	started, cancelled := make(chan struct{}), make(chan struct{})
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		data, _ := io.ReadAll(r.Body)
		if strings.Contains(string(data), `"method":"tools/list"`) {
			writeCatalog(w, fixtureCatalog)
			return
		}
		close(started)
		<-r.Context().Done()
		close(cancelled)
	}))
	defer upstream.Close()
	g := localGateway(t)
	bound := g.Bind("s", "", engine.MCPServer{URL: upstream.URL}, []string{kbA})
	discover(t, bound)
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, http.MethodPost, bound.URL, strings.NewReader(rpcBody("tools/call", map[string]any{"name": "kb_list_tags", "arguments": map[string]any{}})))
	req.Header.Set("Authorization", bound.Headers["Authorization"])
	done := make(chan struct{})
	go func() {
		defer close(done)
		resp, err := http.DefaultClient.Do(req)
		if err == nil {
			_, _ = io.Copy(io.Discard, resp.Body)
			_ = resp.Body.Close()
		}
	}()
	select {
	case <-started:
	case <-ctx.Done():
		t.Fatal("lookup did not start")
	}
	g.Forget("s")
	select {
	case <-cancelled:
	case <-ctx.Done():
		t.Fatal("gateway lookup was not cancelled")
	}
	select {
	case <-done:
	case <-ctx.Done():
		t.Fatal("caller did not return")
	}
}
