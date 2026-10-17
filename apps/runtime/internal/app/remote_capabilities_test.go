// [INPUT]: 依赖真实签名授权、HTTP 能力服务与注册连接。
// [OUTPUT]: 验证远程只读工具、会话隔离、凭据替换和提供方撤回后的断流。
// [POS]: MCP 代理应用回归；请求经过真实 HTTP 和能力注册表。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/capability"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/google/uuid"
)

func anotherMCPConnection(t *testing.T, original *access.Context) *access.Context {
	t.Helper()
	authority := original.Authority()
	authority.ConnectionID = uuid.NewString()
	pub, key, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	verifier, err := access.NewVerifier(original.Issuer(), []access.SigningKey{{ID: "test", Algorithm: "Ed25519", PublicKey: base64.RawURLEncoding.EncodeToString(pub)}})
	if err != nil {
		t.Fatal(err)
	}
	boot := uuid.NewString()
	manager, err := access.NewManager(access.ManagerOptions{Identity: authority.Identity(), BootID: boot, Epoch: authority.Epoch, GrantVersion: authority.GrantVersion, Verifier: verifier})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(manager.Close)
	assertion, err := access.Sign(access.Assertion{Type: access.AssertionType, Issuer: original.Issuer(), Audience: access.Audience, KeyID: "test", Auth: authority, ExpiresAt: time.Now().Add(time.Minute).UTC().Format(time.RFC3339Nano)}, key)
	if err != nil {
		t.Fatal(err)
	}
	request, err := manager.Prepare(assertion)
	if err != nil {
		t.Fatal(err)
	}
	update, err := access.Sign(access.LeaseUpdate{Type: access.LeaseType, Issuer: original.Issuer(), Audience: access.Audience, KeyID: "test", Auth: authority, Nonce: request.Nonce, Sequence: request.Sequence, BootID: boot, TTLMS: 60_000, TicketRemainingMS: 60_000, ServerTime: time.Now().UTC().Format(time.RFC3339Nano), VerificationState: "fresh"}, key)
	if err != nil {
		t.Fatal(err)
	}
	authorized, err := manager.Apply(request.Nonce, update)
	if err != nil {
		t.Fatal(err)
	}
	return authorized
}

