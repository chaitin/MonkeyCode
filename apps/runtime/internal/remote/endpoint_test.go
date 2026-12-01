// [INPUT]: 依赖真实 WS/WSS/yamux、中转签名、runtime App、可选发布服务和原会话目录。
// [OUTPUT]: 验证会话读写、续租和撤销。数据重建覆盖临时授权故障与终止当前代次的握手拒绝。
// [POS]: 客户端发布到 runtime 业务的集成回归；不以回声服务替代会话验证。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package remote_test

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/app"
	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/device"
	"github.com/chaitin/MonkeyAI/runtime/internal/httpserver"
	"github.com/chaitin/MonkeyAI/runtime/internal/identity"
	"github.com/chaitin/MonkeyAI/runtime/internal/relayfixture"
	"github.com/chaitin/MonkeyAI/runtime/internal/remote"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/chaitin/MonkeyAI/runtime/internal/tunnel"
	"github.com/coder/websocket"
	"github.com/google/uuid"
)

type endpointFixture struct {
	fileReads                                  atomic.Int32
	t                                          *testing.T
	relay                                      *relayfixture.Server
	http                                       *httptest.Server
	endpoint                                   *remote.Endpoint
	service                                    *remote.Service
	state                                      *remote.State
	id                                         device.Identity
	admin, controller, controlGrant, sessionID string
	profile                                    string
}

func endpointSetup(t *testing.T) *endpointFixture { return endpointSetupFiles(t, false) }

func endpointSetupFiles(t *testing.T, files bool) *endpointFixture {
	return endpointSetupLease(t, files, 200)
}

func endpointSetupLease(t *testing.T, files bool, leaseTTLMS int64, seed ...func(*store.Store, string)) *endpointFixture {
	return endpointSetupScopes(t, files, leaseTTLMS, nil, seed...)
}

func endpointSetupScopes(t *testing.T, files bool, leaseTTLMS int64, scopes []string, seed ...func(*store.Store, string)) *endpointFixture {
	return endpointSetupTransport(t, "https", files, leaseTTLMS, scopes, seed...)
}

func endpointSetupTransport(t *testing.T, scheme string, files bool, leaseTTLMS int64, scopes []string, seed ...func(*store.Store, string)) *endpointFixture {
	return endpointSetupFeatures(t, scheme, files, leaseTTLMS, scopes, nil, seed...)
}

func endpointSetupFeatures(t *testing.T, scheme string, files bool, leaseTTLMS int64, scopes []string, features map[string]bool, seed ...func(*store.Store, string)) *endpointFixture {
	return endpointSetupTuned(t, scheme, files, leaseTTLMS, scopes, features, endpointTuning{}, seed...)
}

type endpointTuning struct {
	wrapRelay func(http.Handler) http.Handler
	client    func(*http.Client) *http.Client
	handlers  func(*httpserver.RemoteOptions)
	service   func(remote.ServiceOptions) remote.ServiceOptions
	engine    string
	// log 接收 runtime 日志；默认丢弃
	log func(string)
}

