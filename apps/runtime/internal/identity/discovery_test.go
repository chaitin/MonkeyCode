// [INPUT]: 依赖隔离 HTTP 服务、真实登录入口、加密凭据与已有身份续期。
// [OUTPUT]: 验证发现失败不降级或改写凭据、完整响应与大小边界、传输重试、取消及其中断耗时、Retry-After。
// [POS]: identity 登录发现边界回归；旧凭据的刷新与撤销仍可使用约定端点。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package identity

import (
	"bytes"
	"context"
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
)

func TestLoginDiscoveryFailureDoesNotAuthorizeOrReplaceCredentials(t *testing.T) {
	for _, test := range []struct {
		name       string
		status     int
		body       string
		field      string
		value      any
		disconnect bool
		redirect   bool
		retryAfter string
		attempts   int32
		reason     string
		existing   bool
	}{
		{name: "server unavailable", status: 503, attempts: 3, reason: "http_error"},
		{name: "existing login survives outage", status: 503, attempts: 3, reason: "http_error", existing: true},
		{name: "rate limit", status: 429, attempts: 3, reason: "http_error"},
		{name: "request timeout", status: 408, attempts: 3, reason: "http_error"},
		{name: "network disconnected", disconnect: true, attempts: 3, reason: "network_error"},
		{name: "long retry after", status: 429, retryAfter: "60", attempts: 1, reason: "http_error"},
		{name: "retry after exceeds signed integer", status: 429, retryAfter: "9223372036854775808", attempts: 1, reason: "http_error"},
		{name: "retry after exceeds unsigned integer", status: 429, retryAfter: "18446744073709551616", attempts: 1, reason: "http_error"},
		{name: "retry after date", status: 503, retryAfter: time.Now().Add(time.Hour).UTC().Format(http.TimeFormat), attempts: 1, reason: "http_error"},
		{name: "unauthorized", status: 401, attempts: 1, reason: "http_error"},
		{name: "forbidden", status: 403, attempts: 1, reason: "http_error"},
		{name: "cross origin redirect", status: 302, attempts: 1, reason: "http_error"},
		{name: "redirected 404 is not legacy", redirect: true, attempts: 1, reason: "unexpected_redirect"},
		{name: "HTML gateway", body: "<html>private-body</html>", attempts: 1, reason: "invalid_document"},
		{name: "truncated JSON", body: "{", attempts: 1, reason: "invalid_document"},
		{name: "empty metadata", body: "{}", attempts: 1, reason: "invalid_token_endpoint"},
		{name: "trailing JSON document", body: `{"token_endpoint":"$BASE/oauth/token"}{"scopes_supported":["device:connect"]}`, attempts: 1, reason: "invalid_document"},
		{name: "trailing non JSON content", body: `{"token_endpoint":"$BASE/oauth/token"}private-body`, attempts: 1, reason: "invalid_document"},
		{name: "oversized document", body: `{"token_endpoint":"$BASE/oauth/token","padding":"` + strings.Repeat("x", 64*1024) + `"}`, attempts: 1, reason: "document_too_large"},
		{name: "foreign token", field: "token_endpoint", value: "https://other.invalid/private-response", attempts: 1, reason: "invalid_token_endpoint"},
		{name: "foreign authorization", field: "authorization_endpoint", value: "https://other.invalid/private-response", attempts: 1, reason: "invalid_authorization_endpoint"},
		{name: "foreign revocation", field: "revocation_endpoint", value: "https://other.invalid/private-response", attempts: 1, reason: "invalid_revocation_endpoint"},
		{name: "scope string", field: "scopes_supported", value: "device:connect", attempts: 1, reason: "invalid_scopes_supported"},
		{name: "null scopes", field: "scopes_supported", attempts: 1, reason: "invalid_scopes_supported"},
		{name: "non string scope", field: "scopes_supported", value: []any{"device:connect", 7}, attempts: 1, reason: "invalid_scopes_supported"},
		{name: "multiple scopes in one entry", field: "scopes_supported", value: []string{"device:connect session:read"}, attempts: 1, reason: "invalid_scopes_supported"},
	} {
		t.Run(test.name, func(t *testing.T) {
			t.Parallel()
			var requests, opened atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path == "/missing" && test.redirect {
					w.WriteHeader(http.StatusNotFound)
					return
				}
				requests.Add(1)
				if r.URL.Path != "/.well-known/oauth-authorization-server" || r.Header.Get("Authorization") != "" {
					t.Error("unexpected authenticated or non-discovery request")
				}
				if test.disconnect {
					connection, _, err := w.(http.Hijacker).Hijack()
					if err != nil {
						t.Error(err)
						return
					}
					_ = connection.Close()
					return
				}
				if test.redirect {
					http.Redirect(w, r, "/missing", http.StatusFound)
					return
				}
				if test.status != 0 {
					w.Header().Set("Retry-After", test.retryAfter)
					if test.status == 302 {
						w.Header().Set("Location", "https://other.invalid/private-response")
					}
					w.WriteHeader(test.status)
					_, _ = w.Write([]byte("private-body"))
					return
				}
				if test.body != "" {
					_, _ = w.Write([]byte(strings.ReplaceAll(test.body, "$BASE", "http://"+r.Host)))
					return
				}
				base := "http://" + r.Host
				metadata := map[string]any{"token_endpoint": base + "/oauth/token", "scopes_supported": []string{"device:connect", "session:read"}}
				metadata[test.field] = test.value
				_ = json.NewEncoder(w).Encode(metadata)
			}))
			defer server.Close()
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			profile, key := t.TempDir(), testKey(t)
			file := filepath.Join(profile, CredentialsFile)
			var before []byte
			if test.existing {
				if err := writeCredentials(file, key, &Credentials{Server: server.URL, UserID: "user-1", Tokens: expiring("existing", time.Hour)}); err != nil {
					t.Fatal(err)
				}
				var err error
				before, err = os.ReadFile(file)
				if err != nil {
					t.Fatal(err)
				}
			}
			var logs []string
			user, err := Login(ctx, LoginOptions{ServerURL: server.URL, ProfileDir: profile, DataKey: key,
				Log:       func(line string) { logs = append(logs, line) },
				Authorize: func(string) { opened.Add(1); cancel() },
			})
			var failure *OAuthError
			if user != nil || !errors.As(err, &failure) || failure.Code != "oauth_discovery_failed" {
				t.Fatalf("discovery must fail before authorization: %v, %v", user, err)
			}
			if opened.Load() != 0 || requests.Load() != test.attempts {
				t.Fatalf("unexpected authorization/retries: opened=%d requests=%d", opened.Load(), requests.Load())
			}
			after, readErr := os.ReadFile(file)
			if test.existing {
				if readErr != nil || !bytes.Equal(before, after) {
					t.Fatal("failed discovery replaced existing credentials", readErr)
				}
			} else if !errors.Is(readErr, os.ErrNotExist) {
				t.Fatal("failed discovery created credentials", readErr)
			}
			joined := strings.Join(logs, "\n")
			if len(logs) != int(test.attempts) || !strings.Contains(joined, "reason="+test.reason) || !strings.Contains(logs[len(logs)-1], "retry=false") {
				t.Fatalf("missing failure diagnostics: %s", joined)
			}
			// 地址、传输错误原文、声明值与正文预览都要留在日志里：
			// 没有它们就看不出是哪一跳失败、服务端到底返回了什么。
			if test.disconnect && !strings.Contains(joined, "detail=") {
				t.Fatalf("network failure must keep the raw transport error: %s", joined)
			}
			// 有状态码的失败要带上响应类型与长度，才能区分网关页和真正的文档。
			if test.status != 0 && test.status != 404 && (!strings.Contains(joined, "content_type=") || !strings.Contains(joined, "body_bytes=")) {
				t.Fatalf("response failure must keep content metadata: %s", joined)
			}
			// 正文预览必须带上，且只有前 100 个字符。
			if test.status != 0 && test.status != 404 {
				if !strings.Contains(joined, "body=") || !strings.Contains(joined, "private-body") {
					t.Fatalf("response failure must keep the body preview: %s", joined)
				}
				if strings.Contains(joined, strings.Repeat("x", bodyPreviewLimit+1)) {
					t.Fatalf("body preview must be capped at %d characters: %s", bodyPreviewLimit, joined)
				}
			}
			// 声明不合法的端点要把服务端原话带出来，而不是只说 invalid_*。
			if strings.HasPrefix(test.reason, "invalid_") && !strings.Contains(joined, "detail=") {
				t.Fatalf("invalid declaration must show the declared value: %s", joined)
			}
		})
	}
}

