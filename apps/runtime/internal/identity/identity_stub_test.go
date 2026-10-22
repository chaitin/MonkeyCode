// [INPUT]: 依赖隔离 HTTP 控制面、凭据文件和身份生命周期。
// [OUTPUT]: 提供 OAuth 测试替身，验证续期、并发错误传播与取消隔离，以及重新登录、退出和凭据重读。
// [POS]: identity 的持久化与并发集成回归；替身不声明新增 scope，覆盖旧服务端路径。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package identity

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// oauthStub 是控制面的替身：发现文档、授权页（直接 302 回回环）、换 token、取用户、撤销、删网关密钥。
type oauthStub struct {
	server  *httptest.Server
	mu      sync.Mutex
	issued  int
	user    string
	revoked []string
	deleted []string
	// tokenHook 在答复 token 端点之前调用；返回非空就以这个 OAuth 错误码拒绝
	tokenHook func() string
}

func newOAuthStub(t *testing.T) *oauthStub {
	t.Helper()
	stub := &oauthStub{user: "user-1"}
	stub.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		stub.mu.Lock()
		defer stub.mu.Unlock()
		base := "http://" + r.Host
		switch {
		case r.URL.Path == "/.well-known/oauth-authorization-server":
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]string{"authorization_endpoint": base + "/oauth/authorize", "token_endpoint": base + "/oauth/token", "revocation_endpoint": base + "/oauth/revoke"})
		case r.URL.Path == "/oauth/authorize":
			redirect := r.URL.Query().Get("redirect_uri") + "?code=code&state=" + r.URL.Query().Get("state")
			http.Redirect(w, r, redirect, http.StatusFound)
		case r.URL.Path == "/oauth/token":
			if stub.tokenHook != nil {
				if code := stub.tokenHook(); code != "" {
					w.Header().Set("Content-Type", "application/json")
					w.WriteHeader(http.StatusBadRequest)
					_ = json.NewEncoder(w).Encode(map[string]string{"error": code})
					return
				}
			}
			stub.issued++
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{"access_token": fmt.Sprintf("access-%d", stub.issued), "refresh_token": fmt.Sprintf("refresh-%d", stub.issued), "expires_in": 1800})
		case r.URL.Path == "/api/v1/me":
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]string{"id": stub.user, "name": "Fixture"})
		case r.URL.Path == "/oauth/revoke":
			_ = r.ParseForm()
			stub.revoked = append(stub.revoked, r.Form.Get("token"))
			_, _ = w.Write([]byte("{}"))
		case strings.HasPrefix(r.URL.Path, "/api/v1/api-keys/") && r.Method == http.MethodDelete:
			stub.deleted = append(stub.deleted, strings.TrimPrefix(r.URL.Path, "/api/v1/api-keys/"))
			w.WriteHeader(http.StatusNoContent)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	t.Cleanup(stub.server.Close)
	return stub
}

func (s *oauthStub) revokedTokens() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]string(nil), s.revoked...)
}

func (s *oauthStub) deletedKeys() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]string(nil), s.deleted...)
}

func contains(list []string, value string) bool {
	for _, item := range list {
		if item == value {
			return true
		}
	}
	return false
}

func expiring(label string, in time.Duration) *TokenSet {
	return &TokenSet{AccessToken: label + "-access", RefreshToken: label + "-refresh", ExpiresAt: time.Now().Add(in).UTC().Format(time.RFC3339Nano)}
}

// Done 被读取时说明调用方已进入可取消的等待；让并发回归不依赖 sleep 猜测时序。
type observedWaitContext struct {
	context.Context
	waiting chan struct{}
	once    sync.Once
}

func (c *observedWaitContext) Done() <-chan struct{} {
	c.once.Do(func() { close(c.waiting) })
	return c.Context.Done()
}

