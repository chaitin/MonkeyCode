// [INPUT]: 依赖引擎 Goal 能力与版本化控制协议。
// [OUTPUT]: 协商后的目标查询和幂等控制，完整保留引擎目标快照并透传新建目标预算。
// [POS]: Goal 的 stdio 适配边界；调度和完成判断归引擎。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package engine

import (
	"context"
	"encoding/json"
	"errors"
)

type GoalLimits struct {
	TokenBudget *int64 `json:"token_budget,omitempty"`
}

type GoalControl struct {
	SessionID          string      `json:"session_id"`
	RequestID          string      `json:"request_id,omitempty"`
	Action             string      `json:"action"`
	ExpectedGoalID     string      `json:"expected_goal_id,omitempty"`
	ExpectedGeneration uint64      `json:"expected_generation,omitempty"`
	ExpectedAbsent     bool        `json:"expected_absent,omitempty"`
	Objective          string      `json:"objective,omitempty"`
	Limits             *GoalLimits `json:"limits,omitempty"`
}

type GoalResult struct {
	Goal             json.RawMessage `json:"goal"`
	ExecutionStopped bool            `json:"execution_stopped"`
}

func (e *OhMyAgent) Goal(ctx context.Context, control GoalControl) (*GoalResult, error) {
	if !e.Info().Has("goalMode") {
		return nil, errors.New("goal_mode_unavailable")
	}
	current, err := e.live()
	if err != nil {
		return nil, err
	}
	method := "goal/set"
	var request any = control
	if control.Action == "get" {
		method = "goal/get"
		request = map[string]any{"session_id": control.SessionID}
	}
	if control.Action == "clear" {
		method = "goal/clear"
	}
	raw, err := current.call(ctx, method, request, "", callOptions{timeout: cancelTimeout})
	if err != nil {
		return nil, err
	}
	var result GoalResult
	if err := json.Unmarshal(raw, &result); err != nil {
		return nil, err
	}
	if len(result.Goal) == 0 {
		return nil, errors.New("invalid_goal_result")
	}
	return &result, nil
}
