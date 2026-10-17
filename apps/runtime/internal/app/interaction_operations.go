// [INPUT]: 依赖操作信封、会话观察权限、审批持久仲裁与原始回答。
// [OUTPUT]: 受理前拒绝超限答案，持久保存可查询结果；重复或迟到回答不重放。
// [POS]: 远程审批的显式受理入口；JSON-RPC response 兼容路径仍由审批队列接收。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"encoding/json"
	"errors"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/operation"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

func (a *App) registerInteractionOperations() {
	a.initReadHTTP()
	a.interactionReadSlots = make(chan struct{}, 2)
	a.withParams("_monkeyai/session/interaction/answer", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		sessionID, _ := p.requireString("sessionId")
		requestID, _ := p.requireString("requestId")
		version, _ := p.requireString("interactionVersion")
		answerID, _ := p.requireString("answerId")
		if normalized, err := operation.NormalizeID(version); err != nil || normalized != version {
			return nil, jsonrpc.InvalidParams("invalid_interactionVersion")
		}
		if normalized, err := operation.NormalizeID(answerID); err != nil || normalized != answerID {
			return nil, jsonrpc.InvalidParams("invalid_answerId")
		}
		request, _, err := a.operationRequest(ctx, "_monkeyai/session/interaction/answer", p)
		if err != nil {
			return nil, err
		}
		if request == nil || request.OperationID != answerID {
			return nil, jsonrpc.InvalidParams("invalid_operationId")
		}
		response, err := json.Marshal(p["response"])
		if err != nil {
			return nil, err
		}
		if err := store.ValidateInteractionResponse(response); err != nil {
			return nil, jsonrpc.InvalidParams(err.Error())
		}
		allowed := a.sessions.CanAnswerInteraction(sessionID, conn)
		return a.operations.Execute(ctx, *request, func(task context.Context, attempt *operation.Attempt) (any, error) {
			if !allowed {
				return nil, denied()
			}
			if err := attempt.BindSession(sessionID); err != nil {
				return nil, err
			}
			record, err := a.sessions.AnswerInteraction(task, sessionID, requestID, version, answerID, response)
			if errors.Is(err, store.ErrInteractionResolved) {
				return nil, jsonrpc.InvalidParams("already_resolved")
			}
			if errors.Is(err, store.ErrInteractionConflict) {
				return nil, jsonrpc.InvalidParams("idempotency_conflict")
			}
			if errors.Is(err, store.ErrInteractionMissing) {
				return nil, jsonrpc.InvalidParams("interaction_not_found")
			}
			if record != nil && record.AnswerID == answerID && record.State != "resolved" {
				return nil, operation.ErrUnknown
			}
			if err != nil {
				return nil, err
			}
			return map[string]any{"sessionId": sessionID, "requestId": requestID, "interactionVersion": version, "answerId": answerID, "state": record.State}, nil
		})
	})
}
