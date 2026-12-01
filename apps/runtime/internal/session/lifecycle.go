// [INPUT]: 依赖会话存储、引擎、交互队列和资源释放。
// [OUTPUT]: 按接收端身份与协商传输回放或拉取历史；附件沿用消息角色，避免助手附件回放成用户消息；关闭、删除会话并收尾全部实例；历史兼容提醒与实时通知使用同一表示。
// [POS]: 旧模型或专家不可用时仍回放已存消息。删除预检按元数据识别子会话。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"context"
	"errors"
	"fmt"
	"sync"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	resourcesync "github.com/chaitin/MonkeyAI/runtime/internal/sync"
)

// ErrDeleteUnconfirmed 表示引擎可能已删除，但确认未到达；调用方不能当作可重放失败。
var ErrDeleteUnconfirmed = errors.New("delete_outcome_unknown")

func (m *Manager) LoadSession(ctx context.Context, id string, client Client) (map[string]any, error) {
	if err := m.deps.Store.Prepare(id); err != nil {
		return nil, err
	}
	s, err := m.must(id)
	if err != nil {
		return nil, err
	}
	m.watch(s, client)
	if err := m.ensureActive(ctx, s); err != nil {
		if ctx.Err() != nil {
			return nil, context.Cause(ctx)
		}
		reason := errorReason(err)
		m.mu.Lock()
		tolerated := s.stored.PendingExpertSwitch == nil && (errors.Is(err, resourcesync.ErrExpertUnavailable) || reason == "model_unavailable" ||
			(s.connectorError != "" && s.connectorError == err.Error()) || (s.workspaceError != "" && s.workspaceError == reason))
		if tolerated {
			m.resources.notify(s)
		}
		m.mu.Unlock()
		if !tolerated {
			return nil, err
		}
	}
	if m.deps.Clients.HistoryHTTP(client) {
		m.mu.Lock()
		mode := s.stored.Mode
		m.mu.Unlock()
		return map[string]any{"modes": ModeState(mode), "_meta": map[string]any{"eventSeq": m.deps.Store.Sequence(id), "history": map[string]any{"transport": "http"}}}, nil
	}
	limit := 100.0
	page, err := m.deps.Store.Page(id, store.PageOptions{Limit: &limit})
	if err != nil {
		return nil, err
	}
	if m.deps.Clients.Snapshots(client) {
		for _, message := range page.Messages {
			toolCalls := map[string]*store.ToolCall{}
			for _, part := range message.Parts {
				if part.Type == "tool_call" {
					if tool, ok := page.ToolCalls[part.ToolCallID]; ok {
						toolCalls[part.ToolCallID] = m.clientTool(tool)
					}
				}
			}
			client.Notify("_monkeyai/session/message", clientFilePayload(client.Context(), id, s.stored.Cwd, map[string]any{"sessionId": id, "message": message, "toolCalls": toolCalls, "eventSeq": page.EventSeq}))
		}
	} else {
		for _, message := range page.Messages {
			canvasNodes := []store.Part{}
			for _, part := range message.Parts {
				if part.Type == "canvas_node" {
					canvasNodes = append(canvasNodes, part)
				}
			}
			replay := func(update Update, extra map[string]any) {
				meta := map[string]any{"messageId": message.ID, "messageAt": message.At, "eventSeq": page.EventSeq, "replay": true, "messageCanvasNodes": canvasNodes}
				if message.StartedAt != 0 {
					meta["messageStartedAt"] = message.StartedAt
				}
				for k, v := range extra {
					meta[k] = v
				}
				client.Notify("session/update", clientFilePayload(client.Context(), id, s.stored.Cwd, map[string]any{"sessionId": id, "update": update, "_meta": meta}))
			}
			for i := range message.Parts {
				part := &message.Parts[i]
				switch part.Type {
				case "canvas_node":
					continue
				case "tool_call":
					if tool, ok := page.ToolCalls[part.ToolCallID]; ok {
						replay(toolCallUpdate(tool, true), toolOutputMeta(tool))
					}
				case "file":
					kind := "agent_message_chunk"
					if message.Role == "user" {
						kind = "user_message_chunk"
					}
					replay(Update{"sessionUpdate": kind, "content": map[string]any{"type": "resource_link", "uri": part.URI, "name": part.Name}}, nil)
				case "compaction":
					replay(compactionUpdate(part, message.ID), nil)
				case "error":
					replay(errorUpdate(part), nil)
				case "history_notice":
					replay(historyNoticeUpdate(part), nil)
				default:
					kind := "agent_message_chunk"
					if part.Type == "thought" {
						kind = "agent_thought_chunk"
					} else if message.Role == "user" {
						kind = "user_message_chunk"
					}
					value := ""
					if part.Text != nil {
						value = *part.Text
					}
					replay(textChunk(kind, value), nil)
				}
			}
		}
	}
	m.mu.Lock()
	mode := s.stored.Mode
	m.mu.Unlock()
	var nextCursor any
	if page.OlderCursor != nil {
		nextCursor = *page.OlderCursor
	}
	return map[string]any{"modes": ModeState(mode), "_meta": map[string]any{"eventSeq": page.EventSeq, "history": map[string]any{"hasMore": page.OlderCursor != nil, "nextCursor": nextCursor}}}, nil
}

