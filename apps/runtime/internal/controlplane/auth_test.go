// [INPUT]: 依赖真实登录与身份续期、加密凭据文件和隔离 HTTP 服务。
// [OUTPUT]: 验证发现暂时失败后首次登录即可连接设备、弱网续期保留凭据，账号恢复提示去重与在途旧结果隔离，以及真实授权失效才返回 401。
// [POS]: 登录凭据到设备票据和控制面请求的集成回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package controlplane

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/identity"
)

func TestFirstLoginConnectsAfterTemporaryDiscoveryFailure(t *testing.T) {
	const owner = "11111111-1111-4111-8111-111111111111"
	const machine = "22222222-2222-4222-8222-222222222222"
	const connection = "33333333-3333-4333-8333-333333333333"
	const fullScope = "device:bind device:connect device:manage device:publish files:read files:write resources:manage session:control session:read session:report"
	var discoveries, authorizations atomic.Int32
	var granted atomic.Value
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		base := "http://" + r.Host
		w.Header().Set("Content-Type", "application/json")
		write := func(value any) { _ = json.NewEncoder(w).Encode(value) }
		denied := func() {
			w.WriteHeader(http.StatusForbidden)
			write(map[string]any{"error": map[string]string{"code": "permission_denied"}})
		}
		switch r.URL.Path {
		case "/.well-known/oauth-authorization-server":
			if discoveries.Add(1) == 1 {
				w.WriteHeader(http.StatusServiceUnavailable)
				return
			}
			write(map[string]any{"token_endpoint": base + "/oauth/token", "scopes_supported": strings.Fields(fullScope)})
		case "/oauth/authorize":
			authorizations.Add(1)
			query := r.URL.Query()
			scopes := strings.Fields(query.Get("scope"))
			if len(scopes) == 0 {
				// 服务端默认权限允许列表，却不足以签发客户端申请的业务票据。
				scopes = strings.Fields("device:bind device:publish device:connect session:report")
			}
			granted.Store(scopes)
			http.Redirect(w, r, query.Get("redirect_uri")+"?"+url.Values{"code": {"code"}, "state": {query.Get("state")}}.Encode(), http.StatusFound)
		case "/oauth/token":
			write(map[string]any{"access_token": "login-access", "refresh_token": "login-refresh", "expires_in": 3600, "scope": strings.Join(granted.Load().([]string), " ")})
		case "/api/v1/me":
			write(map[string]string{"id": owner, "name": "Fixture"})
		case "/api/v1/endpoints":
			if r.Header.Get("Authorization") != "Bearer login-access" || !slices.Contains(granted.Load().([]string), "device:connect") {
				denied()
				return
			}
			write(map[string]any{"items": []any{map[string]any{"machine_id": machine, "display_name": "Remote", "platform": "linux", "arch": "amd64", "status": "online", "remote_access_state": "enabled", "execution_supported": true, "protocols": map[string][]int{"acp": {1}, "runtime_api": {1}}}}, "total": 1, "page": 1, "page_size": 100, "version": 1})
		case "/api/v1/endpoints/" + machine + "/connections":
			var request struct {
				Scopes []string `json:"scopes"`
			}
			if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
				t.Error(err)
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			for _, scope := range append(request.Scopes, "device:connect") {
				if r.Header.Get("Authorization") != "Bearer login-access" || !slices.Contains(granted.Load().([]string), scope) {
					denied()
					return
				}
			}
			write(map[string]any{"connection_id": connection, "machine_id": machine, "http_base": base + "/api/v1/endpoints/" + machine + "/proxy/", "ticket": strings.Repeat("t", 40), "ticket_version": 1, "expires_in": 900, "scopes": request.Scopes, "protocol": map[string]int{"acp": 1, "runtime_api": 1}})
		default:
			t.Error("unexpected request", r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer server.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	profile, key := t.TempDir(), bytes.Repeat([]byte{7}, 32)
	browser := &http.Client{Timeout: 3 * time.Second}
	_, err := identity.Login(ctx, identity.LoginOptions{ServerURL: server.URL, ProfileDir: profile, DataKey: key, Authorize: func(address string) {
		response, err := browser.Get(address)
		if err != nil {
			t.Error(err)
			cancel()
			return
		}
		response.Body.Close()
	}})
	if err != nil {
		t.Fatal(err)
	}
	id := identity.New(identity.Options{ProfileDir: profile, DataKey: key, ServerURL: server.URL, UserID: owner, Log: func(string) {}})
	api := New(server.URL, id.AccessToken)
	defer api.Stop()
	directory, err := api.ListDevices(ctx, &RuntimeMetadata{ServerID: "44444444-4444-4444-8444-444444444444", Features: map[string]bool{"runtime_relay": true}}, owner)
	if err != nil || len(directory.Devices) != 1 {
		t.Fatal("first login could not list remote device", err)
	}
	ticket, err := api.ConnectDevice(ctx, machine, "")
	if err != nil || ticket.ConnectionID != connection {
		t.Fatalf("first login listed device but could not connect: %v", err)
	}
	if discoveries.Load() != 2 || authorizations.Load() != 1 {
		t.Fatalf("recovery must not require a second login: discovery=%d authorization=%d", discoveries.Load(), authorizations.Load())
	}
}

func TestRefreshFailureKeepsCredentialsAndRecoversWithoutLogin(t *testing.T) {
	for _, test := range []struct {
		name       string
		status     int
		body       string
		disconnect bool
		rejected   bool
	}{
		{name: "expired token and disconnected network", disconnect: true},
		{name: "expired token and unavailable server", status: 503},
		{name: "expired token and rate limit", status: 429},
		{name: "expired token and incomplete response", status: 200, body: `{`},
		{name: "rejected token and unavailable server", status: 503, rejected: true},
	} {
		t.Run(test.name, func(t *testing.T) {
			var recovered atomic.Bool
			var refreshes, resources atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch r.URL.Path {
				case "/.well-known/oauth-authorization-server":
					w.WriteHeader(http.StatusNotFound)
				case "/oauth/token":
					refreshes.Add(1)
					if !recovered.Load() {
						if test.disconnect {
							conn, _, err := w.(http.Hijacker).Hijack()
							if err != nil {
								t.Error(err)
								return
							}
							_ = conn.Close()
							return
						}
						w.WriteHeader(test.status)
						_, _ = w.Write([]byte(test.body))
						return
					}
					_ = json.NewEncoder(w).Encode(map[string]any{"access_token": "renewed-access", "refresh_token": "renewed-refresh", "expires_in": 1800})
				case "/api/v1/resources/resolve":
					resources.Add(1)
					if r.Header.Get("Authorization") != "Bearer renewed-access" {
						w.WriteHeader(http.StatusUnauthorized)
						return
					}
					_, _ = w.Write([]byte(`{}`))
				default:
					w.WriteHeader(http.StatusNotFound)
				}
			}))
			defer server.Close()
			expiresIn := -time.Minute
			if test.rejected {
				expiresIn = time.Hour
			}
			id, file, key := storedIdentity(t, server.URL, expiresIn)
			api := New(server.URL, id.AccessToken)
			defer api.Stop()
			api.Rejected = id.Rejected
			err := api.Request(context.Background(), "/api/v1/resources/resolve", "POST", map[string]any{}, nil)
			var failure *Error
			if !errors.As(err, &failure) || failure.Status != 0 || failure.Code != "token_refresh_failed" || strings.Contains(failure.Message, "重新登录") {
				t.Fatalf("temporary renewal failure must remain retryable, got %v", err)
			}
			stored, err := identity.ReadCredentials(file, key)
			if err != nil || stored == nil || stored.Tokens == nil || stored.Tokens.RefreshToken != "stored-refresh" || id.Key() == nil || id.Key().APIKey != "gateway-secret" {
				t.Fatalf("temporary failure lost credentials: %v", err)
			}
			wantResources := int32(0)
			if test.rejected {
				wantResources = 1
			}
			if refreshes.Load() != 1 || resources.Load() != wantResources {
				t.Fatalf("unexpected retries: refreshes=%d resources=%d", refreshes.Load(), resources.Load())
			}
			recovered.Store(true)
			if err := api.Request(context.Background(), "/api/v1/resources/resolve", "POST", map[string]any{}, nil); err != nil {
				t.Fatalf("network recovery should not require login: %v", err)
			}
			if refreshes.Load() != 2 || resources.Load() != wantResources+1 {
				t.Fatalf("recovery did not renew once and send once: refreshes=%d resources=%d", refreshes.Load(), resources.Load())
			}
		})
	}
}

