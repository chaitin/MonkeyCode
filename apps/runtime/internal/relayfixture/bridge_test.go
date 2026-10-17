// [INPUT]: 依赖真实 TLS/WebSocket/yamux、中转替身和执行端 Dial。
// [OUTPUT]: 验证双通道转发、签名拒绝、身份绑定、断流和撤销恢复。
// [POS]: 从公开网络入口验证传输闭环，生产业务鉴权另由执行入口验收。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package relayfixture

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
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/device"
	"github.com/chaitin/MonkeyAI/runtime/internal/tunnel"
	"github.com/coder/websocket"
	"github.com/google/uuid"
)

type fixture struct {
	server                                    *Server
	http                                      *httptest.Server
	owner, serverID, token, controller, admin string
}

func setup(t *testing.T) *fixture {
	t.Helper()
	owner, serverID := uuid.NewString(), uuid.NewString()
	publish, control, admin := token(), token(), token()
	server, err := New(Config{ServerID: serverID, AdminToken: admin, Grants: []Grant{{Token: publish, ID: uuid.NewString(), UserID: owner, Scopes: []string{"device:bind", "device:publish"}}, {Token: control, ID: uuid.NewString(), UserID: owner, Scopes: []string{"device:connect", "device:manage", "session:read", "session:control", "files:read", "files:write"}}}})
	if err != nil {
		t.Fatal(err)
	}
	httpServer := httptest.NewTLSServer(server)
	server.SetPublicURL(httpServer.URL)
	t.Cleanup(func() { server.Close(); httpServer.Close() })
	return &fixture{server: server, http: httpServer, owner: owner, serverID: serverID, token: publish, controller: control, admin: admin}
}
func (f *fixture) config(t *testing.T) tunnel.DialConfig {
	t.Helper()
	_, private, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	machine := uuid.NewString()
	return tunnel.DialConfig{BridgeURL: "wss" + strings.TrimPrefix(f.http.URL, "https") + "/api/v1/endpoint-bridge", Token: f.token, Identity: device.Identity{ServerID: f.serverID, UserID: f.owner, MachineID: machine}, PrivateKey: private, HTTPClient: f.http.Client(), Persist: func(tunnel.Ready) error { return nil }, Hello: tunnel.Hello{Type: "hello", Version: 1, Channel: "control", Intent: "publish", MachineID: machine, PublicKey: base64.RawURLEncoding.EncodeToString(private.Public().(ed25519.PublicKey)), BootID: uuid.NewString(), DisplayName: "Win <工作> & 😀", Platform: "windows", Arch: "amd64", DeploymentMode: "desktop_managed", Protocols: tunnel.SupportedProtocols()}}
}
func dial(t *testing.T, cfg tunnel.DialConfig) *tunnel.Connection {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	c, err := tunnel.Dial(ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = c.Close() })
	return c
}
func servePeer(t *testing.T, c *tunnel.Connection) {
	t.Helper()
	server := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/acp" {
			ws, err := websocket.Accept(w, r, &websocket.AcceptOptions{Subprotocols: []string{"monkeyai.v1"}})
			if err != nil {
				return
			}
			defer ws.CloseNow()
			for {
				kind, data, err := ws.Read(r.Context())
				if err != nil {
					return
				}
				if ws.Write(r.Context(), kind, data) != nil {
					return
				}
			}
		}
		if r.URL.Path == "/files/slow" {
			w.WriteHeader(200)
			if f, ok := w.(http.Flusher); ok {
				f.Flush()
			}
			<-r.Context().Done()
			return
		}
		w.Header().Set("X-Device", r.Header.Get("X-MonkeyAI-Fixture-Device"))
		w.Header().Set("X-Owner", r.Header.Get("X-MonkeyAI-Fixture-Owner"))
		w.Header().Set("X-Authorization", r.Header.Get("Authorization"))
		_, _ = io.Copy(w, r.Body)
	}), ReadHeaderTimeout: time.Second, MaxHeaderBytes: 64 * 1024}
	t.Cleanup(func() { _ = server.Close() })
	go func() { _ = server.Serve(c.Streams) }()
}
func (f *fixture) request(t *testing.T, method, path, bearer string, body any) (int, []byte) {
	t.Helper()
	data, _ := json.Marshal(body)
	req, err := http.NewRequest(method, f.http.URL+path, bytes.NewReader(data))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer "+bearer)
	req.Header.Set("Content-Type", "application/json")
	response, err := f.http.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	out, err := io.ReadAll(response.Body)
	if err != nil {
		t.Fatal(err)
	}
	return response.StatusCode, out
}
func waitOnline(t *testing.T, f *fixture, machine string) {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		f.server.mu.Lock()
		d := f.server.devices[key(f.owner, machine)]
		ok := d != nil && open(d.control)
		f.server.mu.Unlock()
		if ok {
			return
		}
		time.Sleep(time.Millisecond)
	}
	t.Fatal("device did not become online")
}
func TestDualChannelProxyAndIndependentFailure(t *testing.T) {
	f := setup(t)
	cfg := f.config(t)
	control := dial(t, cfg)
	servePeer(t, control)
	waitOnline(t, f, cfg.Hello.MachineID)
	dataCfg := cfg
	dataCfg.Hello.Channel = "data"
	dataCfg.Hello.Intent = "attach"
	dataCfg.Hello.LeaseEpoch = control.Ready().LeaseEpoch
	data := dial(t, dataCfg)
	servePeer(t, data)
	status, body := f.request(t, "POST", "/api/v1/endpoints/"+cfg.Hello.MachineID+"/connections", f.controller, map[string]any{"scopes": []string{"session:read", "files:read"}})
	if status != 200 {
		t.Fatalf("ticket %d: %s", status, body)
	}
	var ticket struct {
		Token string `json:"ticket"`
		Base  string `json:"http_base"`
	}
	if json.Unmarshal(body, &ticket) != nil {
		t.Fatal(string(body))
	}
	// HTTP 使用数据通道，伪造内部身份与用户 OAuth 都不能透传。
	request, _ := http.NewRequest("GET", ticket.Base+"files/echo", strings.NewReader("file content"))
	request.Header.Set("Authorization", "Bearer "+ticket.Token)
	request.Header.Set("X-MonkeyAI-Fixture-Owner", "forged")
	response, err := f.http.Client().Do(request)
	if err != nil {
		t.Fatal(err)
	}
	result, _ := io.ReadAll(response.Body)
	response.Body.Close()
	if response.StatusCode != 200 || string(result) != "file content" || response.Header.Get("X-Owner") != f.owner || response.Header.Get("X-Device") != cfg.Hello.MachineID || response.Header.Get("X-Authorization") != "" {
		t.Fatalf("proxy status=%d headers=%v body=%s", response.StatusCode, response.Header, result)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	ws, _, err := websocket.Dial(ctx, "wss"+strings.TrimPrefix(ticket.Base, "https")+"acp", &websocket.DialOptions{HTTPClient: f.http.Client(), Subprotocols: []string{"monkeyai.v1", "monkeyai.token." + ticket.Token}})
	if err != nil {
		t.Fatal(err)
	}
	defer ws.CloseNow()
	exchange := func() {
		t.Helper()
		if err := ws.Write(ctx, websocket.MessageText, []byte(`{"id":1}`)); err != nil {
			t.Fatal(err)
		}
		_, got, err := ws.Read(ctx)
		if err != nil || string(got) != `{"id":1}` {
			t.Fatalf("ACP %s %v", got, err)
		}
	}
	exchange()
	_ = data.Close()
	exchange()
	replacement := dial(t, dataCfg)
	servePeer(t, replacement)
	exchange()
	status, _ = f.request(t, "DELETE", "/api/v1/endpoints/"+cfg.Hello.MachineID, f.controller, nil)
	if status != 204 {
		t.Fatal(status)
	}
	select {
	case <-control.Streams.Done():
	case <-time.After(time.Second):
		t.Fatal("revocation left control online")
	}
	if _, _, err := ws.Read(ctx); err == nil {
		t.Fatal("revocation left ACP open")
	}
}
func TestBindingDoesNotPublishAndRevocationRequiresIntent(t *testing.T) {
	f := setup(t)
	cfg := f.config(t)
	cfg.Hello.Intent = "bind_identity"
	binding := dial(t, cfg)
	if binding.Streams != nil || binding.Ready().LeaseEpoch != 0 {
		t.Fatal("identity binding published transport")
	}
	f.server.mu.Lock()
	d := f.server.devices[key(f.owner, cfg.Hello.MachineID)]
	if d.enabled || d.control != nil {
		t.Fatal("bind activated remote access")
	}
	f.server.mu.Unlock()
	cfg.Hello.Intent = "publish"
	control := dial(t, cfg)
	waitOnline(t, f, cfg.Hello.MachineID)
	other := cfg
	other.Hello.BootID = uuid.NewString()
	if c, err := tunnel.Dial(context.Background(), other); err == nil {
		c.Close()
		t.Fatal("different boot replaced an active process")
	}
	_, _ = f.request(t, "DELETE", "/api/v1/endpoints/"+cfg.Hello.MachineID, f.controller, nil)
	select {
	case <-control.Streams.Done():
	case <-time.After(time.Second):
		t.Fatal("control did not close")
	}
	if c, err := tunnel.Dial(context.Background(), cfg); err == nil {
		c.Close()
		t.Fatal("revoked device reactivated without user intent")
	}
	cfg.Hello.Intent = "bind_identity"
	_ = dial(t, cfg)
	f.server.mu.Lock()
	revoked := d.revoked
	f.server.mu.Unlock()
	if !revoked {
		t.Fatal("binding cleared revocation")
	}
	cfg.Hello.Intent = "publish"
	cfg.Hello.RestoreRevoked = true
	restored := dial(t, cfg)
	if restored.Ready().GrantVersion <= control.Ready().GrantVersion {
		t.Fatal("restoration reused grant version")
	}
}
func TestIdentityPinAndPersistenceFailure(t *testing.T) {
	f := setup(t)
	cfg := f.config(t)
	cfg.Identity.UserID = uuid.NewString()
	if c, err := tunnel.Dial(context.Background(), cfg); err == nil {
		c.Close()
		t.Fatal("accepted wrong owner")
	}
	cfg = f.config(t)
	cfg.Persist = func(tunnel.Ready) error { return io.ErrShortWrite }
	if c, err := tunnel.Dial(context.Background(), cfg); err == nil {
		c.Close()
		t.Fatal("accepted identity that was not saved")
	}
	f.server.mu.Lock()
	d := f.server.devices[key(f.owner, cfg.Hello.MachineID)]
	active := d != nil && open(d.control)
	f.server.mu.Unlock()
	if active {
		t.Fatal("route opened before persistence acknowledgement")
	}
}
