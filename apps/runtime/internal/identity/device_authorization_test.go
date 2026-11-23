// [INPUT]: 依赖隔离 HTTP 控制面、真实凭据封装和可记录的轮询等待。
// [OUTPUT]: 验证新旧设备授权回执、可选 scope、轮询、client 归属与失败撤销。
// [POS]: 独立授权的协议与持久化回归；不创建真实用户授权或部署服务端。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package identity

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
)

type deviceAuthFixture struct {
	server                    *httptest.Server
	options                   DeviceLoginOptions
	serverID, grantID, userID string
	accessToken, refreshToken string
	wantScope                 string
	mu                        sync.Mutex
	requests                  map[string][]url.Values
	errors                    []string
	mutate                    func(string, map[string]any)
	intercept                 func(http.ResponseWriter, *http.Request) bool
	waits                     []time.Duration
	shown                     []DeviceVerification
}

func newDeviceAuthFixture(t *testing.T) *deviceAuthFixture {
	t.Helper()
	f := &deviceAuthFixture{serverID: uuid.NewString(), grantID: uuid.NewString(), userID: uuid.NewString(), accessToken: "access-secret", refreshToken: "refresh-secret", requests: map[string][]url.Values{}}
	f.wantScope = "device:bind device:publish session:report"
	f.options = DeviceLoginOptions{MachineID: uuid.NewString(), ExecutionPublicKey: base64.RawURLEncoding.EncodeToString(testKey(t)), DisplayName: "执行服务器", Platform: "darwin", Arch: "arm64", Scopes: []string{"session:report", "device:publish", "device:bind"}, Authorize: func(value DeviceVerification) { f.shown = append(f.shown, value) }}
	f.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		defer f.mu.Unlock()
		if f.intercept != nil && f.intercept(w, r) {
			return
		}
		_ = r.ParseForm()
		f.requests[r.URL.Path] = append(f.requests[r.URL.Path], r.PostForm)
		if r.Header.Get("Cookie") != "" {
			t.Error("device authorization sent a cookie")
		}
		var response map[string]any
		status := http.StatusOK
		switch r.URL.Path {
		case "/.well-known/oauth-authorization-server":
			response = map[string]any{"issuer": f.server.URL, "device_authorization_endpoint": f.server.URL + "/oauth/device/authorization", "token_endpoint": f.server.URL + "/oauth/token", "revocation_endpoint": f.server.URL + "/oauth/revoke", "grant_types_supported": []string{deviceGrantType, "refresh_token"}, "scopes_supported": desktopOAuthScopes, "monkeyai_runtime": map[string]any{"server_id": f.serverID, "features": map[string]bool{"device_grant": true}}}
		case "/oauth/device/authorization":
			if r.PostForm.Get("client_id") != RuntimeClientID || r.PostForm.Get("machine_id") != f.options.MachineID || r.PostForm.Get("execution_public_key") != f.options.ExecutionPublicKey || r.PostForm.Get("scope") != f.wantScope || r.PostForm.Get("platform") != "macos" {
				t.Error("invalid device authorization request")
			}
			response = map[string]any{"device_code": "private-device-code", "user_code": "ABCD-EFGH", "verification_uri": f.server.URL + "/device", "verification_uri_complete": f.server.URL + "/device?user_code=ABCD-EFGH", "expires_in": 600}
		case "/oauth/token":
			if r.PostForm.Get("client_id") != RuntimeClientID {
				t.Error("standalone token request used another OAuth client")
			}
			if r.PostForm.Get("grant_type") == deviceGrantType {
				if r.PostForm.Get("device_code") != "private-device-code" || r.PostForm.Has("scope") {
					t.Error("device polling changed its code or scopes")
				}
				if len(f.errors) > 0 {
					status = http.StatusBadRequest
					response = map[string]any{"error": f.errors[0], "error_description": "private-device-code access-secret refresh-secret"}
					f.errors = f.errors[1:]
				} else {
					response = map[string]any{"token_type": "Bearer", "access_token": f.accessToken, "refresh_token": f.refreshToken, "expires_in": 3600, "server_id": f.serverID, "machine_id": f.options.MachineID, "grant_id": f.grantID, "scope": "device:publish session:report device:bind"}
				}
			} else {
				if r.PostForm.Get("grant_type") != "refresh_token" || r.PostForm.Has("scope") {
					t.Error("invalid standalone refresh request")
				}
				response = map[string]any{"access_token": "renewed-access", "refresh_token": "renewed-refresh", "expires_in": 3600}
			}
		case "/api/v1/me":
			if r.Header.Get("Authorization") != "Bearer "+f.accessToken {
				t.Error("device login did not verify the issued access token")
			}
			response = map[string]any{"id": f.userID, "name": "Fixture"}
		case "/oauth/revoke":
			if r.PostForm.Get("client_id") != RuntimeClientID {
				t.Error("standalone revocation used another OAuth client")
			}
			response = map[string]any{}
		case "/api/v1/api-keys/key-1":
			status = http.StatusNoContent
		default:
			status = http.StatusNotFound
			response = map[string]any{"error": "invalid_request"}
		}
		if r.URL.Path != "/api/v1/me" && r.Header.Get("Authorization") != "" && !strings.HasPrefix(r.URL.Path, "/api/v1/api-keys/") {
			t.Error("OAuth endpoint received credentials in the Authorization header")
		}
		if f.mutate != nil {
			f.mutate(r.URL.Path, response)
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		if response != nil {
			_ = json.NewEncoder(w).Encode(response)
		}
	}))
	f.options.ServerURL = f.server.URL
	t.Cleanup(f.server.Close)
	return f
}

