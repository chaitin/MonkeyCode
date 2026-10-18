// [INPUT]: 依赖真实 HTTP/WebSocket、签名访问断言与租约计时器。
// [OUTPUT]: 验证远程入口拒绝本机 token、校验权限、隐藏内部头并在撤销/到期后断流。
// [POS]: 隧道业务入口的网络回归；租约交换使用独立签名响应。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package httpserver_test

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"io"
	"net"
	"net/http"
	"slices"
	"sync/atomic"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/httpserver"
	"github.com/coder/websocket"
	"github.com/google/uuid"
)

type remoteHTTPFixture struct {
	t           *testing.T
	key         ed25519.PrivateKey
	auth        access.Authority
	boot        string
	manager     *access.Manager
	assertion   string
	address     string
	client      *http.Client
	server      *httpserver.RemoteServer
	unavailable atomic.Bool
	grace       atomic.Bool
	calls       atomic.Int32
	ttl         uint64
}

func newRemoteHTTP(t *testing.T, ttl uint64, scopes ...string) *remoteHTTPFixture {
	t.Helper()
	pub, key, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	verifier, err := access.NewVerifier("https://issuer.test", []access.SigningKey{{ID: "key", Algorithm: "Ed25519", PublicKey: base64.RawURLEncoding.EncodeToString(pub)}})
	if err != nil {
		t.Fatal(err)
	}
	slices.Sort(scopes)
	f := &remoteHTTPFixture{t: t, key: key, boot: uuid.NewString(), ttl: ttl, auth: access.Authority{ServerID: uuid.NewString(), OwnerID: uuid.NewString(), MachineID: uuid.NewString(), ConnectionID: uuid.NewString(), ClientGrantID: uuid.NewString(), GrantVersion: 1, AccessVersion: 1, Epoch: 1, Scopes: scopes}}
	f.manager, err = access.NewManager(access.ManagerOptions{Identity: f.auth.Identity(), BootID: f.boot, Epoch: 1, GrantVersion: 1, Verifier: verifier})
	if err != nil {
		t.Fatal(err)
	}
	f.assertion, err = access.Sign(access.Assertion{Type: access.AssertionType, Issuer: "https://issuer.test", Audience: access.Audience, KeyID: "key", Auth: f.auth, ExpiresAt: time.Now().Add(time.Minute).UTC().Format(time.RFC3339Nano)}, key)
	if err != nil {
		t.Fatal(err)
	}
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	f.address = listener.Addr().String()
	transport := &http.Transport{DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, "tcp4", f.address)
	}}
	f.client = &http.Client{Transport: transport, Timeout: 3 * time.Second}
	f.server, err = httpserver.StartRemote(listener, httpserver.RemoteOptions{
		Leases:   f.manager,
		Exchange: f.exchange,
		ACP: func(ctx context.Context, ws *websocket.Conn, auth *access.Context) {
			if !auth.Allows(access.SessionRead) {
				t.Error("ACP received unauthorized context")
				return
			}
			for {
				kind, data, err := ws.Read(ctx)
				if err != nil {
					return
				}
				if ws.Write(ctx, kind, data) != nil {
					return
				}
			}
		},
		Files: func(w http.ResponseWriter, r *http.Request, auth *access.Context, grant, path string) {
			f.calls.Add(1)
			if !auth.Allows(access.FilesRead) || access.FromContext(r.Context()) == nil {
				t.Error("file callback missing authorization")
			}
			if r.Header.Get(access.Header) != "" || r.Header.Get("Authorization") != "" || r.Header.Get("X-MonkeyAI-Role") != "" {
				t.Error("internal header leaked to business handler")
			}
			_, _ = io.WriteString(w, grant+"/"+path)
		},
	})
	if err != nil {
		listener.Close()
		t.Fatal(err)
	}
	t.Cleanup(func() { f.manager.Close(); f.server.Close(); transport.CloseIdleConnections() })
	return f
}

func (f *remoteHTTPFixture) exchange(ctx context.Context, request access.LeaseRequest) (string, error) {
	if f.unavailable.Load() {
		return "", access.ErrFreshRequired
	}
	if !request.RequireFresh {
		f.t.Error("new HTTP access did not request fresh verification")
	}
	state := "fresh"
	if f.grace.Load() {
		state = "grace"
	}
	return access.Sign(access.LeaseUpdate{Type: access.LeaseType, Issuer: "https://issuer.test", Audience: access.Audience, KeyID: "key", Auth: request.Auth, Nonce: request.Nonce, Sequence: request.Sequence, BootID: request.BootID, TTLMS: f.ttl, TicketRemainingMS: 60_000, ServerTime: time.Now().UTC().Format(time.RFC3339Nano), VerificationState: state}, f.key)
}
func (f *remoteHTTPFixture) get(path string, headers http.Header) *http.Response {
	f.t.Helper()
	request, err := http.NewRequest(http.MethodGet, "http://device.internal"+path, nil)
	if err != nil {
		f.t.Fatal(err)
	}
	request.Header = headers
	response, err := f.client.Do(request)
	if err != nil {
		f.t.Fatal(err)
	}
	return response
}

