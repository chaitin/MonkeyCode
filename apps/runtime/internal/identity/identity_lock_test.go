package identity

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/filelock"
)

// serve、login、logout 三个进程改写凭据文件都经过凭据锁：锁内"读一眼文件→决定→写或删"，网络请求在锁外。
// 这里用测试自己拿着锁来扮演另一个进程正在写的那一刻：这边必须等它写完，再以它写的内容为准。
// 锁跟打开的文件走，同一进程里也互斥，所以不用真起子进程。

const lockWait = 80 * time.Millisecond

func holdCredentialsLock(t *testing.T, dir string) *filelock.Lock {
	t.Helper()
	lock, err := filelock.TryLock(filepath.Join(dir, CredentialsLockFile))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(lock.Release)
	return lock
}

func stillWaiting[T any](t *testing.T, done <-chan T, what string) {
	t.Helper()
	time.Sleep(lockWait)
	select {
	case <-done:
		t.Fatalf("%s went ahead while another process held the credentials lock", what)
	default:
	}
}

func received[T any](t *testing.T, done <-chan T, what string) T {
	t.Helper()
	select {
	case value := <-done:
		return value
	case <-time.After(10 * time.Second):
		t.Fatalf("%s never finished after the lock was released", what)
		var zero T
		return zero
	}
}

// 建网关密钥时 login 正在写新 token：等它写完，密钥加在新 token 上，内存也换成新的
func TestGatewayKeyWriteWaitsForALoginAndKeepsItsTokens(t *testing.T) {
	stub := newOAuthStub(t)
	key := testKey(t)
	dir := t.TempDir()
	identity := New(Options{ProfileDir: dir, DataKey: key, ServerURL: stub.server.URL, UserID: "user-1", Log: func(string) {}})
	identity.Adopt(&Credentials{Server: stub.server.URL, UserID: "user-1", Tokens: expiring("mem", time.Hour)})
	file := filepath.Join(dir, CredentialsFile)

	held := holdCredentialsLock(t, dir)
	done := make(chan struct{})
	go func() {
		identity.SetKey(&GatewayKey{ID: "key-2", APIKey: "secret-2"})
		close(done)
	}()
	stillWaiting(t, done, "the gateway key write")
	if err := writeCredentials(file, key, &Credentials{Server: stub.server.URL, UserID: "user-1", Tokens: expiring("login", time.Hour)}); err != nil {
		t.Fatal(err)
	}
	held.Release()
	received(t, done, "the gateway key write")

	stored, err := ReadCredentials(file, key)
	if err != nil || stored == nil || stored.Tokens == nil {
		t.Fatalf("read: %+v %v", stored, err)
	}
	if stored.Tokens.RefreshToken != "login-refresh" || stored.GatewayKey == nil || stored.GatewayKey.ID != "key-2" || stored.UserID != "user-1" {
		t.Fatalf("the login's tokens were overwritten or the key lost: %+v", stored)
	}
	if token, _ := identity.AccessToken(context.Background()); token != "login-access" {
		t.Fatalf("memory kept the replaced set: %q", token)
	}
}