func TestConcurrentCallersShareRefreshFailure(t *testing.T) {
	stub := newOAuthStub(t)
	identity := New(Options{ProfileDir: t.TempDir(), DataKey: testKey(t), ServerURL: stub.server.URL, UserID: "user-1", Log: func(string) {}})
	if err := identity.Adopt(&Credentials{Server: stub.server.URL, Tokens: expiring("old", -time.Minute)}); err != nil {
		t.Fatal(err)
	}
	started, release := make(chan struct{}), make(chan struct{})
	var calls atomic.Int32
	var releaseOnce sync.Once
	unblock := func() { releaseOnce.Do(func() { close(release) }) }
	defer unblock()
	stub.tokenHook = func() string {
		if calls.Add(1) == 1 {
			close(started)
		}
		<-release
		return "temporarily_unavailable"
	}
	type result struct {
		token string
		err   error
	}
	done := make(chan result, 2)
	request := func(ctx context.Context) {
		token, err := identity.AccessToken(ctx)
		done <- result{token, err}
	}
	go request(context.Background())
	received(t, started, "the renewal request")
	waiter := &observedWaitContext{Context: context.Background(), waiting: make(chan struct{})}
	go request(waiter)
	received(t, waiter.waiting, "the concurrent caller")
	unblock()
	for range 2 {
		got := received(t, done, "the token result")
		var failure *OAuthError
		if got.token != "" || !errors.As(got.err, &failure) || failure.Code != "temporarily_unavailable" {
			t.Fatalf("all callers must receive the renewal error, got %q %v", got.token, got.err)
		}
	}
	if calls.Load() != 1 || !identity.HasTokens() {
		t.Fatalf("concurrent failure must retain credentials and share one renewal: %d calls", calls.Load())
	}
}

func TestRejectedTokenDoesNotReuseAConcurrentCachedResult(t *testing.T) {
	stub := newOAuthStub(t)
	identity := New(Options{Ephemeral: true, ServerURL: stub.server.URL, Log: func(string) {}})
	if err := identity.Adopt(&Credentials{Server: stub.server.URL, Tokens: expiring("old", time.Hour)}); err != nil {
		t.Fatal(err)
	}
	// 把另一次取 token 停在“已读出缓存、尚未发布结果”的位置；此时新的 401 才标记旧 token 被拒。
	pending := &refreshing{done: make(chan struct{})}
	identity.mu.Lock()
	identity.refresh = pending
	identity.mu.Unlock()
	waiter := &observedWaitContext{Context: context.Background(), waiting: make(chan struct{})}
	type result struct {
		token string
		err   error
	}
	done := make(chan result, 1)
	go func() {
		token, err := identity.Rejected(waiter, "old-access")
		done <- result{token, err}
	}()
	received(t, waiter.waiting, "the 401 recovery waiting on the cached result")
	identity.mu.Lock()
	pending.token = "old-access"
	identity.refresh = nil
	close(pending.done)
	identity.mu.Unlock()
	if got := received(t, done, "the 401 recovery"); got.err != nil || got.token != "access-1" {
		t.Fatalf("stale cached result must not suppress renewal after 401: %q %v", got.token, got.err)
	}
	if stub.issued != 1 {
		t.Fatalf("401 recovery must renew only once: %d", stub.issued)
	}
}

func TestRejectedTokenDoesNotRepeatSuccessfulRenewalWithSameAccessToken(t *testing.T) {
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/oauth/token" {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		calls.Add(1)
		_, _ = w.Write([]byte(`{"access_token":"old-access","refresh_token":"renewed-refresh","expires_in":60}`))
	}))
	defer server.Close()
	identity := New(Options{Ephemeral: true, ServerURL: server.URL, Log: func(string) {}})
	if err := identity.Adopt(&Credentials{Server: server.URL, Tokens: expiring("old", time.Hour)}); err != nil {
		t.Fatal(err)
	}
	if next, err := identity.Rejected(context.Background(), "old-access"); next != "" || err != nil || calls.Load() != 1 {
		t.Fatalf("successful renewal returning the same access token must not repeat: token=%q err=%v calls=%d", next, err, calls.Load())
	}
}

