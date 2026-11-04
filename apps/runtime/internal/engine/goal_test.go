// [INPUT]: 依赖真实 stdio 适配器与可控引擎管道。
// [OUTPUT]: 验证 Goal 协商、确认恢复、控制版本、快照、创建预算和错误分类的完整转发。
// [POS]: Goal 接线回归，不调用外部模型。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package engine

import (
	"context"
	"encoding/json"
	"fmt"
	"testing"
)

func TestGoalSessionNegotiationAndRestoreConfirmation(t *testing.T) {
	for _, resume := range []string{"", "existing"} {
		t.Run(resume, func(t *testing.T) {
			e, wire, requests, _ := fakeEngine(t)
			e.info.Capabilities = append(e.info.Capabilities, "goalMode", "sessionResources")
			result := make(chan *Session, 1)
			errs := make(chan error, 1)
			go func() {
				session, err := e.CreateSession(context.Background(), CreateSessionParams{GoalMode: true, Resume: resume})
				if err != nil {
					errs <- err
					return
				}
				result <- session
			}()
			request := readEngineRequest(t, requests)
			var params map[string]any
			_ = json.Unmarshal(request.Params, &params)
			caps, _ := params["host_capabilities"].([]any)
			if len(caps) != 1 || caps[0] != "goalMode" || params["goal_resume_policy"] != "confirm" {
				t.Fatalf("missing explicit negotiation: %s", request.Params)
			}
			wire.handleLine([]byte(fmt.Sprintf(`{"id":%d,"result":{"session_id":"s","goal_mode_available":true,"goal":{"goal_id":"g","state_version":3,"status":"paused"}}}`, request.ID)))
			select {
			case session := <-result:
				if !session.GoalModeAvailable || len(session.Goal) == 0 {
					t.Fatalf("lost goal: %+v", session)
				}
			case err := <-errs:
				t.Fatal(err)
			}
		})
	}
}

func TestGoalControlCarriesStableRequestAndExpectedVersion(t *testing.T) {
	budget := int64(50_000)
	for action, method := range map[string]string{"get": "goal/get", "create": "goal/set", "edit": "goal/set", "pause": "goal/set", "resume": "goal/set", "clear": "goal/clear"} {
		t.Run(action, func(t *testing.T) {
			e, wire, requests, _ := fakeEngine(t)
			e.info.Capabilities = append(e.info.Capabilities, "goalMode")
			results := make(chan error, 1)
			go func() {
				result, err := e.Goal(context.Background(), GoalControl{SessionID: "s", RequestID: "stable-request", Action: action, ExpectedGoalID: "g", ExpectedGeneration: 7, ExpectedAbsent: action == "create", Objective: "Finish tests", Limits: &GoalLimits{TokenBudget: &budget}})
				if err == nil && (string(result.Goal) != `{"goal_id":"g","state_version":8}` || result.ExecutionStopped) {
					err = fmt.Errorf("wrong result: %+v", result)
				}
				results <- err
			}()
			request := readEngineRequest(t, requests)
			var params GoalControl
			_ = json.Unmarshal(request.Params, &params)
			if request.Method != method || params.SessionID != "s" || (action != "get" && (params.RequestID != "stable-request" || params.ExpectedGoalID != "g" || params.ExpectedGeneration != 7)) {
				t.Fatalf("lost concurrency contract: %s %s", request.Method, request.Params)
			}
			if action != "get" && (params.Limits == nil || params.Limits.TokenBudget == nil || *params.Limits.TokenBudget != budget) {
				t.Fatalf("goal budget was not forwarded: %s", request.Params)
			}
			wire.handleLine([]byte(fmt.Sprintf(`{"id":%d,"result":{"goal":{"goal_id":"g","state_version":8},"execution_stopped":false}}`, request.ID)))
			if err := <-results; err != nil {
				t.Fatal(err)
			}
		})
	}
}

func TestGoalNotificationsAndTurnSnapshotAreNotCompletionGuesses(t *testing.T) {
	e, _, _, _ := fakeEngine(t)
	var changed, stopped json.RawMessage
	e.handlers.GoalChanged = append(e.handlers.GoalChanged, func(id string, raw json.RawMessage) {
		if id == "s" {
			changed = raw
		}
	})
	e.handlers.TurnStopped = append(e.handlers.TurnStopped, func(info *TurnStopped) { stopped = info.Goal })
	raw := json.RawMessage(`{"session_id":"s","goal":{"goal_id":"g","state_version":4,"status":"active"}}`)
	e.dispatch("goal/updated", raw)
	e.dispatch("turn/stopped", json.RawMessage(`{"session_id":"s","stop_reason":"complete","goal":{"goal_id":"g","state_version":5,"status":"active"}}`))
	if len(changed) == 0 || len(stopped) == 0 {
		t.Fatal("lost goal snapshots")
	}
	var state struct {
		Status string `json:"status"`
	}
	_ = json.Unmarshal(stopped, &state)
	if state.Status != "active" {
		t.Fatal("a completed turn was mistaken for a completed goal")
	}
}
