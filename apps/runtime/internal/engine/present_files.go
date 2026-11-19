// [INPUT]: 引擎内置交付请求及 runtime 持久受理结果。
// [OUTPUT]: 回传匹配请求和会话的正式交付回执。
// [POS]: stdio 交付协议边界；不注册 MCP 工具。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package engine

import (
	"context"
	"encoding/json"
	"errors"
)

type DeliveryRequest struct {
	RequestID       string          `json:"request_id"`
	SessionID       string          `json:"session_id"`
	ParentSessionID string          `json:"parent_session_id,omitempty"`
	ToolCallID      string          `json:"tool_call_id"`
	Input           json.RawMessage `json:"arguments"`
}

func (e *OhMyAgent) RespondDelivery(ctx context.Context, request *DeliveryRequest, result any, deliveryErr error) error {
	current, err := e.live()
	if err != nil {
		return err
	}
	params := map[string]any{"request_id": request.RequestID, "session_id": request.SessionID}
	if deliveryErr != nil {
		params["error"] = deliveryErr.Error()
	} else {
		params["result"] = result
	}
	raw, err := current.call(ctx, "delivery/respond", params, request.SessionID, callOptions{timeout: quickTimeout})
	if err != nil {
		return err
	}
	var response struct {
		Status string `json:"status"`
	}
	if json.Unmarshal(raw, &response) != nil || response.Status != "ok" {
		return errors.New("引擎没有确认交付回执")
	}
	return nil
}
