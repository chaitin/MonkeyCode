package identity

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/audit"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/logging"
	"github.com/go-chi/chi/v5"
)

func TestAdminTokenExpiry(t *testing.T) {
	base := time.Date(2027, 12, 31, 16, 15, 0, 0, time.UTC) // 上海已是 2028-01-01，且这一年有闰日。
	for _, bad := range []string{"", "2027-12-31", "2028-01-01", "2028-01-02T01:00:00Z", "2028-02-30", "2029-01-01"} {
		if _, err := tokenExpiry(bad, base); err == nil {
			t.Errorf("接受了无效日期 %q", bad)
		}
	}
	for _, tc := range []struct {
		date string
		want time.Time
	}{{"2028-01-02", time.Date(2028, 1, 2, 23, 59, 59, 999999000, tokenZone)}, {"2028-12-31", base.AddDate(0, 0, 365)}} {
		if got, err := tokenExpiry(tc.date, base); err != nil || !got.Equal(tc.want) {
			t.Errorf("%s: %s, %v", tc.date, got, err)
		}
	}
}

func TestAdminTokenInvalidHeader(t *testing.T) {
	s := NewService(nil, nil, "")
	next := s.RequireAdmin(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { t.Fatal("错误接受了凭证") }))
	for _, values := range [][]string{{""}, {"unknown"}, {"Bearer test"}, {"a", "b"}} {
		r := httptest.NewRequest("GET", "/me", nil)
		for _, v := range values {
			r.Header.Add(adminTokenHeader, v)
		}
		r.AddCookie(&http.Cookie{Name: sessionCookie, Value: "must-not-be-read"})
		w := httptest.NewRecorder()
		next.ServeHTTP(w, r)
		if w.Code != 401 {
			t.Errorf("收到 %d，期望 401", w.Code)
		}
	}
}

func TestAdminTokenManagementBoundary(t *testing.T) {
	s := NewService(nil, nil, "")
	router := chi.NewRouter()
	s.RegisterAdminTokens(router)
	for _, tc := range []struct{ role, token, site string }{{"admin", "token-id", ""}, {"group_admin", "", ""}, {"admin", "", "cross-site"}} {
		r := httptest.NewRequest("POST", "https://example.test/admin-tokens", nil)
		ctx := context.WithValue(r.Context(), userContextKey{}, User{Role: tc.role})
		ctx = context.WithValue(ctx, adminCredentialKey{}, tc.token)
		r.Header.Set("Sec-Fetch-Site", tc.site)
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r.WithContext(ctx))
		if w.Code != 403 {
			t.Errorf("管理边界 %v：收到 %d", tc, w.Code)
		}
	}
}

func TestAdminTokenLifecycle(t *testing.T) {
	for _, scheme := range []string{"http", "https"} {
		t.Run(scheme, func(t *testing.T) { testAdminTokenLifecycle(t, scheme) })
	}
}