func endpointSetupTuned(t *testing.T, scheme string, files bool, leaseTTLMS int64, scopes []string, features map[string]bool, tuning endpointTuning, seed ...func(*store.Store, string)) *endpointFixture {
	t.Helper()
	f := &endpointFixture{t: t, id: device.Identity{ServerID: uuid.NewString(), UserID: uuid.NewString(), MachineID: uuid.NewString()}, admin: strings.Repeat("a", 32), controller: strings.Repeat("c", 32), controlGrant: uuid.NewString(), sessionID: uuid.NewString(), profile: t.TempDir()}
	publisher := strings.Repeat("p", 32)
	var err error
	f.relay, err = relayfixture.New(relayfixture.Config{ServerID: f.id.ServerID, AdminToken: f.admin, LeaseTTLMS: leaseTTLMS, Grants: []relayfixture.Grant{
		{Token: publisher, ID: uuid.NewString(), UserID: f.id.UserID, Scopes: []string{"device:bind", "device:publish"}},
		{Token: f.controller, ID: f.controlGrant, UserID: f.id.UserID, Scopes: append([]string{"device:connect", "device:manage", access.SessionRead, access.SessionControl, access.FilesRead, access.FilesWrite}, scopes...)},
	}})
	if err != nil {
		t.Fatal(err)
	}
	var relay http.Handler = f.relay
	if tuning.wrapRelay != nil {
		relay = tuning.wrapRelay(relay)
	}
	f.http = httptest.NewUnstartedServer(relay)
	f.http.Config.ErrorLog = log.New(io.Discard, "", 0)
	if scheme == "https" {
		f.http.StartTLS()
	} else {
		f.http.Start()
	}
	f.relay.SetPublicURL(f.http.URL)
	t.Cleanup(func() { f.relay.Close(); f.http.Close() })
	key := make([]byte, 32)
	if _, err := rand.Read(key); err != nil {
		t.Fatal(err)
	}
	owner := identity.New(identity.Options{ProfileDir: f.profile, ServerURL: f.http.URL, UserID: f.id.UserID, DataKey: key, Log: func(string) {}})
	if err := owner.Adopt(&identity.Credentials{Server: f.http.URL, UserID: f.id.UserID, Tokens: &identity.TokenSet{AccessToken: publisher, RefreshToken: "unused", ExpiresAt: time.Now().Add(time.Hour).UTC().Format(time.RFC3339Nano)}}); err != nil {
		t.Fatal(err)
	}
	f.state, err = remote.OpenState(remote.StateOptions{ProfileDir: f.profile, ServerURL: f.http.URL, Identity: f.id, DataKey: key})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.state.SetEnabled(true); err != nil {
		t.Fatal(err)
	}
	disk, err := store.NewStore(f.profile, nil)
	if err != nil {
		t.Fatal(err)
	}
	title := "执行设备上的旧会话"
	if _, err := disk.Create(&store.SessionInfo{ID: f.sessionID, Cwd: filepath.Join(f.profile, "workspace"), Title: &title, Mode: "auto", Status: "idle", CreatedAt: time.Now().UTC().Format(time.RFC3339Nano), UpdatedAt: time.Now().UTC().Format(time.RFC3339Nano)}); err != nil {
		t.Fatal(err)
	}
	engine := tuning.engine
	for _, prepare := range seed {
		prepare(disk, f.sessionID)
	}
	disk.FlushAll()
	if engine == "" {
		engine = filepath.Join(f.profile, "engine-not-started")
		if err := os.WriteFile(engine, []byte("not an executable"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	logLine := tuning.log
	if logLine == nil {
		logLine = func(string) {}
	}
	// 业务处理器仍核验同一设备身份；发布凭据仅由下方测试端点持有，避免 App 后台并发绑定。
	runtime, err := app.New(app.Options{ProfileDir: f.profile, CredentialsDir: t.TempDir(), EngineBin: engine, ServerURL: f.http.URL, UserID: f.id.UserID, MachineID: f.id.MachineID, DataKey: key, DeviceName: "test-device", Log: logLine})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		runtime.Shutdown(ctx)
	})
	handlers := runtime.RemoteHandlers()
	if files {
		read := handlers.Files
		handlers.Files = func(w http.ResponseWriter, r *http.Request, a *access.Context, grant, path string) {
			f.fileReads.Add(1)
			defer f.fileReads.Add(-1)
			read(w, r, a, grant, path)
		}
	}
	if !files {
		handlers.Files = func(w http.ResponseWriter, r *http.Request, a *access.Context, _, path string) {
			if !a.Allows(access.FilesRead) || r.Header.Get(access.Header) != "" {
				t.Error("file callback authorization or header boundary")
			}
			_, _ = io.WriteString(w, "from-execution-device:"+path)
		}
	}

	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	client := f.http.Client()
	if tuning.client != nil {
		client = tuning.client(client)
	}
	if tuning.handlers != nil {
		tuning.handlers(&handlers)
	}
	metadata := &controlplane.RuntimeMetadata{ServerID: f.id.ServerID, FilesOrigin: f.http.URL, BridgeURL: strings.Replace(f.http.URL, "http", "ws", 1) + "/api/v1/endpoint-bridge", SigningKeys: f.relay.SigningKeys(), Features: features}
	if tuning.service != nil {
		options := remote.ServiceOptions{BindingOptions: remote.BindingOptions{
			ProfileDir: f.profile, ServerURL: f.http.URL, UserID: f.id.UserID, MachineID: f.id.MachineID,
			DeviceName: "execution-device", DataKey: key, HTTPClient: client, AccessToken: owner.AccessToken,
			Discover: func(context.Context) (*controlplane.RuntimeMetadata, error) { return metadata, nil },
		}, Handlers: handlers}
		f.service = remote.NewService(tuning.service(options))
		t.Cleanup(f.service.Close)
		f.service.Start()
		return f
	}
	f.endpoint, err = remote.StartEndpoint(ctx, remote.EndpointOptions{State: f.state, Metadata: metadata, Hello: tunnel.Hello{Type: "hello", Version: 1, Channel: "control", Intent: "publish", BootID: uuid.NewString(), DisplayName: "execution-device", Platform: "windows", Arch: "amd64", DeploymentMode: "desktop_managed"}, AccessToken: owner.AccessToken, HTTPClient: client, Handlers: handlers, RenewInterval: 30 * time.Millisecond})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(f.endpoint.Close)
	return f
}

func (f *endpointFixture) request(method, path, token string, body any) (int, []byte) {
	f.t.Helper()
	var data []byte
	if body != nil {
		data, _ = json.Marshal(body)
	}
	request, err := http.NewRequest(method, f.http.URL+path, bytes.NewReader(data))
	if err != nil {
		f.t.Fatal(err)
	}
	request.Header.Set("Authorization", "Bearer "+token)
	response, err := f.http.Client().Do(request)
	if err != nil {
		f.t.Fatal(err)
	}
	defer response.Body.Close()
	out, err := io.ReadAll(response.Body)
	if err != nil {
		f.t.Fatal(err)
	}
	return response.StatusCode, out
}
func (f *endpointFixture) control(body any) {
	f.t.Helper()
	code, data := f.request("POST", "/_test/control", f.admin, body)
	if code != 204 {
		f.t.Fatalf("control: %d %s", code, data)
	}
}

type connectionTicket struct {
	ID     string   `json:"connection_id"`
	Token  string   `json:"ticket"`
	Base   string   `json:"http_base"`
	Scopes []string `json:"scopes"`
}

func (f *endpointFixture) ticket(body any) connectionTicket {
	f.t.Helper()
	code, data := f.request("POST", "/api/v1/endpoints/"+f.id.MachineID+"/connections", f.controller, body)
	if code != 200 {
		f.t.Fatalf("ticket: %d %s", code, data)
	}
	var ticket connectionTicket
	if json.Unmarshal(data, &ticket) != nil {
		f.t.Fatal("invalid ticket")
	}
	return ticket
}
func (f *endpointFixture) connect(ticket connectionTicket) *websocket.Conn {
	f.t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	ws, _, err := websocket.Dial(ctx, strings.Replace(ticket.Base, "http", "ws", 1)+"acp", &websocket.DialOptions{HTTPClient: f.http.Client(), Subprotocols: []string{"monkeyai.v1", "monkeyai.token." + ticket.Token}})
	if err != nil {
		f.t.Fatal(err)
	}
	f.t.Cleanup(func() { _ = ws.CloseNow() })
	return ws
}
func rpc(t *testing.T, ws *websocket.Conn, method string, params any) map[string]json.RawMessage {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	data, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": method, "params": params})
	if err := ws.Write(ctx, websocket.MessageText, data); err != nil {
		t.Fatal(err)
	}
	for {
		_, data, err := ws.Read(ctx)
		if err != nil {
			t.Fatal(err)
		}
		var message map[string]json.RawMessage
		if json.Unmarshal(data, &message) != nil {
			t.Fatal("bad RPC response")
		}
		if _, ok := message["id"]; ok {
			return message
		}
	}
}

func TestEndpointRoutesExistingSessionThroughSignedAuthorization(t *testing.T) {
	for _, scheme := range []string{"http", "https"} {
		t.Run(scheme, func(t *testing.T) { testEndpointRoutesExistingSession(t, scheme) })
	}
}

func testEndpointRoutesExistingSession(t *testing.T, scheme string) {
	// CI 并行构建和竞态检查需要调度余量；不能用放宽生产到期规则来容忍测试抖动。
	const leaseTTL = 1500 * time.Millisecond
	f := endpointSetupTransport(t, scheme, false, leaseTTL.Milliseconds(), nil)
	ticket := f.ticket(map[string]any{})
	ws := f.connect(ticket)
	if reply := rpc(t, ws, "initialize", map[string]any{"protocolVersion": 1}); reply["error"] != nil {
		t.Fatal(string(reply["error"]))
	}
	listing := rpc(t, ws, "session/list", map[string]any{})
	if !bytes.Contains(listing["result"], []byte(f.sessionID)) {
		t.Fatal("existing execution session is missing")
	}
	if reply := rpc(t, ws, "_monkeyai/session/rename", map[string]any{"sessionId": f.sessionID, "title": "远程修改后的标题"}); reply["error"] != nil {
		t.Fatal(string(reply["error"]))
	}
	// 跨过两个完整租约周期，连接必须由真实反向流上的续租延续。
	timer := time.NewTimer(2 * leaseTTL)
	defer timer.Stop()
	<-timer.C
	listing = rpc(t, ws, "session/list", map[string]any{})
	if !bytes.Contains(listing["result"], []byte("远程修改后的标题")) {
		t.Fatal("remote mutation or renewal was lost")
	}
	if reply := rpc(t, ws, "initialize", map[string]any{"clientCapabilities": map[string]any{"_meta": map[string]any{"role": "capability"}}}); reply["error"] == nil {
		t.Fatal("tunneled connection became capability")
	}
	if reply := rpc(t, ws, "_monkeyai/auth/logout", map[string]any{}); reply["error"] == nil {
		t.Fatal("remote host logout admitted")
	}
	if _, err := os.Stat(filepath.Join(f.profile, "runtime", "sessions", f.sessionID, "meta.json")); err != nil {
		t.Fatal("original session moved", err)
	}
}

func endpointWithDataFailure(t *testing.T, code string) (*endpointFixture, *atomic.Int32) {
	t.Helper()
	var attempts atomic.Int32
	tuning := endpointTuning{wrapRelay: func(relay http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			// 首次附着放行，只拒绝第一次重连。
			if r.URL.Query().Get("channel_kind") != "data" || attempts.Add(1) != 2 {
				relay.ServeHTTP(w, r)
				return
			}
			ws, err := websocket.Accept(w, r, nil)
			if err != nil {
				t.Error(err)
				return
			}
			defer ws.CloseNow()
			var hello tunnel.Hello
			if err := tunnel.Read(r.Context(), ws, &hello); err != nil {
				t.Error(err)
				return
			}
			if err := tunnel.Write(r.Context(), ws, tunnel.Failure{Type: "error", Code: code}); err != nil {
				t.Error(err)
			}
		})
	}}
	return endpointSetupTuned(t, "https", false, 200, nil, nil, tuning), &attempts
}

