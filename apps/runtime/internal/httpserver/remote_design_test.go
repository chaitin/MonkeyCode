// [INPUT]: 依赖签名租约、真实远程 HTTP 路由与能力提供方。
// [OUTPUT]: 验证逐工具权限、授权代次隔离、观察者注入、上传字节和私有头隔离。
// [POS]: 设计数据通道集成回归；断言拒绝请求不会到达提供方。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package httpserver_test

import (
	"bytes"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/capability"
	"github.com/chaitin/MonkeyAI/runtime/internal/httpserver"
)

func designProxyFixture(t *testing.T, scopes ...string) (*remoteHTTPFixture, *[]http.Header, *[][]byte) {
	t.Helper()
	f := newRemoteHTTP(t, 60_000, scopes...)
	headers, bodies := []http.Header{}, [][]byte{}
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		data, _ := io.ReadAll(r.Body)
		headers = append(headers, r.Header.Clone())
		bodies = append(bodies, data)
		w.Header().Set("Content-Type", "application/json")
		var message struct{ Method string }
		_ = json.Unmarshal(data, &message)
		if message.Method == "initialize" {
			w.Header().Set("Mcp-Session-Id", "provider-session")
		}
		_, _ = io.WriteString(w, `{"jsonrpc":"2.0","id":1,"result":{}}`)
	}))
	t.Cleanup(upstream.Close)
	target := &httpserver.RemoteCapabilityTarget{
		CapabilityTarget: httpserver.CapabilityTarget{URL: upstream.URL, Headers: map[string]string{"Authorization": "Bearer provider"}},
		Key:              "provider", Tools: []string{"canvas_get", "canvas_select", "canvas_apply"}, SessionExists: func(id string) bool { return id == "session" },
		Policy: &capability.RemotePolicy{Version: 1, Tools: map[string]capability.RemoteToolPolicy{
			"canvas_get":    {Scope: "session", SessionField: "sessionId", Mode: "read", Permissions: []string{access.SessionRead, access.FilesRead}},
			"canvas_select": {Scope: "session", SessionField: "sessionId", Mode: "ephemeral", Permissions: []string{access.SessionRead, access.SessionControl, access.FilesRead}},
			"canvas_apply":  {Scope: "session", SessionField: "sessionId", Mode: "operation", Permissions: []string{access.SessionRead, access.SessionControl, access.FilesRead, access.FilesWrite}},
		}},
	}
	gateway := httpserver.NewRemoteCapabilities(func(name string) *httpserver.RemoteCapabilityTarget {
		if name == "monkeyai-design" {
			return target
		}
		return nil
	})
	f.server.Close()
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	f.address = listener.Addr().String()
	f.server, err = httpserver.StartRemote(listener, httpserver.RemoteOptions{Leases: f.manager, Exchange: f.exchange, Capability: gateway.Serve})
	if err != nil {
		t.Fatal(err)
	}
	return f, &headers, &bodies
}

func designProxyRequest(t *testing.T, f *remoteHTTPFixture, path, contentType string, data []byte) *http.Response {
	t.Helper()
	request, _ := http.NewRequest(http.MethodPost, "http://device.internal"+path, bytes.NewReader(data))
	request.Header.Set(access.Header, f.assertion)
	request.Header.Set("Content-Type", contentType)
	request.Header.Set("Authorization", "Bearer client-secret")
	request.Header.Set("X-MonkeyAI-Observer", "spoofed")
	request.Header.Set("X-MonkeyAI-Remote", "0")
	request.Header.Set("X-MonkeyAI-Session-ID", "session")
	request.Header.Set("X-MonkeyAI-Upload-ID", "slot")
	request.Header.Set("X-MonkeyAI-Upload-Offset", "0")
	response, err := f.client.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { response.Body.Close() })
	_, _ = io.Copy(io.Discard, response.Body)
	return response
}