func TestLoginDiscoveryRetriesInterruptedBody(t *testing.T) {
	for _, completeJSON := range []bool{false, true} {
		t.Run(map[bool]string{false: "partial JSON", true: "complete JSON but incomplete HTTP body"}[completeJSON], func(t *testing.T) {
			t.Parallel()
			var requests atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if requests.Add(1) == 1 {
					body := `{"token_endpoint":"http://` + r.Host + `/oauth/token"}`
					if !completeJSON {
						body = `{"token_endpoint":`
					}
					w.Header().Set("Content-Length", "1000")
					_, _ = w.Write([]byte(body))
					return
				}
				_ = json.NewEncoder(w).Encode(map[string]any{"token_endpoint": "http://" + r.Host + "/oauth/token", "scopes_supported": []string{"device:connect", "session:read"}})
			}))
			defer server.Close()
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			var logs []string
			endpoints, err := discoverLoginEndpoints(ctx, server.URL, func(line string) { logs = append(logs, line) })
			if err != nil || requests.Load() != 2 || endpoints.Scope != "device:connect session:read" {
				t.Fatalf("interrupted body must retry before using permissions: scope=%q requests=%d err=%v", endpoints.Scope, requests.Load(), err)
			}
			if !strings.Contains(strings.Join(logs, "\n"), "status=200 reason=body_read_failed retry=true") {
				t.Fatalf("missing body transport failure diagnostic: %v", logs)
			}
		})
	}
}

