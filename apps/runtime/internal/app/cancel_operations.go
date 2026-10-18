// [INPUT]: 依赖操作信封、准备或执行目标与条件取消。
// [OUTPUT]: 提供可查询、不可误停下一轮的取消受理。
// [POS]: ACP 取消接缝；远程必须带操作标识，准备与执行目标二选一。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"errors"
	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/operation"
)

func (a *App) cancelOperation(ctx context.Context, p params, id string) (any, error) {
	request, payload, err := a.operationRequest(ctx, "session/cancel", p)
	if err != nil {
		return nil, err
	}
	if request == nil {
		if access.FromContext(ctx) != nil {
			return nil, jsonrpc.InvalidParams("missing_operationId")
		}
		return nil, a.sessions.Cancel(ctx, id)
	}
	meta, _ := payload["_meta"].(map[string]any)
	expected, _ := meta["executionId"].(string)
	preparation, _ := meta["preparationId"].(string)
	_, hasExecution := meta["executionId"]
	_, hasPreparation := meta["preparationId"]
	if !hasExecution && !hasPreparation {
		return nil, jsonrpc.InvalidParams("missing_execution_id")
	}
	if hasExecution && hasPreparation {
		return nil, jsonrpc.InvalidParams("invalid_cancel_target")
	}
	target := expected
	if hasPreparation {
		target = preparation
	}
	if value, err := operation.NormalizeID(target); err != nil || value != target {
		return nil, jsonrpc.InvalidParams("missing_execution_id")
	}
	return a.operations.Execute(ctx, *request, func(task context.Context, attempt *operation.Attempt) (any, error) {
		if err := attempt.BindSession(id); err != nil {
			return nil, err
		}
		var result map[string]any
		var err error
		if hasPreparation {
			prepared, failure := a.sessions.CancelPreparation(task, id, preparation)
			err = failure
			if prepared != nil {
				result = map[string]any{"sessionId": id, "preparationId": preparation, "matched": prepared.Matched, "stopped": prepared.Stopped}
				if prepared.ExecutionID != "" {
					result["executionId"] = prepared.ExecutionID
				}
			}
		} else {
			cancelled, failure := a.sessions.CancelExecution(task, id, expected)
			err = failure
			if cancelled != nil {
				result = map[string]any{"sessionId": id, "executionId": cancelled.ExecutionID, "matched": cancelled.Matched, "stopped": cancelled.Stopped}
			}
		}
		if err != nil {
			var rejected *engine.RPCError
			if errors.As(err, &rejected) {
				return nil, err
			}
			return nil, errors.Join(operation.ErrUnknown, err)
		}
		return result, nil
	})
}
