// [INPUT]: 依赖控制面云环境客户端、当前账号和 ACP 参数表。
// [OUTPUT]: 注册云电脑查询与幂等变更。镜像目录 404 返回 null，已启用的空目录返回 []。
// [POS]: 控制端账号代理；核对服务端与用户，远程执行通道不开放这些方法。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"net/http"
	"strings"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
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
		if api.Status == 403 && api.Code != "host_access_denied" {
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
	for _, name := range []string{"list", "get", "operations", "change", "specifications", "images", "hosts", "runtime"} {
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
			switch name {
			case "list", "hosts", "operations":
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
				} else if name == "hosts" {
					data, err = a.api.EnvironmentHosts(ctx, int(page), int(size))
				} else {
					data, err = a.api.EnvironmentOperations(ctx, id, int(page), int(size))
				}
			case "get":
				data, err = a.api.GetEnvironment(ctx, a.opts.UserID, id)
			case "specifications":
				data, err = a.api.EnvironmentSpecifications(ctx)
			case "images":
				data, err = a.api.EnvironmentImages(ctx)
				if controlplane.IsStatus(err, http.StatusNotFound) {
					// --- RPC 会把有切片类型的 nil 编码为 []。缺少接口须显式返回 JSON null。 ---
					data, err = nil, nil
				}
			case "runtime":
				data, err = a.api.EnvironmentRuntime(ctx, id)
			case "change":
				var change controlplane.EnvironmentChange
				raw, errEncode := json.Marshal(p)
				if errEncode != nil || json.Unmarshal(raw, &change) != nil {
					return environmentResult(nil, controlplane.ErrEnvironmentInput, false), nil
				}
				data, err = a.api.MutateEnvironment(ctx, a.opts.UserID, change)
			}
			return environmentResult(data, err, name == "change"), nil
		})
	}
}
