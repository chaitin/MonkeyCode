// [INPUT]: 依赖真实 TLS 中转替身、设备密钥文件和异步绑定生命周期。
// [OUTPUT]: 验证零执行授权版本的只认证、保留目录重启与删除目录后同账号重新登记、Upgrade 认证错误、旧服务兼容和迟到结果隔离。
// [POS]: runtime 设备绑定的集成回归，不把中转字节转发等同于业务鉴权。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package remote

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/identity"
	"github.com/chaitin/MonkeyAI/runtime/internal/relayfixture"
	"github.com/google/uuid"
)

func waitBinding(t *testing.T, binding *Binding, phase string) BindingStatus {
	t.Helper()
	deadline := time.NewTimer(5 * time.Second)
	defer deadline.Stop()
	tick := time.NewTicker(5 * time.Millisecond)
	defer tick.Stop()
	for {
		status := binding.Status()
		if status.Phase == phase {
			return status
		}
		if status.Phase == "error" {
			t.Fatalf("binding failed: %s", status.Reason)
		}
		select {
		case <-tick.C:
		case <-deadline.C:
			t.Fatalf("binding stayed %s, want %s", status.Phase, phase)
		}
	}
}

func TestBindingReusesRetainedProfileAndRegistersFreshProfileWithoutPublishing(t *testing.T) {
	opts := stateOptions(t)
	token := strings.Repeat("b", 32)
	nextToken := strings.Repeat("c", 32)
	freshToken := strings.Repeat("d", 32)
	relay, err := relayfixture.New(relayfixture.Config{ServerID: opts.Identity.ServerID, AdminToken: strings.Repeat("a", 32), Grants: []relayfixture.Grant{
		{Token: token, ID: uuid.NewString(), UserID: opts.Identity.UserID, Scopes: []string{"device:bind"}},
		{Token: nextToken, ID: uuid.NewString(), UserID: opts.Identity.UserID, Scopes: []string{"device:bind"}},
		{Token: freshToken, ID: uuid.NewString(), UserID: opts.Identity.UserID, Scopes: []string{"device:bind", "device:connect"}},
	}})
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewTLSServer(relay)
	relay.SetPublicURL(server.URL)
	t.Cleanup(func() { relay.Close(); server.Close() })
	opts.ServerURL = server.URL
	owner := identity.New(identity.Options{ProfileDir: opts.ProfileDir, ServerURL: opts.ServerURL, UserID: opts.Identity.UserID, DataKey: opts.DataKey, Log: func(string) {}})
	if err := owner.Adopt(&identity.Credentials{Server: opts.ServerURL, UserID: opts.Identity.UserID, Tokens: &identity.TokenSet{AccessToken: token, RefreshToken: "refresh", ExpiresAt: time.Now().Add(time.Hour).UTC().Format(time.RFC3339Nano)}}); err != nil {
		t.Fatal(err)
	}
	config := BindingOptions{ProfileDir: opts.ProfileDir, ServerURL: opts.ServerURL, UserID: opts.Identity.UserID, MachineID: opts.Identity.MachineID, DeviceName: "测试设备", DataKey: opts.DataKey, AccessToken: owner.AccessToken, HTTPClient: server.Client(), Discover: func(context.Context) (*controlplane.RuntimeMetadata, error) {
		return &controlplane.RuntimeMetadata{ServerID: opts.Identity.ServerID, BridgeURL: "wss" + strings.TrimPrefix(server.URL, "https") + "/api/v1/endpoint-bridge", Features: map[string]bool{"device_binding": true}}, nil
	}}
	first := NewBinding(config)
	t.Cleanup(first.Close)
	first.Refresh()
	bound := waitBinding(t, first, "bound")
	if bound.Device == nil || bound.Device.Enabled || bound.Device.PendingRevoke || bound.Device.RegistrationVersion == 0 || bound.Device.GrantVersion != 0 {
		t.Fatal("binding enabled remote access or did not persist identity")
	}
	key := bound.Device.PublicKey
	bound.Device.PublicKey = "mutated snapshot"
	if first.Status().Device.PublicKey != key {
		t.Fatal("status exposed mutable identity")
	}
	first.Close()
	state := openState(t, opts)
	if _, err := state.SetEnabled(true); err != nil {
		t.Fatal(err)
	}
	if _, err := state.SetEnabled(false); err != nil {
		t.Fatal(err)
	}
	// 新登录换授权族，保留原设备密钥和关闭后的待撤销记录。
	if err := owner.Adopt(&identity.Credentials{Server: opts.ServerURL, UserID: opts.Identity.UserID, Tokens: &identity.TokenSet{AccessToken: nextToken, RefreshToken: "next-refresh", ExpiresAt: time.Now().Add(2 * time.Hour).UTC().Format(time.RFC3339Nano)}}); err != nil {
		t.Fatal(err)
	}
	second := NewBinding(config)
	t.Cleanup(second.Close)
	second.Refresh()
	restarted := waitBinding(t, second, "bound")
	if restarted.Device.PublicKey != key || first.bootID == second.bootID || restarted.Device.Enabled || !restarted.Device.PendingRevoke || restarted.Device.GrantVersion != 0 {
		t.Fatal("restart changed identity or reused boot id")
	}
	second.Close()
	// 用户删除整个临时账号目录再登录。服务端保留原登记，宿主交付新设备 ID 和新数据密钥。
	if err := os.RemoveAll(opts.ProfileDir); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(opts.ProfileDir, 0700); err != nil {
		t.Fatal(err)
	}
	config.MachineID = uuid.NewString()
	config.DataKey = make([]byte, 32)
	if _, err := rand.Read(config.DataKey); err != nil {
		t.Fatal(err)
	}
	freshOwner := identity.New(identity.Options{ProfileDir: opts.ProfileDir, ServerURL: opts.ServerURL, UserID: opts.Identity.UserID, DataKey: config.DataKey})
	if err := freshOwner.Adopt(&identity.Credentials{Server: opts.ServerURL, UserID: opts.Identity.UserID, Tokens: &identity.TokenSet{AccessToken: freshToken, RefreshToken: "fresh-refresh", ExpiresAt: time.Now().Add(time.Hour).UTC().Format(time.RFC3339Nano)}}); err != nil {
		t.Fatal(err)
	}
	config.AccessToken = freshOwner.AccessToken
	fresh := NewBinding(config)
	t.Cleanup(fresh.Close)
	fresh.Refresh()
	registered := waitBinding(t, fresh, "bound")
	if registered.Device == nil || registered.Device.PublicKey == key || registered.Device.Enabled || registered.Device.PendingRevoke {
		t.Fatalf("fresh registration reused the removed device state: %+v", registered)
	}
	request, _ := http.NewRequest(http.MethodGet, server.URL+"/api/v1/endpoints", nil)
	request.Header.Set("Authorization", "Bearer "+freshToken)
	response, err := server.Client().Do(request)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	var listing struct {
		Items []struct {
			Machine string `json:"machine_id"`
			Status  string `json:"status"`
			State   string `json:"remote_access_state"`
		} `json:"items"`
	}
	if err := json.NewDecoder(response.Body).Decode(&listing); err != nil {
		t.Fatal(err)
	}
	devices := map[string]bool{}
	for _, item := range listing.Items {
		if item.Status != "offline" || item.State != "disabled" {
			t.Fatalf("bind-only published a device: %+v", item)
		}
		devices[item.Machine] = true
	}
	if len(listing.Items) != 2 || !devices[opts.Identity.MachineID] || !devices[config.MachineID] {
		t.Fatalf("expected both device registrations: %+v", listing)
	}
}

