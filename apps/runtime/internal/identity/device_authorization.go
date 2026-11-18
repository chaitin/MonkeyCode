// [INPUT]: 依赖设备安装身份、执行公钥、预期控制面 ID、授权发现和既有凭据 Session。
// [OUTPUT]: 提供独立 runtime 的设备码授权与回执。执行权限须与请求匹配，旧服务端的上报 scope 可省略。
// [POS]: 无浏览器授权流程；申请前核对控制面，device_code/token 不出包，保存成功后才能宣布完成。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package identity

import (
	"context"
	"crypto/ed25519"
	"encoding/base64"
	"errors"
	"math"
	"net/url"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

const maxDeviceAuthorizationLifetime = time.Hour

const legacyReportScope = "session:report"

// DeviceVerification 是唯一可交给界面的授权信息，不包含兑换用的 device_code。
type DeviceVerification struct {
	UserCode                string `json:"userCode"`
	VerificationURI         string `json:"verificationUri"`
	VerificationURIComplete string `json:"verificationUriComplete,omitempty"`
	ExpiresIn               int64  `json:"expiresIn"`
	Interval                int64  `json:"interval"`
}

type DeviceLoginOptions struct {
	ServerURL, MachineID, ExecutionPublicKey string
	DisplayName, Platform, Arch              string
	Scopes                                   []string
	ExpectUser, ExpectServerID               string
	Authorize                                func(DeviceVerification)
	Log                                      func(string)
}

func (s *Session) DeviceAuthorization() *DeviceGrant { return copyGrant(s.deviceGrant) }

// AuthorizeDevice 只在用户明确发起时调用；返回待保存 Session，不创建安装身份或发布隧道。
func AuthorizeDevice(ctx context.Context, options DeviceLoginOptions) (*Session, error) {
	return authorizeDevice(ctx, options, waitDevicePoll)
}

func deviceText(value string, limit int) bool {
	return value != "" && utf8.ValidString(value) && utf8.RuneCountInString(value) <= limit && !strings.ContainsFunc(value, unicode.IsControl)
}

func positiveSeconds(value any, max int64) (int64, bool) {
	number, ok := value.(float64)
	return int64(number), ok && !math.IsNaN(number) && !math.IsInf(number, 0) && number >= 1 && number <= float64(max) && math.Trunc(number) == number
}

func authorizeDevice(ctx context.Context, o DeviceLoginOptions, wait func(context.Context, time.Duration) error) (*Session, error) {
	server, err := NormalizeServerURL(o.ServerURL)
	key, keyErr := base64.RawURLEncoding.Strict().DecodeString(o.ExecutionPublicKey)
	if err != nil || keyErr != nil || len(key) != ed25519.PublicKeySize || base64.RawURLEncoding.EncodeToString(key) != o.ExecutionPublicKey || !deviceUUID(o.MachineID) || !deviceText(o.DisplayName, 128) || !deviceText(o.Arch, 32) || len(o.Scopes) == 0 || len(o.Scopes) > len(desktopOAuthScopes) {
		return nil, deviceOAuthError("invalid_device_authorization_options")
	}
	if o.Platform == "darwin" {
		o.Platform = "macos"
	}
	if !slices.Contains([]string{"macos", "windows", "linux"}, o.Platform) {
		return nil, deviceOAuthError("invalid_device_authorization_options")
	}
	scopes := slices.Clone(o.Scopes)
	slices.Sort(scopes)
	for index, scope := range scopes {
		if !slices.Contains(desktopOAuthScopes[:], scope) || index > 0 && scopes[index-1] == scope {
			return nil, deviceOAuthError("invalid_device_authorization_options")
		}
	}
	endpoints, err := discoverDeviceEndpoints(ctx, server)
	if err != nil {
		return nil, deviceContextError(ctx, err)
	}
	if o.ExpectServerID != "" && (!deviceUUID(o.ExpectServerID) || endpoints.ServerID != o.ExpectServerID) {
		return nil, deviceOAuthError("server_mismatch")
	}
	if !slices.Contains(endpoints.Scopes, legacyReportScope) {
		scopes = withoutLegacyReport(scopes)
	}
	if len(scopes) == 0 {
		return nil, deviceOAuthError("device_authorization_unsupported")
	}
	for _, scope := range scopes {
		if !slices.Contains(endpoints.Scopes, scope) {
			return nil, deviceOAuthError("device_authorization_unsupported")
		}
	}
	started := time.Now()
	response, err := deviceJSON(ctx, endpoints.Device, url.Values{
		"client_id": {RuntimeClientID}, "scope": {strings.Join(scopes, " ")}, "machine_id": {o.MachineID},
		"execution_public_key": {o.ExecutionPublicKey}, "display_name": {o.DisplayName}, "platform": {o.Platform}, "arch": {o.Arch},
	}, "")
	if err != nil {
		return nil, deviceContextError(ctx, err)
	}
	code, _ := response["device_code"].(string)
	userCode, _ := response["user_code"].(string)
	uri, _ := response["verification_uri"].(string)
	complete, _ := response["verification_uri_complete"].(string)
	expires, expiresOK := positiveSeconds(response["expires_in"], int64(maxDeviceAuthorizationLifetime/time.Second))
	interval := int64(5)
	if value, present := response["interval"]; present {
		var ok bool
		interval, ok = positiveSeconds(value, int64(maxDeviceAuthorizationLifetime/time.Second))
		if !ok {
			return nil, deviceOAuthError("invalid_device_response")
		}
	}
	if len(code) < 16 || !deviceText(code, 1024) || !deviceText(userCode, 128) || strings.Contains(userCode, code) || !expiresOK || !deviceVerificationURL(server, uri, code) || complete != "" && !deviceVerificationURL(server, complete, code) {
		return nil, deviceOAuthError("invalid_device_response")
	}
	deadline := started.Add(time.Duration(expires) * time.Second)
	ctx, cancel := context.WithDeadline(ctx, deadline)
	defer cancel()
	if ctx.Err() != nil {
		return nil, deviceContextError(ctx, ctx.Err())
	}
	if o.Authorize != nil {
		o.Authorize(DeviceVerification{UserCode: userCode, VerificationURI: uri, VerificationURIComplete: complete, ExpiresIn: int64((time.Until(deadline) + time.Second - 1) / time.Second), Interval: interval})
	}
	for {
		if err := wait(ctx, time.Duration(interval)*time.Second); err != nil {
			return nil, deviceContextError(ctx, err)
		}
		response, err := deviceJSON(ctx, endpoints.Token, url.Values{"grant_type": {deviceGrantType}, "device_code": {code}, "client_id": {RuntimeClientID}}, "")
		if err != nil {
			if ctx.Err() != nil {
				return nil, deviceContextError(ctx, err)
			}
			var oauth *OAuthError
			if errors.As(err, &oauth) {
				switch oauth.Code {
				case "authorization_pending":
					continue
				case "slow_down":
					interval += 5
					continue
				}
			}
			// 失败不自动申请新码；兑换结果丢失时由用户重新授权。
			return nil, err
		}
		return finishDeviceAuthorization(ctx, o, server, endpoints, scopes, response)
	}
}

func deviceVerificationURL(server, value, code string) bool {
	if len(value) > 4096 || !deviceURL(server, value, true) {
		return false
	}
	decoded, err := url.QueryUnescape(value)
	return err == nil && !strings.Contains(decoded, code) && !strings.Contains(decoded, "device_code")
}

func waitDevicePoll(ctx context.Context, interval time.Duration) error {
	timer := time.NewTimer(interval)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return nil
	}
}

