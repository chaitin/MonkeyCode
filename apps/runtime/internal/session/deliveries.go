// [INPUT]: 依赖会话范围凭据、真实工具调用、交付存储和发起输入的连接。
// [OUTPUT]: 校验并持久受理交付，通知卡片，仅向首轮发起连接请求展示，单独接收展示回执。
// [POS]: runtime 交付业务边界；不从普通工具返回或文件后缀猜测交付。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/delivery"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

func (m *Manager) PresentFiles(ctx context.Context, scope string, meta delivery.Meta, req delivery.Request, hash string) (any, error) {
	id := meta.SessionID
	deadline := time.NewTimer(2 * time.Second)
	defer deadline.Stop()
	var call *store.DeliveryCall
	var s *LiveSession
	for {
		m.mu.Lock()
		s = m.sessions[id]
		if s != nil && s.phase != PhaseClosing {
			if scope != id && (s.stored.Parent == nil || s.stored.Parent.SessionID != scope || meta.ParentSessionID != scope) {
				m.mu.Unlock()
				return nil, errors.New("交付会话范围不匹配")
			}
			old, err := m.deps.Store.FindDelivery(id, meta.ToolCallID, hash)
			if err != nil {
				m.mu.Unlock()
				return nil, err
			}
			if old != nil {
				m.mu.Unlock()
				return old, nil
			}
			call, err = m.deps.Store.DeliveryCall(id, meta.ToolCallID)
			if err == nil {
				_, original, parseErr := delivery.Parse(call.Input)
				if parseErr != nil || original != hash {
					m.mu.Unlock()
					return nil, errors.New("交付参数与真实工具调用不匹配")
				}
				m.mu.Unlock()
				break
			}
		}
		changed := m.deliveryEvent
		m.mu.Unlock()
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-deadline.C:
			return nil, errors.New("找不到当前轮次的可信交付调用")
		case <-changed:
		}
	}
	hasService := false
	m.mu.Lock()
	if s.stored.Tasks != nil {
		for _, t := range *s.stored.Tasks {
			if t.Type == "process" && t.Status == "running" {
				hasService = true
			}
		}
	}
	m.mu.Unlock()
	items, failed := delivery.Validate(ctx, call.Cwd, req, hasService)
	m.mu.Lock()
	defer m.mu.Unlock()
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if m.sessions[id] != s || s.phase == PhaseClosing {
		return nil, errors.New("交付会话已关闭")
	}
	current, err := m.deps.Store.DeliveryCall(id, meta.ToolCallID)
	if err != nil || current.TurnID != call.TurnID {
		return nil, errors.New("交付来源轮次已变化")
	}
	if old, err := m.deps.Store.FindDelivery(id, meta.ToolCallID, hash); err != nil {
		return nil, err
	} else if old != nil {
		return old, nil
	}
	owner := s.deliveryOwners[call.InputID]
	presentation := store.DeliveryPresentation{Status: "not_requested"}
	if req.Display == "auto" {
		presentation = store.DeliveryPresentation{Status: "skipped", Reason: "没有符合前台展示条件的主产物"}
		if call.Foreground && owner != nil && m.deps.Clients.Alive(owner) && len(items) > 0 && items[0].Index == 0 && items[0].Preview != "" {
			presentation = store.DeliveryPresentation{Status: "pending"}
		}
	}
	d := store.Delivery{ID: meta.ToolCallID, TurnID: call.TurnID, MessageID: call.MessageID, ToolCallID: meta.ToolCallID, InputID: call.InputID, At: time.Now().UnixMilli(), Items: items, Failed: failed, Explanation: req.Explanation, First: true, Presentation: presentation}
	if d.Presentation.Status == "pending" && m.deps.Clients.HistoryRefresh(owner) {
		payload := map[string]any{"sessionId": id, "delivery": clientDelivery(owner.Context(), id, s.stored.Cwd, d), "eventSeq": int64(0), "present": true}
		encoded, encodeErr := json.Marshal(payload)
		if encodeErr != nil || len(encoded) > inlineContentBytes-512 {
			d.Presentation = store.DeliveryPresentation{Status: "skipped", Reason: "完整交付通过历史读取，不自动展示"}
		}
	}
	saved, seq, err := m.deps.Store.SaveDelivery(id, hash, d)
	if err != nil {
		return nil, err
	}
	if saved.First && len(saved.Items) > 0 {
		delete(s.deliveryOwners, call.InputID)
	}
	if saved.Presentation.Status == "pending" {
		if s.deliveryReceipts == nil {
			s.deliveryReceipts = map[string]Client{}
		}
		s.deliveryReceipts[saved.ID] = owner
	}
	m.notifyDelivery(s, *saved, seq, owner)
	return saved, nil
}
func (m *Manager) notifyDelivery(s *LiveSession, d store.Delivery, seq int64, owner Client) {
	for _, client := range m.deps.Clients.Targets(s.stored.ID) {
		payload := map[string]any{"sessionId": s.stored.ID, "delivery": clientDelivery(client.Context(), s.stored.ID, s.stored.Cwd, d), "eventSeq": seq, "present": d.Presentation.Status == "pending" && client == owner}
		m.notifyContent(s, client, "_monkeyai/session/delivery", payload, seq, nil)
	}
}
func (m *Manager) DeliveryResult(id, deliveryID, status, reason string, client Client) (any, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	s := m.sessions[id]
	if s == nil || s.deliveryReceipts[deliveryID] != client || !m.deps.Clients.Alive(client) {
		return nil, errors.New("展示回执不属于当前发起连接")
	}
	if status != "dispatched" && status != "skipped" && status != "failed" {
		return nil, errors.New("无效的展示结果")
	}
	if len(reason) > 500 {
		return nil, errors.New("展示说明过长")
	}
	d, seq, err := m.deps.Store.DeliveryResult(id, deliveryID, status, reason)
	if err != nil {
		return nil, err
	}
	// 保留同一连接的回执归属，让丢失确认的重试仍返回首次结果。
	m.notifyDelivery(s, *d, seq, nil)
	return map[string]any{"presentation": d.Presentation}, nil
}
