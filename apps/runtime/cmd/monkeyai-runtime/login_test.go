// [INPUT]: 依赖 login/logout 命令、stdin/stdout 管道与控制面 HTTP 替身。
// [OUTPUT]: 验证宿主登录握手、回调页与退出。回退出口撤销账号凭据并保留本机远程开关。
// [POS]: 运行时登录子命令的集成回归；浏览器与宿主由测试分别驱动。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package main

import (
	"bufio"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/device"
	"github.com/chaitin/MonkeyAI/runtime/internal/identity"
	"github.com/chaitin/MonkeyAI/runtime/internal/remote"
	"github.com/google/uuid"
)

// login / logout 子命令的协议在进程内跑一遍：stdin/stdout 换成管道，控制面是 httptest 替身，"浏览器"由测试扮演。

type stub struct {
	server  *httptest.Server
	mu      sync.Mutex
	issued  int
	user    string
	revoked []string
	deleted []string
}

func newStub(t *testing.T, secure ...bool) *stub {
	t.Helper()
	s := &stub{user: "user-1"}
	s.server = httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		s.mu.Lock()
		defer s.mu.Unlock()
		base := "http://" + r.Host
		if r.TLS != nil {
			base = "https://" + r.Host
		}
		switch {
		case r.URL.Path == "/.well-known/oauth-authorization-server":
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]string{"authorization_endpoint": base + "/oauth/authorize", "token_endpoint": base + "/oauth/token", "revocation_endpoint": base + "/oauth/revoke"})
		case r.URL.Path == "/oauth/authorize":
			http.Redirect(w, r, r.URL.Query().Get("redirect_uri")+"?code=code&state="+r.URL.Query().Get("state"), http.StatusFound)
		case r.URL.Path == "/oauth/token":
			s.issued++
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{"access_token": fmt.Sprintf("access-%d", s.issued), "refresh_token": fmt.Sprintf("refresh-%d", s.issued), "expires_in": 1800})
		case r.URL.Path == "/api/v1/me":
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]string{"id": s.user, "name": "Fixture"})
		case r.URL.Path == "/oauth/revoke":
			_ = r.ParseForm()
			s.revoked = append(s.revoked, r.Form.Get("token"))
			_, _ = w.Write([]byte("{}"))
		case strings.HasPrefix(r.URL.Path, "/api/v1/api-keys/") && r.Method == http.MethodDelete:
			s.deleted = append(s.deleted, strings.TrimPrefix(r.URL.Path, "/api/v1/api-keys/"))
			w.WriteHeader(http.StatusNoContent)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	if len(secure) > 0 && secure[0] {
		s.server.StartTLS()
	} else {
		s.server.Start()
	}
	t.Cleanup(s.server.Close)
	return s
}

func (s *stub) revokedTokens() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]string(nil), s.revoked...)
}

func (s *stub) setUser(id string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.user = id
}

// command 在进程内跑一个子命令，stdin/stdout 都是管道。同一时刻只能跑一个：os.Stdin/os.Stdout 是全局的，
// 命令返回后才还回去（并放开下一个）。
type command struct {
	stdin  *os.File
	stdout *bufio.Reader
	code   chan int
}

var commandMu sync.Mutex

func run(t *testing.T, subcommand func([]string) int, args ...string) *command {
	t.Helper()
	commandMu.Lock()
	inR, inW, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	outR, outW, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	oldIn, oldOut := os.Stdin, os.Stdout
	os.Stdin, os.Stdout = inR, outW
	c := &command{stdin: inW, stdout: bufio.NewReader(outR), code: make(chan int, 1)}
	go func() {
		code := subcommand(args)
		os.Stdin, os.Stdout = oldIn, oldOut
		_ = outW.Close()
		_ = inR.Close()
		commandMu.Unlock()
		c.code <- code
	}()
	t.Cleanup(func() {
		_ = inW.Close()
		_ = outR.Close()
	})
	return c
}

func (c *command) write(t *testing.T, line map[string]any) {
	t.Helper()
	data, _ := json.Marshal(line)
	if _, err := c.stdin.Write(append(data, '\n')); err != nil {
		t.Fatal(err)
	}
}

func (c *command) event(t *testing.T) map[string]any {
	t.Helper()
	line, err := c.stdout.ReadBytes('\n')
	if err != nil {
		t.Fatalf("stdout ended: %v", err)
	}
	var event map[string]any
	if err := json.Unmarshal(line, &event); err != nil {
		t.Fatalf("stdout line is not an event: %q", line)
	}
	return event
}

