// [INPUT]: 依赖审批仲裁、可信控制端和持久交互记录。
// [OUTPUT]: 提供会话观察者校验与已受理答案的提交入口。
// [POS]: App 持久操作到审批队列的接缝；授权在受理前校验，连接退出不撤销已受理答案。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"context"
	"encoding/json"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

func (m *Manager) CanAnswerInteraction(sessionID string, client Client) bool {
	return client != nil && m.approvals.eligible(sessionID, client)
}

func (m *Manager) AnswerInteraction(ctx context.Context, sessionID, requestID, version, answerID string, response json.RawMessage) (*store.InteractionRecord, error) {
	return m.approvals.Answer(ctx, sessionID, requestID, version, answerID, response, nil)
}
