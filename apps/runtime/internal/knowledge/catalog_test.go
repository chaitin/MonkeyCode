// [INPUT]: 依赖可控并发目录响应、非法目录结构与真实知识库代理。
// [OUTPUT]: 验证过期目录不能恢复旧规则，失败刷新不能保留旧工具，枚举收窄保留服务端限制。
// [POS]: 动态发现的拒绝边界回归；与 policy_test.go 的正常分页互补。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package knowledge

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
)

func TestCatalogLateRefreshCannotRestoreOldRules(t *testing.T) {
	started, release := make(chan struct{}), make(chan struct{})
	var once sync.Once
	unblock := func() { once.Do(func() { close(release) }) }
	var listings, calls atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		if !strings.Contains(string(body), `"method":"tools/list"`) {
			calls.Add(1)
			return
		}
		if listings.Add(1) == 1 {
			close(started)
			select {
			case <-release:
			case <-r.Context().Done():
				return
			}
			writeCatalog(w, fixtureCatalog)
			return
		}
		writeCatalog(w, `{"tools":[]}`)
	}))
	defer upstream.Close()
	defer unblock()
	g := localGateway(t)
	bound := g.Bind("s", "", engine.MCPServer{URL: upstream.URL}, []string{kbA})
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, http.MethodPost, bound.URL, strings.NewReader(rpcBody("tools/list", nil)))
	req.Header.Set("Authorization", bound.Headers["Authorization"])
	done := make(chan int, 1)
	go func() {
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			done <- 0
			return
		}
		defer resp.Body.Close()
		_, _ = io.Copy(io.Discard, resp.Body)
		done <- resp.StatusCode
	}()
	select {
	case <-started:
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	discover(t, bound)
	unblock()
	select {
	case status := <-done:
		if status != http.StatusBadGateway {
			t.Fatal("stale catalog accepted", status)
		}
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	if out := callTool(t, bound, "future_single", map[string]any{"kb_id": kbA}); out["error"] == nil || calls.Load() != 0 {
		t.Fatal("stale rule restored", out)
	}
}

func TestCatalogFailedRefreshRevokesOldRules(t *testing.T) {
	for _, bad := range []string{`{"tools":null}`, `{"tools":[{"name":"x"},{"name":"x"}]}`, `{"nextCursor":"bad"}`} {
		t.Run(bad, func(t *testing.T) {
			var broken atomic.Bool
			var calls atomic.Int32
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				body, _ := io.ReadAll(r.Body)
				if !strings.Contains(string(body), `"method":"tools/list"`) {
					calls.Add(1)
					return
				}
				if broken.Load() {
					writeCatalog(w, bad)
					return
				}
				writeCatalog(w, fixtureCatalog)
			}))
			defer upstream.Close()
			g := localGateway(t)
			bound := g.Bind("s", "", engine.MCPServer{URL: upstream.URL}, []string{kbA})
			discover(t, bound)
			broken.Store(true)
			response := gatewayRequest(t, bound, http.MethodPost, rpcBody("tools/list", nil), nil)
			if response.StatusCode != http.StatusBadGateway {
				t.Fatal("invalid catalog passed", response.StatusCode)
			}
			if out := callTool(t, bound, "kb_get", map[string]any{"kb_id": kbA}); out["error"] == nil || calls.Load() != 0 {
				t.Fatal("old rule survived failed refresh", out)
			}
		})
	}
}

func TestCatalogKeepsServerEnumAndUnknownMetadata(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		writeCatalog(w, `{"tools":[{"name":"future_enum","annotations":{"readOnlyHint":true},"outputSchema":{"type":"object"},"_meta":{"extra":"retained"},"inputSchema":{"type":"object","properties":{"kb_id":{"type":"string","enum":["`+kbB+`","`+kbC+`"]}},"required":["kb_id"]}}]}`)
	}))
	defer upstream.Close()
	g := localGateway(t)
	bound := g.Bind("s", "", engine.MCPServer{URL: upstream.URL}, []string{kbA, kbB})
	directory := discover(t, bound)
	tool := directory["tools"].([]any)[0].(map[string]any)
	property := tool["inputSchema"].(map[string]any)["properties"].(map[string]any)["kb_id"].(map[string]any)
	if !reflect.DeepEqual(property["enum"], []any{kbB}) || tool["_meta"].(map[string]any)["extra"] != "retained" || tool["outputSchema"].(map[string]any)["type"] != "object" || tool["annotations"].(map[string]any)["readOnlyHint"] != true {
		t.Fatal("server contract overwritten", tool)
	}
}
