// [INPUT]: 依赖会话交付管理、范围凭据和 ACP 参数表。
// [OUTPUT]: 暴露本机交付 MCP 入口及受发起连接约束的展示回执。
// [POS]: 不增加第二个 agent MCP 工具。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"net/http"
)

func (a *App) DeliveriesHTTP(w http.ResponseWriter, r *http.Request) { a.deliveries.ServeHTTP(w, r) }
func (a *App) registerDeliveries() {
	a.withParams("_monkeyai/session/delivery/result", func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
		reason, _ := p["reason"].(string)
		return a.sessions.DeliveryResult(p["sessionId"].(string), p["deliveryId"].(string), p["status"].(string), reason, conn)
	})
}