func TestTokenFailurePreservesCancellationAndHidesSensitiveDetails(t *testing.T) {
	for _, rejected := range []bool{false, true} {
		for _, cause := range []error{context.Canceled, context.DeadlineExceeded, errors.New("sensitive-token-response")} {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusUnauthorized) }))
			api := New(server.URL, func(context.Context) (string, error) {
				if rejected {
					return "token", nil
				}
				return "", cause
			})
			api.Rejected = func(context.Context, string) (string, error) { return "", cause }
			var logs []string
			api.Log = func(line string) { logs = append(logs, line) }
			_, err := api.Fetch(context.Background(), "/resources", RequestOptions{})
			api.Stop()
			server.Close()
			if cause == context.Canceled || cause == context.DeadlineExceeded {
				if !errors.Is(err, cause) || len(logs) != 0 {
					t.Fatalf("cancellation was classified as a token failure: %v %v", err, logs)
				}
			} else {
				var failure *Error
				if !errors.As(err, &failure) || failure.Status != 0 || len(logs) != 1 || strings.Contains(err.Error()+strings.Join(logs, ""), cause.Error()) {
					t.Fatalf("token failure was misclassified or leaked details: %v %v", err, logs)
				}
			}
		}
	}
}

func storedIdentity(t *testing.T, server string, expiresIn time.Duration) (*identity.Identity, string, []byte) {
	t.Helper()
	dir, key := t.TempDir(), bytes.Repeat([]byte{1}, 32)
	id := identity.New(identity.Options{ProfileDir: dir, DataKey: key, ServerURL: server, UserID: "fixture-user", Log: func(string) {}})
	if err := id.Adopt(&identity.Credentials{
		Server: server, UserID: "fixture-user",
		Tokens:     &identity.TokenSet{AccessToken: "stored-access", RefreshToken: "stored-refresh", ExpiresAt: time.Now().Add(expiresIn).UTC().Format(time.RFC3339Nano)},
		GatewayKey: &identity.GatewayKey{ID: "gateway-key", APIKey: "gateway-secret"},
	}); err != nil {
		t.Fatal(err)
	}
	return id, filepath.Join(dir, identity.CredentialsFile), key
}