func TestCancellingOneCallerDoesNotCancelSharedRefresh(t *testing.T) {
	for _, cancelInitiator := range []bool{true, false} {
		name := "waiting caller"
		if cancelInitiator {
			name = "initiating caller"
		}
		t.Run(name, func(t *testing.T) {
			stub := newOAuthStub(t)
			key := testKey(t)
			identity := New(Options{ProfileDir: t.TempDir(), DataKey: key, ServerURL: stub.server.URL, UserID: "user-1", Log: func(string) {}})
			if err := identity.Adopt(&Credentials{Server: stub.server.URL, Tokens: expiring("old", -time.Minute)}); err != nil {
				t.Fatal(err)
			}
			started, release := make(chan struct{}), make(chan struct{})
			var calls atomic.Int32
			var releaseOnce sync.Once
			unblock := func() { releaseOnce.Do(func() { close(release) }) }
			defer unblock()
			stub.tokenHook = func() string {
				if calls.Add(1) == 1 {
					close(started)
				}
				<-release
				return ""
			}
			type result struct {
				token string
				err   error
			}
			request := func(ctx context.Context, done chan<- result) {
				token, err := identity.AccessToken(ctx)
				done <- result{token, err}
			}
			initiator, cancelFirst := context.WithCancel(context.Background())
			defer cancelFirst()
			first := make(chan result, 1)
			go request(initiator, first)
			received(t, started, "the renewal request")
			waiting, cancelSecond := context.WithCancel(context.Background())
			defer cancelSecond()
			waiter := &observedWaitContext{Context: waiting, waiting: make(chan struct{})}
			second := make(chan result, 1)
			go request(waiter, second)
			received(t, waiter.waiting, "the concurrent caller")
			cancelled, active := second, first
			if cancelInitiator {
				cancelFirst()
				cancelled, active = first, second
			} else {
				cancelSecond()
			}
			if got := received(t, cancelled, "the cancelled caller"); !errors.Is(got.err, context.Canceled) || got.token != "" {
				t.Fatalf("cancelled caller must stop waiting: %q %v", got.token, got.err)
			}
			unblock()
			if got := received(t, active, "the active caller"); got.err != nil || got.token != "access-1" {
				t.Fatalf("one caller's cancellation must not fail another caller: %q %v", got.token, got.err)
			}
			stored, err := ReadCredentials(identity.file, key)
			if calls.Load() != 1 || err != nil || stored == nil || stored.Tokens == nil || stored.Tokens.RefreshToken != "refresh-1" {
				t.Fatalf("shared renewal must complete once and persist the rotated credentials: calls=%d error=%v", calls.Load(), err)
			}
		})
	}
}

func TestRefreshAfterCallerCancellationCannotRestoreLoggedOutCredentials(t *testing.T) {
	started, release := make(chan struct{}), make(chan struct{})
	revoked := make(chan string, 4)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/oauth/token":
			close(started)
			<-release
			_, _ = w.Write([]byte(`{"access_token":"renewed-access","refresh_token":"renewed-refresh","expires_in":1800}`))
		case "/oauth/revoke":
			_ = r.ParseForm()
			revoked <- r.Form.Get("token")
			_, _ = w.Write([]byte(`{}`))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer server.Close()
	var releaseOnce sync.Once
	unblock := func() { releaseOnce.Do(func() { close(release) }) }
	defer unblock()
	key := testKey(t)
	identity := New(Options{ProfileDir: t.TempDir(), DataKey: key, ServerURL: server.URL, UserID: "user-1", Log: func(string) {}})
	if err := identity.Adopt(&Credentials{Server: server.URL, Tokens: expiring("old", -time.Minute)}); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan error, 1)
	go func() {
		_, err := identity.AccessToken(ctx)
		done <- err
	}()
	received(t, started, "the renewal request")
	cancel()
	if err := received(t, done, "the cancelled caller"); !errors.Is(err, context.Canceled) {
		t.Fatalf("caller cancellation was lost: %v", err)
	}
	identity.Logout(context.Background())
	seen := map[string]bool{}
	for range 2 {
		seen[received(t, revoked, "the old token revocation")] = true
	}
	unblock()
	for range 2 {
		seen[received(t, revoked, "the late renewed token revocation")] = true
	}
	for _, token := range []string{"old-access", "old-refresh", "renewed-access", "renewed-refresh"} {
		if !seen[token] {
			t.Fatalf("logout did not revoke %s", token)
		}
	}
	stored, err := ReadCredentials(identity.file, key)
	if err != nil || stored != nil || identity.HasTokens() {
		t.Fatalf("late renewal restored a logged-out account: %v", err)
	}
}

