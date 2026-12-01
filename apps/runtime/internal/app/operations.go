// [INPUT]: 依赖已验证设备身份、持久操作服务和会话创建入口。
// [OUTPUT]: 提供操作信封校验、创建受理与 operations/get 查询；远程设计创建在登记前检查策略和权限，普通媒体能力保留。
// [POS]: ACP 请求到持久任务的边界；目标由 runtime 确认，任务不继承连接租约。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"encoding/json"
	"errors"
	"strings"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/device"
	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/operation"
	"github.com/chaitin/MonkeyAI/runtime/internal/session"
)

func (a *App) operationTarget(ctx context.Context) (device.Identity, error) {
	if authorization := access.FromContext(ctx); authorization != nil {
		if !authorization.Allows(access.SessionRead) {
			return device.Identity{}, denied()
		}
		return authorization.Authority().Identity().Normalized()
	}
	if a.deviceService != nil {
		if snapshot := a.deviceService.Status().Device; snapshot != nil {
			return snapshot.Identity.Normalized()
		}
	}
	return device.Identity{}, jsonrpc.InvalidRequest("operations_unavailable")
}

func (a *App) operationCapabilities(ctx context.Context) map[string]any {
	if a.operations == nil {
		return nil
	}
	if _, err := a.operationTarget(ctx); err != nil {
		return nil
	}
	methods := []string{"session/new", "_monkeyai/session/queue", "_monkeyai/session/interaction/answer", "session/delete", "_monkeyai/sessions/delete", "session/cancel"}
	if a.uploads != nil {
		methods = append(methods, "_monkeyai/uploads/complete")
	}
	if a.resourceWritesAvailable() {
		methods = append(methods, "_monkeyai/resources/save", "_monkeyai/resources/skills/create")
	}
	if a.capabilityWriteSupport(ctx) != nil {
		methods = append(methods, capabilityInvokeMethod)
	}
	return map[string]any{"version": 1, "methods": methods, "queueActions": []string{"add", "sendNow"}}
}

func (a *App) registerOperations() {
	a.withParams("_monkeyai/operations/get", func(ctx context.Context, _ *jsonrpc.Conn, p params) (any, error) {
		id, err := p.requireString("operationId")
		if err != nil {
			return nil, err
		}
		if a.operations == nil {
			return nil, jsonrpc.InvalidRequest("operations_unavailable")
		}
		target, err := a.operationTarget(ctx)
		if err != nil {
			return nil, err
		}
		record, err := a.operations.Get(target, id)
		if err != nil {
			return nil, err
		}
		if record.Method == capabilityInvokeMethod || record.Permissions != "" {
			if auth := access.FromContext(ctx); auth != nil {
				if len(record.Permissions) == 0 {
					return nil, denied()
				}
				for _, permission := range strings.Split(record.Permissions, ",") {
					if !auth.Allows(permission) {
						return nil, denied()
					}
				}
			}
		}
		if isResourceWrite(record.Method) {
			if auth := access.FromContext(ctx); auth != nil && !auth.Allows(access.ResourcesManage) {
				return nil, denied()
			}
		}
		return record, nil
	})
}

// operationRequest 只移除信封 ID；目标与摘要均由 runtime 确认。
func (a *App) operationRequest(ctx context.Context, method string, p params) (*operation.Request, params, error) {
	meta, _ := p["_meta"].(map[string]any)
	if raw, exists := p["_meta"]; exists && raw != nil && meta == nil {
		return nil, nil, jsonrpc.InvalidParams("invalid__meta")
	}
	rawID, tracked := meta["operationId"]
	if !tracked {
		return nil, p, nil
	}
	id, ok := rawID.(string)
	if !ok {
		return nil, nil, jsonrpc.InvalidParams("invalid_operationId")
	}
	if _, err := operation.NormalizeID(id); err != nil {
		return nil, nil, err
	}
	if a.operations == nil {
		return nil, nil, jsonrpc.InvalidRequest("operations_unavailable")
	}
	target, err := a.operationTarget(ctx)
	if err != nil {
		return nil, nil, err
	}
	// 操作 ID 是信封字段；所有其余参数都参与冲突检查。
	request := make(params, len(p))
	for key, value := range p {
		request[key] = value
	}
	options := make(map[string]any, len(meta))
	for key, value := range meta {
		if key != "operationId" {
			options[key] = value
		}
	}
	request["_meta"] = options
	digest, err := operation.Digest(request)
	if err != nil {
		return nil, nil, err
	}
	return &operation.Request{OperationID: id, Method: method, Target: target, Digest: digest}, request, nil
}

func (a *App) newSessionOperation(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
	restrictForkDesign := false
	if access.FromContext(ctx) != nil {
		meta, _ := p["_meta"].(map[string]any)
		capabilities, _ := meta["capabilities"].(map[string]any)
		design, _ := capabilities["design"].(map[string]any)
		if meta["chatFork"] != nil {
			restrictForkDesign = !a.remoteDesignAllowed(ctx)
		}
		if (meta["profile"] == "monkeyai-design" || (design != nil && design["profile"] != "media")) && !a.remoteDesignAllowed(ctx) {
			return nil, jsonrpc.InvalidParams("remote_host_unsupported")
		}
	}
	request, payload, err := a.operationRequest(ctx, "session/new", p)
	if err != nil {
		return nil, err
	}
	cwd, _ := payload["cwd"].(string)
	options, _ := payload["_meta"].(map[string]any)
	if request == nil {
		return a.sessions.NewSession(ctx, cwd, options, conn)
	}
	if options["runOnce"] == true {
		return nil, jsonrpc.InvalidParams("unsupported_operation")
	}
	response, err := a.operations.Execute(ctx, *request, func(task context.Context, attempt *operation.Attempt) (any, error) {
		if restrictForkDesign {
			task = session.WithoutDesignCreation(task)
		}
		mapped := false
		created, err := a.sessions.NewSessionForOperation(task, cwd, options, conn, func(id string) error {
			if err := attempt.BindSession(id); err != nil {
				return err
			}
			mapped = true
			return nil
		})
		var timeout *engine.TimeoutError
		var engineRejection *engine.RPCError
		var validation *jsonrpc.Error
		if err != nil && (errors.As(err, &timeout) || (mapped && !errors.As(err, &engineRejection) && !errors.As(err, &validation))) {
			return nil, errors.Join(operation.ErrUnknown, err)
		}
		return created, err
	})
	if err == nil {
		var result struct {
			SessionID string `json:"sessionId"`
		}
		if json.Unmarshal(response, &result) == nil {
			a.sessions.Touch(result.SessionID, conn)
		}
	}
	return response, err
}
