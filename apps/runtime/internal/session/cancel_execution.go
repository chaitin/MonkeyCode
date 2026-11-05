// [INPUT]: 依赖当前会话、引擎条件取消和队列提交屏障。
// [OUTPUT]: 取消用户观察到的执行；过期请求不停止新执行，也不降级取消；子代理停止确认同步到父会话的用户停止记录。
// [POS]: 可恢复取消的会话边界；会话级关闭仍走生命周期入口。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"context"
	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
)

func (m *Manager) CancelExecution(ctx context.Context, id, expected string) (*engine.CancelExecutionResult, error) {
	m.mu.Lock()
	s := m.sessions[id]
	if s == nil || s.stored.ExecutionID != expected || s.phase == PhaseClosing {
		m.mu.Unlock()
		return &engine.CancelExecutionResult{ExecutionID: expected}, nil
	}
	if s.cancelling != nil {
		pending := s.cancelling
		m.mu.Unlock()
		select {
		case <-pending:
			return m.CancelExecution(ctx, id, expected)
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	var parent *LiveSession
	var taskID string
	var taskStartedAt int64
	if s.stored.Parent != nil {
		parent = m.sessions[s.stored.Parent.SessionID]
		if parent != nil && parent.stored.Tasks != nil {
			for _, task := range *parent.stored.Tasks {
				if task.Type == "agent" && task.Background && task.SessionID == id && task.Status == "running" {
					taskID, taskStartedAt = task.ID, task.StartedAt
					break
				}
			}
		}
	}
	done := make(chan struct{})
	s.cancelling = done
	m.mu.Unlock()
	resumeQueue := false
	defer func() {
		m.mu.Lock()
		if s.cancelling == done {
			s.cancelling = nil
		}
		m.mu.Unlock()
		close(done)
		if resumeQueue {
			m.kickQueue(s, "")
		}
	}()
	result, err := m.deps.Engine.CancelExecution(ctx, id, expected)
	if err != nil {
		return nil, err
	}
	resumeQueue = !result.Matched
	if result.Matched {
		m.mu.Lock()
		if m.sessions[id] == s && (s.stored.ExecutionID == expected || s.stored.ExecutionID == "") {
			m.pauseQueue(s, true)
		}
		if result.Stopped && parent != nil && taskID != "" {
			if err := m.markTaskStoppedByUser(parent, taskID, taskStartedAt); err != nil {
				m.mu.Unlock()
				return nil, err
			}
		}
		m.mu.Unlock()
	}
	return result, nil
}