func deviceContextError(ctx context.Context, err error) error {
	if errors.Is(ctx.Err(), context.DeadlineExceeded) || errors.Is(err, context.DeadlineExceeded) {
		return deviceOAuthError("expired_token")
	}
	if ctx.Err() != nil || errors.Is(err, context.Canceled) {
		return deviceOAuthError("cancelled")
	}
	return err
}

func withoutLegacyReport(scopes []string) []string {
	if i := slices.Index(scopes, legacyReportScope); i >= 0 {
		return slices.Delete(scopes, i, i+1)
	}
	return scopes
}

func finishDeviceAuthorization(ctx context.Context, o DeviceLoginOptions, server string, endpoints deviceEndpoints, scopes []string, response map[string]any) (*Session, error) {
	access, _ := response["access_token"].(string)
	refresh, _ := response["refresh_token"].(string)
	// 已返回的任何 token 都必须在后续验证失败时撤销，包括不完整的 token 响应。
	discard := func(failure error) (*Session, error) {
		revokeCtx, cancel := context.WithTimeout(context.Background(), httpTimeout)
		defer cancel()
		for _, token := range []string{refresh, access} {
			if token != "" {
				RevokeToken(revokeCtx, endpoints.Endpoints, token)
			}
		}
		return nil, deviceContextError(ctx, failure)
	}
	kind, _ := response["token_type"].(string)
	_, expiryOK := positiveSeconds(response["expires_in"], int64((10*365*24*time.Hour)/time.Second))
	tokens, err := parseOAuthTokens(response)
	if err != nil || !strings.EqualFold(kind, "Bearer") || !expiryOK {
		return discard(deviceOAuthError("invalid_token_response"))
	}
	serverID, _ := response["server_id"].(string)
	machineID, _ := response["machine_id"].(string)
	grantID, _ := response["grant_id"].(string)
	scope, _ := response["scope"].(string)
	approved := strings.Fields(scope)
	slices.Sort(approved)
	if !slices.Contains(approved, legacyReportScope) {
		scopes = withoutLegacyReport(scopes)
	}
	if serverID != endpoints.ServerID || machineID != o.MachineID || !deviceUUID(grantID) || !slices.Equal(approved, scopes) {
		return discard(deviceOAuthError("invalid_device_grant"))
	}
	userResponse, err := deviceJSON(ctx, server+"/api/v1/me", nil, tokens.AccessToken)
	if err != nil {
		return discard(err)
	}
	user, err := parseAuthUser(userResponse)
	if err != nil {
		return discard(err)
	}
	if ctx.Err() != nil {
		return discard(ctx.Err())
	}
	if o.ExpectUser != "" && user.ID != o.ExpectUser {
		return discard(deviceOAuthError("user_mismatch"))
	}
	log := o.Log
	if log == nil {
		log = func(string) {}
	}
	return &Session{User: user, server: server, tokens: tokens, endpoints: endpoints.Endpoints, log: log,
		deviceGrant: &DeviceGrant{ServerID: serverID, MachineID: machineID, GrantID: grantID, Scope: strings.Join(approved, " ")}}, nil
}
