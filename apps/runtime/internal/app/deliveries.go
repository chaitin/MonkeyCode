// [INPUT]: 依赖会话交付管理和 ACP 参数表。
// [OUTPUT]: 保留受发起连接约束的成果展示回执。
// [POS]: 成果受理由内置工具 stdio 请求驱动，不暴露交付 MCP。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
)

func (a *App) registerDeliveries() {
	a.withParams("_monkeyai/session/delivery/result", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		reason, _ := p["reason"].(string)
		return a.sessions.DeliveryResult(p["sessionId"].(string), p["deliveryId"].(string), p["status"].(string), reason, conn)
	})
}
