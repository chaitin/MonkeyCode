// [INPUT]: 依赖本机客户端角色、账号身份、设备绑定和网关配置。
// [OUTPUT]: 为账号代理核对当前服务器与用户。 注册登录凭据重读、退出和能力进程模型凭据方法。
// [POS]: App 的账号与内部凭据边界。交接、重读重试和退出串行。凭据验证后恢复设备和上报。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"encoding/json"
	"strings"

	"github.com/chaitin/MonkeyAI/runtime/internal/identity"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

// accountMatches 核对已校验字段的账号请求与当前控制面客户端。
func (a *App) accountMatches(p params) bool {
	return a.api != nil && p["userId"] == a.opts.UserID &&
		strings.TrimRight(p["serverUrl"].(string), "/") == strings.TrimRight(a.api.ServerURL, "/")
}

func (a *App) registerAuth() {
	a.withParams("_monkeyai/auth/logout", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		a.authMu.Lock()
		defer a.authMu.Unlock()
		a.beginLogout()
		a.reporting.Pause()
		if a.configSync != nil {
			// 网关密钥的撤销要用 access token，先撤它再撤 token
			a.configSync.RevokeKey(ctx)
		}
		if a.identity != nil {
			a.identity.Logout(ctx)
		}
		for _, changed := range a.onCredentialsChanged {
			changed()
		}
		// 账号已退出：在线客户端（尤其是设计能力进程）要丢掉按旧身份拿到的 token 与目录
		a.broadcast("_monkeyai/auth/changed", map[string]any{})
		a.logoutEpoch.Add(1)
		return map[string]any{}, nil
	})
	a.withParams("_monkeyai/auth/credentials", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		if !a.clients.IsCapability(conn) {
			return nil, &jsonrpc.Error{Code: jsonrpc.CodeInvalidRequest, Message: "Invalid request", Data: map[string]any{"reason": "capability_only"}}
		}
		epoch := a.logoutEpoch.Load()
		if epoch%2 != 0 {
			return nil, jsonrpc.InvalidRequest("logout_in_progress")
		}
		if _, err := p.requireString("server"); err != nil {
			return nil, err
		}
		for _, key := range []string{"tokens", "gatewayKey"} {
			if value, present := p[key]; present && value != nil {
				if _, ok := value.(map[string]any); !ok {
					return nil, jsonrpc.InvalidParams("invalid_" + key)
				}
			}
		}
		data, _ := json.Marshal(p)
		handoff := identity.ParseHandoff(data)
		if handoff == nil {
			return nil, jsonrpc.InvalidParams("invalid_credentials")
		}
		if a.identity == nil {
			return nil, &jsonrpc.Error{Code: jsonrpc.CodeInvalidRequest, Message: "Invalid request", Data: map[string]any{"reason": "unsupported"}}
		}
		if handoff.Server != a.opts.ServerURL {
			return nil, jsonrpc.InvalidParams("server_mismatch")
		}
		a.authMu.Lock()
		defer a.authMu.Unlock()
		if a.logoutEpoch.Load() != epoch {
			return nil, jsonrpc.InvalidRequest("logout_in_progress")
		}
		if a.deviceService != nil {
			a.deviceService.PauseCredentials()
		}
		if handoff.Tokens == nil && handoff.GatewayKey == nil {
			if err := a.reloadCredentials(ctx); err != nil {
				return nil, err
			}
		} else {
			a.reloadPending.Store(false)
			if err := a.identity.Adopt(handoff); err != nil {
				return nil, &jsonrpc.Error{Code: jsonrpc.CodeInternalError, Message: "Internal error", Data: map[string]any{"reason": "credentials_write_failed"}}
			}
			a.resumeCredentials(ctx)
		}
		return map[string]any{}, nil
	})
	a.withParams("_monkeyai/gateway/image-model", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		if !a.clients.IsCapability(conn) {
			return nil, &jsonrpc.Error{Code: jsonrpc.CodeInvalidRequest, Message: "Invalid request", Data: map[string]any{"reason": "capability_only"}}
		}
		if a.configSync == nil {
			return nil, nil
		}
		modelID, _ := p["modelId"].(string)
		if modelID == "" {
			modelID = a.sessionMediaModel(p["sessionId"], func(info *store.SessionInfo) string { return info.MediaImageModelID })
		}
		model := a.configSync.ImageModelByID(modelID)
		gateway := a.configSync.Gateway()
		key := a.configSync.Key()
		if model == nil || gateway == nil || key == nil {
			_ = a.configSync.Refresh(ctx)
			model, gateway, key = a.configSync.ImageModelByID(modelID), a.configSync.Gateway(), a.configSync.Key()
		}
		if model == nil || gateway == nil || key == nil {
			return nil, nil
		}
		headers := map[string]string{}
		if id, _ := p["sessionId"].(string); id != "" {
			info, err := a.store.Get(id)
			if err != nil || info == nil {
				return nil, jsonrpc.ResourceNotFound(id)
			}
			if a.reporting.Enabled() && a.reporting.Enrolled(id) {
				headers["X-MAI-Session-ID"] = id
				if info.Parent != nil {
					headers["X-MAI-Parent-Session-ID"] = info.Parent.SessionID
				}
			}
		}
		return map[string]any{"id": model.ID, "baseUrl": gateway.BaseURL, "apiKey": key.APIKey, "model": model.Model, "imageConfig": model.ImageConfig, "headers": headers}, nil
	})
	a.withParams("_monkeyai/gateway/video-model", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		if !a.clients.IsCapability(conn) {
			return nil, &jsonrpc.Error{Code: jsonrpc.CodeInvalidRequest, Message: "Invalid request", Data: map[string]any{"reason": "capability_only"}}
		}
		if a.configSync == nil {
			return nil, nil
		}
		modelID, _ := p["modelId"].(string)
		if modelID == "" {
			modelID = a.sessionMediaModel(p["sessionId"], func(info *store.SessionInfo) string { return info.MediaVideoModelID })
		}
		model := a.configSync.VideoModelByID(modelID)
		gateway := a.configSync.Gateway()
		key := a.configSync.Key()
		if model == nil || gateway == nil || key == nil {
			_ = a.configSync.Refresh(ctx)
			model, gateway, key = a.configSync.VideoModelByID(modelID), a.configSync.Gateway(), a.configSync.Key()
		}
		if model == nil || gateway == nil || key == nil {
			return nil, nil
		}
		headers := map[string]string{}
		if id, _ := p["sessionId"].(string); id != "" {
			info, err := a.store.Get(id)
			if err != nil || info == nil {
				return nil, jsonrpc.ResourceNotFound(id)
			}
			if a.reporting.Enabled() && a.reporting.Enrolled(id) {
				headers["X-MAI-Session-ID"] = id
				if info.Parent != nil {
					headers["X-MAI-Parent-Session-ID"] = info.Parent.SessionID
				}
			}
		}
		return map[string]any{"id": model.ID, "baseUrl": gateway.BaseURL, "apiKey": key.APIKey, "model": model.Model, "videoConfig": model.VideoConfig, "headers": headers}, nil
	})
}