func TestRefreshFailureUsesValidTokenButInvalidGrantRequiresLogin(t *testing.T) {
	for _, invalid := range []bool{false, true} {
		t.Run(map[bool]string{false: "temporary outage", true: "invalid grant"}[invalid], func(t *testing.T) {
			var resources atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch r.URL.Path {
				case "/oauth/token":
					if invalid {
						w.WriteHeader(http.StatusBadRequest)
						_, _ = w.Write([]byte(`{"error":"invalid_grant"}`))
					} else {
						w.WriteHeader(http.StatusServiceUnavailable)
					}
				case "/api/v1/resources/resolve":
					resources.Add(1)
					if r.Header.Get("Authorization") != "Bearer stored-access" {
						t.Error("usable access token was not preserved")
					}
					_, _ = w.Write([]byte(`{}`))
				default:
					w.WriteHeader(http.StatusNotFound)
				}
			}))
			defer server.Close()
			id, file, key := storedIdentity(t, server.URL, 2*time.Minute)
			api := New(server.URL, id.AccessToken)
			defer api.Stop()
			err := api.Request(context.Background(), "/api/v1/resources/resolve", "POST", nil, nil)
			if invalid {
				if !IsStatus(err, 401) || resources.Load() != 0 {
					t.Fatalf("invalid grant must stop the request and require login: %v", err)
				}
			} else if err != nil || resources.Load() != 1 {
				t.Fatalf("usable token must survive a temporary failure: %v", err)
			}
			stored, err := identity.ReadCredentials(file, key)
			if err != nil || stored == nil || (stored.Tokens == nil) != invalid || stored.GatewayKey == nil || id.Key() == nil {
				t.Fatalf("unexpected stored credentials after renewal failure: %v", err)
			}
		})
	}
}

func TestAccountRecoveryFollowsLatestAuthenticatedRequest(t *testing.T) {
	started, finish := make(chan struct{}), make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/slow":
			close(started)
			<-finish
		case "/forbidden":
			w.WriteHeader(http.StatusForbidden)
		case "/expired":
			w.WriteHeader(http.StatusUnauthorized)
		}
	}))
	defer server.Close()
	var mode atomic.Int32
	api := New(server.URL, func(context.Context) (string, error) {
		switch mode.Load() {
		case 1:
			return "", errors.New("temporary")
		case 2:
			return "", nil
		}
		return "valid", nil
	})
	defer api.Stop()
	var changes []string
	api.OnAccountChanged = func() { changes = append(changes, api.Recovery()) }
	ready := make(chan struct{})
	close(ready)
	device := api.AfterReady(ready)
	slow := make(chan error, 1)
	go func() { slow <- device.Request(t.Context(), "/slow", "GET", nil, nil) }()
	<-started
	mode.Store(1)
	_ = api.Request(t.Context(), "/billing", "GET", nil, nil)
	_ = device.Request(t.Context(), "/models", "GET", nil, nil)
	close(finish)
	if err := <-slow; err != nil || api.Recovery() != "retry" {
		t.Fatalf("late success cleared recovery: %v, %q", err, api.Recovery())
	}
	mode.Store(2)
	_ = device.Request(t.Context(), "/models", "GET", nil, nil)
	mode.Store(0)
	_ = api.Request(t.Context(), "/forbidden", "GET", nil, nil)
	if api.Recovery() != "sign_in" {
		t.Fatalf("account action after unrelated permission error: %q", api.Recovery())
	}
	_ = api.Request(t.Context(), "/expired", "GET", nil, nil)
	if err := api.Request(t.Context(), "/ok", "GET", nil, nil); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(changes, []string{"retry", "sign_in", ""}) || device.Recovery() != "" {
		t.Fatalf("unexpected recovery changes: %q", changes)
	}
}
