// [INPUT]: 依赖真实 login/logout 命令、严格发现与 HTTPS 替身及凭据存储。
// [OUTPUT]: 验证发现阶段拒绝不可信证书，可信证书完成授权、兑换、续期与撤销。
// [POS]: 自签名服务器的完整认证回归；只写临时 profile。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package main

import (
	"context"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/identity"
	"github.com/chaitin/MonkeyAI/runtime/internal/serverhttp"
)

func TestLoginRequiresTrustedCertificateBeforeBrowserAuthorization(t *testing.T) {
	s := newStub(t, true)
	profile := t.TempDir()
	c := run(t, login, "--server", s.server.URL, "--no-browser", "--lang", "en-US")
	c.write(t, map[string]any{"type": "init"})
	if event := c.event(t); event["reason"] != "certificate_untrusted" {
		t.Fatalf("expected certificate-specific failure before browser authorization: %v", event)
	}
	if c.exit(t) != 1 {
		t.Fatal("strict login must fail")
	}

	// 模拟已有可信根；命令追加产品 CA 时必须保留它。
	base := http.DefaultTransport
	trusted := s.server.Client().Transport.(*http.Transport).Clone()
	http.DefaultTransport = trusted
	defer func() { trusted.CloseIdleConnections(); http.DefaultTransport = base }()
	c = run(t, login, "--server", s.server.URL, "--no-browser", "--lang", "en-US")
	c.write(t, map[string]any{"type": "init"})
	page := browse(t, c.event(t)["url"].(string), s.server.Client())
	if !strings.Contains(page, "Authorization complete") {
		t.Fatal("trusted browser authorization did not complete")
	}
	if event := c.event(t); event["event"] != "user" {
		t.Fatalf("trusted login did not obtain the user: %v", event)
	}
	c.write(t, map[string]any{"type": "save", "profileDir": profile, "dataKey": encodedKey()})
	if event := c.event(t); event["event"] != "done" || c.exit(t) != 0 {
		t.Fatalf("trusted login did not complete: %v", event)
	}
	stored, err := identity.ReadCredentials(filepath.Join(profile, identity.CredentialsFile), dataKey)
	if err != nil || stored == nil || stored.Tokens == nil {
		t.Fatalf("missing encrypted credentials: %v", err)
	}
	endpoints := identity.Endpoints{Token: s.server.URL + "/oauth/token"}

	restore, err := serverhttp.Install(s.server.URL)
	if err != nil {
		t.Fatal(err)
	}
	_, err = identity.RefreshTokens(context.Background(), endpoints, stored.Tokens.RefreshToken)
	restore()
	if err != nil {
		t.Fatalf("trusted refresh failed: %v", err)
	}

	c = run(t, logout, "--server", s.server.URL, "--profile-dir", profile)
	c.write(t, map[string]any{"type": "init", "dataKey": encodedKey()})
	if event := c.event(t); event["event"] != "done" || c.exit(t) != 0 {
		t.Fatalf("trusted logout failed: %v", event)
	}
	if len(s.revokedTokens()) != 2 {
		t.Fatalf("logout did not revoke both tokens: %v", s.revokedTokens())
	}
	if _, err := os.Stat(filepath.Join(profile, identity.CredentialsFile)); !os.IsNotExist(err) {
		t.Fatal("logout did not remove credentials")
	}
}