func (c *command) exit(t *testing.T) int {
	t.Helper()
	select {
	case code := <-c.code:
		return code
	case <-time.After(10 * time.Second):
		t.Fatal("the command did not exit")
		return -1
	}
}

// browse 扮演浏览器：打开授权页，跟着 302 回到回环回调
func browse(t *testing.T, authorize string, trusted ...*http.Client) string {
	t.Helper()
	client := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	if len(trusted) > 0 {
		client.Transport = trusted[0].Transport
	}
	response, err := client.Get(authorize)
	if err != nil {
		t.Fatal(err)
	}
	response.Body.Close()
	callback := response.Header.Get("Location")
	if response.StatusCode != http.StatusFound || callback == "" {
		t.Fatalf("authorize page: %d %q", response.StatusCode, callback)
	}
	landed, err := http.Get(callback)
	if err != nil {
		t.Fatal(err)
	}
	defer landed.Body.Close()
	if landed.StatusCode != http.StatusOK {
		t.Fatalf("callback page: %d", landed.StatusCode)
	}
	if landed.Header.Get("Cache-Control") != "no-store" || landed.Header.Get("Referrer-Policy") != "no-referrer" {
		t.Fatalf("callback page must not cache or forward authorization parameters: %v", landed.Header)
	}
	body, err := io.ReadAll(landed.Body)
	if err != nil {
		t.Fatal(err)
	}
	return string(body)
}

var dataKey = make([]byte, 32)

func encodedKey() string { return base64.StdEncoding.EncodeToString(dataKey) }

func TestHostedLoginSavesWhereTheHostSaysAfterTheUserIsKnown(t *testing.T) {
	s := newStub(t)
	profile := filepath.Join(t.TempDir(), "profile")
	c := run(t, login, "--server", s.server.URL, "--no-browser", "--lang", "en-US", "--desktop-return", "monkeyai://open")
	c.write(t, map[string]any{"type": "init"})
	authorize := c.event(t)
	if authorize["event"] != "authorize" || !strings.HasPrefix(authorize["url"].(string), s.server.URL+"/oauth/authorize?") {
		t.Fatalf("first event: %v", authorize)
	}
	page := browse(t, authorize["url"].(string))
	if !strings.Contains(page, `href="monkeyai://open"`) || !strings.Contains(page, "Open MonkeyAI") || !strings.Contains(page, "Authorization complete") {
		t.Fatal("the desktop callback must offer to open MonkeyAI without claiming credentials were saved")
	}
	user := c.event(t)
	if user["event"] != "user" || user["user"].(map[string]any)["id"] != "user-1" {
		t.Fatalf("user event: %v", user)
	}
	c.write(t, map[string]any{"type": "save", "profileDir": profile, "dataKey": encodedKey()})
	done := c.event(t)
	if done["event"] != "done" || done["user"].(map[string]any)["name"] != "Fixture" {
		t.Fatalf("done event: %v", done)
	}
	if code := c.exit(t); code != 0 {
		t.Fatalf("exit %d", code)
	}
	raw, err := os.ReadFile(filepath.Join(profile, identity.CredentialsFile))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), "access-1") || strings.Contains(string(raw), "refresh-1") {
		t.Fatal("tokens are stored in the clear")
	}
	stored, err := identity.ReadCredentials(filepath.Join(profile, identity.CredentialsFile), dataKey)
	if err != nil || stored == nil || stored.UserID != "user-1" || stored.Tokens == nil || stored.Tokens.AccessToken != "access-1" || stored.Server != s.server.URL {
		t.Fatalf("stored credentials: %+v %v", stored, err)
	}
	if len(s.revokedTokens()) != 0 {
		t.Fatalf("nothing should be revoked on a first login: %v", s.revokedTokens())
	}
}

