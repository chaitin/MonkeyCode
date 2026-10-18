// [INPUT]: 依赖交互投递、已验证会话控制权限和共享正文读取预算。
// [OUTPUT]: 只按投递引用读取待决交互正文，拒绝其他连接与已结束交互。
// [POS]: 交互数据通道入口，回答仍由持久操作受理。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"

	"github.com/chaitin/MonkeyAI/runtime/internal/access"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

func (a *App) interactionReadHTTP(w http.ResponseWriter, r *http.Request, auth *access.Context) {
	if a.sessions == nil || a.operations == nil {
		a.readHTTP(w, r, auth, access.SessionControl, "interaction", nil)
		return
	}
	readers := map[string]readonlyQuery{"_monkeyai/session/interaction/get": func(ctx context.Context, raw json.RawMessage) (any, error) {
		p, err := parseParams(raw)
		if err != nil {
			return nil, err
		}
		values := make([]string, 4)
		for i, key := range []string{"sessionId", "requestId", "interactionVersion", "deliveryId"} {
			values[i], err = p.requireString(key)
			if err != nil {
				return nil, err
			}
		}
		result, err := a.sessions.ReadInteractionBody(ctx, values[0], values[1], values[2], values[3])
		if errors.Is(err, store.ErrInteractionMissing) {
			return nil, &jsonrpc.Error{Code: -32002, Message: "interaction_not_found"}
		}
		return result, err
	}}
	a.readHTTP(w, r, auth, access.SessionControl, "interaction", readers)
}