// 续期与建网关密钥写回的文件要一直记着属于谁，不然别的用户的 login 会接着用这把密钥
func TestSavedCredentialsKeepTheUserAcrossRefreshAndKeyWrites(t *testing.T) {
	stub := newOAuthStub(t)
	key := testKey(t)
	dir := t.TempDir()
	identity := New(Options{ProfileDir: dir, DataKey: key, ServerURL: stub.server.URL, UserID: "user-1", Log: func(string) {}})
	identity.Adopt(&Credentials{Server: stub.server.URL, UserID: "user-1", Tokens: expiring("a", time.Minute)})
	identity.SetKey(&GatewayKey{ID: "key-1", APIKey: "secret"})
	stored, err := ReadCredentials(filepath.Join(dir, CredentialsFile), key)
	if err != nil || stored == nil || stored.UserID != "user-1" || stored.GatewayKey == nil {
		t.Fatalf("after SetKey: %+v %v", stored, err)
	}
	// 离到期不足 5 分钟：要 token 时先续期，写回的文件仍记着用户
	token, err := identity.AccessToken(context.Background())
	if err != nil || token != "access-1" {
		t.Fatalf("refreshed token: %q %v", token, err)
	}
	stored, err = ReadCredentials(filepath.Join(dir, CredentialsFile), key)
	if err != nil || stored == nil || stored.UserID != "user-1" || stored.Tokens.RefreshToken != "refresh-1" || stored.GatewayKey == nil || stored.GatewayKey.ID != "key-1" {
		t.Fatalf("after refresh: %+v %v", stored, err)
	}
	// 没记过用户的旧文件（TS 内核写的）：写回时补上宿主启动时给的账号
	fresh := New(Options{ProfileDir: t.TempDir(), DataKey: key, ServerURL: stub.server.URL, UserID: "user-2", Log: func(string) {}})
	fresh.Adopt(&Credentials{Server: stub.server.URL, Tokens: expiring("b", time.Hour)})
	stored, err = ReadCredentials(fresh.file, key)
	if err != nil || stored == nil || stored.UserID != "user-2" {
		t.Fatalf("legacy file: %+v %v", stored, err)
	}
}

// login 刚写的文件就是准数：不按到期时间和内存里的合并，也不改写文件；内存里的网关密钥在文件没有时留下
func TestReloadTakesTheFileAsIsWithoutRewritingIt(t *testing.T) {
	stub := newOAuthStub(t)
	key := testKey(t)
	dir := t.TempDir()
	identity := New(Options{ProfileDir: dir, DataKey: key, ServerURL: stub.server.URL, UserID: "user-1", Log: func(string) {}})
	identity.Adopt(&Credentials{Server: stub.server.URL, UserID: "user-1", Tokens: expiring("later", 2*time.Hour)})
	identity.SetKey(&GatewayKey{ID: "key-1", APIKey: "secret"})
	file := filepath.Join(dir, CredentialsFile)
	if err := writeCredentials(file, key, &Credentials{Server: stub.server.URL, UserID: "user-1", Tokens: expiring("login", time.Hour)}); err != nil {
		t.Fatal(err)
	}
	before, _ := ReadCredentials(file, key)
	if err := identity.Reload(); err != nil {
		t.Fatal(err)
	}
	token, _ := identity.AccessToken(context.Background())
	if token != "login-access" {
		t.Fatalf("reload kept the older set: %q", token)
	}
	if identity.Key() == nil || identity.Key().ID != "key-1" {
		t.Fatal("the gateway key held in memory was dropped")
	}
	after, _ := ReadCredentials(file, key)
	if after.Tokens.RefreshToken != before.Tokens.RefreshToken || after.GatewayKey != nil {
		t.Fatalf("reload rewrote the file: %+v", after)
	}
}

// 退出登录要把 login 写了、serve 还没采用的那套也撤销；退出之后锁外读到的旧文件不能再装回来
func TestLogoutRevokesTheSetWrittenByALoginAndBlocksLateAdoption(t *testing.T) {
	stub := newOAuthStub(t)
	key := testKey(t)
	dir := t.TempDir()
	identity := New(Options{ProfileDir: dir, DataKey: key, ServerURL: stub.server.URL, UserID: "user-1", Log: func(string) {}})
	identity.Adopt(&Credentials{Server: stub.server.URL, UserID: "user-1", Tokens: expiring("mem", time.Hour)})
	file := filepath.Join(dir, CredentialsFile)
	if err := writeCredentials(file, key, &Credentials{Server: stub.server.URL, UserID: "user-1", Tokens: expiring("login", time.Hour)}); err != nil {
		t.Fatal(err)
	}
	// 像 adoptFile 那样先在锁外读了文件
	stored, generation, err := identity.readFile()
	if err != nil || stored == nil {
		t.Fatalf("read: %+v %v", stored, err)
	}
	identity.Logout(context.Background())
	revoked := stub.revokedTokens()
	for _, token := range []string{"mem-access", "mem-refresh", "login-access", "login-refresh"} {
		if !contains(revoked, token) {
			t.Fatalf("%s was not revoked: %v", token, revoked)
		}
	}
	if _, err := ReadCredentials(file, key); err != nil {
		t.Fatal(err)
	} else if stored, _ := ReadCredentials(file, key); stored != nil {
		t.Fatal("the credentials file survived the logout")
	}
	if identity.adoptRead(stored, generation) != nil || identity.HasTokens() {
		t.Fatal("a file read before the logout was adopted afterwards")
	}
	if err := identity.Reload(); err == nil {
		t.Fatal("reload after logout must fail: there is no file")
	}
}