func (f *deviceAuthFixture) authorize(ctx context.Context) (*Session, error) {
	return authorizeDevice(ctx, f.options, func(ctx context.Context, delay time.Duration) error {
		f.waits = append(f.waits, delay)
		return ctx.Err()
	})
}

func TestDeviceAuthorizationRejectsUnexpectedServerBeforeRequestingCode(t *testing.T) {
	f := newDeviceAuthFixture(t)
	f.options.ExpectServerID = uuid.NewString()
	_, err := f.authorize(t.Context())
	var oauth *OAuthError
	if !errors.As(err, &oauth) || oauth.Code != "server_mismatch" {
		t.Fatalf("unexpected server accepted: %v", err)
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.requests["/oauth/device/authorization"]) != 0 {
		t.Fatal("requested a device code from the wrong control plane")
	}
}

func TestDeviceAuthorizationAcceptsMissingReportScope(t *testing.T) {
	for _, advertised := range []bool{false, true} {
		t.Run(map[bool]string{false: "not advertised", true: "not granted"}[advertised], func(t *testing.T) {
			f := newDeviceAuthFixture(t)
			const execution = "device:bind device:publish"
			if !advertised {
				f.wantScope = execution
			}
			f.mutate = func(path string, value map[string]any) {
				switch path {
				case "/.well-known/oauth-authorization-server":
					if !advertised {
						value["scopes_supported"] = strings.Fields(execution)
					}
				case "/oauth/token":
					value["scope"] = execution
				}
			}
			session, err := f.authorize(t.Context())
			if err != nil || session.DeviceAuthorization().Scope != execution {
				t.Fatal("device login required or recorded an ungranted report scope", err)
			}
			session.Discard()
		})
	}
}

func (f *deviceAuthFixture) count(path string) int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.requests[path])
}

func TestDeviceAuthorizationAcceptsFixedAndOmittedScope(t *testing.T) {
	for _, tc := range []struct{ name, scope string }{
		{"fixed", "account:ai-resources device:bind device:publish session:report"},
		{"omitted", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := newDeviceAuthFixture(t)
			f.mutate = func(path string, response map[string]any) {
				if path != "/oauth/token" {
					return
				}
				if tc.scope == "" {
					delete(response, "scope")
				} else {
					response["scope"] = tc.scope
				}
			}
			session, err := f.authorize(t.Context())
			if err != nil {
				t.Fatal(err)
			}
			defer session.Discard()
			if got := session.DeviceAuthorization().Scope; got != tc.scope {
				t.Fatalf("recorded scope %q, want %q", got, tc.scope)
			}
		})
	}
}

