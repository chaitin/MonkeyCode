// [INPUT]: 依赖真实 HTTP 授权替身、发现响应和 PKCE 回环登录。
// [OUTPUT]: 验证 scope 发现、授权参数、旧服务兼容、授权日志脱敏及刷新不扩大权限。
// [POS]: identity OAuth 传输与登录组合回归；不打开真实浏览器或读取用户凭据。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package identity

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestLoginRequestsDiscoveredDesktopScopes(t *testing.T) {
	const fullScope = "device:bind device:connect device:manage device:publish environment:read environment:manage files:read files:write resources:manage session:control session:read session:report"
	for _, test := range []struct {
		name            string
		supported       any
		want            string
		discoveryStatus int
		redirect        bool
		granted         any
		omitGranted     bool
		wantGrantLog    string
	}{
		{name: "remote server", supported: strings.Fields(fullScope), want: fullScope},
		{name: "same origin metadata redirect", supported: strings.Fields(fullScope), want: fullScope, redirect: true},
		{name: "legacy server"},
		{name: "legacy server without discovery", discoveryStatus: http.StatusNotFound},
		{name: "partial support", supported: []string{"session:report", "device:bind"}, want: "device:bind session:report"},
		{name: "unknown and duplicate scopes", supported: []string{"admin:all", "device:bind", "device:bind"}, want: "device:bind"},
		{name: "unrecognized scopes", supported: []string{"admin:all"}},
		{name: "omitted granted scope", supported: strings.Fields(fullScope), want: fullScope, omitGranted: true, wantGrantLog: `scope=omitted granted_desktop_scope=""`},
		{name: "malformed granted scope", granted: []string{"private-response"}, wantGrantLog: `scope=invalid granted_desktop_scope=""`},
		{name: "only known grants are logged", supported: strings.Fields(fullScope), want: fullScope, granted: "device:bind private-response\nsecret", wantGrantLog: `scope=returned granted_desktop_scope="device:bind"`},
	} {
		t.Run(test.name, func(t *testing.T) {
			t.Parallel()
			var discoveries, authorizations, exchanges, refreshes, revocations atomic.Int32
			challenges := make(chan string, 1)
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				base := "http://" + r.Host
				w.Header().Set("Content-Type", "application/json")
				switch r.URL.Path {
				case "/.well-known/oauth-authorization-server", "/metadata":
					if r.URL.Path == "/.well-known/oauth-authorization-server" {
						discoveries.Add(1)
						if test.redirect {
							http.Redirect(w, r, "/metadata", http.StatusFound)
							return
						}
					}
					if r.Header.Get("Authorization") != "" {
						t.Error("discovery sent credentials")
					}
					if test.discoveryStatus != 0 {
						w.WriteHeader(test.discoveryStatus)
						return
					}
					metadata := map[string]any{"issuer": base, "authorization_endpoint": base + "/oauth/authorize", "token_endpoint": base + "/oauth/token", "revocation_endpoint": base + "/oauth/revoke"}
					if test.supported != nil {
						metadata["scopes_supported"] = test.supported
					}
					_ = json.NewEncoder(w).Encode(metadata)
				case "/oauth/authorize":
					authorizations.Add(1)
					query := r.URL.Query()
					if query.Get("scope") != test.want || query.Has("scope") != (test.want != "") {
						t.Errorf("authorization scope = %q, want %q", query.Get("scope"), test.want)
					}
					if query.Get("client_id") != ClientID || query.Get("code_challenge_method") != "S256" {
						t.Error("authorization changed client or PKCE method")
					}
					challenges <- query.Get("code_challenge")
					callback := query.Get("redirect_uri") + "?" + url.Values{"code": {"authorization-code"}, "state": {query.Get("state")}}.Encode()
					http.Redirect(w, r, callback, http.StatusFound)
				case "/oauth/token":
					_ = r.ParseForm()
					if r.Form.Get("client_id") != ClientID || r.Form.Has("scope") {
						t.Error("token request changed client or tried to expand scopes")
					}
					switch r.Form.Get("grant_type") {
					case "authorization_code":
						exchanges.Add(1)
						if r.Form.Get("code") != "authorization-code" || pkceChallenge(r.Form.Get("code_verifier")) != <-challenges {
							t.Error("token exchange lost code or PKCE proof")
						}
					case "refresh_token":
						refreshes.Add(1)
					default:
						t.Error("unexpected token grant")
					}
					body := map[string]any{"access_token": "test-access", "refresh_token": "test-refresh", "expires_in": 1800}
					if !test.omitGranted {
						body["scope"] = test.want
						if test.granted != nil {
							body["scope"] = test.granted
						}
					}
					_ = json.NewEncoder(w).Encode(body)
				case "/api/v1/me":
					if r.Header.Get("Authorization") != "Bearer test-access" {
						t.Error("user request did not use the exchanged token")
					}
					_ = json.NewEncoder(w).Encode(map[string]string{"id": "user-1", "name": "Fixture"})
				case "/oauth/revoke":
					revocations.Add(1)
					_, _ = w.Write([]byte("{}"))
				default:
					t.Error("unexpected OAuth path")
					w.WriteHeader(http.StatusNotFound)
				}
			}))
			defer server.Close()
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			browser := &http.Client{Timeout: 3 * time.Second}
			var logs []string
			session, err := Authorize(ctx, LoginOptions{ServerURL: server.URL, Log: func(line string) { logs = append(logs, line) }, Authorize: func(address string) {
				response, err := browser.Get(address)
				if err != nil {
					t.Error("authorization callback failed", err)
					cancel()
					return
				}
				response.Body.Close()
			}})
			if err != nil || session == nil || session.User.ID != "user-1" {
				t.Fatal("login failed", err)
			}
			if discoveries.Load() != 1 || authorizations.Load() != 1 || exchanges.Load() != 1 {
				t.Fatal("login must discover once and complete the authorization code flow")
			}
			if _, err := RefreshTokens(ctx, session.endpoints, session.tokens.RefreshToken); err != nil || refreshes.Load() != 1 {
				t.Fatal("refresh failed", err)
			}
			session.Discard()
			if revocations.Load() != 2 {
				t.Fatal("discard did not revoke both temporary tokens")
			}
			joined := strings.Join(logs, "\n")
			wantGrantLog := test.wantGrantLog
			if wantGrantLog == "" {
				wantGrantLog = `scope=returned granted_desktop_scope="` + test.want + `"`
			}
			if len(logs) != 2 || !strings.Contains(joined, `requested_scope="`+test.want+`"`) || !strings.Contains(joined, wantGrantLog) {
				t.Fatalf("missing login scope diagnostics: %s", joined)
			}
			for _, secret := range []string{"test-access", "test-refresh", "authorization-code", "private-response", "secret", "admin:all", server.URL} {
				if strings.Contains(joined, secret) {
					t.Fatalf("login diagnostics leaked %q: %s", secret, joined)
				}
			}
		})
	}
}
