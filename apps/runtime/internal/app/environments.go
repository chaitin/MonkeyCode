// [INPUT]: 依赖控制面云环境客户端、当前账号和 ACP 参数表。
// [OUTPUT]: 注册云电脑列表、详情、操作历史和幂等变更，返回可判定与未知结果。
// [POS]: 控制端账号代理；核对服务端与用户，远程执行通道不开放这些方法。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"errors"
	"math"
	"strings"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/tunnel"
)

func environmentResult(data any, err error, write bool) any {
	if err == nil {
		return map[string]any{"data": data}
	}
	code, uncertain := "unavailable", write
	var api *controlplane.Error
	if errors.As(err, &api) {
		if api.Code != "" {
			code = api.Code
		}
		if api.Status >= 400 && api.Status < 500 && api.Status != 408 {
			uncertain = false
		}
		if api.Status == 401 {
			code = "auth_required"
		}
		if api.Status == 403 {
			code = "permission_denied"
		}
		if api.Status == 404 && code == "unavailable" {
			code = "unsupported"
		}
	}
	if errors.Is(err, controlplane.ErrEnvironmentInput) {
		code, uncertain = "invalid_environment_input", false
	}
	if errors.Is(err, controlplane.ErrEnvironmentResponse) {
		code = "invalid_environment_response"
	}
	return map[string]any{"data": nil, "error": map[string]any{"code": code, "uncertain": uncertain}}
}

func (a *App) registerEnvironments() {
	for _, name := range []string{"list", "get", "operations", "change"} {
		a.withParams("_monkeyai/environments/"+name, func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
			if a.api == nil {
				return environmentResult(nil, &controlplane.Error{Status: 401}, false), nil
			}
			if p["userId"] != a.opts.UserID || strings.TrimRight(p["serverUrl"].(string), "/") != strings.TrimRight(a.api.ServerURL, "/") {
				return nil, jsonrpc.InvalidRequest("account_changed")
			}
			var data any
			var err error
			id, _ := p["id"].(string)
			if name == "list" || name == "operations" {
				page, size := p["page"].(float64), p["page_size"].(float64)
				if page != math.Trunc(page) || size != math.Trunc(size) || page < 1 || page > 100000 || size < 1 || size > 100 {
					return environmentResult(nil, controlplane.ErrEnvironmentInput, false), nil
				}
				if name == "list" {
					data, err = a.api.ListEnvironments(ctx, a.opts.UserID, int(page), int(size))
					var failure *controlplane.Error
					if errors.As(err, &failure) && failure.Status == 404 {
						err = &controlplane.Error{Status: 404, Code: "unsupported"}
					}
				} else {
					data, err = a.api.EnvironmentOperations(ctx, id, int(page), int(size))
				}
			} else if name == "get" {
				data, err = a.api.GetEnvironment(ctx, a.opts.UserID, id)
			} else {
				generation, _ := p["generation"].(float64)
				if generation < 0 || generation > float64(tunnel.MaxSafeInteger) || generation != math.Trunc(generation) {
					return environmentResult(nil, controlplane.ErrEnvironmentInput, false), nil
				}
				label, _ := p["name"].(string)
				data, err = a.api.MutateEnvironment(ctx, a.opts.UserID, p["action"].(string), id, label, p["request_key"].(string), uint64(generation))
			}
			return environmentResult(data, err, name == "change"), nil
		})
	}
}
