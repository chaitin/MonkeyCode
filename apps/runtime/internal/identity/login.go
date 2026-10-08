package identity

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"html"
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

// authorizeURL 拼授权地址；查询参数与 main/oauth.ts 一致。
func authorizeURL(endpoint, redirectURI, challenge, state string) (string, error) {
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
	User      *AuthUser
	server    string
	tokens    *TokenSet
	endpoints Endpoints
	log       func(string)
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
	endpoints := DiscoverEndpoints(ctx, server)
	if ctx.Err() != nil {
		return nil, causeOf(ctx)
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
	authorize, err := authorizeURL(endpoints.Authorize, redirectURI, challenge, state)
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
		sendHTML(w, http.StatusOK, pages.success())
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
	tokens, err := tokenRequest(ctx, endpoints.Token, url.Values{"grant_type": {"authorization_code"}, "client_id": {ClientID}, "redirect_uri": {redirectURI}, "code": {result.code}, "code_verifier": {verifier}})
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
	next := &Credentials{Server: s.server, UserID: s.User.ID, Tokens: s.tokens}
	// 读旧文件和写新文件在凭据锁里一起做：读完之后 serve 才建的网关密钥、才续出的 token 不会被这次写盖掉而不自知
	release := lockCredentials(profileDir, s.log)
	previous, readErr := ReadCredentials(file, dataKey)
	if readErr != nil {
		s.log("previous credentials unreadable; replacing them")
	}
	var replaced *TokenSet
	if previous != nil && previous.Server == s.server {
		// 同一台服务器、同一个用户的网关密钥保留（与 Identity.Adopt 一致）；别的用户留下的密钥不能接着用
		if previous.UserID == "" || previous.UserID == s.User.ID {
			next.GatewayKey = previous.GatewayKey
		} else {
			s.log("profile holds another user's gateway key; dropping it")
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
	w.WriteHeader(status)
	_, _ = w.Write([]byte(body))
}

// 浏览器里 OAuth 回调落地页（与 main/oauth-page.ts 一致）：只说一件事，一行状态加一行说明。

type loginPageText struct {
	lang         string
	successTitle string
	successBody  string
	errorTitle   string
	errorBody    func(reason string) string
}

func loginPages(lang string) loginPageText {
	if lang == "en-US" {
		return loginPageText{lang: lang, successTitle: "Signed in", successBody: "You can close this tab and return to MonkeyAI.", errorTitle: "Sign-in failed", errorBody: func(reason string) string { return reason + ". Return to MonkeyAI and try again." }}
	}
	return loginPageText{lang: "zh-CN", successTitle: "登录成功", successBody: "现在可以关闭这个页面，回到 MonkeyAI 继续。", errorTitle: "登录失败", errorBody: func(reason string) string { return reason + "。请回到 MonkeyAI 重新登录。" }}
}

const (
	iconSuccess = `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="12" fill="#22c55e"/><path d="M7 12.4l3.3 3.3L17 9.2" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`
	iconError   = `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="12" fill="#ef4444"/><path d="M12 7v6.5" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round"/><circle cx="12" cy="17" r="1.4" fill="#fff"/></svg>`
)

func (p loginPageText) success() string { return p.render(iconSuccess, p.successTitle, p.successBody) }

func (p loginPageText) failure(reason string) string {
	return p.render(iconError, p.errorTitle, p.errorBody(reason))
}

func (p loginPageText) render(icon, title, body string) string {
	return `<!doctype html>
<html lang="` + p.lang + `">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>` + html.EscapeString(title) + ` · MonkeyAI</title>
<style>
  :root{--bg:#fff;--fg:#18181b;--muted:#71717a}
  @media(prefers-color-scheme:dark){:root{--bg:#0a0a0a;--fg:#fafafa;--muted:#a1a1aa}}
  html,body{height:100%;margin:0}
  body{display:grid;place-items:center;background:var(--bg);color:var(--fg);font:15px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;-webkit-font-smoothing:antialiased}
  main{max-width:380px;padding:32px 24px 64px;text-align:center}
  h1{display:inline-flex;align-items:center;gap:10px;margin:0;font-size:22px;font-weight:600;letter-spacing:-.01em}
  h1 svg{width:22px;height:22px;flex:none}
  p{margin:10px 0 0;color:var(--muted)}
</style>
</head>
<body>
  <main>
    <h1>` + icon + `<span>` + html.EscapeString(title) + `</span></h1>
    <p>` + html.EscapeString(body) + `</p>
  </main>
</body>
</html>`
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
