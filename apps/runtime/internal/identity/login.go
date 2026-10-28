// [INPUT]: 依赖严格的 OAuth 登录发现、client 归属、凭据封装及回环 HTTP 服务。
// [OUTPUT]: 提供 PKCE 登录及两种授权共用的 Session 保存与撤销、LogoutStored。
// [POS]: 回环登录入口与凭据提交边界；发现失败不发起授权，设备授权复用 Session，跨 client 拒绝覆盖。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package identity

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
)

// 登录（docs/RUNTIME-ARCHITECTURE.md 第 7 节）：main/oauth.ts 的授权码 + PKCE 回环回调搬进 runtime，公开客户端仍是 monkeyai-desktop。
//
//  1. 在 127.0.0.1 随机端口监听 /oauth/callback
//  2. 把授权地址交给宿主（stdout）或自己打开系统浏览器
//  3. 服务端登录页完成后 302 回 loopback，带 code + state
//  4. POST token 端点用 code_verifier 换 token
//  5. GET {server}/api/v1/me 取用户
//
// token、数据密钥与 code_verifier 不进 stdout/stderr；失败只报错误码。

const (
	callbackPath = "/oauth/callback"
	// 与 desktop 的 main/oauth.ts 一致
	loginTimeout = 5 * time.Minute
)

// AuthUser 是登录后的用户，字段与 host-bridge 的 AuthUser 一致。
type AuthUser struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Email     string `json:"email,omitempty"`
	AvatarURL string `json:"avatarUrl,omitempty"`
}

// LoginOptions 配置一次登录。
type LoginOptions struct {
	ServerURL  string
	ProfileDir string
	DataKey    []byte
	// Authorize 收到授权地址：宿主模式打到 stdout，由 main 打开系统浏览器
	Authorize func(url string)
	// OpenBrowser 为真时 runtime 自己打开系统浏览器（独立运行）
	OpenBrowser bool
	// DesktopReturn 是宿主提供的固定打开地址；区分安装版和开发版，不携带授权数据。
	DesktopReturn string
	// Lang 决定浏览器落地页的语言：zh-CN（默认）或 en-US
	Lang string
	// ExpectUser 给出时，登录的必须是这个用户（重新登录同一账号）；不是就撤销新 token 并以 user_mismatch 失败
	ExpectUser string
	Log        func(line string)
}

func randomURLSafe(bytes int) (string, error) {
	buffer := make([]byte, bytes)
	if _, err := rand.Read(buffer); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(buffer), nil
}

// pkceChallenge 是 RFC 7636 的 S256：base64url(sha256(verifier))。
func pkceChallenge(verifier string) string {
	sum := sha256.Sum256([]byte(verifier))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

// authorizeURL 显式申请服务端支持的 Desktop 权限；空 scope 保留旧服务端默认授权。
func authorizeURL(endpoint, redirectURI, challenge, state, scope string) (string, error) {
	parsed, err := url.Parse(endpoint)
	if err != nil {
		return "", err
	}
	query := url.Values{
		"response_type":         {"code"},
		"client_id":             {ClientID},
		"redirect_uri":          {redirectURI},
		"code_challenge":        {challenge},
		"code_challenge_method": {"S256"},
		"state":                 {state},
	}
	if scope != "" {
		query.Set("scope", scope)
	}
	parsed.RawQuery = query.Encode()
	return parsed.String(), nil
}

// fetchMe 取当前用户；名字缺省用 id。
func fetchMe(ctx context.Context, serverURL, accessToken string) (*AuthUser, error) {
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, serverURL+"/api/v1/me", nil)
	if err != nil {
		return nil, &OAuthError{Code: "network_error", Message: err.Error()}
	}
	request.Header.Set("Authorization", "Bearer "+accessToken)
	request.Header.Set("Accept", "application/json")
	response, err := httpClient.Do(request)
	if err != nil {
		return nil, &OAuthError{Code: "network_error", Message: "user endpoint unreachable"}
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return nil, &OAuthError{Code: fmt.Sprintf("me_%d", response.StatusCode), Message: fmt.Sprintf("user endpoint returned %d", response.StatusCode)}
	}
	var body map[string]any
	if err := json.NewDecoder(response.Body).Decode(&body); err != nil {
		return nil, &OAuthError{Code: "invalid_user", Message: "user response is not JSON"}
	}
	return parseAuthUser(body)
}

