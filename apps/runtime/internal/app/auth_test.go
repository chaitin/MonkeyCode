// [INPUT]: 依赖本机能力连接、账号凭据、设备服务和等待设备证明的配置 API。
// [OUTPUT]: 验证凭据交接与退出串行，暂时读不到凭据时可显式重试，设备恢复独立于配置目录。
// [POS]: 账号 RPC 的恢复顺序回归；覆盖独立模式首次设备证明前的登录。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/identity"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/remote"
	"github.com/chaitin/MonkeyAI/runtime/internal/session"
	configsync "github.com/chaitin/MonkeyAI/runtime/internal/sync"
	"github.com/google/uuid"
)

func authApp(t *testing.T, server string) (*App, *remoteTestTransport, chan struct{}) {
	t.Helper()
	profile, user := t.TempDir(), uuid.NewString()
	account := identity.New(identity.Options{ProfileDir: profile, ServerURL: server, UserID: user, DataKey: make([]byte, 32)})
	discovered := make(chan struct{}, 8)
	device := remote.NewService(remote.ServiceOptions{BindingOptions: remote.BindingOptions{
		ProfileDir: profile, UserID: user, MachineID: uuid.NewString(), ServerURL: server, AccessToken: account.AccessToken,
		Discover: func(context.Context) (*controlplane.RuntimeMetadata, error) {
			discovered <- struct{}{}
			return nil, nil
		},
	}})
	t.Cleanup(device.Close)
	device.PauseCredentials()
	a := &App{opts: Options{ServerURL: server, ProfileDir: profile, UserID: user}, identity: account, deviceService: device, router: jsonrpc.NewRouter(), clients: session.NewRegistry(nil)}
	a.registerAuth()
	a.registerDeviceService()
	return a, authWire(t, a), discovered
}

func authWire(t *testing.T, a *App) *remoteTestTransport {
	t.Helper()
	wire := newRemoteTestTransport()
	conn := a.Connect(t.Context(), wire, false)
	t.Cleanup(conn.Close)
	a.clients.SetCapability(conn, true)
	return wire
}

func sendAuthRequest(t *testing.T, wire *remoteTestTransport, method string, params any) {
	t.Helper()
	request, err := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": method, "params": params})
	if err != nil {
		t.Fatal(err)
	}
	wire.in <- request
}

func TestCredentialsResumeBeforeDeviceProofAndCatalog(t *testing.T) {
	backend := httptest.NewServer(http.NotFoundHandler())
	t.Cleanup(backend.Close)
	a, wire, discovered := authApp(t, backend.URL)
	api := controlplane.New(backend.URL, a.identity.AccessToken).AfterReady(make(chan struct{}))
	a.configSync = configsync.New(configsync.Options{API: api, Keys: a.identity})
	t.Cleanup(a.configSync.Stop)
	sendAuthRequest(t, wire, "_monkeyai/auth/credentials", map[string]any{
		"server": backend.URL, "tokens": identity.TokenSet{AccessToken: "test-access", RefreshToken: "test-refresh", ExpiresAt: time.Now().Add(time.Hour).UTC().Format(time.RFC3339Nano)},
	})
	select {
	case <-discovered:
	case <-time.After(2 * time.Second):
		t.Fatal("credential handoff waited for the catalog before starting device discovery")
	}
	if reply := operationReply(t, wire); reply.Error != nil {
		t.Fatal("credential handoff did not confirm persistence", reply.Error)
	}
}

