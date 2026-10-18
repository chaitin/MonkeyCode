// [INPUT]: 依赖操作信封、设备目标、上传引用、会话队列和引擎应答错误。
// [OUTPUT]: 持久受理入队与立即发送；协商后返回队列修订，本机返回完整投影。
// [POS]: 操作日志与现有队列的接缝；原队列仍负责输入持久化和调度。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"errors"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/operation"
	"github.com/chaitin/MonkeyAI/runtime/internal/session"
)

func (a *App) queueOperation(ctx context.Context, conn *jsonrpc.Conn, p params, input session.QueueRequest) (result any, err error) {
	defer func() {
		if err == nil {
			if a.clients.QueueHTTP(conn) {
				if response, ok := result.(map[string]any); ok {
					result = map[string]any{"sessionId": input.SessionID, "eventSeq": response["eventSeq"], "queueChanged": true}
					return
				}
			}
			result = a.sessions.ClientQueue(ctx, input.SessionID, result)
		}
	}()
	target, err := a.queueUploadTarget(ctx, input)
	if err != nil {
		return nil, err
	}
	request, _, err := a.operationRequest(ctx, "_monkeyai/session/queue", p)
	if err != nil {
		return nil, err
	}
	if request == nil {
		return a.queueWithUploads(ctx, input, conn, target)
	}
	if input.Action != "add" && input.Action != "sendNow" {
		return nil, jsonrpc.InvalidParams("unsupported_operation")
	}
	_, err = a.operations.Execute(ctx, *request, func(task context.Context, attempt *operation.Attempt) (any, error) {
		if err := attempt.BindMessage(input.SessionID, input.ID); err != nil {
			return nil, err
		}
		_, err := a.queueWithUploads(task, input, conn, target)
		receipt := map[string]any{"sessionId": input.SessionID, "clientMessageId": input.ID, "action": input.Action}
		// add 的完成只确认消息已入队；后续执行状态继续由队列和会话事件提供。
		if input.Action == "add" {
			return receipt, err
		}
		if err != nil {
			var rejected *engine.RPCError
			var validation *jsonrpc.Error
			if !errors.As(err, &rejected) && !errors.As(err, &validation) {
				return nil, errors.Join(operation.ErrUnknown, err)
			}
			return nil, err
		}
		// 引擎确认后出队没能落盘，也不能把残留的发送占位当作已完成变更。
		queue, readErr := a.store.Queue(input.SessionID)
		if readErr != nil || queue.DispatchingID == input.ID {
			return nil, operation.ErrUnknown
		}
		for _, message := range queue.Messages {
			if message.ID == input.ID && message.Steer != nil && message.Steer.State == "unconfirmed" {
				return nil, operation.ErrUnknown
			}
		}
		return receipt, nil
	})
	if err != nil {
		return nil, err
	}
	// 日志只保存变更回执。首次提交与重试都另读当前快照，不能回放过期队列。
	return a.sessions.Queue(ctx, session.QueueRequest{SessionID: input.SessionID, Action: "get"}, conn)
}