func TestRemoteCapabilityReadsBindSessionsAndRevokeStreams(t *testing.T) {
	a, auth, revoke := remoteAppFixture(t, access.SessionRead, access.FilesRead)
	other := anotherMCPConnection(t, auth)
	var err error
	a.store, err = store.NewStore(t.TempDir(), nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := a.store.Create(&store.SessionInfo{ID: "session", Cwd: t.TempDir(), Status: "created", Mode: "auto"}); err != nil {
		t.Fatal(err)
	}
	owner := a.Connect(context.Background(), newRemoteTestTransport(), false)
	t.Cleanup(owner.Close)
	var tools atomic.Int32
	var mu sync.Mutex
	ids := map[string]bool{}
	closed := make(chan struct{}, 4)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer provider-secret" || r.Header.Get("Cookie") != "" || r.Header.Get("Origin") != "" || r.Header.Get("X-MonkeyAI-Session-ID") != "" {
			t.Error("controller headers reached provider")
		}
		w.Header().Set("X-Provider-Secret", "hidden")
		w.Header().Set("Set-Cookie", "not-for-controller")
		sid := r.Header.Get("Mcp-Session-Id")
		if sid != "" {
			mu.Lock()
			exists := ids[sid]
			mu.Unlock()
			if !exists {
				w.WriteHeader(404)
				return
			}
			w.Header().Set("Mcp-Session-Id", sid)
		}
		if r.Method == http.MethodGet {
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = io.WriteString(w, "event: message\ndata: {\"jsonrpc\":\"2.0\",\"method\":\"notifications/changed\"}\n\n")
			w.(http.Flusher).Flush()
			<-r.Context().Done()
			closed <- struct{}{}
			return
		}
		if r.Method == http.MethodDelete {
			w.WriteHeader(204)
			return
		}
		var input map[string]json.RawMessage
		_ = json.NewDecoder(r.Body).Decode(&input)
		var method string
		_ = json.Unmarshal(input["method"], &method)
		if method == "initialize" {
			sid = uuid.NewString()
			mu.Lock()
			ids[sid] = true
			mu.Unlock()
			w.Header().Set("Mcp-Session-Id", sid)
		}
		if method == "tools/call" {
			tools.Add(1)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"jsonrpc":"2.0","id":1,"result":{"source":"execution-device"}}`)
	}))
	t.Cleanup(upstream.Close)
	manifest := &capability.Manifest{SchemaVersion: 1, Kind: "capability", ID: "reader", Version: "1"}
	manifest.Provides.MCP = []capability.MCPServer{{Name: "reader", URL: upstream.URL, Headers: map[string]string{"Authorization": "Bearer provider-secret", "Mcp-Session-Id": "must-not-override-client"}, Tools: []string{"read"}, RemoteRead: true}}
	if err := a.capabilityRegistry.Register(manifest, owner); err != nil {
		t.Fatal(err)
	}
	handlers := a.RemoteHandlers()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		accessCtx := auth
		if r.Header.Get("X-Test-Other") != "" {
			accessCtx = other
		}
		ctx, release := accessCtx.Attach(r.Context())
		defer release()
		handlers.Capability(w, r.WithContext(ctx), accessCtx, "reader")
	}))
	t.Cleanup(server.Close)
	client := &http.Client{Timeout: 3 * time.Second}
	request := func(method, sid, body string, second bool) *http.Response {
		t.Helper()
		r, err := http.NewRequest(method, server.URL+"/cap/reader/mcp", strings.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		if sid != "" {
			r.Header.Set("Mcp-Session-Id", sid)
		}
		if second {
			r.Header.Set("X-Test-Other", "yes")
		}
		r.Header.Set("Authorization", "Bearer connection-ticket")
		r.Header.Set("Cookie", "controller-cookie")
		r.Header.Set("Origin", "https://controller.test")
		r.Header.Set("X-MonkeyAI-Session-ID", "spoof")
		r.Header.Set("Content-Type", "application/json")
		response, err := client.Do(r)
		if err != nil {
			t.Fatal(err)
		}
		return response
	}
	initialize := func() string {
		t.Helper()
		response := request(http.MethodPost, "", `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}`, false)
		defer response.Body.Close()
		_, _ = io.Copy(io.Discard, response.Body)
		if response.StatusCode != 200 || response.Header.Get("X-Provider-Secret") != "" || response.Header.Get("Set-Cookie") != "" {
			t.Fatalf("initialize headers: %d %v", response.StatusCode, response.Header)
		}
		alias := response.Header.Get("Mcp-Session-Id")
		mu.Lock()
		exposed := ids[alias]
		mu.Unlock()
		if alias == "" || exposed {
			t.Fatal("provider session leaked")
		}
		return alias
	}
	alias := initialize()
	read := `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"read","arguments":{"session_id":"session"}}}`
	response := request(http.MethodPost, alias, read, false)
	data, _ := io.ReadAll(response.Body)
	_ = response.Body.Close()
	if response.StatusCode != 200 || !bytes.Contains(data, []byte("execution-device")) || tools.Load() != 1 {
		t.Fatalf("read: %d %s", response.StatusCode, data)
	}
	response = request(http.MethodPost, alias, read, true)
	_ = response.Body.Close()
	if response.StatusCode != 404 || tools.Load() != 1 {
		t.Fatal("another connection used the MCP session")
	}
	for _, body := range []string{
		`{"jsonrpc":"2.0","id":2,"method":"tools/call","Method":"ping","params":{"name":"write","arguments":{"session_id":"session"}}}`,
		`{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"write","Name":"read","arguments":{"session_id":"session"}}}`,
		`{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"read","arguments":{"session_id":"missing"}}}`,
		`{"jsonrpc":"2.0","id":2,"method":"resources/read","params":{}}`,
	} {
		response = request(http.MethodPost, alias, body, false)
		_ = response.Body.Close()
		if response.StatusCode != 403 || tools.Load() != 1 {
			t.Fatalf("forbidden method forwarded: %d", response.StatusCode)
		}
	}
	response = request(http.MethodPost, alias, strings.Repeat(" ", (1<<20)+1), false)
	_ = response.Body.Close()
	if response.StatusCode != 413 {
		t.Fatalf("unbounded body: %d", response.StatusCode)
	}
	response = request(http.MethodGet, alias, "", false)
	buffer := make([]byte, 6)
	if _, err := io.ReadFull(response.Body, buffer); err != nil || string(buffer) != "event:" {
		t.Fatalf("SSE was buffered: %q %v", buffer, err)
	}
	changed := *manifest
	changed.Provides.MCP = append([]capability.MCPServer(nil), manifest.Provides.MCP...)
	changed.Provides.MCP[0].RemoteRead = false
	if err := a.capabilityRegistry.Register(&changed, owner); err != nil {
		t.Fatal(err)
	}
	_, _ = io.Copy(io.Discard, response.Body)
	_ = response.Body.Close()
	select {
	case <-closed:
	case <-time.After(time.Second):
		t.Fatal("policy withdrawal left provider stream open")
	}
	if err := a.capabilityRegistry.Register(manifest, owner); err != nil {
		t.Fatal(err)
	}
	alias = initialize()
	response = request(http.MethodGet, alias, "", false)
	if _, err := io.ReadFull(response.Body, buffer); err != nil {
		t.Fatal(err)
	}
	revoke()
	_, _ = io.Copy(io.Discard, response.Body)
	_ = response.Body.Close()
	select {
	case <-closed:
	case <-time.After(time.Second):
		t.Fatal("revocation left provider stream open")
	}
}
