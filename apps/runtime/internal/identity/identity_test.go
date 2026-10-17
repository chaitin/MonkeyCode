// [INPUT]: 依赖加密凭据文件与 identity 的登录重读入口。
// [OUTPUT]: 验证用户归属、跨服务器拒绝和并发登录后的凭据采用。
// [POS]: identity 的凭据持久化与运行中重读回归。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package identity

import (
	"context"
	"crypto/rand"
	"path/filepath"
	"testing"
	"time"
)

func testKey(t *testing.T) []byte {
	t.Helper()
	key := make([]byte, 32)
	if _, err := rand.Read(key); err != nil {
		t.Fatal(err)
	}
	return key
}

func freshTokens(label string) *TokenSet {
	return &TokenSet{AccessToken: label + "-access", RefreshToken: label + "-refresh", ExpiresAt: time.Now().Add(time.Hour).UTC().Format(time.RFC3339Nano)}
}

func TestCredentialsFileKeepsUserID(t *testing.T) {
	key := testKey(t)
	file := filepath.Join(t.TempDir(), CredentialsFile)
	if err := writeCredentials(file, key, &Credentials{Server: "https://server.invalid", UserID: "user-1", Tokens: freshTokens("a")}); err != nil {
		t.Fatal(err)
	}
	stored, err := ReadCredentials(file, key)
	if err != nil || stored == nil {
		t.Fatalf("read: %v %v", stored, err)
	}
	if stored.UserID != "user-1" || stored.Server != "https://server.invalid" || stored.Tokens == nil || stored.Tokens.AccessToken != "a-access" {
		t.Fatalf("round trip lost fields: %+v", stored)
	}
}

// login 子命令替这个账号写了凭据文件之后，正在跑的 serve 要么被宿主叫去重读（Reload），要么在下次要 token 时自己采用
func TestReloadAdoptsCredentialsWrittenByLogin(t *testing.T) {
	key := testKey(t)
	dir := t.TempDir()
	identity := New(Options{ProfileDir: dir, DataKey: key, ServerURL: "https://server.invalid", UserID: "user-1", Log: func(string) {}})
	if err := identity.Reload(); err == nil {
		t.Fatal("reload without a file must fail")
	}
	file := filepath.Join(dir, CredentialsFile)
	// 别的服务器、别的用户的文件都不能用
	if err := writeCredentials(file, key, &Credentials{Server: "https://other.invalid", UserID: "user-1", Tokens: freshTokens("other")}); err != nil {
		t.Fatal(err)
	}
	if err := identity.Reload(); err == nil || identity.HasTokens() {
		t.Fatalf("another server's credentials were adopted: %v", err)
	}
	if err := writeCredentials(file, key, &Credentials{Server: "https://server.invalid", UserID: "user-2", Tokens: freshTokens("stranger")}); err != nil {
		t.Fatal(err)
	}
	if err := identity.Reload(); err == nil || identity.HasTokens() {
		t.Fatalf("another user's credentials were adopted: %v", err)
	}
	if err := writeCredentials(file, key, &Credentials{Server: "https://server.invalid", UserID: "user-1", Tokens: freshTokens("mine"), GatewayKey: &GatewayKey{ID: "key-1", APIKey: "secret"}}); err != nil {
		t.Fatal(err)
	}
	if err := identity.Reload(); err != nil {
		t.Fatalf("reload: %v", err)
	}
	if !identity.HasTokens() || identity.Key() == nil || identity.Key().ID != "key-1" {
		t.Fatal("reload did not adopt the tokens and the gateway key")
	}
	token, err := identity.AccessToken(context.Background())
	if err != nil || token != "mine-access" {
		t.Fatalf("access token after reload: %q %v", token, err)
	}
}

func TestAccessTokenAdoptsTheFileWhenNoTokensAreHeld(t *testing.T) {
	key := testKey(t)
	dir := t.TempDir()
	identity := New(Options{ProfileDir: dir, DataKey: key, ServerURL: "https://server.invalid", UserID: "user-1", Log: func(string) {}})
	if token, err := identity.AccessToken(context.Background()); err != nil || token != "" {
		t.Fatalf("no credentials yet: %q %v", token, err)
	}
	file := filepath.Join(dir, CredentialsFile)
	if err := writeCredentials(file, key, &Credentials{Server: "https://server.invalid", UserID: "user-1", Tokens: freshTokens("late")}); err != nil {
		t.Fatal(err)
	}
	token, err := identity.AccessToken(context.Background())
	if err != nil || token != "late-access" {
		t.Fatalf("the file written by a login was not adopted: %q %v", token, err)
	}
	if !identity.HasTokens() {
		t.Fatal("adopted tokens are not held")
	}
}