func TestEndpointKeepsACPAliveWhileDataChannelRebuilds(t *testing.T) {
	f, attempts := endpointWithDataFailure(t, "authorization_state_unavailable")
	ticket := f.ticket(map[string]any{})
	ws := f.connect(ticket)
	rpc(t, ws, "initialize", map[string]any{})
	f.control(map[string]any{"action": "disconnect", "user_id": f.id.UserID, "machine_id": f.id.MachineID, "channel_kind": "data"})
	deadline := time.Now().Add(3 * time.Second)
	for {
		if reply := rpc(t, ws, "session/list", map[string]any{}); reply["error"] != nil {
			t.Fatal(string(reply["error"]))
		}
		code, data := f.request("GET", "/api/v1/endpoints/"+f.id.MachineID+"/proxy/files/g/a.txt", ticket.Token, nil)
		if code == 200 && attempts.Load() >= 3 {
			if string(data) != "from-execution-device:a.txt" {
				t.Fatal(string(data))
			}
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("data did not rebuild: %d %s", code, data)
		}
		time.Sleep(25 * time.Millisecond)
	}
}

func TestDataReconnectStopsOnStaleRegistrationOrDeniedPermission(t *testing.T) {
	for _, code := range []string{"device_registration_changed", "permission_denied"} {
		t.Run(code, func(t *testing.T) {
			f, _ := endpointWithDataFailure(t, code)
			f.control(map[string]any{"action": "disconnect", "user_id": f.id.UserID, "machine_id": f.id.MachineID, "channel_kind": "data"})
			select {
			case <-f.endpoint.Done():
				var failure *tunnel.Failure
				if !errors.As(f.endpoint.Err(), &failure) || failure.Code != code {
					t.Fatalf("关闭原因 %v，期望 %s", f.endpoint.Err(), code)
				}
			case <-time.After(3 * time.Second):
				t.Fatal("拒绝附着后原控制代次仍在运行")
			}
		})
	}
}

