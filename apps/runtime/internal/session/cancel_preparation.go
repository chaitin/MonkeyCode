// [INPUT]: 依赖提交尝试标识、发送确认与引擎条件取消。
// [OUTPUT]: 取消指定准备尝试；已提交时只跟随该次确认对应的执行。
// [POS]: 准备到执行的取消边界，不把等待中的旧请求改为取消当前会话。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"context"
	"errors"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

type PreparationCancelResult struct {
	PreparationID string `json:"preparationId"`
	ExecutionID   string `json:"executionId,omitempty"`
	Matched       bool   `json:"matched"`
	Stopped       bool   `json:"stopped"`
}

func (m *Manager) CancelPreparation(ctx context.Context, id, expected string) (*PreparationCancelResult, error) {
	result := &PreparationCancelResult{PreparationID: expected}
	for {
		m.mu.Lock()
		s := m.sessions[id]
		if s == nil || s.phase == PhaseClosing {
			m.mu.Unlock()
			return result, nil
		}
		var executionID string
		if sub := s.submission; sub != nil && sub.preparationID == expected {
			if !sub.submitted {
				sub.abort(errors.New("cancelled"))
				m.pauseQueue(s, true)
				if !m.busy(s) {
					m.writeState(s, store.StatePatch{"status": "interrupted"}, true)
				}
				m.mu.Unlock()
				result.Matched, result.Stopped = true, true
				return result, nil
			}
			executionID = sub.executionID
			if executionID == "" {
				done := sub.done
				m.mu.Unlock()
				select {
				case <-done:
					continue
				case <-ctx.Done():
					return nil, ctx.Err()
				}
			}
		} else if last := s.lastPreparation; last != nil && last.id == expected {
			executionID = last.executionID
			if executionID == "" && last.unknown {
				m.mu.Unlock()
				if !m.deps.Engine.Info().Has("cancelExecution") {
					return nil, &engine.RPCError{Code: -32601, Message: "cancel_execution_unsupported"}
				}
				return nil, errors.New("cancel_outcome_unknown")
			}
		}
		m.mu.Unlock()
		if executionID == "" {
			return result, nil
		}
		cancelled, err := m.CancelExecution(ctx, id, executionID)
		if err != nil {
			return nil, err
		}
		result.ExecutionID, result.Matched, result.Stopped = executionID, cancelled.Matched, cancelled.Stopped
		return result, nil
	}
}