// 续期结果写回前 login 拿着锁：续期的人等它写完，再看文件、以 login 的为准，续出来的那套撤销
func TestRefreshWriteBackWaitsForALoginHoldingTheLock(t *testing.T) {
	stub := newOAuthStub(t)
	key := testKey(t)
	dir := t.TempDir()
	identity := New(Options{ProfileDir: dir, DataKey: key, ServerURL: stub.server.URL, UserID: "user-1", Log: func(string) {}})
	identity.Adopt(&Credentials{Server: stub.server.URL, UserID: "user-1", Tokens: expiring("old", time.Minute), GatewayKey: &GatewayKey{ID: "key-1", APIKey: "secret"}})
	file := filepath.Join(dir, CredentialsFile)
	lockPath := filepath.Join(dir, CredentialsLockFile)

	// 续期请求在途时 login 拿到了凭据锁（还没写）
	locked := make(chan *filelock.Lock, 1)
	stub.tokenHook = func() string {
		lock, err := filelock.TryLock(lockPath)
		if err != nil {
			t.Error(err)
		}
		locked <- lock
		return ""
	}
	done := make(chan string, 1)
	go func() {
		token, _ := identity.AccessToken(context.Background())
		done <- token
	}()
	held := received(t, locked, "the refresh request")
	t.Cleanup(held.Release)
	stillWaiting(t, done, "the refreshed write-back")
	if err := writeCredentials(file, key, &Credentials{Server: stub.server.URL, UserID: "user-1", Tokens: expiring("login", time.Hour)}); err != nil {
		t.Fatal(err)
	}
	held.Release()
	if token := received(t, done, "the refresh"); token != "login-access" {
		t.Fatalf("the refreshed set won over the login: %q", token)
	}
	stored, _ := ReadCredentials(file, key)
	if stored == nil || stored.Tokens.RefreshToken != "login-refresh" {
		t.Fatalf("the login's file was overwritten: %+v", stored)
	}
	deadline := time.Now().Add(5 * time.Second)
	for !contains(stub.revokedTokens(), "refresh-1") && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if !contains(stub.revokedTokens(), "refresh-1") {
		t.Fatalf("the renewed set was not revoked: %v", stub.revokedTokens())
	}
}

// login 写文件时 serve 正在建网关密钥：login 等它写完再读旧文件，密钥留下来
func TestLoginSaveWaitsForServeAndKeepsTheKeyItJustCreated(t *testing.T) {
	stub := newOAuthStub(t)
	key := testKey(t)
	dir := t.TempDir()
	file := filepath.Join(dir, CredentialsFile)
	if err := writeCredentials(file, key, &Credentials{Server: stub.server.URL, UserID: "user-1", Tokens: expiring("old", time.Hour)}); err != nil {
		t.Fatal(err)
	}
	session := &Session{User: &AuthUser{ID: "user-1"}, server: stub.server.URL, tokens: expiring("login", time.Hour), endpoints: DiscoverEndpoints(context.Background(), stub.server.URL), log: func(string) {}}

	held := holdCredentialsLock(t, dir)
	done := make(chan error, 1)
	go func() { done <- session.Save(dir, key) }()
	stillWaiting(t, done, "the login save")
	// serve 在锁里写下刚建的网关密钥
	if err := writeCredentials(file, key, &Credentials{Server: stub.server.URL, UserID: "user-1", Tokens: expiring("old", time.Hour), GatewayKey: &GatewayKey{ID: "key-new", APIKey: "secret"}}); err != nil {
		t.Fatal(err)
	}
	held.Release()
	if err := received(t, done, "the login save"); err != nil {
		t.Fatal(err)
	}
	stored, _ := ReadCredentials(file, key)
	if stored == nil || stored.Tokens.RefreshToken != "login-refresh" || stored.GatewayKey == nil || stored.GatewayKey.ID != "key-new" {
		t.Fatalf("the key serve created was lost: %+v", stored)
	}
	if !contains(stub.revokedTokens(), "old-refresh") {
		t.Fatalf("the replaced set was not revoked: %v", stub.revokedTokens())
	}
}