func TestOldServerDoesNotCreateDeviceKeyOrAccessToken(t *testing.T) {
	profile := t.TempDir()
	binding := NewBinding(BindingOptions{ProfileDir: profile, Discover: func(context.Context) (*controlplane.RuntimeMetadata, error) { return nil, nil }, AccessToken: func(context.Context) (string, error) { t.Error("old server requested token"); return "", nil }})
	t.Cleanup(binding.Close)
	binding.Refresh()
	waitBinding(t, binding, "unsupported")
	if _, err := os.Stat(filepath.Join(profile, StateFile)); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("old server created a device identity")
	}
}

func TestBindingPreservesUpgradeAuthorizationErrors(t *testing.T) {
	for _, test := range []struct {
		name, body, reason string
		status             int
		terminal           bool
	}{
		{"expired token", `{"error":{"code":"invalid_token","message":"private response"}}`, "device_identity_required", 401, true},
		{"permission denied", `{"error":{"code":"permission_denied","message":"private response"}}`, "permission_denied", 403, true},
		{"proxy denial", `<html>private proxy response</html>`, "device_binding_failed", 403, false},
		{"unknown code", `{"error":{"code":"private_response","message":"private response"}}`, "device_binding_failed", 403, false},
		{"wrong status", `{"error":{"code":"permission_denied"}}`, "device_binding_failed", 500, false},
	} {
		t.Run(test.name, func(t *testing.T) {
			var requests atomic.Int32
			server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				requests.Add(1)
				if r.Header.Get("Authorization") != "Bearer oauth" || r.Header.Get("Upgrade") != "websocket" {
					t.Error("probe did not use an authenticated WebSocket upgrade")
				}
				w.WriteHeader(test.status)
				_, _ = w.Write([]byte(test.body))
			}))
			defer server.Close()
			opts := stateOptions(t)
			binding := NewBinding(BindingOptions{ProfileDir: opts.ProfileDir, ServerURL: opts.ServerURL, UserID: opts.Identity.UserID, MachineID: opts.Identity.MachineID, DeviceName: "测试设备", DataKey: opts.DataKey, HTTPClient: server.Client(),
				AccessToken: func(context.Context) (string, error) { return "oauth", nil },
				Discover: func(context.Context) (*controlplane.RuntimeMetadata, error) {
					return &controlplane.RuntimeMetadata{ServerID: opts.Identity.ServerID, BridgeURL: "wss" + strings.TrimPrefix(server.URL, "https") + "/api/v1/endpoint-bridge", Features: map[string]bool{"device_binding": true}}, nil
				},
			})
			defer binding.Close()
			_, err := binding.bind(context.Background())
			if requests.Load() != 1 {
				t.Fatal("binding did not reach the HTTP upgrade")
			}
			if err == nil || bindingReason(err) != test.reason || serviceReason(err) != test.reason {
				t.Fatalf("upgrade rejection became %q, want %q", bindingReason(err), test.reason)
			}
			if terminalServiceError(err) != test.terminal {
				t.Fatal("authentication failure should wait for new authorization; network failures remain retryable")
			}
		})
	}
}

