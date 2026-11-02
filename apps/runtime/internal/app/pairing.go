// [INPUT]: 依赖本机能力连接与控制面配对客户端。
// [OUTPUT]: 注册配对创建、状态、批准、取消四个 capability-only 方法。
// [POS]: 宿主到配对服务的边界；只有本机页面能发起配对，远程工作台一律拒绝。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"errors"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
)

func (a *App) registerPairing() {
	a.withParams("_monkeyai/pairing/create", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		if !a.clients.IsCapability(conn) {
			return nil, jsonrpc.InvalidRequest("capability_only")
		}
		if a.api == nil {
			return nil, jsonrpc.InvalidRequest("remote_access_unsupported")
		}
		result, err := a.api.CreatePairing(ctx)
		if err != nil {
			return nil, pairingAPIError(err)
		}
		return result, nil
	})
	a.withParams("_monkeyai/pairing/status", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		if !a.clients.IsCapability(conn) {
			return nil, jsonrpc.InvalidRequest("capability_only")
		}
		if a.api == nil {
			return nil, jsonrpc.InvalidRequest("remote_access_unsupported")
		}
		id, _ := p["pairingId"].(string)
		result, err := a.api.PairingStatus(ctx, id)
		if err != nil {
			return nil, pairingAPIError(err)
		}
		return result, nil
	})
	a.withParams("_monkeyai/pairing/approve", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		if !a.clients.IsCapability(conn) {
			return nil, jsonrpc.InvalidRequest("capability_only")
		}
		if a.api == nil {
			return nil, jsonrpc.InvalidRequest("remote_access_unsupported")
		}
		id, _ := p["pairingId"].(string)
		code, _ := p["userCode"].(string)
		if err := a.api.ApprovePairing(ctx, id, code); err != nil {
			return nil, pairingAPIError(err)
		}
		return map[string]any{"status": "approved"}, nil
	})
	// 取消只丢弃本地会话：服务端记录会随 60 秒 TTL 过期，
	// 不去新增删除接口，避免多一个可被滥用的写入口。
	a.withParams("_monkeyai/pairing/cancel", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		if !a.clients.IsCapability(conn) {
			return nil, jsonrpc.InvalidRequest("capability_only")
		}
		return map[string]any{}, nil
	})
}

// pairingAPIError 把服务端的配对错误码原样交给界面，未知错误统一收敛。
func pairingAPIError(err error) error {
	if err == nil {
		return nil
	}
	var api *controlplane.Error
	if errors.As(err, &api) {
		switch api.Code {
		case "pairing_not_found", "pairing_expired", "pairing_already_joined",
			"invalid_user_code", "pairing_resolved", "too_many_attempts",
			"permission_denied", "authorization_state_unavailable":
			return jsonrpc.InvalidRequest(api.Code)
		}
	}
	if errors.Is(err, controlplane.ErrPairing) {
		return jsonrpc.InvalidRequest(controlplane.ErrPairing.Error())
	}
	return jsonrpc.InvalidRequest("pairing_unavailable")
}