func testAdminTokenLifecycle(t *testing.T, scheme string) {
	pool := emailDatabase(t)
	ctx := t.Context()
	s := NewService(pool, nil, "")
	var logs bytes.Buffer
	logger := slog.New(slog.NewJSONHandler(&logs, nil))
	audits := audit.NewService(pool, logger)
	router := chi.NewRouter()
	router.Use(logging.HTTP(logger))
	router.Route("/api/admin/v1", func(console chi.Router) {
		actor := func(r *http.Request) audit.Actor {
			u, _ := UserFromContext(r.Context())
			return audit.Actor{ID: u.ID, Name: u.Name, Email: u.Email, AdminTokenID: AdminTokenID(r.Context())}
		}
		s.RegisterAdminTokens(console.With(s.RequireAdmin, audits.MetadataMiddleware(actor)))
		admin := chi.NewRouter()
		admin.Use(s.RequireAdmin, audits.Middleware(actor))
		s.RegisterAdmin(admin)
		admin.Post("/work", func(w http.ResponseWriter, r *http.Request) {
			if r.Header.Get(adminTokenHeader) != "" || r.Header.Get("Cookie") != "" {
				t.Error("凭据被传入业务处理器")
			}
			w.WriteHeader(204)
		})
		console.Mount("/", admin)
	})
	makeActor := func(name string) (User, *http.Cookie) {
		t.Helper()
		u, err := s.insertUser(ctx, name, name+"@example.test", "admin", "")
		if err != nil {
			t.Fatal(err)
		}
		cookie := &http.Cookie{Name: sessionCookie, Value: "session-" + name}
		if err = s.createBrowserSession(ctx, u.ID, tokenHash(cookie.Value), "password", time.Now().Add(time.Hour)); err != nil {
			t.Fatal(err)
		}
		return u, cookie
	}
	owner, browser := makeActor("owner")
	other, second := makeActor("second")
	request := func(method, path, body string, cookie *http.Cookie, key string, want int) *httptest.ResponseRecorder {
		t.Helper()
		r := httptest.NewRequest(method, scheme+"://example.test/api/admin/v1"+path, strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		if key != "" {
			r.Header.Set(adminTokenHeader, key)
		}
		if cookie != nil {
			r.AddCookie(cookie)
		}
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("%s %s: 状态 %d，期望 %d", method, path, w.Code, want)
		}
		return w
	}
	const path = "/admin-tokens"
	today := time.Now().In(tokenZone)
	date := func(n int) string { return today.AddDate(0, 0, n).Format(time.DateOnly) }
	readIssued := func(w *httptest.ResponseRecorder) issuedAdminToken {
		t.Helper()
		var out issuedAdminToken
		if w.Header().Get("Cache-Control") != "no-store" || json.Unmarshal(w.Body.Bytes(), &out) != nil || out.Secret == "" || out.Token.CreatedBy != owner.ID {
			t.Fatal("签发响应不符合约定")
		}
		return out
	}
	first := readIssued(request("POST", path, fmt.Sprintf(`{"name":"CI","expires_on":%q}`, date(2)), browser, "", 201))
	id := first.Token.ID
	target := path + "/" + id
	var hash string
	if err := pool.QueryRow(ctx, "SELECT secret_hash FROM admin_api_tokens WHERE id=$1", id).Scan(&hash); err != nil || hash != tokenHash(first.Secret) {
		t.Fatal("库中没有正确的密钥摘要")
	}
	list := request("GET", path, "", second, "", 200).Body.String()
	if strings.Contains(list, first.Secret) || strings.Contains(list, hash) || strings.Contains(list, "secret") || !strings.Contains(list, id) {
		t.Fatal("列表未隔离密钥")
	}
	request("GET", "/me", "", nil, first.Secret, 200)
	request("GET", path, "", browser, first.Secret, 403)
	request("POST", "/work", "{}", second, first.Secret, 204)
	request("PATCH", target+"/expiry", fmt.Sprintf(`{"expires_on":%q}`, date(2)), second, "", 400)
	request("PATCH", target+"/expiry", fmt.Sprintf(`{"expires_on":%q}`, date(3)), second, "", 200)
	request("PATCH", target+"/status", `{"disabled":true}`, second, "", 200)
	request("GET", "/me", "", browser, first.Secret, 401)
	rotated := readIssued(request("POST", target+"/rotate", "{}", second, "", 200))
	if rotated.Secret == first.Secret || rotated.Token.ID != id || !rotated.Token.Disabled || rotated.Token.ExpiresAt.In(tokenZone).Format(time.DateOnly) != date(3) {
		t.Fatal("重置改变了元数据或复用了旧密钥")
	}
	request("GET", "/me", "", browser, rotated.Secret, 401)
	request("PATCH", target+"/status", `{"disabled":false}`, second, "", 200)
	request("GET", "/me", "", browser, first.Secret, 401)
	request("GET", "/me", "", nil, rotated.Secret, 200)
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec("UPDATE users SET role='user' WHERE id=$1", owner.ID)
	request("GET", "/me", "", second, rotated.Secret, 403)
	exec("UPDATE users SET role='admin',status='disabled' WHERE id=$1", owner.ID)
	request("GET", "/me", "", second, rotated.Secret, 401)
	exec("UPDATE users SET status='active',deleted_at=now() WHERE id=$1", owner.ID)
	request("GET", "/me", "", second, rotated.Secret, 401)
	exec("UPDATE users SET deleted_at=NULL WHERE id=$1", owner.ID)
	exec("UPDATE admin_api_tokens SET expires_at=now()-interval '3 days' WHERE id=$1", id)
	request("PATCH", target+"/status", `{"disabled":false}`, second, "", 200)
	request("GET", "/me", "", second, rotated.Secret, 401)
	request("PATCH", target+"/expiry", fmt.Sprintf(`{"expires_on":%q}`, date(1)), second, "", 200)
	request("GET", "/me", "", nil, rotated.Secret, 200)
	request("DELETE", target, "", second, "", 204)
	request("GET", "/me", "", second, rotated.Secret, 401)
	var secrets, actorOK, ownerOK bool
	if err := pool.QueryRow(ctx, `SELECT coalesce(bool_or(strpos(to_jsonb(a)::text,$1)>0 OR strpos(to_jsonb(a)::text,$2)>0 OR strpos(to_jsonb(a)::text,$3)>0),false),coalesce(bool_or(actor_user_id=$4 AND request_params->>'admin_token_id'=$6),false),coalesce(bool_or(action='rotate' AND actor_user_id=$5 AND target_id::text=$6 AND request_params->>'owner_user_id'=$4::uuid::text),false) FROM audits a`, first.Secret, rotated.Secret, hash, owner.ID, other.ID, id).Scan(&secrets, &actorOK, &ownerOK); err != nil {
		t.Fatal(err)
	}
	if secrets || !actorOK || !ownerOK || strings.Contains(logs.String(), first.Secret) || strings.Contains(logs.String(), rotated.Secret) {
		t.Fatal("审计或日志未正确区分身份与凭证")
	}
}
