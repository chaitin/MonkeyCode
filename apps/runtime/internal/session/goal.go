// [INPUT]: 依赖会话实例、引擎目标控制和持久状态。
// [OUTPUT]: 查询和修改目标，按引擎持久版本同步所有观察端；新建时从执行设备读取默认 Token 预算，未自定义使用 2 亿 Token，其他操作不改预算；已结束的压缩结果不阻止创建目标。
// [POS]: 会话目标的控制边界；普通消息不自动变为目标工作。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"unicode/utf8"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

type GoalRequest struct {
	SessionID          string `json:"sessionId"`
	RequestID          string `json:"requestId"`
	Action             string `json:"action"`
	ExpectedGoalID     string `json:"expectedGoalId"`
	ExpectedGeneration uint64 `json:"expectedGeneration"`
	Objective          string `json:"objective"`
}

type goalVersion struct {
	ID      string `json:"goal_id"`
	Version uint64 `json:"state_version"`
}

func (m *Manager) rememberGoalLocked(s *LiveSession, raw json.RawMessage) error {
	if len(raw) == 0 {
		return nil
	}
	var next, previous goalVersion
	if err := json.Unmarshal(raw, &next); err != nil {
		return err
	}
	_ = json.Unmarshal(s.stored.Goal, &previous)
	if next.ID != "" && previous.ID != "" && next.Version <= previous.Version {
		return nil
	}
	if string(raw) == string(s.stored.Goal) {
		return nil
	}
	return m.writeState(s, store.StatePatch{"goal": raw}, false)
}

func (m *Manager) onGoalChanged(id string, raw json.RawMessage) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if s := m.sessions[id]; s != nil {
		if err := m.rememberGoalLocked(s, raw); err != nil {
			m.log("goal state: " + err.Error())
		}
	}
}

func (m *Manager) goalControl(p GoalRequest) (engine.GoalControl, error) {
	control := engine.GoalControl{
		SessionID: p.SessionID, RequestID: p.RequestID, Action: p.Action,
		ExpectedGoalID: p.ExpectedGoalID, ExpectedGeneration: p.ExpectedGeneration,
		ExpectedAbsent: p.Action == "create", Objective: p.Objective,
	}
	if p.Action == "create" {
		budget := store.DefaultGoalTokenBudget
		if m.deps.Local != nil {
			preferences, err := m.deps.Local.GoalPreferences()
			if err != nil {
				return control, err
			}
			budget = *preferences.DefaultTokenBudget
		}
		control.Limits = &engine.GoalLimits{TokenBudget: &budget}
	}
	return control, nil
}

func (m *Manager) Goal(ctx context.Context, p GoalRequest, client Client) (*engine.GoalResult, error) {
	switch p.Action {
	case "get", "create", "edit", "pause", "resume", "clear":
	default:
		return nil, jsonrpc.InvalidParams("invalid_goal_action")
	}
	if p.Action != "get" {
		if !ValidateQueueID(p.RequestID) {
			return nil, jsonrpc.InvalidParams("invalid_goal_request_id")
		}
		if p.Action != "create" && (p.ExpectedGoalID == "" || p.ExpectedGeneration == 0) {
			return nil, jsonrpc.InvalidParams("missing_goal_version")
		}
	}
	if p.Action == "create" || p.Action == "edit" {
		if strings.TrimSpace(p.Objective) == "" || utf8.RuneCountInString(p.Objective) > 4000 {
			return nil, jsonrpc.InvalidParams("invalid_goal_objective")
		}
	}
	s, err := m.must(p.SessionID)
	if err != nil {
		return nil, err
	}
	m.watch(s, client)
	if err := m.ensureActive(ctx, s); err != nil {
		return nil, err
	}
	s.configuring.Lock()
	defer s.configuring.Unlock()
	m.mu.Lock()
	if m.sessions[p.SessionID] != s || s.phase == PhaseClosing {
		m.mu.Unlock()
		return nil, jsonrpc.InvalidParams("session_closed")
	}
	// compaction 保存已结束的压缩结果，不是忙碌标记；手动压缩与这里共用 configuring 锁。
	if p.Action == "create" && (s.stored.Status == "running" || s.submission != nil) {
		m.mu.Unlock()
		return nil, jsonrpc.InvalidParams("session_busy")
	}
	requestGoal := string(s.stored.Goal)
	m.mu.Unlock()
	control, err := m.goalControl(p)
	if err != nil {
		return nil, err
	}
	result, err := m.deps.Engine.Goal(ctx, control)
	if err != nil {
		var rpcErr *engine.RPCError
		if errors.As(err, &rpcErr) {
			var data struct {
				Reason string `json:"reason_code"`
			}
			if json.Unmarshal(rpcErr.Data, &data) == nil && data.Reason != "" {
				return nil, jsonrpc.InvalidParams(data.Reason)
			}
		}
		return nil, err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.sessions[p.SessionID] == s && !(string(result.Goal) == "null" && string(s.stored.Goal) != requestGoal) {
		if err := m.rememberGoalLocked(s, result.Goal); err != nil {
			return nil, err
		}
	}
	return result, nil
}