func TestDeviceAuthorizationPersistsOwnClientAndKeepsItThroughRefreshAndLogout(t *testing.T) {
	for _, storedLogout := range []bool{false, true} {
		name := "live"
		if storedLogout {
			name = "stored"
		}
		t.Run(name, func(t *testing.T) {
			f := newDeviceAuthFixture(t)
			f.errors = []string{"authorization_pending", "slow_down"}
			session, err := f.authorize(t.Context())
			if err != nil {
				t.Fatal(err)
			}
			if !reflect.DeepEqual(f.waits, []time.Duration{5 * time.Second, 5 * time.Second, 10 * time.Second}) {
				t.Fatal("incorrect polling intervals", f.waits)
			}
			shown, _ := json.Marshal(f.shown)
			for _, secret := range []string{"private-device-code", "access-secret", "refresh-secret"} {
				if strings.Contains(string(shown), secret) {
					t.Fatal("verification callback leaked a credential")
				}
			}
			if len(f.shown) != 1 || f.shown[0].Interval != 5 || f.shown[0].UserCode != "ABCD-EFGH" || session.User.ID != f.userID {
				t.Fatal("incorrect verification data")
			}
			directory, key := t.TempDir(), testKey(t)
			if err := session.Save(directory, key); err != nil {
				t.Fatal(err)
			}
			path := filepath.Join(directory, CredentialsFile)
			credentials, err := ReadCredentials(path, key)
			if err != nil || credentials == nil || credentials.ClientID != RuntimeClientID || credentials.DeviceGrant == nil || credentials.DeviceGrant.GrantID != f.grantID {
				t.Fatal("device grant was not persisted", err)
			}
			credentials.Tokens.ExpiresAt = time.Now().Add(time.Minute).UTC().Format(time.RFC3339Nano)
			if err := writeCredentials(path, key, credentials); err != nil {
				t.Fatal(err)
			}
			identity := New(Options{ProfileDir: directory, DataKey: key, ServerURL: f.server.URL, UserID: f.userID, ClientID: RuntimeClientID})
			if token, err := identity.AccessToken(t.Context()); err != nil || token != "renewed-access" {
				t.Fatal("runtime refresh failed", err)
			}
			identity.SetKey(&GatewayKey{ID: "key-1", APIKey: "gateway-secret"})
			after, err := ReadCredentials(path, key)
			if err != nil || after.ClientID != RuntimeClientID || !reflect.DeepEqual(after.DeviceGrant, credentials.DeviceGrant) {
				t.Fatal("refresh or SetKey discarded the OAuth owner", err)
			}
			view := session.DeviceAuthorization()
			view.GrantID = "changed-by-caller"
			if session.DeviceAuthorization().GrantID != f.grantID {
				t.Fatal("caller changed the internal authorization receipt")
			}
			if storedLogout {
				RevokeStoredCredentials(t.Context(), directory, key, func(string) {})
			} else {
				identity.Logout(t.Context())
			}
			if _, err := os.Stat(path); !errors.Is(err, os.ErrNotExist) || f.count("/oauth/revoke") != 2 {
				t.Fatal("runtime logout did not remove and revoke its credentials", err)
			}
		})
	}
}

func TestDeviceAuthorizationRejectsDiscoveryWithoutSendingAnAuthorization(t *testing.T) {
	for _, field := range []string{"issuer", "device_authorization_endpoint", "token_endpoint", "revocation_endpoint", "grant_types_supported", "scopes_supported", "monkeyai_runtime"} {
		t.Run(field, func(t *testing.T) {
			f := newDeviceAuthFixture(t)
			f.mutate = func(path string, value map[string]any) {
				if path == "/.well-known/oauth-authorization-server" {
					value[field] = "http://other.invalid/credentials"
				}
			}
			if session, err := f.authorize(t.Context()); err == nil || session != nil || f.count("/oauth/device/authorization") != 0 {
				t.Fatal("untrusted discovery started authorization", err)
			}
		})
	}
}

func TestDeviceAuthorizationNeverDisplaysDeviceCodeOrUntrustedVerificationURL(t *testing.T) {
	for _, field := range []string{"user_code", "verification_uri", "verification_uri_complete", "interval", "expires_in"} {
		t.Run(field, func(t *testing.T) {
			f := newDeviceAuthFixture(t)
			f.mutate = func(path string, value map[string]any) {
				if path != "/oauth/device/authorization" {
					return
				}
				switch field {
				case "user_code":
					value[field] = "private-device-code"
				case "verification_uri":
					value[field] = "https://other.invalid/device"
				case "verification_uri_complete":
					value[field] = f.server.URL + "/device?device_code=private-device-code"
				default:
					value[field] = 1.5
				}
			}
			if session, err := f.authorize(t.Context()); err == nil || session != nil || len(f.shown) != 0 || f.count("/oauth/token") != 0 {
				t.Fatal("invalid device challenge escaped validation", err)
			}
		})
	}
}