// logout 子命令撤销要走网络：这期间一次新登录写进来的凭据不能被最后那步删掉；没人插进来时照常删
func TestStoredLogoutKeepsCredentialsALoginWroteMeanwhile(t *testing.T) {
	stub := newOAuthStub(t)
	key := testKey(t)
	dir := t.TempDir()
	file := filepath.Join(dir, CredentialsFile)
	// 快到期：logout 先续一次，续期请求在途时一次新登录写了文件
	if err := writeCredentials(file, key, &Credentials{Server: stub.server.URL, UserID: "user-1", Tokens: expiring("old", time.Minute)}); err != nil {
		t.Fatal(err)
	}
	stub.tokenHook = func() string {
		if err := writeCredentials(file, key, &Credentials{Server: stub.server.URL, UserID: "user-1", Tokens: expiring("login", time.Hour)}); err != nil {
			t.Error(err)
		}
		return ""
	}
	RevokeStoredCredentials(context.Background(), dir, key, func(string) {})
	stored, err := ReadCredentials(file, key)
	if err != nil || stored == nil || stored.Tokens.RefreshToken != "login-refresh" {
		t.Fatalf("the new login was deleted by the logout: %+v %v", stored, err)
	}
	if !contains(stub.revokedTokens(), "old-refresh") {
		t.Fatalf("the logged-out set was not revoked: %v", stub.revokedTokens())
	}

	stub.tokenHook = nil
	RevokeStoredCredentials(context.Background(), dir, key, func(string) {})
	if stored, _ := ReadCredentials(file, key); stored != nil {
		t.Fatalf("an undisturbed logout left the file: %+v", stored)
	}
}

// 锁外的读也排在写之后：Windows 上打开着的文件不许别人改名覆盖，不排队会让另一个进程此刻的写回失败
func TestReloadWaitsForAWriterHoldingTheLock(t *testing.T) {
	stub := newOAuthStub(t)
	key := testKey(t)
	dir := t.TempDir()
	identity := New(Options{ProfileDir: dir, DataKey: key, ServerURL: stub.server.URL, UserID: "user-1", Log: func(string) {}})
	file := filepath.Join(dir, CredentialsFile)
	held := holdCredentialsLock(t, dir)
	done := make(chan error, 1)
	go func() { done <- identity.Reload() }()
	stillWaiting(t, done, "the reload")
	if err := writeCredentials(file, key, &Credentials{Server: stub.server.URL, UserID: "user-1", Tokens: expiring("login", time.Hour)}); err != nil {
		t.Fatal(err)
	}
	held.Release()
	if err := received(t, done, "the reload"); err != nil {
		t.Fatal(err)
	}
	if token, _ := identity.AccessToken(context.Background()); token != "login-access" {
		t.Fatalf("reload read the file before the writer finished: %q", token)
	}
}

// 宿主交来的凭据写不进凭据文件：内存里照样换上（这次运行能用），但要报错，宿主据此保留自己那份副本
func TestAdoptReportsCredentialsItCouldNotPersist(t *testing.T) {
	key := testKey(t)
	dir := t.TempDir()
	// 凭据文件的位置被一个非空目录占着：rename 覆盖不了它
	blocked := filepath.Join(dir, CredentialsFile)
	if err := os.MkdirAll(filepath.Join(blocked, "keep"), 0o700); err != nil {
		t.Fatal(err)
	}
	identity := New(Options{ProfileDir: dir, DataKey: key, ServerURL: "https://server.invalid", UserID: "user-1", Log: func(string) {}})
	if err := identity.Adopt(&Credentials{Server: "https://server.invalid", UserID: "user-1", Tokens: expiring("handoff", time.Hour)}); err == nil {
		t.Fatal("a handoff that never reached the disk was reported as saved")
	}
	if !identity.HasTokens() {
		t.Fatal("the handed-over tokens should still be usable in memory")
	}
	// 能写的时候照常成功，文件里就是这套
	if err := os.RemoveAll(blocked); err != nil {
		t.Fatal(err)
	}
	if err := identity.Adopt(&Credentials{Server: "https://server.invalid", UserID: "user-1", Tokens: expiring("handoff", time.Hour)}); err != nil {
		t.Fatal(err)
	}
	stored, err := ReadCredentials(blocked, key)
	if err != nil || stored == nil || stored.Tokens.RefreshToken != "handoff-refresh" {
		t.Fatalf("read back: %+v %v", stored, err)
	}
}