func TestBindingIgnoresCancelledDiscoveryAndCanResumeAfterPause(t *testing.T) {
	started, release, returned := make(chan struct{}), make(chan struct{}), make(chan struct{})
	var calls, tokenCalls atomic.Int32
	binding := NewBinding(BindingOptions{
		Discover: func(ctx context.Context) (*controlplane.RuntimeMetadata, error) {
			if calls.Add(1) == 1 {
				close(started)
				<-release
				defer close(returned)
				return &controlplane.RuntimeMetadata{Features: map[string]bool{"device_binding": true}}, nil
			}
			return nil, nil
		},
		AccessToken: func(context.Context) (string, error) { tokenCalls.Add(1); return "", nil },
	})
	t.Cleanup(binding.Close)
	binding.Refresh()
	select {
	case <-started:
	case <-time.After(time.Second):
		t.Fatal("discovery not started")
	}
	binding.Pause()
	if binding.Status().Phase != "idle" {
		t.Fatal("pause did not clear identity")
	}
	binding.Refresh()
	waitBinding(t, binding, "unsupported")
	close(release)
	<-returned
	if tokenCalls.Load() != 0 || binding.Status().Phase != "unsupported" {
		t.Fatal("old login result affected new binding")
	}
	binding.Close()
	binding.Refresh()
	if binding.Status().Phase != "idle" || calls.Load() != 2 {
		t.Fatal("closed binding restarted")
	}
}
