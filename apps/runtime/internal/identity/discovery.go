// [INPUT]: 依赖所选 server 的 OAuth 元数据、同源 HTTP 客户端、登录取消信号与 netdiag 的失败归类与原文。
// [OUTPUT]: 提供端点解析、逐次请求耗时、传输重试、Desktop 权限交集及失败诊断字段，包含服务端声明的云电脑读写权限。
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
	class      string // 传输失败时的归一化类别，供日志区分 DNS、拒绝连接与沙箱拒绝
	detail     string // 同一失败的原文，保留目标地址与内核或解析器给出的原因
	content    string // 响应元数据：内容类型与正文长度，用于区分网关页与真正的文档
	body       string // 响应正文开头的一小段，用于看出网关错误页、限流页或 SPA 首页
	retryable  bool
	retryAfter time.Duration
}

// readPreview 只消费正文开头的一小段：失败响应不值得读完，也不该被超大正文拖住。
func readPreview(body io.Reader) []byte {
	if body == nil {
		return nil
	}
	data, err := io.ReadAll(io.LimitReader(body, bodyPreviewBytes))
	if err != nil && len(data) == 0 {
		return nil
	}
	return data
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
		// 证书失败已单独归类，不需要传输层的类别。
		if out.reason == "network_error" {
			out.class = networkClass(err)
			out.detail = errorDetail(err)
		}
		return out
	}
	defer response.Body.Close()
	out.status = response.StatusCode
	out.content = contentDetail(response.StatusCode, response.Header.Get("Content-Type"), response.ContentLength)
	if response.StatusCode == http.StatusNotFound {
		// 跳转后的 404 不能作为旧服务端的证据；同源跳转返回有效文档时仍可解析。
		if response.Request.URL.String() != request.URL.String() {
			out.reason = "unexpected_redirect"
			out.detail = "redirected to " + response.Request.URL.String()
		}
		return out
	}
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		out.reason = "http_error"
		out.retryable = response.StatusCode == http.StatusRequestTimeout || response.StatusCode == http.StatusTooManyRequests || response.StatusCode >= 500
		out.retryAfter = discoveryRetryAfter(response.Header.Get("Retry-After"))
		if location := response.Header.Get("Location"); location != "" {
			out.detail = "location=" + quoteDetail(location)
		}
		// 失败响应读一小段正文：网关错误页、限流页和 SPA 首页靠开头就能分辨。
		out.body = bodyPreview(readPreview(response.Body))
		return out
	}
	data, err := io.ReadAll(io.LimitReader(response.Body, oauthDiscoveryLimit+1))
	if err != nil {
		out.endpoints.Settled = false
		out.reason, out.retryable = "body_read_failed", true
		out.detail = errorDetail(err)
		out.body = bodyPreview(data)
		return out
	}
	if len(data) > oauthDiscoveryLimit {
		out.reason = "document_too_large"
		out.content = contentDetail(0, "", int64(len(data)))
		out.body = bodyPreview(data[:min(len(data), bodyPreviewBytes)])
		return out
	}
	var metadata map[string]any
	if err := json.Unmarshal(data, &metadata); err != nil {
		out.reason = "invalid_document"
		out.detail = errorDetail(err)
		out.body = bodyPreview(data)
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
		out.detail = "declared " + quoteDetail(declaredValue(metadata["token_endpoint"]))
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
				out.detail = field.name + "=" + quoteDetail(declaredValue(value))
			}
		}
	}
	if value, present := metadata["scopes_supported"]; present {
		values, ok := value.([]any)
		if !ok {
			out.reason = "invalid_scopes_supported"
			out.detail = "scopes_supported=" + quoteDetail(declaredValue(value))
		}
		var scopes []string
		for _, value := range values {
			if scope, ok := value.(string); ok && len(strings.Fields(scope)) == 1 && strings.TrimSpace(scope) == scope {
				scopes = append(scopes, scope)
			} else {
				out.reason = "invalid_scopes_supported"
				out.detail = "scopes_supported=" + quoteDetail(declaredValue(value))
			}
		}
		out.endpoints.Scope = desktopScope(scopes)
	}
	return out
}

// declaredValue 把服务端声明的字段压成可读文本，供 invalid_* 原因直接指出配置错在哪。
// 元数据字段是部署配置而不是凭据；仍然截断，避免异常的超长值刷满日志。
func declaredValue(value any) string {
	text := ""
	switch typed := value.(type) {
	case nil:
		return "missing"
	case string:
		text = typed
	default:
		if encoded, err := json.Marshal(typed); err == nil {
			text = string(encoded)
		} else {
			text = fmt.Sprintf("%v", typed)
		}
	}
	return truncateDetail(strings.Join(strings.Fields(text), " "))
}

// truncateDetail 限制声明值的长度，避免异常的超长字段刷满日志。
func truncateDetail(text string) string {
	if runes := []rune(text); len(runes) > rawErrorLimit {
		return string(runes[:rawErrorLimit]) + "…"
	}
	return text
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
	// 解析器状态在整次登录内不变，算一次即可。
	resolver := resolverState()
	for attempt := 1; ; attempt++ {
		if ctx.Err() != nil {
			return Endpoints{}, causeOf(ctx)
		}
		start := time.Now()
		result := discoverEndpoints(ctx, serverURL)
		elapsed := time.Since(start).Milliseconds()
		if ctx.Err() != nil {
			log(fmt.Sprintf("oauth login discovery: attempt=%d status=%d interrupted=true elapsed_ms=%d", attempt, result.status, elapsed))
			return Endpoints{}, causeOf(ctx)
		}
		if result.reason == "" {
			log(fmt.Sprintf("oauth login discovery: attempt=%d status=%d elapsed_ms=%d requested_scope=%q", attempt, result.status, elapsed, result.endpoints.Scope))
			return result.endpoints, nil
		}
		retry := result.retryable && attempt < loginDiscoveryAttempts && result.retryAfter <= loginDiscoveryMaxDelay
		// 传输失败带 class/target/resolver 与原文，响应失败带内容类型与长度；
		// invalid_* 带服务端声明的字段值，直接指出配置错在哪。
		log(fmt.Sprintf("oauth login discovery: attempt=%d status=%d reason=%s retry=%t elapsed_ms=%d%s%s%s", attempt, result.status, result.reason, retry, elapsed, networkDetail(serverURL, result.class, resolver, result.detail), result.content, previewDetail(result.body)))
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