func TestDeviceAuthorizationRevokesTokensWhenGrantOrUserVerificationFails(t *testing.T) {
	for _, field := range []string{"server_id", "machine_id", "grant_id", "token_type", "expires_in", "refresh_token", "user"} {
		t.Run(field, func(t *testing.T) {
			f := newDeviceAuthFixture(t)
			if field == "user" {
				f.options.ExpectUser = uuid.NewString()
			}
			f.mutate = func(path string, value map[string]any) {
				if path == "/oauth/token" && field != "user" {
					delete(value, field)
				}
			}
			if session, err := f.authorize(t.Context()); err == nil || session != nil {
				t.Fatal("invalid authorization succeeded")
			}
			want := 2
			if field == "refresh_token" {
				want = 1
			}
			if got := f.count("/oauth/revoke"); got != want {
				t.Fatalf("revoked %d tokens, want %d", got, want)
			}
		})
	}
}

func TestDeviceAuthorizationCancellationAndPollingFailuresDoNotRestartApproval(t *testing.T) {
	for _, code := range []string{"access_denied", "expired_token", "invalid_grant", "private-device-code"} {
		t.Run(code, func(t *testing.T) {
			f := newDeviceAuthFixture(t)
			f.errors = []string{code}
			_, err := f.authorize(t.Context())
			var failure *OAuthError
			if !errors.As(err, &failure) || f.count("/oauth/device/authorization") != 1 || f.count("/oauth/token") != 1 {
				t.Fatal("polling failure did not terminate this approval", err)
			}
			if strings.Contains(err.Error(), "private-device-code") || strings.Contains(err.Error(), "access-secret") {
				t.Fatal("error leaked credential material")
			}
		})
	}
	t.Run("cancel-after-code", func(t *testing.T) {
		f := newDeviceAuthFixture(t)
		ctx, cancel := context.WithCancel(t.Context())
		defer cancel()
		f.options.Authorize = func(DeviceVerification) { cancel() }
		_, err := f.authorize(ctx)
		var failure *OAuthError
		if !errors.As(err, &failure) || failure.Code != "cancelled" || f.count("/oauth/token") != 0 {
			t.Fatal("cancelled approval was polled", err)
		}
	})
	t.Run("cancel-after-token", func(t *testing.T) {
		f := newDeviceAuthFixture(t)
		ctx, cancel := context.WithCancel(t.Context())
		defer cancel()
		f.mutate = func(path string, _ map[string]any) {
			if path == "/api/v1/me" {
				cancel()
			}
		}
		_, err := f.authorize(ctx)
		if err == nil || f.count("/oauth/revoke") != 2 {
			t.Fatal("cancelled login retained its tokens", err)
		}
	})
}

func TestDeviceAuthorizationRejectsRedirectsDuplicateFieldsAndOversizedResponses(t *testing.T) {
	for _, scenario := range []string{"redirect", "duplicate", "oversized"} {
		t.Run(scenario, func(t *testing.T) {
			f := newDeviceAuthFixture(t)
			var redirected bool
			f.intercept = func(w http.ResponseWriter, r *http.Request) bool {
				if r.URL.Path == "/redirected" {
					redirected = true
					w.WriteHeader(500)
					return true
				}
				if r.URL.Path != "/oauth/device/authorization" {
					return false
				}
				switch scenario {
				case "redirect":
					http.Redirect(w, r, f.server.URL+"/redirected", http.StatusTemporaryRedirect)
				case "duplicate":
					_, _ = w.Write([]byte(`{"device_code":"one","device_code":"two"}`))
				case "oversized":
					_, _ = w.Write([]byte(strings.Repeat("x", deviceResponseLimit+1)))
				}
				return true
			}
			_, err := f.authorize(t.Context())
			if err == nil || redirected || f.count("/oauth/token") != 0 {
				t.Fatal("unsafe device response was accepted", err)
			}
		})
	}
}