// CloseSession 关闭会话：拒绝待处理的审批、销毁引擎实例、从内存移除。
func (m *Manager) CloseSession(ctx context.Context, id string) error {
	if m.oneShots.Has(id) {
		m.oneShots.release(ctx, id)
		return nil
	}
	m.mu.Lock()
	s := m.sessions[id]
	if s == nil {
		m.mu.Unlock()
		return nil
	}
	active := isActive(s)
	m.pauseQueue(s, false)
	if s.submission != nil {
		s.submission.abort(errors.New("Session closed"))
	}
	setPhase(s, PhaseClosing, m.log)
	m.resources.onClosing(s)
	busy := m.busy(s)
	isChild := s.stored.Parent != nil
	scope := ScopeOf(s)
	m.mu.Unlock()
	if m.deps.Capabilities != nil {
		if err := m.deps.Capabilities.Revoke(ctx, id, false, &scope); err != nil {
			m.log("capability revoke failed: " + err.Error())
		}
	}
	// 等待中的审批以拒绝收尾，引擎那边不会永久挂起。子会话在引擎里不是独立实例，不向引擎取消或销毁
	m.approvals.Drain(ctx, id)
	if busy && !isChild {
		_, _ = m.deps.Engine.Cancel(ctx, id)
	}
	if active {
		_ = m.deps.Engine.DestroySession(ctx, id)
	}
	m.mu.Lock()
	m.resources.onClosed(s)
	if m.deps.Store.HasPending(id) || m.deps.Reporting.HasPending(id) {
		m.finishTurn(s, &engine.TurnStopped{SessionID: id, StopReason: "interrupted"})
	}
	m.deps.Store.Release(id)
	delete(m.sessions, id)
	m.mu.Unlock()
	m.deps.Clients.Forget(id)
	return nil
}

// DeleteSession 删除会话：先关闭，再让引擎删掉它自己的持久化目录。
func (m *Manager) DeleteSession(ctx context.Context, id string) error {
	return m.deleteSession(ctx, id, false)
}

// DeleteSessionForOperation 不吞掉引擎删除失败，持久操作只能确认实际完成的结果。
func (m *Manager) DeleteSessionForOperation(ctx context.Context, id string) error {
	return m.deleteSession(ctx, id, true)
}

func (m *Manager) deleteSession(ctx context.Context, id string, strict bool) error {
	m.mu.Lock()
	live := m.sessions[id]
	child := live != nil && live.stored.Parent != nil
	m.mu.Unlock()
	if live == nil {
		info, err := m.deps.Store.Metadata(id)
		if err != nil {
			return err
		}
		if info != nil {
			child = info.Parent != nil
		}
	}
	if err := m.CloseSession(ctx, id); err != nil {
		return err
	}
	if m.deps.Closing() || child {
		return nil
	}
	if err := m.deps.EnsureEngine(ctx); err != nil {
		if strict {
			return err
		}
		m.log(fmt.Sprintf("session %s: engine-side delete failed: %v", id, err))
		return nil
	}
	deleted, err := m.deps.Engine.DeleteSession(ctx, id)
	if err != nil {
		if strict {
			var rejected *engine.RPCError
			if errors.As(err, &rejected) {
				return err
			}
			return errors.Join(ErrDeleteUnconfirmed, err)
		}
		m.log(fmt.Sprintf("session %s: engine-side delete failed: %v", id, err))
	} else if !deleted {
		if strict {
			return errors.New("session_delete_unsupported")
		}
		m.log(fmt.Sprintf("session %s: engine has no sessionDelete capability, its own session data is kept", id))
	}
	return nil
}

// CloseAll 关停时所有会话并发收尾。
func (m *Manager) CloseAll(ctx context.Context) {
	m.mu.Lock()
	var ids []string
	for id := range m.sessions {
		ids = append(ids, id)
	}
	m.mu.Unlock()
	var wg sync.WaitGroup
	wg.Add(1)
	go func() { defer wg.Done(); m.oneShots.closeAll(ctx) }()
	for _, id := range ids {
		wg.Add(1)
		go func(id string) {
			defer wg.Done()
			_ = m.CloseSession(ctx, id)
		}(id)
	}
	wg.Wait()
}
