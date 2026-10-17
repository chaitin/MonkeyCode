// [INPUT]: 依赖已验证操作信封、会话生命周期和删除结果。
// [OUTPUT]: 为单会话和批量删除保存持久结果，重复请求不重复删除。
// [POS]: 会话删除的受理接缝；去重记录保留在会话目录之外。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"errors"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/operation"
	"github.com/chaitin/MonkeyAI/runtime/internal/session"
)

func deleteFailure(err error) error {
	var timeout *engine.TimeoutError
	if errors.As(err, &timeout) || errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) || errors.Is(err, session.ErrDeleteUnconfirmed) {
		return errors.Join(operation.ErrUnknown, err)
	}
	return err
}

func (a *App) deleteOperation(ctx context.Context, p params, id string, withFiles bool) (any, error) {
	request, _, err := a.operationRequest(ctx, "session/delete", p)
	if err != nil {
		return nil, err
	}
	if request == nil {
		if err := a.deleteSession(ctx, id, withFiles); err != nil {
			return nil, err
		}
		return map[string]any{}, nil
	}
	return a.operations.Execute(ctx, *request, func(task context.Context, attempt *operation.Attempt) (any, error) {
		if err := attempt.BindSession(id); err != nil {
			return nil, err
		}
		if err := a.deleteSessionWithResult(task, id, withFiles, true); err != nil {
			return nil, deleteFailure(err)
		}
		return map[string]any{"sessionId": id, "deleted": true}, nil
	})
}

func (a *App) deleteManyOperation(ctx context.Context, p params, ids []string, withFiles bool) (any, error) {
	request, _, err := a.operationRequest(ctx, "_monkeyai/sessions/delete", p)
	if err != nil {
		return nil, err
	}
	run := func(task context.Context, _ *operation.Attempt) (any, error) {
		deleted := []string{}
		failed := []map[string]any{}
		for _, id := range ids {
			if err := a.deleteSessionWithResult(task, id, withFiles, request != nil); err != nil {
				if request != nil && errors.Is(deleteFailure(err), operation.ErrUnknown) {
					return nil, operation.ErrUnknown
				}
				failed = append(failed, map[string]any{"sessionId": id, "reason": err.Error()})
			} else {
				deleted = append(deleted, id)
			}
		}
		return map[string]any{"deleted": deleted, "failed": failed}, nil
	}
	if request == nil {
		return run(ctx, nil)
	}
	return a.operations.Execute(ctx, *request, run)
}

func deleteWorkspaceOption(p params) (bool, error) {
	if meta, ok := p["_meta"].(map[string]any); ok {
		if value, exists := meta["deleteWorkspace"]; exists {
			flag, ok := value.(bool)
			if !ok {
				return false, jsonrpc.InvalidParams("invalid_deleteWorkspace")
			}
			return flag, nil
		}
	}
	return false, nil
}