func TestCancellingBeforeTheSaveLineRevokesTheTokens(t *testing.T) {
	s := newStub(t)
	c := run(t, login, "--server", s.server.URL, "--no-browser")
	c.write(t, map[string]any{"type": "init"})
	browse(t, c.event(t)["url"].(string))
	if c.event(t)["event"] != "user" {
		t.Fatal("expected the user event")
	}
	// 宿主在 user 之后关掉 stdin：拿到的 token 不能留在服务端
	_ = c.stdin.Close()
	failure := c.event(t)
	if failure["event"] != "error" || failure["reason"] != "cancelled" {
		t.Fatalf("expected a cancelled error, got %v", failure)
	}
	if code := c.exit(t); code != 1 {
		t.Fatalf("exit %d", code)
	}
	revoked := s.revokedTokens()
	if len(revoked) != 2 || !strings.HasPrefix(revoked[0], "refresh-") && !strings.HasPrefix(revoked[1], "refresh-") {
		t.Fatalf("both tokens must be revoked: %v", revoked)
	}
}

func TestHostedDevelopmentLoginReturnsToDevelopmentApp(t *testing.T) {
	s := newStub(t)
	c := run(t, login, "--server", s.server.URL, "--no-browser", "--desktop-return", "monkeyai-dev://open")
	c.write(t, map[string]any{"type": "init"})
	page := browse(t, c.event(t)["url"].(string))
	if !strings.Contains(page, `href="monkeyai-dev://open"`) || strings.Contains(page, `href="monkeyai://open"`) {
		t.Fatal("development callback must return to the development app")
	}
	if c.event(t)["event"] != "user" {
		t.Fatal("expected the user event")
	}
	c.write(t, map[string]any{"type": "save", "profileDir": t.TempDir(), "dataKey": encodedKey()})
	if done := c.event(t); done["event"] != "done" {
		t.Fatalf("development login did not finish: %v", done)
	}
	if code := c.exit(t); code != 0 {
		t.Fatalf("exit %d", code)
	}
}

// save 行和 stdin 关闭几乎同时到达：读取器先交出行再看到 EOF，不能当成取消
func TestSaveFollowedByEOFStillSaves(t *testing.T) {
	s := newStub(t)
	for i := 0; i < 10; i++ {
		profile := filepath.Join(t.TempDir(), "profile")
		c := run(t, login, "--server", s.server.URL, "--no-browser")
		c.write(t, map[string]any{"type": "init"})
		browse(t, c.event(t)["url"].(string))
		if c.event(t)["event"] != "user" {
			t.Fatal("expected the user event")
		}
		c.write(t, map[string]any{"type": "save", "profileDir": profile, "dataKey": encodedKey()})
		_ = c.stdin.Close()
		if done := c.event(t); done["event"] != "done" {
			t.Fatalf("round %d: %v", i, done)
		}
		if code := c.exit(t); code != 0 {
			t.Fatalf("round %d: exit %d", i, code)
		}
		if _, err := os.Stat(filepath.Join(profile, identity.CredentialsFile)); err != nil {
			t.Fatalf("round %d: %v", i, err)
		}
	}
}

func TestStandaloneLoginSavesDirectlyAndIgnoresAClosedStdin(t *testing.T) {
	s := newStub(t)
	profile := filepath.Join(t.TempDir(), "profile")
	c := run(t, login, "--server", s.server.URL, "--no-browser", "--profile-dir", profile)
	c.write(t, map[string]any{"type": "init", "dataKey": encodedKey()})
	_ = c.stdin.Close()
	page := browse(t, c.event(t)["url"].(string))
	if strings.Contains(page, "monkeyai://") {
		t.Fatal("standalone login must not try to open a desktop app")
	}
	if done := c.event(t); done["event"] != "done" {
		t.Fatalf("standalone login reports done without a user event: %v", done)
	}
	if code := c.exit(t); code != 0 {
		t.Fatalf("exit %d", code)
	}
	if stored, err := identity.ReadCredentials(filepath.Join(profile, identity.CredentialsFile), dataKey); err != nil || stored == nil || stored.Tokens == nil {
		t.Fatalf("stored: %+v %v", stored, err)
	}
	// 独立运行必须随 init 给密钥
	missing := run(t, login, "--server", s.server.URL, "--no-browser", "--profile-dir", profile)
	missing.write(t, map[string]any{"type": "init"})
	if failure := missing.event(t); failure["reason"] != "missing_data_key" {
		t.Fatalf("%v", failure)
	}
	if code := missing.exit(t); code != 2 {
		t.Fatalf("exit %d", code)
	}
}

