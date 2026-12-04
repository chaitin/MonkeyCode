package identity

import (
	"context"
	"encoding/json"
	"errors"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/directory"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/member"
	"github.com/jackc/pgx/v5"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"
	"time"
)

type directoryTestWriter struct{ testUserWriter }

func (w directoryTestWriter) CreateDirectoryUser(ctx context.Context, tx pgx.Tx, name, email string) (member.User, error) {
	return readTestUser(tx.QueryRow(ctx, "INSERT INTO users(name,email,role) VALUES($1,$2,'user') RETURNING "+testUserColumns, name, email))
}
func TestDirectoryFirstLogin(t *testing.T) {
	db := emailDatabase(t)
	s := newTestService(db, authenticationStub{json.RawMessage("{}")}, "").WithDirectory(t.TempDir())
	s.writer = directoryTestWriter{testUserWriter{pool: db}}
	ctx := t.Context()
	if _, e := db.Exec(ctx, `UPDATE ldap_connection SET enabled=true,config='{"auto_register":true}'`); e != nil {
		t.Fatal(e)
	}
	v, e := loadDirectory(ctx, db, "")
	if e != nil {
		t.Fatal(e)
	}
	p := directory.Entry{Subject: "subject-one", Name: "员工", Email: "alice@example.test"}
	var wg sync.WaitGroup
	ids := make(chan string, 4)
	for range 4 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			u, e := s.directoryMember(ctx, v, p, false)
			if e != nil {
				t.Error(e)
				return
			}
			ids <- u.ID
		}()
	}
	wg.Wait()
	close(ids)
	id := ""
	for v := range ids {
		if id != "" && id != v {
			t.Fatal("并发建了重复成员")
		}
		id = v
	}
	p.Subject = "reallocated"
	p.Email = "ALICE@example.test"
	if _, e = s.directoryMember(ctx, v, p, false); !errors.Is(e, directory.ErrDenied) {
		t.Fatal("同邮箱被认领", e)
	}
	if _, e = db.Exec(ctx, "UPDATE users SET password_hash='not-a-password' WHERE id=$1", id); e == nil {
		t.Fatal("目录成员获得本地密码")
	}
	if e = s.createBrowserSession(ctx, id, "opaque", "email_code", time.Now().Add(time.Hour)); e == nil {
		t.Fatal("邮箱验证码会话绕行")
	}
	p.Subject = "subject-one"
	if _, e = s.directoryMember(ctx, v, p, true); !errors.Is(e, directory.ErrDenied) {
		t.Fatal("获得管理权限")
	}
	p.Email = "renamed@example.test"
	u, e := s.directoryMember(ctx, v, p, false)
	if e != nil || u.ID != id {
		t.Fatal("改名后未保持身份", e)
	}
}
func TestDirectoryLive(t *testing.T) {
	url := os.Getenv("MONKEYAI_TEST_LDAP_URL")
	if url == "" {
		t.Skip("设置 MONKEYAI_TEST_LDAP_URL 和测试目录凭据运行")
	}
	ca, e := os.ReadFile(os.Getenv("MONKEYAI_TEST_LDAP_CA"))
	if e != nil {
		t.Fatal(e)
	}
	db := emailDatabase(t)
	ctx := t.Context()
	s := newTestService(db, authenticationStub{json.RawMessage("{}")}, "").WithDirectory(t.TempDir())
	s.writer = directoryTestWriter{testUserWriter{pool: db}}
	h, e := hashPassword("fixture-local-password")
	if e != nil {
		t.Fatal(e)
	}
	admin, e := s.insertUser(ctx, "应急", "admin@example.test", "admin", h)
	if e != nil {
		t.Fatal(e)
	}
	user, e := s.insertUser(ctx, "原成员", "Alice@example.test", "user", h)
	if e != nil {
		t.Fatal(e)
	}
	conf := directory.Config{URL: url, Base: "dc=example,dc=test", BindDN: "cn=manager,dc=example,dc=test", CA: string(ca), Login: "uid", ID: "entryUUID", Name: "cn", Email: "mail", Filter: "(objectClass=inetOrgPerson)", Auto: true}
	in := directoryInput{Config: conf, Sample: "alice", Password: os.Getenv("MONKEYAI_TEST_LDAP_BIND_PASSWORD")}
	call := func(path string, body any, want int) []byte {
		t.Helper()
		data, _ := json.Marshal(body)
		req := httptest.NewRequest("POST", "/ldap/"+path, strings.NewReader(string(data)))
		req = req.WithContext(context.WithValue(req.Context(), userContextKey{}, admin))
		w := httptest.NewRecorder()
		if path == "bind" || path == "lookup" {
			s.ldapBind(w, req)
		} else {
			s.ldapAdmin(w, req)
		}
		if w.Code != want {
			t.Fatalf("%s: %d %s", path, w.Code, w.Body.String())
		}
		return w.Body.Bytes()
	}
	call("test", in, 200)
	v, _ := loadDirectory(ctx, db, "")
	if v.Enabled || v.Revision != 0 {
		t.Fatal("试连修改了配置")
	}
	call("save", in, 200)
	v, e = loadDirectory(ctx, db, "")
	if e != nil || !v.Enabled {
		t.Fatal(e)
	}
	password := os.Getenv("MONKEYAI_TEST_LDAP_USER_PASSWORD")
	login := map[string]string{"username": "alice", "password": password}
	authCall(t, s, "/ldap/login", login, 401)
	var preview struct {
		Entry    directory.Entry
		MemberID string `json:"member_id"`
	}
	b := map[string]any{"revision": v.Revision, "login": "alice", "email": user.Email}
	if e = json.Unmarshal(call("lookup", b, 200), &preview); e != nil {
		t.Fatal(e)
	}
	b["subject"] = preview.Entry.Subject
	b["memberID"] = admin.ID
	call("bind", b, 409)
	b["memberID"] = preview.MemberID
	call("bind", b, 200)
	authCall(t, s, "/login", map[string]string{"email": user.Email, "password": "fixture-local-password"}, 401)
	authCall(t, s, "/admin/ldap/login", login, 401)
	w := authCall(t, s, "/ldap/login", login, 200)
	cookie := w.Result().Cookies()[0]
	who, _, e := s.userByBrowserToken(ctx, tokenHash(cookie.Value))
	if e != nil || who.ID != user.ID {
		t.Fatal("登录未关联原成员", e)
	}
	if _, e = db.Exec(ctx, "UPDATE user_identities SET directory_valid_until=now()-interval '1 second' WHERE provider='ldap'"); e != nil {
		t.Fatal(e)
	}
	if e = s.directoryAccess(ctx, user.ID, "ldap"); e != nil {
		t.Fatal("按稳定 ID 复查失败", e)
	}
	token := grantToken(t, s, user.ID, "session:read")
	tokenPrincipal(t, s, token.AccessToken, 204)
	// 模拟目录成员移出准入组，并令资格缓存到期；不改共享测试目录的数据。
	if _, e = db.Exec(ctx, `UPDATE ldap_connection SET config=jsonb_set(config,'{filter}',to_jsonb('(uid=not-admitted)'::text))`); e != nil {
		t.Fatal(e)
	}
	if _, e = db.Exec(ctx, "UPDATE user_identities SET directory_valid_until=now()-interval '1 second' WHERE user_id=$1", user.ID); e != nil {
		t.Fatal(e)
	}
	if _, e = s.Refresh(ctx, "monkeyai-desktop", token.RefreshToken); e == nil {
		t.Fatal("资格失效后仍能刷新令牌")
	}
	tokenPrincipal(t, s, token.AccessToken, 401)
	if _, _, e = s.userByBrowserToken(ctx, tokenHash(cookie.Value)); e == nil {
		t.Fatal("移出准入后浏览器仍可访问")
	}
	if _, e = db.Exec(ctx, "UPDATE ldap_connection SET config=$1", conf); e != nil {
		t.Fatal(e)
	}
	cookie = authCall(t, s, "/ldap/login", login, 200).Result().Cookies()[0]
	token = grantToken(t, s, user.ID, "session:read")
	call("disable", map[string]any{"revision": v.Revision}, 200)
	if _, e = s.Refresh(ctx, "monkeyai-desktop", token.RefreshToken); e == nil {
		t.Fatal("停用后仍能刷新令牌")
	}
	if _, _, e = s.userByBrowserToken(ctx, tokenHash(cookie.Value)); e == nil {
		t.Fatal("停用后旧会话仍有效")
	}
	authCall(t, s, "/ldap/login", login, 403)
	authCall(t, s, "/admin/login", map[string]string{"email": admin.Email, "password": "fixture-local-password"}, 200)
}
