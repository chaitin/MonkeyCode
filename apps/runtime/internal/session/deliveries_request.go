// [INPUT]: 引擎可信交付请求、原始调用与既有成果管理器。
// [OUTPUT]: 异步核验、持久化并回传交付事实或真实错误。
// [POS]: 不阻塞 stdio 读取循环；展示回执继续由原 ACP 链路处理。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"context"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/delivery"
	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
)

func (m *Manager) onDeliveryRequest(request *engine.DeliveryRequest) {
	// RPC responses are read by the same stdout loop that invokes this callback.
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
		defer cancel()
		result, err := m.acceptDelivery(ctx, request)
		if responseErr := m.deps.Engine.RespondDelivery(ctx, request, result, err); responseErr != nil {
			m.log("交付回执未确认: " + responseErr.Error())
		}
	}()
}

func (m *Manager) acceptDelivery(ctx context.Context, request *engine.DeliveryRequest) (any, error) {
	input, hash, err := delivery.Parse(request.Input)
	if err != nil {
		return nil, err
	}
	scope := request.SessionID
	if request.ParentSessionID != "" {
		scope = request.ParentSessionID
	}
	meta := delivery.Meta{SessionID: request.SessionID, ParentSessionID: request.ParentSessionID, ToolCallID: request.ToolCallID}
	return m.PresentFiles(ctx, scope, meta, input, hash)
}
