// [INPUT]: 依赖所选 server 的 OAuth 元数据、同源 HTTP 客户端与登录取消信号。
// [OUTPUT]: 提供端点解析、传输重试及 Desktop 权限交集，包含服务端声明的云电脑读写权限。
// [POS]: identity 的端点与权限发现边界；登录拒绝静默降级，续期与撤销保留约定端点回退。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package identity

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

// Endpoints 是登录、续期与撤销用到的 OAuth 端点；Scope 只用于新登录授权。
// Settled 表示服务器明确答复过，供已有身份缓存端点。
type Endpoints struct {
	ClientID  string
	ServerURL string
	Authorize string
	Token     string
	Revoke    string
	Scope     string
	Settled   bool
}

const (
	loginDiscoveryAttempts = 3
	loginDiscoveryDelay    = 500 * time.Millisecond
	loginDiscoveryMaxDelay = 5 * time.Second
	// 与控制面读取同一发现文档时的预算一致。
	oauthDiscoveryLimit = 64 * 1024
)

// Desktop 同时承担执行端与控制端；只申请本版使用且服务端声明支持的权限。
var desktopOAuthScopes = [...]string{
	"device:bind", "device:connect", "device:manage", "device:publish",
	"environment:read", "environment:manage",
	"files:read", "files:write", "resources:manage",
	"session:control", "session:read", "session:report",
}

// desktopScope 也用于诊断日志；未知权限和服务端任意文本均不输出。
func desktopScope(values []string) string {
	supported := make(map[string]bool, len(values))
	for _, scope := range values {
		supported[scope] = true
	}
	var requested []string
	for _, scope := range desktopOAuthScopes {
		if supported[scope] {
			requested = append(requested, scope)
		}
	}
	return strings.Join(requested, " ")
}

type endpointDiscovery struct {
	endpoints  Endpoints
	status     int
	reason     string
	retryable  bool
	retryAfter time.Duration
}

// DiscoverEndpoints 为已有凭据保留原有回退；新登录必须使用 discoverLoginEndpoints。
func DiscoverEndpoints(ctx context.Context, serverURL string) Endpoints {
	return discoverEndpoints(ctx, serverURL).endpoints
}

func discoverEndpoints(ctx context.Context, serverURL string) endpointDiscovery {
	out := endpointDiscovery{endpoints: Endpoints{ServerURL: serverURL, Authorize: serverURL + "/oauth/authorize", Token: serverURL + "/oauth/token", Revoke: serverURL + "/oauth/revoke", Settled: true}}
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, serverURL+"/.well-known/oauth-authorization-server", nil)
	if err != nil {
		out.reason = "invalid_request"
		return out
	}
	request.Header.Set("Accept", "application/json")
	response, err := httpClient.Do(request)
	if err != nil {
		out.endpoints.Settled = false
		out.reason = networkError(err, "discovery endpoint unreachable").Code
		out.retryable = out.reason == "network_error"
		return out
	}
	defer response.Body.Close()
	out.status = response.StatusCode
	if response.StatusCode == http.StatusNotFound {
		// 跳转后的 404 不能作为旧服务端的证据；同源跳转返回有效文档时仍可解析。
		if response.Request.URL.String() != request.URL.String() {
			out.reason = "unexpected_redirect"
		}
		return out
	}
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		out.reason = "http_error"
		out.retryable = response.StatusCode == http.StatusRequestTimeout || response.StatusCode == http.StatusTooManyRequests || response.StatusCode >= 500
		out.retryAfter = discoveryRetryAfter(response.Header.Get("Retry-After"))
		return out
	}
	data, err := io.ReadAll(io.LimitReader(response.Body, oauthDiscoveryLimit+1))
	if err != nil {
		out.endpoints.Settled = false
		out.reason, out.retryable = "body_read_failed", true
		return out
	}
	if len(data) > oauthDiscoveryLimit {
		out.reason = "document_too_large"
		return out
	}
	var metadata map[string]any
	if err := json.Unmarshal(data, &metadata); err != nil {
		out.reason = "invalid_document"
		return out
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
		out.reason = "invalid_token_endpoint"
		return out
	}
	out.endpoints.Token = token
	for _, field := range []struct {
		name   string
		target *string
	}{{"authorization_endpoint", &out.endpoints.Authorize}, {"revocation_endpoint", &out.endpoints.Revoke}} {
		if value, present := metadata[field.name]; present {
			if endpoint, ok := sameOrigin(value); ok {
				*field.target = endpoint
			} else {
				out.reason = "invalid_" + field.name
			}
		}
	}
	if value, present := metadata["scopes_supported"]; present {
		values, ok := value.([]any)
		if !ok {
			out.reason = "invalid_scopes_supported"
		}
		var scopes []string
		for _, value := range values {
			if scope, ok := value.(string); ok && len(strings.Fields(scope)) == 1 && strings.TrimSpace(scope) == scope {
				scopes = append(scopes, scope)
			} else {
				out.reason = "invalid_scopes_supported"
			}
		}
		out.endpoints.Scope = desktopScope(scopes)
	}
	return out
}

// discoveryRetryAfter 超过自动等待预算时返回超限值，调用方停止重试，不提前重打限流接口。
func discoveryRetryAfter(value string) time.Duration {
	seconds, err := strconv.ParseUint(value, 10, 64)
	if err == nil || errors.Is(err, strconv.ErrRange) {
		if seconds > uint64(loginDiscoveryMaxDelay/time.Second) {
			return loginDiscoveryMaxDelay + time.Second
		}
		return time.Duration(seconds) * time.Second
	}
	if at, err := http.ParseTime(value); err == nil {
		return max(0, time.Until(at))
	}
	return 0
}

func discoverLoginEndpoints(ctx context.Context, serverURL string, log func(string)) (Endpoints, error) {
	for attempt := 1; ; attempt++ {
		if ctx.Err() != nil {
			return Endpoints{}, causeOf(ctx)
		}
		result := discoverEndpoints(ctx, serverURL)
		if ctx.Err() != nil {
			return Endpoints{}, causeOf(ctx)
		}
		if result.reason == "" {
			log(fmt.Sprintf("oauth login discovery: attempt=%d status=%d requested_scope=%q", attempt, result.status, result.endpoints.Scope))
			return result.endpoints, nil
		}
		retry := result.retryable && attempt < loginDiscoveryAttempts && result.retryAfter <= loginDiscoveryMaxDelay
		log(fmt.Sprintf("oauth login discovery: attempt=%d status=%d reason=%s retry=%t", attempt, result.status, result.reason, retry))
		if result.reason == "certificate_untrusted" {
			return Endpoints{}, &OAuthError{Code: result.reason, Message: "server certificate verification failed"}
		}
		if !retry {
			return Endpoints{}, &OAuthError{Code: "oauth_discovery_failed", Message: "cannot discover OAuth authorization settings"}
		}
		delay := max(loginDiscoveryDelay*time.Duration(attempt), result.retryAfter)
		timer := time.NewTimer(delay)
		select {
		case <-ctx.Done():
			timer.Stop()
			return Endpoints{}, causeOf(ctx)
		case <-timer.C:
		}
	}
}
