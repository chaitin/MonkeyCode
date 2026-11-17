// [INPUT]: 依赖真实 HTTP 服务、会话凭据与既有 MCP 入口。
// [OUTPUT]: 验证检查范围后原样转发、凭据隔离及配置变化和关闭撤权。
// [POS]: Gateway 的生命周期回归；范围规则由服务端工具目录发现，runtime 不维护业务工具名单。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package knowledge

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
)

const kbA = "10000000-0000-4000-8000-000000000001"
const kbB = "10000000-0000-4000-8000-000000000002"
const kbC = "10000000-0000-4000-8000-000000000003"

func localGateway(t *testing.T) *Gateway {
	t.Helper()
	gateway := New(nil, "me")
	local := httptest.NewServer(gateway)
	t.Cleanup(local.Close)
	gateway.Attach(local.URL)
	return gateway
}

func gatewayRequest(t *testing.T, target engine.MCPServer, method, body string, headers http.Header) *http.Response {
	t.Helper()
	req, err := http.NewRequestWithContext(t.Context(), method, target.URL, strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	req.Header = headers.Clone()
	if req.Header == nil {
		req.Header = http.Header{}
	}
	req.Header.Set("Authorization", target.Headers["Authorization"])
	response, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = response.Body.Close() })
	return response
}

func responseText(t *testing.T, response *http.Response) string {
	t.Helper()
	data, err := io.ReadAll(response.Body)
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

func TestGatewayProxiesValidatedCallsWithoutRewriting(t *testing.T) {
	bodies := []string{
		`{ "jsonrpc":"2.0", "id":9007199254740993, "method":"tools/call", "params":{"name":"future_single","arguments":{"kb_id":"` + kbA + `","ids":["doc"],"expected_revisions":{"doc":9007199254740993}}}}`,
		`{"jsonrpc":"2.0","id":3,"method":"ping","params":{"unknown":9007199254740993}}`,
		`{"jsonrpc":"2.0","method":"notifications/initialized"}`,
	}
	reply := `{"jsonrpc":"2.0","id":9007199254740993,"result":{"structuredContent":{"revision":9007199254740993},"content":[{"type":"image","mimeType":"image/png","data":"aW1hZ2U="}]}}`
	var calls atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		if r.Method != http.MethodPost || r.URL.RequestURI() != "/prefix/mcp/kb?configured=1" {
			t.Errorf("configured endpoint changed: %s %s", r.Method, r.URL)
		}
		if r.Header.Get("Authorization") != "Bearer account-secret" || r.Header.Get("X-MonkeyAI-Resource-Version") != "catalog" {
			t.Error("trusted credentials changed")
		}
		for _, name := range []string{"Cookie", "Origin", "X-Forwarded-For", "X-Untrusted", "X-MonkeyAI-Knowledge-Base-Ids"} {
			if r.Header.Get(name) != "" {
				t.Errorf("caller header leaked: %s", name)
			}
		}
		if strings.Contains(string(body), `"method":"tools/list"`) {
			writeCatalog(w, fixtureCatalog)
			return
		}
		i := int(calls.Add(1) - 1)
		if i >= len(bodies) {
			t.Error("extra request")
			http.Error(w, "unexpected", 500)
			return
		}
		if string(body) != bodies[i] {
			t.Errorf("payload changed: %s", body)
		}
		if r.Header.Get("Mcp-Session-Id") != "remote-session" || r.Header.Get("Mcp-Protocol-Version") != "2025-11-25" || r.Header.Get("Accept") != "application/json, text/event-stream" {
			t.Error("MCP transport headers lost")
		}
		w.Header().Set("Mcp-Session-Id", "remote-session")
		w.Header().Set("Set-Cookie", "private=secret")
		w.Header().Set("Content-Type", "application/json")
		if i == 2 {
			w.WriteHeader(http.StatusAccepted)
			return
		}
		_, _ = io.WriteString(w, reply)
	}))
	defer upstream.Close()
	gateway := localGateway(t)
	server := engine.MCPServer{URL: upstream.URL + "/prefix/mcp/kb?configured=1", Headers: map[string]string{"Authorization": "Bearer account-secret", "X-MonkeyAI-Resource-Version": "catalog"}}
	bound := gateway.Bind("session", "", server, []string{kbB, kbA})
	server.Headers["Authorization"] = "Bearer changed-after-bind"
	bound.URL += "?caller=ignored"
	discover(t, bound)
	headers := http.Header{}
	for name, value := range map[string]string{
		"X-MonkeyAI-Knowledge-Base-Ids": kbC, "Cookie": "private=caller", "Origin": "https://caller.invalid", "X-Forwarded-For": "caller", "X-Untrusted": "caller",
		"Mcp-Session-Id": "remote-session", "Mcp-Protocol-Version": "2025-11-25", "Accept": "application/json, text/event-stream", "Content-Type": "application/json",
	} {
		headers.Set(name, value)
	}
	for i, body := range bodies {
		response := gatewayRequest(t, bound, http.MethodPost, body, headers)
		want, wantBody := http.StatusOK, reply
		if i == 2 {
			want, wantBody = http.StatusAccepted, ""
		}
		if response.StatusCode != want || responseText(t, response) != wantBody || response.Header.Get("Mcp-Session-Id") != "remote-session" || response.Header.Get("Set-Cookie") != "" || response.Header.Get("Cache-Control") != "no-store" {
			t.Fatal("response or headers changed", i, response.StatusCode)
		}
	}
	if calls.Load() != int32(len(bodies)) {
		t.Fatal("extra discovery or replay", calls.Load())
	}
}

