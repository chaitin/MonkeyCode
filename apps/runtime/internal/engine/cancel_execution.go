// [INPUT]: 依赖引擎能力声明、当前执行标识与 stdio RPC。
// [OUTPUT]: 提供按执行标识原子匹配的取消；校验回执目标、完整标志与合法组合，旧引擎明确拒绝。
// [POS]: runtime 到引擎的条件取消边界；不得降级为取消当前会话。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package engine

import (
	"context"
	"encoding/json"
	"errors"
)

type CancelExecutionResult struct {
	ExecutionID string `json:"executionId"`
	Matched     bool   `json:"matched"`
	Stopped     bool   `json:"stopped"`
}

func (e *OhMyAgent) CancelExecution(ctx context.Context, sessionID, executionID string) (*CancelExecutionResult, error) {
	if !e.Info().Has("cancelExecution") {
		return nil, &RPCError{Code: -32601, Message: "cancel_execution_unsupported"}
	}
	current, err := e.live()
	if err != nil {
		return nil, err
	}
	data, err := current.call(ctx, "cancel", map[string]any{"session_id": sessionID, "expected_execution_id": executionID}, sessionID, callOptions{timeout: cancelTimeout})
	if err != nil {
		return nil, err
	}
	var result struct {
		ExecutionID string `json:"execution_id"`
		Matched     *bool  `json:"matched"`
		Stopped     *bool  `json:"stopped"`
	}
	if json.Unmarshal(data, &result) != nil || result.Matched == nil || result.Stopped == nil || result.ExecutionID != executionID || (!*result.Matched && *result.Stopped) {
		return nil, errors.New("invalid_cancel_result")
	}
	return &CancelExecutionResult{ExecutionID: executionID, Matched: *result.Matched, Stopped: *result.Stopped}, nil
}
