// [INPUT]: 依赖已选 server 的 OAuth 发现、HTTP 接口与 token 类型。
// [OUTPUT]: 提供 OAuth 端点与权限发现、token 兑换、刷新和撤销。
// [POS]: identity 的 OAuth 传输层；限制同源端点，错误只保留已归一化的代码。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package identity

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
)

// Endpoints 是登录、续期与撤销用到的 OAuth 端点；Scope 只用于新登录授权。
// Settled 表示服务器明确答复过。
type Endpoints struct {
	Authorize string
	Token     string
	Revoke    string
	Scope     string
	Settled   bool
}

// Desktop 同时承担执行端与控制端；只申请本版使用且服务端声明支持的权限。
var desktopOAuthScopes = [...]string{
	"device:bind", "device:connect", "device:manage", "device:publish",
	"files:read", "files:write", "resources:manage",
	"session:control", "session:read", "session:report",
}

func discoveredDesktopScope(value any) string {
	values, _ := value.([]any)
	supported := make(map[string]bool, len(values))
	for _, value := range values {
		if scope, ok := value.(string); ok {
			supported[scope] = true
		}
	}
	var requested []string
	for _, scope := range desktopOAuthScopes {
		if supported[scope] {
			requested = append(requested, scope)
		}
	}
	return strings.Join(requested, " ")
}

// OAuthError 是 token 端点的失败，只留错误码。
type OAuthError struct {
	Code    string
	Message string
}

func (e *OAuthError) Error() string { return e.Message }

// 跨源的跳转不跟：token 端点的表单（授权码、code_verifier、refresh token）不能被 3xx 带到别的主机
var httpClient = &http.Client{Timeout: httpTimeout, CheckRedirect: sameOriginRedirect}

func sameOriginRedirect(request *http.Request, via []*http.Request) error {
	if len(via) >= 10 {
		return errors.New("stopped after 10 redirects")
	}
	if originOf(request.URL.String()) != originOf(via[0].URL.String()) {
		return http.ErrUseLastResponse
	}
	return nil
}

var oauthCodePattern = regexp.MustCompile(`^[a-z0-9_.-]{1,64}$`)

// oauthCode 只放行形如错误码的字符串：服务端给的任意文本不进 stdout 与日志。
func oauthCode(value string) string {
	if oauthCodePattern.MatchString(value) {
		return value
	}
	return "oauth_error"
}

// DiscoverEndpoints 同时发现端点与 Desktop 权限；旧服务器未声明权限时保留默认授权。
// 端点只接受同源地址，配错时退回约定路径。
func DiscoverEndpoints(ctx context.Context, serverURL string) Endpoints {
	fallback := Endpoints{Authorize: serverURL + "/oauth/authorize", Token: serverURL + "/oauth/token", Revoke: serverURL + "/oauth/revoke", Settled: true}
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, serverURL+"/.well-known/oauth-authorization-server", nil)
	if err != nil {
		return fallback
	}
	request.Header.Set("Accept", "application/json")
	response, err := httpClient.Do(request)
	if err != nil {
		fallback.Settled = false
		return fallback
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return fallback
	}
	var metadata map[string]any
	if err := json.NewDecoder(response.Body).Decode(&metadata); err != nil {
		return fallback
	}
	origin := originOf(serverURL)
	sameOrigin := func(value any) (string, bool) {
		s, ok := value.(string)
		if !ok {
			return "", false
		}
		parsed, err := url.Parse(s)
		if err != nil || parsed.Scheme == "" || parsed.Host == "" || originOf(s) != origin {
			return "", false
		}
		return s, true
	}
	token, ok := sameOrigin(metadata["token_endpoint"])
	if !ok {
		return fallback
	}
	out := Endpoints{Authorize: fallback.Authorize, Token: token, Revoke: fallback.Revoke, Settled: true}
	if revoke, ok := sameOrigin(metadata["revocation_endpoint"]); ok {
		out.Revoke = revoke
	}
	if authorize, ok := sameOrigin(metadata["authorization_endpoint"]); ok {
		out.Authorize = authorize
	}
	out.Scope = discoveredDesktopScope(metadata["scopes_supported"])
	return out
}

// originOf 是 scheme://host 的小写形式；默认端口视同没写，https://h:443 与 https://h 同源。
func originOf(value string) string {
	parsed, err := url.Parse(value)
	if err != nil {
		return ""
	}
	scheme := strings.ToLower(parsed.Scheme)
	host := strings.ToLower(parsed.Host)
	if (scheme == "https" && strings.HasSuffix(host, ":443")) || (scheme == "http" && strings.HasSuffix(host, ":80")) {
		host = host[:strings.LastIndex(host, ":")]
	}
	return scheme + "://" + host
}

// RefreshTokens 用 refresh token 换一套新 token。
func RefreshTokens(ctx context.Context, endpoints Endpoints, refreshToken string) (*TokenSet, error) {
	return tokenRequest(ctx, endpoints.Token, url.Values{"grant_type": {"refresh_token"}, "client_id": {ClientID}, "refresh_token": {refreshToken}})
}

// tokenRequest 向 token 端点换一套 token；失败只留错误码，服务端的错误描述不进日志。
func tokenRequest(ctx context.Context, endpoint string, form url.Values) (*TokenSet, error) {
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, strings.NewReader(form.Encode()))
	if err != nil {
		return nil, &OAuthError{Code: "network_error", Message: err.Error()}
	}
	request.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	request.Header.Set("Accept", "application/json")
	response, err := httpClient.Do(request)
	if err != nil {
		return nil, &OAuthError{Code: "network_error", Message: "token endpoint unreachable"}
	}
	defer response.Body.Close()
	var body map[string]any
	_ = json.NewDecoder(response.Body).Decode(&body)
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		code := fmt.Sprintf("http_%d", response.StatusCode)
		if raw, ok := body["error"].(string); ok && raw != "" {
			code = oauthCode(raw)
		}
		return nil, &OAuthError{Code: code, Message: fmt.Sprintf("token endpoint returned %d", response.StatusCode)}
	}
	access, ok1 := body["access_token"].(string)
	refresh, ok2 := body["refresh_token"].(string)
	if !ok1 || !ok2 {
		return nil, &OAuthError{Code: "invalid_token_response", Message: "token response is missing access_token or refresh_token"}
	}
	expiresIn := 1800.0
	if value, ok := body["expires_in"].(float64); ok && value > 0 {
		// 离谱的到期时间按十年算：溢出会让到期时刻落到过去，每次调用都去续期
		expiresIn = math.Min(value, 10*365*24*3600)
	}
	return &TokenSet{AccessToken: access, RefreshToken: refresh, ExpiresAt: time.Now().Add(time.Duration(expiresIn * float64(time.Second))).UTC().Format("2006-01-02T15:04:05.000Z")}, nil
}

// RevokeToken 撤销一个 token；失败不影响本地退出。
func RevokeToken(ctx context.Context, endpoints Endpoints, token string) {
	form := url.Values{"token": {token}, "client_id": {ClientID}}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoints.Revoke, strings.NewReader(form.Encode()))
	if err != nil {
		return
	}
	request.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	response, err := httpClient.Do(request)
	if err != nil {
		return
	}
	response.Body.Close()
}

func revokeTokens(ctx context.Context, endpoints Endpoints, tokens *TokenSet) {
	RevokeToken(ctx, endpoints, tokens.RefreshToken)
	RevokeToken(ctx, endpoints, tokens.AccessToken)
}