func TestEndpointGracePreservesExistingACPButRejectsNewAccessAndRevokes(t *testing.T) {
	f := endpointSetup(t)
	ticket := f.ticket(map[string]any{})
	ws := f.connect(ticket)
	rpc(t, ws, "initialize", map[string]any{})
	f.control(map[string]any{"action": "authorization_unavailable"})
	time.Sleep(500 * time.Millisecond)
	if reply := rpc(t, ws, "session/list", map[string]any{}); reply["error"] != nil {
		t.Fatal(string(reply["error"]))
	}
	if code, _ := f.request("GET", "/api/v1/endpoints/"+f.id.MachineID+"/proxy/files/g/a.txt", ticket.Token, nil); code != 503 {
		t.Fatal("new access used authorization cache", code)
	}
	f.control(map[string]any{"action": "revoke_connection", "connection_id": ticket.ID})
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	if _, _, err := ws.Read(ctx); err == nil || ctx.Err() != nil {
		t.Fatal("revocation did not close existing ACP", err)
	}
}

func TestEndpointScopeNarrowingStopsExistingACP(t *testing.T) {
	f := endpointSetup(t)
	ticket := f.ticket(map[string]any{})
	ws := f.connect(ticket)
	rpc(t, ws, "initialize", map[string]any{})
	next := f.ticket(map[string]any{"connection_id": ticket.ID, "scopes": []string{access.FilesRead}})
	if next.ID != ticket.ID {
		t.Fatal("scope narrowing changed connection ID")
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	if _, _, err := ws.Read(ctx); err == nil || ctx.Err() != nil {
		t.Fatal("old ACP survived narrowing", err)
	}
	if code, _ := f.request("GET", "/api/v1/endpoints/"+f.id.MachineID+"/proxy/files/g/a.txt", next.Token, nil); code != 200 {
		t.Fatal("narrowed file access unusable", code)
	}
}

func TestDataReconnectCannotBlockControlLeaseRenewal(t *testing.T) {
	f := endpointSetup(t)
	ticket := f.ticket(map[string]any{})
	ws := f.connect(ticket)
	rpc(t, ws, "initialize", map[string]any{})
	f.control(map[string]any{"action": "authorization_unavailable"})
	f.control(map[string]any{"action": "disconnect", "user_id": f.id.UserID, "machine_id": f.id.MachineID, "channel_kind": "data"})
	// 数据握手持续失败，控制租约仍须跨越数个 200 ms 周期。
	time.Sleep(700 * time.Millisecond)
	if reply := rpc(t, ws, "session/list", map[string]any{}); reply["error"] != nil {
		t.Fatal(string(reply["error"]))
	}
	f.control(map[string]any{"action": "authorization_available"})
	deadline := time.Now().Add(3 * time.Second)
	for {
		code, _ := f.request("GET", "/api/v1/endpoints/"+f.id.MachineID+"/proxy/files/g/recovered", ticket.Token, nil)
		if code == 200 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("data channel did not recover", code)
		}
		time.Sleep(25 * time.Millisecond)
	}
}

