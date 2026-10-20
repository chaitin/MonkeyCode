// [INPUT]: 依赖真实凭据信封、设备授权替身和实际 OAuth client 归属检查。
// [OUTPUT]: 验证跨 client 拒绝、旧文件兼容、授权族更换和写入失败清理。
// [POS]: 独立授权与 Desktop 凭据隔离回归，不修改用户真实 profile。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package identity

import (
	"bytes"
	"context"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
)

func TestDesktopCannotReadOverwriteOrDeleteRuntimeCredentials(t *testing.T) {
	f := newDeviceAuthFixture(t)
	session, err := f.authorize(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	directory, key := t.TempDir(), testKey(t)
	if err := session.Save(directory, key); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(directory, CredentialsFile)
	before, _ := os.ReadFile(path)
	identity := New(Options{ProfileDir: directory, DataKey: key, ServerURL: f.server.URL, UserID: f.userID})
	if identity.HasTokens() {
		t.Fatal("Desktop adopted the runtime grant")
	}
	if token, _ := identity.AccessToken(t.Context()); token != "" {
		t.Fatal("Desktop returned a runtime token")
	}
	if err := identity.Reload(); err == nil {
		t.Fatal("Desktop reloaded runtime credentials")
	}
	if err := identity.Adopt(&Credentials{Server: f.server.URL, UserID: f.userID, Tokens: freshTokens("desktop")}); !errors.Is(err, errCredentialClient) {
		t.Fatal("Desktop overwrote the runtime file", err)
	}
	identity.SetKey(&GatewayKey{ID: "wrong-client-key", APIKey: "secret"})
	identity.Logout(t.Context())
	desktop := &Session{server: f.server.URL, User: session.User, tokens: freshTokens("desktop"), log: func(string) {}}
	if err := desktop.Save(directory, key); err == nil {
		t.Fatal("Desktop login replaced runtime credentials")
	}
	after, err := os.ReadFile(path)
	if err != nil || !bytes.Equal(before, after) || f.count("/oauth/revoke") != 0 {
		t.Fatal("cross-client operations changed stored runtime credentials", err)
	}
}

func TestRuntimeLoginDoesNotReplaceDesktopOrUnknownClientCredentials(t *testing.T) {
	for _, client := range []string{"", "other-client", "wrong-data-key"} {
		t.Run("client-"+client, func(t *testing.T) {
			f := newDeviceAuthFixture(t)
			session, err := f.authorize(t.Context())
			if err != nil {
				t.Fatal(err)
			}
			directory, key := t.TempDir(), testKey(t)
			path := filepath.Join(directory, CredentialsFile)
			storedClient := client
			if client == "wrong-data-key" {
				storedClient = ClientID
			}
			if err := writeCredentials(path, key, &Credentials{Server: f.server.URL, UserID: f.userID, ClientID: storedClient, Tokens: freshTokens("existing")}); err != nil {
				t.Fatal(err)
			}
			before, _ := os.ReadFile(path)
			if client == "wrong-data-key" {
				key = testKey(t)
			}
			if err := session.Save(directory, key); err == nil {
				t.Fatal("runtime login overwrote another client")
			}
			session.Discard()
			after, err := os.ReadFile(path)
			if err != nil || !bytes.Equal(before, after) || f.count("/oauth/revoke") != 2 {
				t.Fatal("failed save did not preserve the old file and discard the new grant", err)
			}
		})
	}
}

func TestRuntimeReauthorizationDoesNotReuseGatewayKeyFromPreviousGrant(t *testing.T) {
	f := newDeviceAuthFixture(t)
	first, err := f.authorize(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	directory, key := t.TempDir(), testKey(t)
	if err := first.Save(directory, key); err != nil {
		t.Fatal(err)
	}
	identity := New(Options{ProfileDir: directory, DataKey: key, ServerURL: f.server.URL, UserID: f.userID, ClientID: RuntimeClientID})
	identity.SetKey(&GatewayKey{ID: "old-grant-key", APIKey: "old-key-secret"})
	f.mu.Lock()
	f.grantID = uuid.NewString()
	f.accessToken = "new-access-secret"
	f.refreshToken = "new-refresh-secret"
	f.mu.Unlock()
	second, err := f.authorize(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	if err := second.Save(directory, key); err != nil {
		t.Fatal(err)
	}
	if err := identity.Reload(); err != nil {
		t.Fatal(err)
	}
	if identity.Key() != nil {
		t.Fatal("new runtime authorization retained the previous grant's gateway key")
	}
	if token, err := identity.AccessToken(t.Context()); err != nil || token != "new-access-secret" {
		t.Fatal("reauthorization was not adopted", err)
	}
	if f.count("/oauth/revoke") != 2 {
		t.Fatal("old authorization tokens were not revoked")
	}
}

func TestDeviceAuthorizationSaveFailureIsNotSuccessAndCanDiscardTokens(t *testing.T) {
	f := newDeviceAuthFixture(t)
	session, err := f.authorize(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	directory, key := t.TempDir(), testKey(t)
	if err := os.MkdirAll(filepath.Join(directory, CredentialsFile, "keep"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := session.Save(directory, key); err == nil {
		t.Fatal("unpersisted device authorization reported success")
	}
	session.Discard()
	if f.count("/oauth/revoke") != 2 {
		t.Fatal("failed save left the new tokens unowned")
	}
}

func TestDeviceAuthorizationExpiresBeforeFirstPoll(t *testing.T) {
	f := newDeviceAuthFixture(t)
	f.mutate = func(path string, value map[string]any) {
		if path == "/oauth/device/authorization" {
			value["expires_in"] = 1
		}
	}
	_, err := AuthorizeDevice(context.Background(), f.options)
	var failure *OAuthError
	if !errors.As(err, &failure) || failure.Code != "expired_token" || f.count("/oauth/token") != 0 {
		t.Fatal("expired device code was still polled", err)
	}
}

func TestDeviceCredentialSaveDoesNotBypassAnUnavailableLock(t *testing.T) {
	f := newDeviceAuthFixture(t)
	session, err := f.authorize(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	directory, key := t.TempDir(), testKey(t)
	if err := os.Mkdir(filepath.Join(directory, CredentialsLockFile), 0700); err != nil {
		t.Fatal(err)
	}
	var failure *OAuthError
	if err := session.Save(directory, key); !errors.As(err, &failure) || failure.Code != "credentials_lock_failed" {
		t.Fatal("save bypassed the credential lock", err)
	}
	if _, err := os.Stat(filepath.Join(directory, CredentialsFile)); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("unlocked save wrote a credential file", err)
	}
	session.Discard()
	if f.count("/oauth/revoke") != 2 {
		t.Fatal("failed locked save could not revoke the unused grant")
	}
}

func TestRuntimeLateGatewayReplyCannotAttachToNewAuthorization(t *testing.T) {
	f := newDeviceAuthFixture(t)
	first, err := f.authorize(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	directory, key := t.TempDir(), testKey(t)
	if err := first.Save(directory, key); err != nil {
		t.Fatal(err)
	}
	identity := New(Options{ProfileDir: directory, DataKey: key, ServerURL: f.server.URL, UserID: f.userID, ClientID: RuntimeClientID})
	f.mu.Lock()
	f.grantID = uuid.NewString()
	f.accessToken = "new-access-secret"
	f.refreshToken = "new-refresh-secret"
	f.mu.Unlock()
	next, err := f.authorize(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	if err := next.Save(directory, key); err != nil {
		t.Fatal(err)
	}
	identity.SetKey(&GatewayKey{ID: "old-request-reply", APIKey: "old-grant-secret"})
	stored, err := ReadCredentials(filepath.Join(directory, CredentialsFile), key)
	if err != nil || stored.GatewayKey != nil || stored.DeviceGrant.GrantID != next.DeviceAuthorization().GrantID || identity.Key() != nil {
		t.Fatal("a stale gateway reply crossed runtime authorization families", err)
	}
}

func TestRuntimeOAuthEndpointsRemainBoundToTheirServer(t *testing.T) {
	f := newDeviceAuthFixture(t)
	for _, address := range []string{"http://other.invalid/oauth/token", strings.Replace(f.server.URL, "http://", "http://user:secret@", 1) + "/oauth/token", f.server.URL + "/oauth/token#ignored", f.server.URL + "/oauth/token?secret=token"} {
		endpoints := Endpoints{ClientID: RuntimeClientID, ServerURL: f.server.URL, Token: address, Revoke: address}
		if _, err := RefreshTokens(t.Context(), endpoints, "refresh-secret"); err == nil {
			t.Fatal("untrusted runtime token endpoint accepted")
		}
		RevokeToken(t.Context(), endpoints, "refresh-secret")
	}
	if f.count("/oauth/token") != 0 || f.count("/oauth/revoke") != 0 {
		t.Fatal("invalid endpoint received credentials")
	}
}

func TestRuntimeRefreshCannotOverwriteAConcurrentNewGrant(t *testing.T) {
	f := newDeviceAuthFixture(t)
	session, err := f.authorize(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	directory, key := t.TempDir(), testKey(t)
	if err := session.Save(directory, key); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(directory, CredentialsFile)
	stored, err := ReadCredentials(path, key)
	if err != nil {
		t.Fatal(err)
	}
	stored.Tokens = expiring("old-grant", time.Minute)
	stored.GatewayKey = &GatewayKey{ID: "old-grant-key", APIKey: "old-key-secret"}
	if err := writeCredentials(path, key, stored); err != nil {
		t.Fatal(err)
	}
	identity := New(Options{ProfileDir: directory, DataKey: key, ServerURL: f.server.URL, UserID: f.userID, ClientID: RuntimeClientID})
	newGrant := copyGrant(stored.DeviceGrant)
	newGrant.GrantID = uuid.NewString()
	f.intercept = func(w http.ResponseWriter, request *http.Request) bool {
		if request.URL.Path == "/oauth/token" {
			_ = request.ParseForm()
			if request.PostForm.Get("grant_type") == "refresh_token" {
				if err := writeCredentials(path, key, &Credentials{Server: f.server.URL, UserID: f.userID, ClientID: RuntimeClientID, DeviceGrant: newGrant, Tokens: freshTokens("concurrent-login")}); err != nil {
					t.Error(err)
				}
			}
		}
		return false
	}
	token, err := identity.AccessToken(t.Context())
	if err != nil || token != "concurrent-login-access" || identity.Key() != nil {
		t.Fatal("refresh crossed runtime authorization families", err)
	}
	after, err := ReadCredentials(path, key)
	if err != nil || after.DeviceGrant.GrantID != newGrant.GrantID || after.GatewayKey != nil || after.ClientID != RuntimeClientID {
		t.Fatal("refresh overwrote the new authorization", err)
	}
	deadline := time.Now().Add(time.Second)
	for f.count("/oauth/revoke") < 2 && time.Now().Before(deadline) {
		time.Sleep(time.Millisecond)
	}
	if f.count("/oauth/revoke") != 2 {
		t.Fatal("superseded refresh tokens were not revoked")
	}
}

func TestRuntimeRefreshDiscardsTokensWhenCredentialClientChanges(t *testing.T) {
	f := newDeviceAuthFixture(t)
	session, err := f.authorize(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	directory, key := t.TempDir(), testKey(t)
	if err := session.Save(directory, key); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(directory, CredentialsFile)
	stored, err := ReadCredentials(path, key)
	if err != nil {
		t.Fatal(err)
	}
	stored.Tokens = expiring("old-runtime", time.Minute)
	if err := writeCredentials(path, key, stored); err != nil {
		t.Fatal(err)
	}
	identity := New(Options{ProfileDir: directory, DataKey: key, ServerURL: f.server.URL, UserID: f.userID, ClientID: RuntimeClientID})
	f.intercept = func(_ http.ResponseWriter, request *http.Request) bool {
		if request.URL.Path == "/oauth/token" {
			if err := writeCredentials(path, key, &Credentials{Server: f.server.URL, UserID: f.userID, ClientID: ClientID, Tokens: freshTokens("desktop")}); err != nil {
				t.Error(err)
			}
		}
		return false
	}
	if token, _ := identity.AccessToken(t.Context()); token != "" {
		t.Fatal("unowned refresh token was returned")
	}
	after, err := ReadCredentials(path, key)
	if err != nil || after.ClientID != ClientID || after.Tokens.AccessToken != "desktop-access" {
		t.Fatal("refresh replaced the foreign client's file", err)
	}
	deadline := time.Now().Add(time.Second)
	for f.count("/oauth/revoke") < 2 && time.Now().Before(deadline) {
		time.Sleep(time.Millisecond)
	}
	if f.count("/oauth/revoke") != 2 {
		t.Fatal("unowned refreshed credentials were not revoked")
	}
}
