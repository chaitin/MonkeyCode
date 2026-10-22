// [INPUT]: 依赖真实身份续期、加密凭据文件与隔离 HTTP 服务。
// [OUTPUT]: 验证弱网续期失败可重试、已有网关密钥保留，以及真实授权失效才返回 401。
// [POS]: 登录凭据到控制面请求的集成回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package controlplane

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/identity"
)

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
