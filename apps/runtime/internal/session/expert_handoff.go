package session

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/google/uuid"
)

type expertHandoff struct {
	mode, target string
	resume       bool
	owner        Client
	revision     uint64
	valid        func() bool
	cancel       context.CancelFunc
	started      chan struct{}
	continuation *activeTurn
	eventID      string
	input        *store.HandoffInput
}

// RequestExpertHandoff binds the request to its actual foreground turn. The tool
// must return before this engine can accept a switch on the same conversation.
func (m *Manager) RequestExpertHandoff(id, target, mode string, resume bool, owner Client, done <-chan struct{}, valid func() bool) (string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	c, _, permission, d := m.skillCallerLocked(id)
	if owner == nil || c != owner || d != done || permission == "plan" || !valid() {
		return "", errors.New("当前交接请求已失效")
	}
	s := m.sessions[id]
	if !m.deps.Engine.Info().Has("session/switchExpert") || !m.deps.Engine.Info().Has("session/expert/status") || resume && !m.deps.Engine.Info().Has("session/publishEvent") {
		return "", errors.New("当前引擎不支持这项专家交接")
	}
	switch mode {
	case "return":
		if s.stored.ReturnExpertID == nil {
			return "", errors.New("没有临时专家需要交还任务")
		}
		target = *s.stored.ReturnExpertID
	case "task", "session":
	default:
		return "", errors.New("未知的专家交接方式")
	}
	if s.turn.handoff != nil {
		return "", errors.New("本轮已登记专家交接，请勿重复调用")
	}
	if target == s.stored.ExpertID && (mode == "task" || s.stored.ReturnExpertID == nil) {
		return "already_active", nil
	}
	h := &expertHandoff{mode: mode, target: target, resume: resume, owner: owner, revision: s.stored.ConfigurationRevision, valid: valid}
	if resume {
		input, err := m.deps.Store.ActiveHandoffInput(id)
		if err != nil {
			return "", err
		}
		if input == nil {
			return "", errors.New("当前轮次没有可交接的输入")
		}
		if s.deliveryOwners[input.QueueMessageID] != owner {
			input.QueueMessageID = ""
		}
		h.input, h.eventID, h.continuation, h.started = input, uuid.NewString(), newTurn(), make(chan struct{})
	}
	s.turn.handoff = h
	return "pending", nil
}

// Called under m.mu only for a successful, non-cancelled source turn. Reserve
// before releasing the lock so queued user input cannot overtake the handoff.
func (m *Manager) startExpertHandoff(s *LiveSession, turn *activeTurn, response *PromptResponse) {
	h := turn.handoff
	ctx, cancel := context.WithTimeout(h.owner.Context(), 3*time.Minute)
	h.cancel = cancel
	s.handoff = h
	go func() {
		defer cancel()
		_, err := m.setExpert(ctx, s.stored.ID, h.target, h.owner, &h.revision, h)
		if err == nil && h.resume && m.deps.Capabilities != nil {
			err = m.deps.Capabilities.inputSelectionIDs(ctx, s.stored.ID, h.input.NodeIDs)
		}
		if err == nil && h.resume {
			if !h.valid() {
				err = errors.New("当前交接请求已失效")
			} else {
				err = m.deps.Engine.ContinueExpertTask(ctx, s.stored.ID, h.eventID)
			}
			if err == nil {
				select {
				case <-h.started:
				case <-ctx.Done():
					err = ctx.Err()
				}
			}
		}
		m.mu.Lock()
		s.handoff = nil
		if err != nil {
			if m.sessions[s.stored.ID] == s && s.phase != PhaseClosing && !m.busy(s) {
				m.pauseQueue(s, false)
				if errors.Is(err, context.Canceled) {
					_ = m.writeState(s, store.StatePatch{"status": "interrupted"}, false)
				} else {
					_ = m.writeState(s, store.StatePatch{"status": "error", "lastError": fmt.Sprintf("专家交接未完成：%v", err)}, false)
				}
			}
			turn.reject(err)
		}
		m.mu.Unlock()
		if err == nil {
			m.kickQueue(s, "")
			if next := h.continuation; next != nil {
				<-next.done
				if next.err != nil {
					turn.reject(next.err)
					return
				}
				response = next.response
			}
			turn.resolve(response)
		}
	}()
}