func TestLogoutAndCredentialsAreSerialized(t *testing.T) {
	revoking, releaseKey := make(chan struct{}), make(chan struct{})
	unblockKey := sync.OnceFunc(func() { close(releaseKey) })
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodDelete && r.URL.Path == "/api/v1/api-keys/test-key" {
			close(revoking)
			<-releaseKey
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	t.Cleanup(backend.Close)
	a, login, _ := authApp(t, backend.URL)
	logout := authWire(t, a)
	a.configSync = configsync.New(configsync.Options{API: controlplane.New(backend.URL, a.identity.AccessToken), Keys: a.identity})
	t.Cleanup(a.configSync.Stop)
	if err := a.identity.Adopt(&identity.Credentials{Server: backend.URL, UserID: a.opts.UserID,
		Tokens:     &identity.TokenSet{AccessToken: "test", RefreshToken: "refresh", ExpiresAt: time.Now().Add(time.Hour).Format(time.RFC3339Nano)},
		GatewayKey: &identity.GatewayKey{ID: "test-key", APIKey: "test"}}); err != nil {
		t.Fatal(err)
	}
	adopted, releaseLogin := make(chan struct{}), make(chan struct{})
	unblockLogin := sync.OnceFunc(func() { close(releaseLogin) })
	defer unblockLogin()
	defer unblockKey()
	a.onCredentialsChanged = []func(){sync.OnceFunc(func() { close(adopted); <-releaseLogin })}
	sendAuthRequest(t, login, "_monkeyai/auth/credentials", map[string]any{"server": backend.URL})
	select {
	case <-adopted:
	case <-time.After(time.Second):
		t.Fatal("handoff did not read credentials")
	}
	sendAuthRequest(t, logout, "_monkeyai/auth/logout", map[string]any{})
	select {
	case <-revoking:
		t.Fatal("logout began revoking the key before the accepted handoff finished")
	case <-time.After(50 * time.Millisecond):
	}
	unblockLogin()
	if reply := operationReply(t, login); reply.Error != nil {
		t.Fatal(reply.Error)
	}
	select {
	case <-revoking:
	case <-time.After(2 * time.Second):
		t.Fatal("logout did not revoke the key")
	}
	sendAuthRequest(t, login, "_monkeyai/auth/credentials", map[string]any{"server": backend.URL, "tokens": identity.TokenSet{
		AccessToken: "late", RefreshToken: "late-refresh", ExpiresAt: time.Now().Add(time.Hour).Format(time.RFC3339Nano),
	}})
	reply := operationReply(t, login)
	if reply.Error == nil || reply.Error.Data.(map[string]any)["reason"] != "logout_in_progress" {
		t.Fatal("a late handoff was accepted during logout", reply.Error)
	}
	a.deviceService.Refresh()
	a.deviceService.Start()
	if state := a.deviceService.Status(); state.Phase != "paused" {
		t.Fatal("an earlier handoff resumed the device during revocation", state)
	}
	unblockKey()
	if reply := operationReply(t, logout); reply.Error != nil {
		t.Fatal(reply.Error)
	}
	if _, err := os.Stat(filepath.Join(a.opts.ProfileDir, identity.CredentialsFile)); !os.IsNotExist(err) {
		t.Fatal("late credentials survived logout", err)
	}
}

func TestRemoteRefreshRetriesOnlyPendingCredentialReload(t *testing.T) {
	for _, logout := range []bool{false, true} {
		t.Run(map[bool]string{false: "retry", true: "logout_cancels_retry"}[logout], func(t *testing.T) {
			backend := httptest.NewServer(http.NotFoundHandler())
			t.Cleanup(backend.Close)
			a, wire, discovered := authApp(t, backend.URL)
			if err := a.identity.Adopt(&identity.Credentials{Server: backend.URL, UserID: a.opts.UserID, Tokens: &identity.TokenSet{
				AccessToken: "test", RefreshToken: "refresh", ExpiresAt: time.Now().Add(time.Hour).Format(time.RFC3339Nano)}}); err != nil {
				t.Fatal(err)
			}
			file := filepath.Join(a.opts.ProfileDir, identity.CredentialsFile)
			if err := os.Rename(file, file+".pending"); err != nil {
				t.Fatal(err)
			}
			sendAuthRequest(t, wire, "_monkeyai/auth/credentials", map[string]any{"server": backend.URL})
			if reply := operationReply(t, wire); reply.Error == nil {
				t.Fatal("unavailable credentials accepted")
			}
			read := func(refresh bool) remote.ServiceStatus {
				t.Helper()
				sendAuthRequest(t, wire, "_monkeyai/device/remote/status", map[string]any{"refresh": refresh})
				reply := operationReply(t, wire)
				var status remote.ServiceStatus
				if reply.Error != nil || json.Unmarshal(reply.Result, &status) != nil {
					t.Fatal("missing device status", reply.Error)
				}
				return status
			}
			if state := read(false); state.Phase != "paused" || state.Reason != "credentials_unavailable" {
				t.Fatal("no actionable status for the failed credential handoff", state)
			}
			if logout {
				sendAuthRequest(t, wire, "_monkeyai/auth/logout", map[string]any{})
				if reply := operationReply(t, wire); reply.Error != nil {
					t.Fatal(reply.Error)
				}
			}
			if err := os.Rename(file+".pending", file); err != nil {
				t.Fatal(err)
			}
			if state := read(false); state.Phase != "paused" {
				t.Fatal("a status notification resumed credentials", state)
			}
			state := read(true)
			if logout {
				if state.Phase != "paused" || state.Reason != "" {
					t.Fatal("refresh resumed a signed-out account", state)
				}
				return
			}
			select {
			case <-discovered:
			case <-time.After(time.Second):
				t.Fatal("refresh did not validate the saved credentials and resume", state)
			}
		})
	}
}
