// [INPUT]: 依赖 discovery.go 的 OAuth 端点、client 归属、Desktop 权限，以及 HTTP 和 token 类型。
// [OUTPUT]: 按实际 client 兑换、刷新和撤销 token；登录兑换仅记录已知权限，不记录凭据；证书失败返回 certificate_untrusted。
// [POS]: identity 的 OAuth 凭据传输层；独立凭据不跨源或跟随重定向，错误只保留已归一化的代码。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package identity

import (
	"context"
	"crypto/tls"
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

// OAuthError 表示登录与 token 流程失败；Code 用于跨进程返回，不保留服务端任意描述。
type OAuthError struct {
	Code    string
	Message string
}

func (e *OAuthError) Error() string { return e.Message }

// 证书校验失败返回独立原因码，宿主提示检查服务器证书。
func networkError(err error, message string) *OAuthError {
	var certificate *tls.CertificateVerificationError
	if errors.As(err, &certificate) {
		return &OAuthError{Code: "certificate_untrusted", Message: "server certificate verification failed"}
	}
	return &OAuthError{Code: "network_error", Message: message}
}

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
	if !validClient(endpoints.ClientID) {
		return nil, errCredentialClient
	}
	form := url.Values{"grant_type": {"refresh_token"}, "client_id": {oauthClient(endpoints.ClientID)}, "refresh_token": {refreshToken}}
	if endpoints.ClientID == RuntimeClientID {
		if !deviceURL(endpoints.ServerURL, endpoints.Token, false) {
			return nil, deviceOAuthError("invalid_device_endpoint")
		}
		body, err := deviceJSON(ctx, endpoints.Token, form, "")
		if err != nil {
			return nil, err
		}
		return parseOAuthTokens(body)
	}
	return tokenRequest(ctx, endpoints.Token, form, nil)
}

// tokenRequest 向 token 端点换一套 token；登录调用方可记录已知权限，服务端原文不进日志。
func tokenRequest(ctx context.Context, endpoint string, form url.Values, log func(string)) (*TokenSet, error) {
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, strings.NewReader(form.Encode()))
	if err != nil {
		return nil, &OAuthError{Code: "network_error", Message: err.Error()}
	}
	request.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	request.Header.Set("Accept", "application/json")
	response, err := httpClient.Do(request)
	if err != nil {
		return nil, networkError(err, "token endpoint unreachable")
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
	tokens, err := parseOAuthTokens(body)
	if err != nil {
		return nil, err
	}
	if log != nil {
		state, scope := "omitted", ""
		if raw, present := body["scope"]; present {
			state = "invalid"
			if value, ok := raw.(string); ok {
				state, scope = "returned", desktopScope(strings.Fields(value))
			}
		}
		log(fmt.Sprintf("oauth login token: scope=%s granted_desktop_scope=%q", state, scope))
	}
	return tokens, nil
}

func parseOAuthTokens(body map[string]any) (*TokenSet, error) {
	access, ok1 := body["access_token"].(string)
	refresh, ok2 := body["refresh_token"].(string)
	if !ok1 || !ok2 || access == "" || refresh == "" {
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
	if !validClient(endpoints.ClientID) || endpoints.ClientID == RuntimeClientID && !deviceURL(endpoints.ServerURL, endpoints.Revoke, false) {
		return
	}
	form := url.Values{"token": {token}, "client_id": {oauthClient(endpoints.ClientID)}}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoints.Revoke, strings.NewReader(form.Encode()))
	if err != nil {
		return
	}
	request.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	client := *httpClient
	if endpoints.ClientID == RuntimeClientID {
		client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
		client.Jar = nil
	}
	response, err := client.Do(request)
	if err != nil {
		return
	}
	response.Body.Close()
}

func revokeTokens(ctx context.Context, endpoints Endpoints, tokens *TokenSet) {
	RevokeToken(ctx, endpoints, tokens.RefreshToken)
	RevokeToken(ctx, endpoints, tokens.AccessToken)
}