func TestTicketRotationKeepsOriginalACPAfterOldTicketExpiry(t *testing.T) {
	// 竞态检查与其他构建并行时保留调度余量；仍跨过原租约和旧票据的期限。
	f := endpointSetupLease(t, false, 1500)
	f.control(map[string]any{"action": "ticket_ttl", "ttl_ms": 2000})
	ticket := f.ticket(map[string]any{})
	ws := f.connect(ticket)
	rpc(t, ws, "initialize", map[string]any{})
	f.control(map[string]any{"action": "ticket_ttl", "ttl_ms": 5000})
	next := f.ticket(map[string]any{"connection_id": ticket.ID})
	if next.ID != ticket.ID || next.Token == ticket.Token {
		t.Fatal("ticket did not rotate in place")
	}
	time.Sleep(2200 * time.Millisecond)
	if reply := rpc(t, ws, "session/list", map[string]any{}); reply["error"] != nil {
		t.Fatal(string(reply["error"]))
	}
	if code, _ := f.request("GET", "/api/v1/endpoints/"+f.id.MachineID+"/proxy/files/g/old", ticket.Token, nil); code != 401 {
		t.Fatal("old ticket survived expiry", code)
	}
}

func TestEndpointStopsWhenControlChannelIsLost(t *testing.T) {
	f := endpointSetup(t)
	ticket := f.ticket(map[string]any{})
	ws := f.connect(ticket)
	rpc(t, ws, "initialize", map[string]any{})
	f.control(map[string]any{"action": "disconnect", "user_id": f.id.UserID, "machine_id": f.id.MachineID, "channel_kind": "control"})
	select {
	case <-f.endpoint.Done():
	case <-time.After(2 * time.Second):
		t.Fatal("lost control did not stop endpoint")
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	if _, _, err := ws.Read(ctx); err == nil || ctx.Err() != nil {
		t.Fatal("lost control left observer alive", err)
	}
	if f.endpoint.Err() == nil {
		t.Fatal("control failure not available for recovery")
	}
	if _, err := os.Stat(filepath.Join(f.profile, "runtime", "sessions", f.sessionID, "meta.json")); err != nil {
		t.Fatal("disconnect destroyed session", err)
	}
}

func TestDesktopSocketLossKeepsRuntimeOnlineForAnotherObserver(t *testing.T) {
	f := endpointSetup(t)
	first := f.connect(f.ticket(map[string]any{}))
	second := f.connect(f.ticket(map[string]any{}))
	rpc(t, first, "initialize", map[string]any{})
	rpc(t, second, "initialize", map[string]any{})
	if err := first.CloseNow(); err != nil {
		t.Fatal(err)
	}
	if reply := rpc(t, second, "session/list", map[string]any{}); reply["error"] != nil {
		t.Fatal(string(reply["error"]))
	}
	select {
	case <-f.endpoint.Done():
		t.Fatal("desktop disconnect stopped the runtime tunnel")
	default:
	}
}

func TestControllerLogoutDoesNotStopExecutionEndpoint(t *testing.T) {
	f := endpointSetup(t)
	ticket := f.ticket(map[string]any{})
	ws := f.connect(ticket)
	rpc(t, ws, "initialize", map[string]any{})
	f.control(map[string]any{"action": "revoke_grant", "grant_id": f.controlGrant})
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	if _, _, err := ws.Read(ctx); err == nil || ctx.Err() != nil {
		t.Fatal("controller logout did not close its observer", err)
	}
	select {
	case <-f.endpoint.Done():
		t.Fatal("controller logout stopped target endpoint")
	default:
	}
	if code, _ := f.request("POST", "/api/v1/endpoints/"+f.id.MachineID+"/connections", f.controller, map[string]any{}); code != 401 {
		t.Fatal("revoked controller grant could reconnect", code)
	}
}