func parseAuthUser(body map[string]any) (*AuthUser, error) {
	id, _ := body["id"].(string)
	if id == "" {
		return nil, &OAuthError{Code: "invalid_user", Message: "user response is missing id"}
	}
	user := &AuthUser{ID: id, Name: id}
	if name, ok := body["name"].(string); ok && name != "" {
		user.Name = name
	}
	if email, ok := body["email"].(string); ok && email != "" {
		user.Email = email
	}
	if avatar, ok := body["avatar_url"].(string); ok && avatar != "" {
		user.AvatarURL = avatar
	}
	return user, nil
}

// openBrowser 用系统默认浏览器打开地址。
func openBrowser(target string) error {
	var command *exec.Cmd
	switch runtime.GOOS {
	case "darwin":
		command = exec.Command("open", target)
	case "windows":
		command = exec.Command("rundll32", "url.dll,FileProtocolHandler", target)
	default:
		command = exec.Command("xdg-open", target)
	}
	return command.Start()
}

type callbackResult struct {
	code string
	err  error
}

// Session 是授权完成、还没落盘的登录结果：token 只在内存里，Save 落盘或 Discard 撤销。
// 宿主在知道登录的是谁之后才能定 profile 目录与数据密钥（新账号的目录按用户 ID 建），所以授权与落盘分开。
type Session struct {
	User        *AuthUser
	deviceGrant *DeviceGrant
	server      string
	tokens      *TokenSet
	endpoints   Endpoints
	log         func(string)
}

// Login 跑完整个授权码流程，把 token 封进 <profile>/credentials.enc.json，返回用户。
func Login(ctx context.Context, o LoginOptions) (*AuthUser, error) {
	if len(o.DataKey) != 32 {
		return nil, &OAuthError{Code: "missing_data_key", Message: "data key must be 32 bytes"}
	}
	session, err := Authorize(ctx, o)
	if err != nil {
		return nil, err
	}
	if err := session.Save(o.ProfileDir, o.DataKey); err != nil {
		session.Discard()
		return nil, err
	}
	return session.User, nil
}

