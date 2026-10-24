// [INPUT]: 依赖本机客户端角色、账号身份、设备绑定和网关配置。
// [OUTPUT]: 注册登录凭据重读、退出和能力进程模型凭据方法。
// [POS]: App 的账号与内部凭据边界；本机设备证明独立于远程访问开关。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"encoding/json"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/identity"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

func (a *App) registerAuth() {
	a.withParams("_monkeyai/auth/logout", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		if a.deviceService != nil {
			remoteCtx, cancelRemote := context.WithTimeout(ctx, 2*time.Second)
			if err := a.deviceService.Logout(remoteCtx); err != nil {
				a.log("remote access revoke pending on logout")
			}
			cancelRemote()
		}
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
		return map[string]any{}, nil
	})
	a.withParams("_monkeyai/auth/credentials", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		if !a.clients.IsCapability(conn) {
			return nil, &jsonrpc.Error{Code: jsonrpc.CodeInvalidRequest, Message: "Invalid request", Data: map[string]any{"reason": "capability_only"}}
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
		if a.deviceService != nil {
			a.deviceService.Pause()
		}
		if handoff.Tokens == nil && handoff.GatewayKey == nil {
			// 只给 server：宿主刚用 login 子命令替这个账号登录，凭据在文件里，重读并入
			if err := a.identity.Reload(); err != nil {
				a.log("credentials reload failed: " + err.Error())
				return nil, &jsonrpc.Error{Code: jsonrpc.CodeInvalidRequest, Message: "Invalid request", Data: map[string]any{"reason": "credentials_unavailable"}}
			}
		} else if err := a.identity.Adopt(handoff); err != nil {
			// 内存里已经换上，这次运行能用；没落盘要让宿主知道，它那份不能删
			return nil, &jsonrpc.Error{Code: jsonrpc.CodeInternalError, Message: "Internal error", Data: map[string]any{"reason": "credentials_write_failed"}}
		}
		if a.configSync != nil {
			_ = a.configSync.Refresh(ctx)
		}
		for _, changed := range a.onCredentialsChanged {
			changed()
		}
		// 换上新身份后要通知在线客户端：设计能力进程据此丢弃旧账号的 respub token 与目录快照，
		// 否则会继续拿旧 token 访问 hub，直到 token 过期或重启客户端。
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