func TestRemoteHTTPRejectsLocalCredentialsAndStripsInternalHeaders(t *testing.T) {
	f := newRemoteHTTP(t, 60_000, access.FilesRead)
	for _, headers := range []http.Header{
		{"Authorization": {"Bearer local-host-token"}},
		{access.Header: {f.assertion, f.assertion}},
		{access.Header: {"not-a-signed-assertion"}},
	} {
		response := f.get("/files/grant/a.txt", headers)
		response.Body.Close()
		if response.StatusCode != 401 {
			t.Fatal("invalid identity admitted", response.StatusCode)
		}
	}
	if f.calls.Load() != 0 {
		t.Fatal("unauthorized file callback invoked")
	}
	response := f.get("/files/grant/a%25.txt", http.Header{access.Header: {f.assertion}, "Authorization": {"Bearer must-not-forward"}, "X-MonkeyAI-Role": {"capability"}})
	body, err := io.ReadAll(response.Body)
	response.Body.Close()
	if err != nil || response.StatusCode != 200 || string(body) != "grant/a%25.txt" {
		t.Fatalf("file path not preserved: %d %q %v", response.StatusCode, body, err)
	}
	for _, path := range []string{"/health", "/_control/lease", "/files/../secret", "/files/g/a%5cb"} {
		response := f.get(path, http.Header{access.Header: {f.assertion}})
		response.Body.Close()
		if response.StatusCode == 200 {
			t.Fatalf("private or ambiguous path admitted: %s", path)
		}
	}
}

func TestRemoteHTTPRequiresFreshLeaseAndMatchingPermission(t *testing.T) {
	f := newRemoteHTTP(t, 60_000, access.SessionRead)
	response := f.get("/files/g/a.txt", http.Header{access.Header: {f.assertion}})
	response.Body.Close()
	if response.StatusCode != 403 || f.calls.Load() != 0 {
		t.Fatal("read session scope admitted file access")
	}
	files := newRemoteHTTP(t, 60_000, access.FilesRead)
	files.grace.Store(true)
	response = files.get("/files/g/a.txt", http.Header{access.Header: {files.assertion}})
	response.Body.Close()
	if response.StatusCode != 503 || files.calls.Load() != 0 {
		t.Fatal("new file access used grace")
	}
	files.grace.Store(false)
	files.unavailable.Store(true)
	response = files.get("/files/g/a.txt", http.Header{access.Header: {files.assertion}})
	response.Body.Close()
	if response.StatusCode != 503 || files.calls.Load() != 0 {
		t.Fatal("authorization outage admitted access")
	}
}

func TestRemoteWebSocketClosesWhenLeaseExpiresOrIsRevoked(t *testing.T) {
	for _, revoke := range []bool{false, true} {
		t.Run(map[bool]string{false: "expiry", true: "revocation"}[revoke], func(t *testing.T) {
			ttl := uint64(60_000)
			if !revoke {
				ttl = 1_000
			}
			f := newRemoteHTTP(t, ttl, access.SessionRead)
			ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
			defer cancel()
			ws, _, err := websocket.Dial(ctx, "ws://device.internal/acp", &websocket.DialOptions{HTTPClient: f.client, HTTPHeader: http.Header{access.Header: {f.assertion}}, Subprotocols: []string{"monkeyai.v1"}})
			if err != nil {
				t.Fatal(err)
			}
			defer ws.CloseNow()
			if err := ws.Write(ctx, websocket.MessageText, []byte(`{"id":1}`)); err != nil {
				t.Fatal(err)
			}
			if _, _, err := ws.Read(ctx); err != nil {
				t.Fatal(err)
			}
			if revoke {
				message, err := access.Sign(access.Revocation{Type: access.RevocationType, Issuer: "https://issuer.test", Audience: access.Audience, KeyID: "key", ServerID: f.auth.ServerID, OwnerID: f.auth.OwnerID, MachineID: f.auth.MachineID, BootID: f.boot, Epoch: 1, ConnectionID: f.auth.ConnectionID, AccessVersion: 1}, f.key)
				if err != nil {
					t.Fatal(err)
				}
				if err := f.manager.Revoke(message); err != nil {
					t.Fatal(err)
				}
			}
			if _, _, err := ws.Read(ctx); err == nil || ctx.Err() != nil {
				t.Fatal("websocket did not close promptly on lost authorization", err)
			}
		})
	}
}