// Authorize 跑授权码流程到拿到用户为止；ProfileDir 与 DataKey 不用。
func Authorize(ctx context.Context, o LoginOptions) (*Session, error) {
	if o.DesktopReturn != "" && !validDesktopReturn(o.DesktopReturn) {
		return nil, &OAuthError{Code: "invalid_desktop_return", Message: "unsupported desktop return URL"}
	}
	server, err := NormalizeServerURL(o.ServerURL)
	if err != nil {
		return nil, &OAuthError{Code: "invalid_server", Message: err.Error()}
	}
	log := o.Log
	if log == nil {
		log = func(string) {}
	}
	ctx, cancel := context.WithTimeoutCause(ctx, loginTimeout, &OAuthError{Code: "timeout", Message: "login timed out"})
	defer cancel()
	endpoints, err := discoverLoginEndpoints(ctx, server, log)
	if err != nil {
		return nil, err
	}
	state, err := randomURLSafe(32)
	if err != nil {
		return nil, err
	}
	verifier, err := randomURLSafe(32)
	if err != nil {
		return nil, err
	}
	challenge := pkceChallenge(verifier)
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return nil, &OAuthError{Code: "listen_failed", Message: "cannot listen on loopback"}
	}
	port := listener.Addr().(*net.TCPAddr).Port
	redirectURI := fmt.Sprintf("http://127.0.0.1:%d%s", port, callbackPath)
	authorize, err := authorizeURL(endpoints.Authorize, redirectURI, challenge, state, endpoints.Scope)
	if err != nil {
		listener.Close()
		return nil, &OAuthError{Code: "invalid_authorize_endpoint", Message: err.Error()}
	}
	results := make(chan callbackResult, 1)
	var once sync.Once
	finish := func(result callbackResult) { once.Do(func() { results <- result }) }
	pages := loginPages(o.Lang)
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Connection", "close")
		if r.URL.Path != callbackPath {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		query := r.URL.Query()
		if query.Get("state") != state {
			// 不是这次登录的回调（本机其他进程或旧标签页的请求）：只回错误页，继续等待正确的回调
			sendHTML(w, http.StatusBadRequest, pages.failure("state mismatch"))
			return
		}
		if raw := query.Get("error"); raw != "" {
			code := oauthCode(raw)
			description := query.Get("error_description")
			if description == "" {
				description = code
			}
			sendHTML(w, http.StatusBadRequest, pages.failure(description))
			finish(callbackResult{err: &OAuthError{Code: code, Message: "authorization was refused"}})
			return
		}
		code := query.Get("code")
		if code == "" {
			sendHTML(w, http.StatusBadRequest, pages.failure("missing authorization code"))
			finish(callbackResult{err: &OAuthError{Code: "missing_code", Message: "callback has no authorization code"}})
			return
		}
		sendHTML(w, http.StatusOK, pages.success(o.DesktopReturn))
		finish(callbackResult{code: code})
	})
	httpServer := &http.Server{Handler: handler, ReadHeaderTimeout: 10 * time.Second}
	go func() {
		if err := httpServer.Serve(listener); err != nil && !errors.Is(err, http.ErrServerClosed) {
			finish(callbackResult{err: &OAuthError{Code: "listen_failed", Message: "loopback server failed"}})
		}
	}()
	defer func() {
		shutdownCtx, cancelShutdown := context.WithTimeout(context.Background(), time.Second)
		defer cancelShutdown()
		_ = httpServer.Shutdown(shutdownCtx)
	}()
	if o.Authorize != nil {
		o.Authorize(authorize)
	}
	if o.OpenBrowser {
		if err := openBrowser(authorize); err != nil {
			// 地址已经交出去了，打不开浏览器只记一笔，用户可以自己打开
			log("cannot open the system browser: " + err.Error())
		}
	}
	var result callbackResult
	select {
	case result = <-results:
	case <-ctx.Done():
		return nil, causeOf(ctx)
	}
	if result.err != nil {
		return nil, result.err
	}
	tokens, err := tokenRequest(ctx, endpoints.Token, url.Values{"grant_type": {"authorization_code"}, "client_id": {ClientID}, "redirect_uri": {redirectURI}, "code": {result.code}, "code_verifier": {verifier}}, log)
	if err != nil {
		if ctx.Err() != nil {
			return nil, causeOf(ctx)
		}
		return nil, err
	}
	// 拿到 token 之后的失败都要把它撤掉，不能留一套没人保管的凭据在服务端
	discard := func(failure error) (*Session, error) {
		revokeCtx, cancelRevoke := context.WithTimeout(context.Background(), httpTimeout)
		defer cancelRevoke()
		revokeTokens(revokeCtx, endpoints, tokens)
		return nil, failure
	}
	user, err := fetchMe(ctx, server, tokens.AccessToken)
	if err != nil {
		if ctx.Err() != nil {
			return discard(causeOf(ctx))
		}
		return discard(err)
	}
	if o.ExpectUser != "" && user.ID != o.ExpectUser {
		return discard(&OAuthError{Code: "user_mismatch", Message: "signed in as a different user"})
	}
	return &Session{User: user, server: server, tokens: tokens, endpoints: endpoints, log: log}, nil
}

// Discard 撤销这次登录拿到的 token：拿到 token 之后的失败不能留一套没人保管的凭据在服务端。
func (s *Session) Discard() {
	revokeCtx, cancelRevoke := context.WithTimeout(context.Background(), httpTimeout)
	defer cancelRevoke()
	revokeTokens(revokeCtx, s.endpoints, s.tokens)
}