func TestGatewayScopeLifecycle(t *testing.T) {
	var calls atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		_, _ = io.WriteString(w, "ok")
	}))
	defer upstream.Close()
	gateway := localGateway(t)
	server := engine.MCPServer{URL: upstream.URL + "/mcp/kb"}
	first := gateway.Bind("first", "", server, []string{kbB, kbA})
	same := gateway.Bind("first", "", server, []string{kbA, kbB})
	if same.Headers["Authorization"] != first.Headers["Authorization"] {
		t.Fatal("unchanged scope rotated credentials")
	}
	second := gateway.Bind("second", "", server, []string{kbC})
	replaced := gateway.Bind("first", "", server, []string{kbB})
	check := func(bound engine.MCPServer, want int, body string) {
		t.Helper()
		response := gatewayRequest(t, bound, http.MethodPost, `{"jsonrpc":"2.0","id":1,"method":"ping"}`, nil)
		got := responseText(t, response)
		if response.StatusCode != want || want == http.StatusOK && got != "ok" {
			t.Fatal(response.StatusCode, got)
		}
	}
	check(first, http.StatusUnauthorized, "")
	check(replaced, http.StatusOK, kbB)
	check(second, http.StatusOK, kbC)
	gateway.Forget("first")
	check(replaced, http.StatusUnauthorized, "")
	check(second, http.StatusOK, kbC)
	disabled := false
	server.Enabled = &disabled
	if bound := gateway.Bind("second", "", server, []string{kbC}); bound.URL != "" || bound.Enabled == nil || *bound.Enabled {
		t.Fatal("disabled server kept a usable proxy", bound)
	}
	check(second, http.StatusUnauthorized, "")
	if calls.Load() != 3 {
		t.Fatal("revoked credentials reached upstream", calls.Load())
	}
}

func TestGatewayRevocationCancelsStream(t *testing.T) {
	cancelled := make(chan struct{})
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.Header.Get("Last-Event-Id") != "event-1" {
			t.Error("SSE request lost method or resume cursor")
		}
		_, _ = io.Copy(io.Discard, r.Body)
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = io.WriteString(w, "data: ready\n\n")
		w.(http.Flusher).Flush()
		<-r.Context().Done()
		close(cancelled)
	}))
	defer upstream.Close()
	gateway := localGateway(t)
	bound := gateway.Bind("session", "", engine.MCPServer{URL: upstream.URL + "/mcp/kb"}, []string{kbA})
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, http.MethodPost, bound.URL, strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"ping"}`))
	req.Header.Set("Authorization", bound.Headers["Authorization"])
	req.Header.Set("Last-Event-Id", "event-1")
	response, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	prefix := make([]byte, len("data: ready\n\n"))
	if _, err := io.ReadFull(response.Body, prefix); err != nil || string(prefix) != "data: ready\n\n" {
		t.Fatal("SSE was buffered", err)
	}
	gateway.Forget("session")
	select {
	case <-cancelled:
	case <-ctx.Done():
		t.Fatal("revocation did not cancel upstream")
	}
}

func TestGatewayScopeValidationRemainsIndependentOfTools(t *testing.T) {
	gateway := New(func(_ context.Context, id string) (map[string]any, error) {
		return map[string]any{"id": id, "enabled": id != kbB}, nil
	}, "me")
	if err := gateway.Validate(t.Context(), []string{kbA}); err != nil {
		t.Fatal(err)
	}
	if err := gateway.Validate(t.Context(), []string{kbB}); err != ErrUnavailable {
		t.Fatal("disabled selection accepted", err)
	}
	if err := gateway.Validate(t.Context(), []string{"../invalid"}); err == nil {
		t.Fatal("invalid selection accepted")
	}
}
