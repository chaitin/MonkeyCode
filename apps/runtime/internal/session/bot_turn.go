// Bot submits exactly one turn without placing a busy session's input in its queue.
package session

import (
	"context"
	"errors"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
)

func (m *Manager) StartBotTurn(ctx context.Context, id, text string, files []AttachmentSource) (map[string]any, error) {
	if err := m.deps.EnsureEngine(ctx); err != nil {
		return nil, err
	}
	if !m.deps.Engine.Info().Has("cancelExecution") {
		return nil, jsonrpc.InvalidRequest("cancel_execution_unsupported")
	}
	s, err := m.must(id)
	if err != nil {
		return nil, err
	}
	m.mu.Lock()
	q, err := m.deps.Store.Queue(id)
	if err != nil {
		m.mu.Unlock()
		return nil, err
	}
	if m.busy(s) || s.phase == PhaseClosing || s.submission != nil || s.handoff != nil || s.cancelling != nil || len(q.Messages) > 0 || len(s.queueEdits) > 0 {
		m.mu.Unlock()
		return nil, jsonrpc.InvalidRequest("session_busy")
	}
	subCtx, cancel := context.WithCancelCause(ctx)
	sub := &submission{ctx: subCtx, abort: cancel}
	s.submission = sub
	m.mu.Unlock()
	defer cancel(nil)
	_, err = m.startPrompt(ctx, s, text, files, sub, nil, nil)
	m.mu.Lock()
	defer m.mu.Unlock()
	if s.submission == sub {
		s.submission = nil
	}
	if err != nil {
		return nil, err
	}
	u := m.deps.Store.UserMessage(id)
	if u == nil || sub.executionID == "" {
		return nil, errors.New("turn_receipt_unknown")
	}
	return map[string]any{"session_id": id, "message_id": u.ID, "turn_id": sub.executionID, "status": "accepted"}, nil
}
