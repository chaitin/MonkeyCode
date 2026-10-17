// [INPUT]: 依赖待决交互、实际投递、访问身份与当前观察权限。
// [OUTPUT]: 生成小投递引用并读取对应正文；绑定连接、授权版本与交互版本。
// [POS]: 交互正文的数据边界，读取和断线都不替用户作出回答。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"context"
	"maps"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

func interactionParams(entry *Interaction, versioned bool) map[string]any {
	params := maps.Clone(entry.Params)
	if versioned {
		params["_meta"] = map[string]any{"requestId": entry.RequestID, "interactionVersion": entry.Version, "answerMethod": "_monkeyai/session/interaction/answer"}
	}
	return params
}

func interactionReference(sessionID string, entry *Interaction, delivery *interactionDelivery) map[string]any {
	return map[string]any{"sessionId": sessionID, "requestId": entry.RequestID, "interactionVersion": entry.Version, "deliveryId": delivery.bodyID, "kind": entry.Kind}
}

func sameInteractionAccess(a, b *access.Context) bool {
	if a == nil || b == nil || !a.Allows(access.SessionControl) || !b.Allows(access.SessionControl) {
		return false
	}
	x, y := a.Authority(), b.Authority()
	return a.Issuer() == b.Issuer() && x.Identity() == y.Identity() && x.ConnectionID == y.ConnectionID && x.ClientGrantID == y.ClientGrantID && x.GrantVersion == y.GrantVersion && x.AccessVersion == y.AccessVersion && x.Epoch == y.Epoch
}

func (m *Manager) ReadInteractionBody(ctx context.Context, sessionID, requestID, version, deliveryID string) (any, error) {
	return m.approvals.readBody(ctx, sessionID, requestID, version, deliveryID)
}

func (q *ApprovalQueue) readBody(ctx context.Context, sessionID, requestID, version, deliveryID string) (any, error) {
	q.mu.Lock()
	defer q.mu.Unlock()
	entry := q.pending[sessionID][requestID]
	if entry == nil || entry.Version != version || deliveryID == "" {
		return nil, store.ErrInteractionMissing
	}
	for client, delivery := range entry.deliveries {
		if delivery.bodyID != deliveryID || delivery.ctx.Err() != nil || !q.eligible(sessionID, client) || !sameInteractionAccess(access.FromContext(ctx), access.FromContext(client.Context())) {
			continue
		}
		result := interactionReference(sessionID, entry, delivery)
		result["params"] = interactionParams(entry, true)
		return result, nil
	}
	return nil, store.ErrInteractionMissing
}