func TestLoginDiscoveryRecoversBeforeAuthorization(t *testing.T) {
	for _, status := range []int{408, 429, 503} {
		t.Run(http.StatusText(status), func(t *testing.T) {
			t.Parallel()
			var requests atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if requests.Add(1) == 1 {
					w.Header().Set("Retry-After", "1")
					w.WriteHeader(status)
					return
				}
				_ = json.NewEncoder(w).Encode(map[string]any{"token_endpoint": "http://" + r.Host + "/oauth/token", "scopes_supported": []string{"device:connect", "session:read"}})
			}))
			defer server.Close()
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			started := time.Now()
			endpoints, err := discoverLoginEndpoints(ctx, server.URL, func(string) {})
			if err != nil || requests.Load() != 2 || endpoints.Scope != "device:connect session:read" {
				t.Fatalf("recovery lost permissions: %+v %v, requests=%d", endpoints, err, requests.Load())
			}
			if time.Since(started) < time.Second {
				t.Fatal("retried before Retry-After elapsed")
			}
		})
	}
}

func TestLoginDiscoveryCancellationStopsRequestAndBackoff(t *testing.T) {
	for _, phase := range []string{"backoff", "request", "body"} {
		t.Run("during "+phase, func(t *testing.T) {
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			var requests atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				requests.Add(1)
				if phase != "backoff" {
					if phase == "body" {
						w.Header().Set("Content-Length", "1000")
						_, _ = w.Write([]byte(`{"token_endpoint":`))
						w.(http.Flusher).Flush()
					}
					cancel()
					<-r.Context().Done()
					return
				}
				w.Header().Set("Retry-After", "5")
				w.WriteHeader(http.StatusServiceUnavailable)
			}))
			defer server.Close()
			var interrupted bool
			_, err := Authorize(ctx, LoginOptions{ServerURL: server.URL, Log: func(line string) {
				if strings.Contains(line, "interrupted=true elapsed_ms=") {
					interrupted = true
				}
				if strings.Contains(line, "retry=true") {
					cancel()
				}
			}, Authorize: func(string) { t.Error("cancelled discovery opened browser") }})
			if interrupted != (phase != "backoff") {
				t.Fatalf("interrupted request timing: phase=%s logged=%t", phase, interrupted)
			}
			if !errors.Is(err, context.Canceled) || requests.Load() != 1 {
				t.Fatalf("cancellation retried or lost its cause: requests=%d, %v", requests.Load(), err)
			}
		})
	}
}

