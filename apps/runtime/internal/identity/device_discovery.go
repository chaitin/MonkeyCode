// [INPUT]: 依赖已选 server、现有 OAuth HTTP 客户端和设备授权协议。
// [OUTPUT]: 提供严格同源的设备授权发现与有界 JSON 请求，证书失败保留独立原因码。
// [POS]: 独立授权的网络边界；不沿用旧服务器的端点猜测，不跟随重定向。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package identity

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
)

const deviceGrantType = "urn:ietf:params:oauth:grant-type:device_code"
const deviceResponseLimit = 64 * 1024

type deviceEndpoints struct {
	Endpoints
	Device   string
	ServerID string
	Scopes   []string
}

func deviceOAuthError(code string) error {
	return &OAuthError{Code: code, Message: code}
}

func deviceURL(server, value string, query bool) bool {
	u, err := url.Parse(value)
	return err == nil && u.Hostname() != "" && u.User == nil && u.Fragment == "" && !strings.Contains(value, "#") && originOf(value) == originOf(server) && (query || u.RawQuery == "" && !u.ForceQuery)
}

func deviceUUID(value string) bool {
	id, err := uuid.Parse(value)
	return err == nil && id.String() == value
}

// deviceJSON 保留未知扩展字段，但拒绝重复成员、超长响应和重定向；错误不包含响应正文。
func deviceJSON(ctx context.Context, endpoint string, form url.Values, token string) (map[string]any, error) {
	method := http.MethodGet
	var body io.Reader
	if form != nil {
		method, body = http.MethodPost, strings.NewReader(form.Encode())
	}
	request, err := http.NewRequestWithContext(ctx, method, endpoint, body)
	if err != nil {
		return nil, deviceOAuthError("invalid_device_endpoint")
	}
	request.Header.Set("Accept", "application/json")
	if token != "" {
		request.Header.Set("Authorization", "Bearer "+token)
	}
	if form != nil {
		request.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	}
	client := *httpClient
	client.Jar = nil
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	response, err := client.Do(request)
	if err != nil {
		return nil, networkError(err, "device endpoint unreachable")
	}
	defer response.Body.Close()
	if response.StatusCode >= 300 && response.StatusCode < 400 {
		return nil, deviceOAuthError("invalid_device_endpoint")
	}
	data, err := io.ReadAll(io.LimitReader(response.Body, deviceResponseLimit+1))
	if err != nil {
		return nil, deviceOAuthError("network_error")
	}
	if len(data) > deviceResponseLimit || !utf8.Valid(data) {
		return nil, deviceOAuthError("invalid_device_response")
	}
	decoder := json.NewDecoder(bytes.NewReader(data))
	start, err := decoder.Token()
	if err != nil || start != json.Delim('{') {
		return nil, deviceOAuthError("invalid_device_response")
	}
	value := map[string]any{}
	for decoder.More() {
		key, err := decoder.Token()
		name, ok := key.(string)
		if err != nil || !ok {
			return nil, deviceOAuthError("invalid_device_response")
		}
		if _, exists := value[name]; exists {
			return nil, deviceOAuthError("invalid_device_response")
		}
		var field any
		if decoder.Decode(&field) != nil {
			return nil, deviceOAuthError("invalid_device_response")
		}
		value[name] = field
	}
	if end, err := decoder.Token(); err != nil || end != json.Delim('}') {
		return nil, deviceOAuthError("invalid_device_response")
	}
	if _, err := decoder.Token(); err != io.EOF {
		return nil, deviceOAuthError("invalid_device_response")
	}
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		code, _ := value["error"].(string)
		if code == "" {
			code = fmt.Sprintf("http_%d", response.StatusCode)
		} else if !slices.Contains([]string{"authorization_pending", "slow_down", "access_denied", "expired_token", "invalid_grant", "invalid_client", "unauthorized_client", "unsupported_grant_type", "invalid_scope", "invalid_request", "temporarily_unavailable", "server_error"}, code) {
			code = "oauth_error"
		}
		return nil, deviceOAuthError(oauthCode(code))
	}
	return value, nil
}

func discoverDeviceEndpoints(ctx context.Context, server string) (deviceEndpoints, error) {
	document, err := deviceJSON(ctx, server+"/.well-known/oauth-authorization-server", nil, "")
	if err != nil {
		return deviceEndpoints{}, err
	}
	issuer, _ := document["issuer"].(string)
	normalized, err := NormalizeServerURL(issuer)
	if err != nil || normalized != server {
		return deviceEndpoints{}, deviceOAuthError("invalid_device_endpoint")
	}
	runtime, _ := document["monkeyai_runtime"].(map[string]any)
	features, _ := runtime["features"].(map[string]any)
	serverID, _ := runtime["server_id"].(string)
	if features["device_grant"] != true || !deviceUUID(serverID) {
		return deviceEndpoints{}, deviceOAuthError("device_authorization_unsupported")
	}
	grantTypes, _ := document["grant_types_supported"].([]any)
	if !slices.Contains(grantTypes, any(deviceGrantType)) {
		return deviceEndpoints{}, deviceOAuthError("device_authorization_unsupported")
	}
	device, _ := document["device_authorization_endpoint"].(string)
	token, _ := document["token_endpoint"].(string)
	revoke, _ := document["revocation_endpoint"].(string)
	if !deviceURL(server, device, false) || !deviceURL(server, token, false) || !deviceURL(server, revoke, false) {
		return deviceEndpoints{}, deviceOAuthError("invalid_device_endpoint")
	}
	supported, _ := document["scopes_supported"].([]any)
	var scopes []string
	for _, value := range supported {
		if scope, ok := value.(string); ok && slices.Contains(desktopOAuthScopes[:], scope) && !slices.Contains(scopes, scope) {
			scopes = append(scopes, scope)
		}
	}
	return deviceEndpoints{Endpoints: Endpoints{ClientID: RuntimeClientID, ServerURL: server, Token: token, Revoke: revoke, Settled: true}, Device: device, ServerID: serverID, Scopes: scopes}, nil
}