func TestRemoteDesignReadAndUploadIsolation(t *testing.T) {
	f, headers, _ := designProxyFixture(t, access.SessionRead, access.SessionControl, access.FilesRead, access.FilesWrite)
	read := []byte(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"canvas_get","arguments":{"sessionId":"session"}}}`)
	if response := designProxyRequest(t, f, "/cap/monkeyai-design/mcp", "application/json", read); response.StatusCode != 200 {
		t.Fatal(response.Status)
	}
	if len(*headers) != 1 {
		t.Fatal("read not forwarded")
	}
	first := (*headers)[0]
	observer := first.Get("X-MonkeyAI-Observer")
	if len(observer) != 64 || observer == "spoofed" || first.Get("X-MonkeyAI-Remote") != "1" || first.Get("Authorization") != "Bearer provider" || first.Get(access.Header) != "" || first.Get("X-MonkeyAI-Upload-ID") != "" {
		t.Fatal("trusted header boundary failed")
	}
	block := bytes.Repeat([]byte{0, 255, 13, 10}, 128<<10)
	if response := designProxyRequest(t, f, "/cap/monkeyai-design/mcp", "application/octet-stream", block); response.StatusCode != 403 {
		t.Fatal(response.Status)
	}
	for _, invalid := range []string{strings.ReplaceAll(string(read), "canvas_get", "canvas_apply"), strings.ReplaceAll(string(read), `"session"`, `"missing"`), strings.ReplaceAll(string(read), `"sessionId"`, `"session_id"`)} {
		if response := designProxyRequest(t, f, "/cap/monkeyai-design/mcp", "application/json", []byte(invalid)); response.StatusCode != 403 {
			t.Fatal(response.Status)
		}
	}
	if response := designProxyRequest(t, f, "/cap/monkeyai-design-write/mcp", "application/json", read); response.StatusCode != 403 {
		t.Fatal(response.Status)
	}
	if len(*headers) != 1 {
		t.Fatal("rejected call reached provider")
	}
}

func TestRemoteDesignReadOnlyCannotSelectOrUpload(t *testing.T) {
	f, headers, _ := designProxyFixture(t, access.SessionRead, access.FilesRead)
	read := []byte(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"canvas_get","arguments":{"sessionId":"session"}}}`)
	if response := designProxyRequest(t, f, "/cap/monkeyai-design/mcp", "application/json", read); response.StatusCode != 200 {
		t.Fatal(response.Status)
	}
	if response := designProxyRequest(t, f, "/cap/monkeyai-design/mcp", "application/json", []byte(strings.ReplaceAll(string(read), "canvas_get", "canvas_select"))); response.StatusCode != 403 {
		t.Fatal(response.Status)
	}
	if response := designProxyRequest(t, f, "/cap/monkeyai-design/mcp", "application/octet-stream", []byte("image")); response.StatusCode != 403 {
		t.Fatal(response.Status)
	}
	if len(*headers) != 1 {
		t.Fatal("read-only request mutated provider")
	}
}

func TestRemoteDesignSessionCannotSurvivePermissionNarrowing(t *testing.T) {
	f, headers, _ := designProxyFixture(t, access.SessionRead, access.FilesRead)
	response := designProxyRequest(t, f, "/cap/monkeyai-design/mcp", "application/json", []byte(`{"jsonrpc":"2.0","id":1,"method":"initialize"}`))
	alias := response.Header.Get("Mcp-Session-Id")
	if response.StatusCode != 200 || alias == "" || alias == "provider-session" {
		t.Fatal("missing private MCP session alias")
	}
	request := func() int {
		r, _ := http.NewRequest(http.MethodGet, "http://device.internal/cap/monkeyai-design/mcp", nil)
		r.Header.Set(access.Header, f.assertion)
		r.Header.Set("Mcp-Session-Id", alias)
		result, err := f.client.Do(r)
		if err != nil {
			t.Fatal(err)
		}
		defer result.Body.Close()
		_, _ = io.Copy(io.Discard, result.Body)
		return result.StatusCode
	}
	sign := func() {
		var err error
		f.assertion, err = access.Sign(access.Assertion{Type: access.AssertionType, Issuer: "https://issuer.test", Audience: access.Audience, KeyID: "key", Auth: f.auth, ExpiresAt: time.Now().Add(time.Minute).UTC().Format(time.RFC3339Nano)}, f.key)
		if err != nil {
			t.Fatal(err)
		}
	}
	sign()
	if status := request(); status != 200 {
		t.Fatalf("ordinary ticket renewal lost its MCP session: %d", status)
	}
	f.auth.AccessVersion++
	f.auth.Scopes = []string{access.SessionRead}
	sign()
	if status := request(); status != 404 {
		t.Fatalf("narrowed permission reused an observed MCP session: %d", status)
	}
	if len(*headers) != 2 {
		t.Fatal("narrowed permission reached provider's old notification stream")
	}
}