func TestExistingIdentityRediscoversAfterInterruptedMetadata(t *testing.T) {
	var discoveries, fallbackRefreshes, customRefreshes, revocations atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/.well-known/oauth-authorization-server":
			if discoveries.Add(1) == 1 {
				w.Header().Set("Content-Length", "1000")
				_, _ = w.Write([]byte(`{"token_endpoint":`))
				return
			}
			base := "http://" + r.Host
			_ = json.NewEncoder(w).Encode(map[string]string{"token_endpoint": base + "/custom-token", "revocation_endpoint": base + "/custom-revoke"})
		case "/oauth/token":
			if fallbackRefreshes.Add(1) != 1 {
				t.Error("interrupted discovery permanently cached the fallback endpoint")
				w.WriteHeader(http.StatusNotFound)
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"access_token": "first", "refresh_token": "first-refresh", "expires_in": 1})
		case "/custom-token":
			customRefreshes.Add(1)
			_ = json.NewEncoder(w).Encode(map[string]any{"access_token": "second", "refresh_token": "second-refresh", "expires_in": 3600})
		case "/custom-revoke":
			revocations.Add(1)
		default:
			t.Error("unexpected path", r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer server.Close()
	id := New(Options{ProfileDir: t.TempDir(), DataKey: testKey(t), ServerURL: server.URL, UserID: "user-1", Log: func(string) {}})
	if err := id.Adopt(&Credentials{Server: server.URL, UserID: "user-1", Tokens: expiring("old", -time.Minute)}); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	for _, want := range []string{"first", "second"} {
		if token, err := id.AccessToken(ctx); err != nil || token != want {
			t.Fatalf("refresh after interrupted discovery: token=%q want=%q err=%v", token, want, err)
		}
	}
	id.Logout(ctx)
	if discoveries.Load() != 2 || fallbackRefreshes.Load() != 1 || customRefreshes.Load() != 1 || revocations.Load() != 2 {
		t.Fatalf("discovery recovery changed lifecycle: discovery=%d fallback=%d custom=%d revoke=%d", discoveries.Load(), fallbackRefreshes.Load(), customRefreshes.Load(), revocations.Load())
	}
}

func TestExistingIdentityRefreshAndLogoutKeepDiscoveryFallback(t *testing.T) {
	for _, status := range []int{http.StatusForbidden, http.StatusServiceUnavailable, http.StatusOK} {
		t.Run(http.StatusText(status), func(t *testing.T) {
			var refreshes, discoveries, revocations atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch r.URL.Path {
				case "/.well-known/oauth-authorization-server":
					discoveries.Add(1)
					w.WriteHeader(status)
					_, _ = w.Write([]byte("<html>gateway</html>"))
				case "/oauth/token":
					refreshes.Add(1)
					_ = r.ParseForm()
					if r.Form.Get("grant_type") != "refresh_token" || r.Form.Has("scope") {
						t.Error("renewal tried to reauthorize or expand permissions")
					}
					_ = json.NewEncoder(w).Encode(map[string]any{"access_token": "renewed", "refresh_token": "renewed-refresh", "expires_in": 3600})
				case "/oauth/revoke":
					revocations.Add(1)
				default:
					t.Error("unexpected path", r.URL.Path)
					w.WriteHeader(http.StatusNotFound)
				}
			}))
			defer server.Close()
			id := New(Options{ProfileDir: t.TempDir(), DataKey: testKey(t), ServerURL: server.URL, UserID: "user-1", Log: func(string) {}})
			if err := id.Adopt(&Credentials{Server: server.URL, UserID: "user-1", Tokens: expiring("old", -time.Minute)}); err != nil {
				t.Fatal(err)
			}
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			if token, err := id.AccessToken(ctx); err != nil || token != "renewed" {
				t.Fatal("discovery failure blocked existing token renewal", err)
			}
			id.Logout(ctx)
			if discoveries.Load() != 1 || refreshes.Load() != 1 || revocations.Load() != 2 {
				t.Fatalf("fallback lifecycle changed: discovery=%d refresh=%d revoke=%d", discoveries.Load(), refreshes.Load(), revocations.Load())
			}
		})
	}
}