func TestExpectedUserMismatchRevokesAndFails(t *testing.T) {
	s := newStub(t)
	c := run(t, login, "--server", s.server.URL, "--no-browser", "--user", "someone-else")
	c.write(t, map[string]any{"type": "init"})
	browse(t, c.event(t)["url"].(string))
	if failure := c.event(t); failure["event"] != "error" || failure["reason"] != "user_mismatch" {
		t.Fatalf("%v", failure)
	}
	if code := c.exit(t); code != 1 {
		t.Fatalf("exit %d", code)
	}
	if len(s.revokedTokens()) != 2 {
		t.Fatalf("tokens of the wrong user must be revoked: %v", s.revokedTokens())
	}
}

func TestReloginKeepsTheGatewayKeyForTheSameUserAndLogoutPreservesDevicePreference(t *testing.T) {
	s := newStub(t)
	profile := filepath.Join(t.TempDir(), "profile")
	hosted := func() {
		c := run(t, login, "--server", s.server.URL, "--no-browser")
		c.write(t, map[string]any{"type": "init"})
		browse(t, c.event(t)["url"].(string))
		if c.event(t)["event"] != "user" {
			t.Fatal("expected the user event")
		}
		c.write(t, map[string]any{"type": "save", "profileDir": profile, "dataKey": encodedKey()})
		if done := c.event(t); done["event"] != "done" {
			t.Fatalf("%v", done)
		}
		if code := c.exit(t); code != 0 {
			t.Fatalf("exit %d", code)
		}
	}
	hosted()
	// serve 建了一把网关密钥
	serve := identity.New(identity.Options{ProfileDir: profile, DataKey: dataKey, ServerURL: s.server.URL, UserID: "user-1", Log: func(string) {}})
	serve.SetKey(&identity.GatewayKey{ID: "key-1", APIKey: "secret"})
	// 同一个用户重新登录：密钥留下，被顶掉的 token 撤销
	hosted()
	stored, err := identity.ReadCredentials(filepath.Join(profile, identity.CredentialsFile), dataKey)
	if err != nil || stored == nil || stored.GatewayKey == nil || stored.GatewayKey.ID != "key-1" || stored.Tokens.RefreshToken != "refresh-2" {
		t.Fatalf("after re-login: %+v %v", stored, err)
	}
	if revoked := s.revokedTokens(); len(revoked) != 2 || !strings.Contains(strings.Join(revoked, ","), "refresh-1") {
		t.Fatalf("the replaced set must be revoked: %v", revoked)
	}
	// 另一个用户登进同一个目录：密钥不能接着用
	other := uuid.NewString()
	s.setUser(other)
	hosted()
	stored, err = identity.ReadCredentials(filepath.Join(profile, identity.CredentialsFile), dataKey)
	if err != nil || stored == nil || stored.GatewayKey != nil || stored.UserID != other {
		t.Fatalf("after another user's login: %+v %v", stored, err)
	}
	state, err := remote.OpenState(remote.StateOptions{ProfileDir: profile, ServerURL: s.server.URL, DataKey: dataKey,
		Identity: device.Identity{ServerID: uuid.NewString(), UserID: other, MachineID: uuid.NewString()}})
	if err != nil {
		t.Fatal(err)
	}
	preference, err := state.SetEnabled(true)
	if err != nil {
		t.Fatal(err)
	}
	// 退出登录：撤销 token、删文件
	before := len(s.revokedTokens())
	c := run(t, logout, "--profile-dir", profile, "--server", s.server.URL)
	c.write(t, map[string]any{"type": "init", "dataKey": encodedKey()})
	_ = c.stdin.Close()
	if done := c.event(t); done["event"] != "done" {
		t.Fatalf("%v", done)
	}
	if code := c.exit(t); code != 0 {
		t.Fatalf("exit %d", code)
	}
	if len(s.revokedTokens()) != before+2 {
		t.Fatalf("logout revoked %d tokens", len(s.revokedTokens())-before)
	}
	if _, err := os.Stat(filepath.Join(profile, identity.CredentialsFile)); !os.IsNotExist(err) {
		t.Fatal("the credentials file survived the logout")
	}
	if got, err := state.Snapshot(); err != nil || got != preference {
		t.Fatal("hosted logout changed the saved remote preference", err)
	}
	// 再退一次：没有文件也报 done
	again := run(t, logout, "--profile-dir", profile)
	again.write(t, map[string]any{"type": "init", "dataKey": encodedKey()})
	_ = again.stdin.Close()
	if done := again.event(t); done["event"] != "done" {
		t.Fatalf("%v", done)
	}
	if code := again.exit(t); code != 0 {
		t.Fatalf("exit %d", code)
	}
	_ = context.Background()
}
