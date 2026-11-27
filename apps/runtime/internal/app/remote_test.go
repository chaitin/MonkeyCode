// [INPUT]: 依赖真实访问签名、租约、ACP 路由和可控帧传输。
// [OUTPUT]: 验证远程角色隔离、只读限制、目标绑定与撤销后的连接关闭。
// [POS]: 应用层远程鉴权回归；通过 JSON-RPC 收发验证策略实际生效。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"io"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/capability"
	"github.com/chaitin/MonkeyAI/runtime/internal/device"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/session"
	"github.com/google/uuid"
)

type remoteTestTransport struct {
	in     chan []byte
	out    chan []byte
	closed chan struct{}
	once   sync.Once
}

func (t *remoteTestTransport) Read(ctx context.Context) ([]byte, error) {
	select {
	case value := <-t.in:
		return value, nil
	case <-t.closed:
		return nil, io.EOF
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}
func (t *remoteTestTransport) Write(ctx context.Context, value []byte) error {
	select {
	case t.out <- append([]byte(nil), value...):
		return nil
	case <-ctx.Done():
		return ctx.Err()
	case <-t.closed:
		return io.ErrClosedPipe
	}
}
func (t *remoteTestTransport) Close() error { t.once.Do(func() { close(t.closed) }); return nil }
func newRemoteTestTransport() *remoteTestTransport {
	return &remoteTestTransport{in: make(chan []byte, 8), out: make(chan []byte, 8), closed: make(chan struct{})}
}
func (wire *remoteTestTransport) call(t *testing.T, method string, params any) jsonrpc.Message {
	t.Helper()
	data, err := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": method, "params": params})
	if err != nil {
		t.Fatal(err)
	}
	wire.in <- data
	timeout := time.After(time.Second)
	for {
		select {
		case reply := <-wire.out:
			var message jsonrpc.Message
			if err := json.Unmarshal(reply, &message); err != nil {
				t.Fatal(err)
			}
			if message.Method == "" && string(message.ID) == "1" {
				return message
			}
		case <-timeout:
			t.Fatal("no RPC response")
			return jsonrpc.Message{}
		}
	}
}

func remoteAppFixture(t *testing.T, scopes ...string) (*App, *access.Context, func()) {
	return remoteAppWithIdentity(t, device.Identity{}, scopes...)
}

func remoteAppWithIdentity(t *testing.T, identity device.Identity, scopes ...string) (*App, *access.Context, func()) {
	t.Helper()
	pub, key, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	issuer := "https://control.example.test"
	verifier, err := access.NewVerifier(issuer, []access.SigningKey{{ID: "test", Algorithm: "Ed25519", PublicKey: base64.RawURLEncoding.EncodeToString(pub)}})
	if err != nil {
		t.Fatal(err)
	}
	slices.Sort(scopes)
	auth := access.Authority{ServerID: uuid.NewString(), OwnerID: uuid.NewString(), MachineID: uuid.NewString(), ConnectionID: uuid.NewString(), ClientGrantID: uuid.NewString(), GrantVersion: 1, AccessVersion: 1, Epoch: 1, Scopes: scopes}
	if identity.ServerID != "" {
		auth.ServerID, auth.OwnerID, auth.MachineID = identity.ServerID, identity.UserID, identity.MachineID
	}
	boot := uuid.NewString()
	leases, err := access.NewManager(access.ManagerOptions{Identity: auth.Identity(), BootID: boot, Epoch: 1, GrantVersion: 1, Verifier: verifier})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(leases.Close)
	assertion, err := access.Sign(access.Assertion{Type: access.AssertionType, Issuer: issuer, Audience: access.Audience, KeyID: "test", Auth: auth, ExpiresAt: time.Now().Add(time.Minute).UTC().Format(time.RFC3339Nano)}, key)
	if err != nil {
		t.Fatal(err)
	}
	request, err := leases.Prepare(assertion)
	if err != nil {
		t.Fatal(err)
	}
	update, err := access.Sign(access.LeaseUpdate{Type: access.LeaseType, Issuer: issuer, Audience: access.Audience, KeyID: "test", Auth: auth, Nonce: request.Nonce, Sequence: request.Sequence, BootID: boot, TTLMS: 60_000, TicketRemainingMS: 60_000, ServerTime: time.Now().UTC().Format(time.RFC3339Nano), VerificationState: "fresh"}, key)
	if err != nil {
		t.Fatal(err)
	}
	authorized, err := leases.Apply(request.Nonce, update)
	if err != nil {
		t.Fatal(err)
	}
	revoke := func() {
		message, err := access.Sign(access.Revocation{Type: access.RevocationType, Issuer: issuer, Audience: access.Audience, KeyID: "test", ServerID: auth.ServerID, OwnerID: auth.OwnerID, MachineID: auth.MachineID, BootID: boot, Epoch: 1, ConnectionID: auth.ConnectionID, AccessVersion: 1}, key)
		if err != nil {
			t.Fatal(err)
		}
		if err := leases.Revoke(message); err != nil {
			t.Fatal(err)
		}
	}
	a := &App{opts: Options{ServerURL: issuer, MachineID: auth.MachineID, UserID: auth.OwnerID}, router: jsonrpc.NewRouter(), clients: session.NewRegistry(nil), capabilityRegistry: capability.NewRegistry()}
	a.registerACP()
	a.registerAuth()
	return a, authorized, revoke
}

func TestRemoteReadOnlyClientCannotGainCapabilityOrMutate(t *testing.T) {
	a, authorization, revoke := remoteAppFixture(t, access.SessionRead)
	a.router.Handle("session/list", func(context.Context, *jsonrpc.Conn, json.RawMessage) (any, error) {
		return map[string]any{"sessions": []any{}}, nil
	})
	a.router.Handle("_monkeyai/session/queue", func(context.Context, *jsonrpc.Conn, json.RawMessage) (any, error) {
		return map[string]any{"ok": true}, nil
	})
	wire := newRemoteTestTransport()
	conn, err := a.ConnectRemote(context.Background(), wire, authorization)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(conn.Close)
	if message := wire.call(t, "initialize", map[string]any{"protocolVersion": 1}); message.Error != nil {
		t.Fatal(message.Error)
	}
	if message := wire.call(t, "session/list", map[string]any{}); message.Error != nil {
		t.Fatal(message.Error)
	}
	if message := wire.call(t, "_monkeyai/session/queue", map[string]any{"action": "get"}); message.Error != nil {
		t.Fatal(message.Error)
	}
	for _, request := range []struct {
		method string
		params any
	}{
		{"initialize", map[string]any{"clientCapabilities": map[string]any{"_meta": map[string]any{"role": "capability"}}}},
		{"session/new", map[string]any{}},
		{"session/prompt", map[string]any{"sessionId": "s", "prompt": []any{}}},
		{"_monkeyai/session/queue", map[string]any{"action": "add", "text": "change"}},
		{"_monkeyai/gateway/image-model", map[string]any{}},
		{"_monkeyai/auth/logout", map[string]any{}},
		{"_monkeyai/auth/credentials", map[string]any{"server": a.opts.ServerURL}},
	} {
		if message := wire.call(t, request.method, request.params); message.Error == nil {
			t.Fatalf("remote method admitted: %s", request.method)
		}
	}
	a.clients.SetCapability(conn, true)
	if a.clients.IsCapability(conn) {
		t.Fatal("remote connection became capability provider")
	}
	a.clients.Watch("session", conn)
	if a.clients.Pick("session") != nil {
		t.Fatal("read-only observer selected to answer approval")
	}
	revoke()
	select {
	case <-conn.Closed():
	case <-time.After(time.Second):
		t.Fatal("revocation left RPC connection alive")
	}
}

func TestRemoteControlPermissionAdmitsWritesButStillDeniesHostMethods(t *testing.T) {
	a, authorization, _ := remoteAppFixture(t, access.SessionRead, access.SessionControl)
	a.router.Handle("_monkeyai/draft/set", func(context.Context, *jsonrpc.Conn, json.RawMessage) (any, error) {
		return map[string]any{"saved": true}, nil
	})
	wire := newRemoteTestTransport()
	conn, err := a.ConnectRemote(context.Background(), wire, authorization)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(conn.Close)
	if reply := wire.call(t, "_monkeyai/draft/set", map[string]any{}); reply.Error != nil {
		t.Fatal(reply.Error)
	}
	if reply := wire.call(t, "_monkeyai/auth/logout", map[string]any{}); reply.Error == nil {
		t.Fatal("control scope included host logout")
	}
	a.clients.Watch("session", conn)
	if a.clients.Pick("session") != conn {
		t.Fatal("controller cannot answer approval")
	}
}

func TestRemoteConnectionRequiresMatchingTargetAndValidContext(t *testing.T) {
	a, authorization, _ := remoteAppFixture(t, access.SessionRead)
	for _, value := range []*access.Context{nil, {}} {
		if conn, err := a.ConnectRemote(context.Background(), newRemoteTestTransport(), value); err == nil || conn != nil {
			t.Fatal("missing authorization fell back to local identity")
		}
	}
	a.opts.MachineID = uuid.NewString()
	if conn, err := a.ConnectRemote(context.Background(), newRemoteTestTransport(), authorization); err == nil || conn != nil {
		t.Fatal("other device's context admitted")
	}
}

func TestLocalPageRoleIsInstalledBeforeFirstFrame(t *testing.T) {
	a, _, _ := remoteAppFixture(t, access.SessionRead)
	wire := newRemoteTestTransport()
	wire.in <- []byte(`{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"clientCapabilities":{"_meta":{"role":"capability"}}}}`)
	conn := a.Connect(context.Background(), wire, true)
	t.Cleanup(conn.Close)
	select {
	case frame := <-wire.out:
		var message jsonrpc.Message
		if json.Unmarshal(frame, &message) != nil || message.Error == nil {
			t.Fatal("first frame ran before page role was installed")
		}
	case <-time.After(time.Second):
		t.Fatal("no initialize response")
	}
}

func TestRemotePoliciesKeepAccountConfigurationSeparateFromSessions(t *testing.T) {
	for _, method := range []string{"_monkeyai/config/get", "_monkeyai/resources/get", "_monkeyai/config/models/get"} {
		if scope, allowed := remoteScope(method, nil); !allowed || scope != access.ResourcesManage {
			t.Fatalf("%s leaked account configuration into session scope", method)
		}
	}
	for _, method := range []string{"_monkeyai/workspace/link", "_monkeyai/files/link"} {
		if scope, allowed := remoteScope(method, nil); !allowed || scope != access.FilesRead {
			t.Fatalf("file method without file scope: %s", method)
		}
	}
	for _, method := range []string{"_monkeyai/capabilities/register", "_monkeyai/runtime/restart", "_monkeyai/auth/credentials", "_monkeyai/config/skills/import", "_monkeyai/unknown/new-method"} {
		if _, allowed := remoteScope(method, nil); allowed {
			t.Fatalf("unadapted or privileged method exposed: %s", method)
		}
	}
}
