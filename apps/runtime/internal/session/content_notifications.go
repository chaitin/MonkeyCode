// [INPUT]: 依赖客户端协商、持久会话投影和有界 JSON-RPC 通知。
// [OUTPUT]: 超大正文改发历史修订；临时工具进度使用有界预览。
// [POS]: 远程正文出站边界；完整内容继续由既有历史分页提供。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/chaitin/MonkeyAI/runtime/internal/text"
)

const inlineContentBytes = 64 << 10

// 临时进度不属于历史正文。最多保留 8192 个码点，预留 JSON 转义空间。
const progressPreviewCodePoints = 8192

func (m *Manager) notifyToolProgress(s *LiveSession, client Client, payload map[string]any) {
	const method = "_monkeyai/session/tool_progress"
	if !m.deps.Clients.HistoryRefresh(client) {
		client.Notify(method, payload)
		return
	}
	if client.NotifyWithin(method, payload, inlineContentBytes) {
		return
	}
	summary, _ := payload["summary"].(string)
	client.Notify(method, map[string]any{"sessionId": s.stored.ID, "sequence": payload["sequence"], "summary": text.TruncateCodePoints(summary, progressPreviewCodePoints) + "…"})
}

func (m *Manager) notifyContent(s *LiveSession, client Client, method string, payload any, eventSeq int64, user *store.Message) {
	if !m.deps.Clients.HistoryRefresh(client) {
		client.Notify(method, payload)
		return
	}
	if !client.NotifyWithin(method, payload, inlineContentBytes) {
		change := map[string]any{"sessionId": s.stored.ID, "eventSeq": eventSeq}
		if user != nil && user.QueueMessageID != "" {
			change["messageId"], change["queueMessageId"] = user.ID, user.QueueMessageID
			change["steer"] = user.Origin != nil && user.Origin.Type == "steer"
		}
		client.Notify("_monkeyai/session/history_changed", change)
	}
}