// 服务端以 401 拒掉 token：先看文件（login 可能换了新的），再续期一次；换来的又被拒就不再换
func TestRejectedTokenIsReplacedFromTheFileOrRenewedOnce(t *testing.T) {
	stub := newOAuthStub(t)
	key := testKey(t)
	dir := t.TempDir()
	identity := New(Options{ProfileDir: dir, DataKey: key, ServerURL: stub.server.URL, UserID: "user-1", Log: func(string) {}})
	identity.Adopt(&Credentials{Server: stub.server.URL, UserID: "user-1", Tokens: expiring("mem", time.Hour)})
	// 文件里是 login 刚写的另一套：直接换上，不用续期
	file := filepath.Join(dir, CredentialsFile)
	if err := writeCredentials(file, key, &Credentials{Server: stub.server.URL, UserID: "user-1", Tokens: expiring("login", time.Hour)}); err != nil {
		t.Fatal(err)
	}
	next, err := identity.Rejected(context.Background(), "mem-access")
	if err != nil || next != "login-access" {
		t.Fatalf("rejected → file: %q %v", next, err)
	}
	if stub.issued != 0 {
		t.Fatal("no refresh was needed")
	}
	// 文件没变：续期一次
	next, err = identity.Rejected(context.Background(), "login-access")
	if err != nil || next != "access-1" {
		t.Fatalf("rejected → renew: %q %v", next, err)
	}
	// 换来的马上又被拒：不再续期，交给用户重新登录
	next, err = identity.Rejected(context.Background(), "access-1")
	if err != nil || next != "" {
		t.Fatalf("rejected twice: %q %v", next, err)
	}
	if stub.issued != 1 {
		t.Fatalf("renewed %d times", stub.issued)
	}
	// 不是现在这把（别的请求已经换过）：直接给现在这把
	next, err = identity.Rejected(context.Background(), "mem-access")
	if err != nil || next != "access-1" {
		t.Fatalf("stale token: %q %v", next, err)
	}
}

// 续期在途时 login 写了另一套 token：续期失败（invalid_grant）不能把它删掉，续期成功也不能把它盖掉
func TestRefreshInFlightDoesNotClobberCredentialsWrittenByALogin(t *testing.T) {
	for _, failure := range []string{"invalid_grant", ""} {
		stub := newOAuthStub(t)
		key := testKey(t)
		dir := t.TempDir()
		file := filepath.Join(dir, CredentialsFile)
		identity := New(Options{ProfileDir: dir, DataKey: key, ServerURL: stub.server.URL, UserID: "user-1", Log: func(string) {}})
		identity.Adopt(&Credentials{Server: stub.server.URL, UserID: "user-1", Tokens: expiring("old", time.Minute), GatewayKey: &GatewayKey{ID: "key-1", APIKey: "secret"}})
		// 续期请求到达服务端的那一刻，login 刚写完新凭据（没有网关密钥：login 读文件时它还在）
		stub.tokenHook = func() string {
			if err := writeCredentials(file, key, &Credentials{Server: stub.server.URL, UserID: "user-1", Tokens: expiring("login", time.Hour)}); err != nil {
				t.Fatal(err)
			}
			return failure
		}
		token, err := identity.AccessToken(context.Background())
		if err != nil || token != "login-access" {
			t.Fatalf("[%q] after the refresh: %q %v", failure, token, err)
		}
		stored, err := ReadCredentials(file, key)
		if err != nil || stored == nil || stored.Tokens == nil || stored.Tokens.RefreshToken != "login-refresh" {
			t.Fatalf("[%q] the file written by the login was clobbered: %+v %v", failure, stored, err)
		}
		if failure == "" {
			// 续出来的那套没人保管了：撤销
			deadline := time.Now().Add(2 * time.Second)
			for !contains(stub.revokedTokens(), "refresh-1") && time.Now().Before(deadline) {
				time.Sleep(10 * time.Millisecond)
			}
			if !contains(stub.revokedTokens(), "refresh-1") {
				t.Fatalf("the renewed set was not revoked: %v", stub.revokedTokens())
			}
			if identity.Key() == nil || identity.Key().ID != "key-1" {
				t.Fatal("the gateway key held in memory was dropped")
			}
		}
		if err := identity.Reload(); err != nil {
			t.Fatalf("[%q] reload after the login: %v", failure, err)
		}
	}
}