// Save 把 token 封进 <profileDir>/credentials.enc.json；同一台服务器上同一个用户的网关密钥保留，被顶掉的 token 撤销。
func (s *Session) Save(profileDir string, dataKey []byte) error {
	if len(dataKey) != 32 {
		return &OAuthError{Code: "missing_data_key", Message: "data key must be 32 bytes"}
	}
	if profileDir == "" {
		return &OAuthError{Code: "missing_profile_dir", Message: "profile directory is required"}
	}
	if err := os.MkdirAll(profileDir, 0o700); err != nil {
		return &OAuthError{Code: "profile_dir_unavailable", Message: err.Error()}
	}
	file := filepath.Join(profileDir, CredentialsFile)
	next := &Credentials{Server: s.server, UserID: s.User.ID, Tokens: s.tokens, ClientID: oauthClient(s.endpoints.ClientID), DeviceGrant: copyGrant(s.deviceGrant)}
	// 读旧文件和写新文件在凭据锁里一起做：读完之后 serve 才建的网关密钥、才续出的 token 不会被这次写盖掉而不自知
	release, lockErr := lockCredentials(profileDir, s.log)
	if lockErr != nil {
		return &OAuthError{Code: "credentials_lock_failed", Message: "cannot lock credentials"}
	}
	previous, readErr := ReadCredentials(file, dataKey)
	if errors.Is(readErr, errCredentialClient) {
		release()
		return &OAuthError{Code: "credentials_client_mismatch", Message: "unsupported OAuth client in stored credentials"}
	}
	if readErr != nil {
		if oauthClient(s.endpoints.ClientID) == RuntimeClientID {
			release()
			return &OAuthError{Code: "credentials_read_failed", Message: "existing credentials cannot be read safely"}
		}
		s.log("previous credentials unreadable; replacing them")
	}
	if previous != nil && oauthClient(previous.ClientID) != oauthClient(next.ClientID) {
		release()
		return &OAuthError{Code: "credentials_client_mismatch", Message: "credentials belong to another OAuth client"}
	}
	var replaced *TokenSet
	if previous != nil && previous.Server == s.server {
		// 同一台服务器、同一个用户的网关密钥保留（与 Identity.Adopt 一致）；别的用户留下的密钥不能接着用
		if sameCredentialAuthority(previous, next) {
			next.GatewayKey = previous.GatewayKey
		} else {
			s.log("profile holds a gateway key from another authorization; dropping it")
		}
		if previous.Tokens != nil && previous.Tokens.RefreshToken != s.tokens.RefreshToken {
			replaced = previous.Tokens
		}
	}
	// 先落盘再撤销被顶掉的那套：撤销要走网络，写失败或中途被杀时文件里不能只剩已撤销的 token；撤销在锁外
	err := writeCredentials(file, dataKey, next)
	release()
	if err != nil {
		return &OAuthError{Code: "credentials_write_failed", Message: err.Error()}
	}
	if replaced != nil {
		// 顺手撤销，服务端不留孤儿；撤不掉也到期自失效
		revokeCtx, cancelRevoke := context.WithTimeout(context.Background(), httpTimeout)
		revokeTokens(revokeCtx, s.endpoints, replaced)
		cancelRevoke()
	}
	return nil
}

func causeOf(ctx context.Context) error {
	if cause := context.Cause(ctx); cause != nil {
		return cause
	}
	return ctx.Err()
}

func sendHTML(w http.ResponseWriter, status int, body string) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.WriteHeader(status)
	_, _ = w.Write([]byte(body))
}

// LogoutStored 由 logout 子命令调用：按文档顺序撤销并删掉凭据文件；server 给出时与文件里的不一致只记一笔。
func LogoutStored(ctx context.Context, profileDir, server string, dataKey []byte, log func(string)) {
	if server != "" {
		normalized, err := NormalizeServerURL(server)
		if err != nil {
			normalized = strings.TrimRight(server, "/")
		}
		if stored, err := readCredentialsLocked(profileDir, filepath.Join(profileDir, CredentialsFile), dataKey, log); err == nil && stored != nil && stored.Server != normalized {
			log("stored credentials belong to another server; revoking them anyway")
		}
	}
	RevokeStoredCredentials(ctx, profileDir, dataKey, log)
}

var _ = os.Remove