// 调用方持有 authMu。退出准备和最终撤销共用同一次暂停。
func (a *App) beginLogout() {
	if a.logoutEpoch.Load()%2 != 0 {
		return
	}
	a.logoutEpoch.Add(1)
	a.reloadPending.Store(false)
	a.mu.Lock()
	for _, cancel := range a.scheduleWorkers {
		cancel()
	}
	a.mu.Unlock()
	if a.deviceService != nil {
		a.deviceService.PauseCredentials()
	}
}

// 只有宿主交接已保存凭据时才能留下重试请求。退出准备和退出都在 authMu 内作废它。
func (a *App) retryCredentialReload(ctx context.Context) bool {
	epoch := a.logoutEpoch.Load()
	if !a.reloadPending.Load() {
		return false
	}
	a.authMu.Lock()
	defer a.authMu.Unlock()
	if a.reloadPending.Load() && a.logoutEpoch.Load() == epoch {
		_ = a.reloadCredentials(ctx)
	}
	return true
}

// 调用方持有 authMu。每次都重新验证文件的服务器、账号和 OAuth client。
func (a *App) reloadCredentials(ctx context.Context) error {
	if err := a.identity.Reload(); err != nil {
		a.log("credentials reload failed: " + err.Error())
		if !a.reloadPending.Swap(true) {
			a.broadcast("_monkeyai/device/remote/changed", map[string]any{})
		}
		return jsonrpc.InvalidRequest("credentials_unavailable")
	}
	a.reloadPending.Store(false)
	a.resumeCredentials(ctx)
	return nil
}

func (a *App) resumeCredentials(ctx context.Context) {
	for _, changed := range a.onCredentialsChanged {
		changed()
	}
	a.broadcast("_monkeyai/auth/changed", map[string]any{})
	a.mu.Lock()
	a.closing = false
	a.mu.Unlock()
	a.reporting.Resume()
	if a.deviceService != nil {
		if err := a.deviceService.LoginChanged(ctx); err != nil {
			a.log("remote access remains stopped after login")
		}
	}
	if a.configSync != nil {
		a.configSync.RequestRefresh(ctx)
	}
}
