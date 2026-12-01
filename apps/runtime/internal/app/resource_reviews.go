// [INPUT]: 依赖当前登录账号、固定的控制面查询端点和资源标识校验。
// [OUTPUT]: 读取作者清单及分享快照。资源不存在与旧服务端缺少查询接口分别返回。
// [POS]: 管理页的账号读取入口。执行目录和会话选择不读取这些数据。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strconv"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

func (a *App) registerResourceReviews() {
	for _, route := range []string{"mine", "share-history"} {
		a.withParams("_monkeyai/resources/"+route, func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
			if a.api == nil {
				return nil, jsonrpc.InvalidRequest("auth_required")
			}
			if !a.accountMatches(p) {
				return nil, jsonrpc.InvalidRequest("account_changed")
			}
			query := url.Values{"resource_type": {p["kind"].(string)}}
			path := "/api/v1/resources/mine"
			if route == "mine" {
				page, ok := p["page"].(float64)
				if !ok || page < 1 || page > 1_000_000 || page != float64(int(page)) {
					return nil, jsonrpc.InvalidParams("invalid_page")
				}
				query.Set("page", strconv.Itoa(int(page)))
				query.Set("page_size", "100")
			} else {
				id, err := store.ResourceID(p["id"].(string))
				if err != nil {
					return nil, jsonrpc.InvalidParams("invalid_id")
				}
				query.Set("resource_id", id)
				path = "/api/v1/resources/shares"
			}
			response, err := a.api.Fetch(ctx, path+"?"+query.Encode(), controlplane.RequestOptions{NoRedirect: true})
			var apiError *controlplane.Error
			if route == "share-history" && errors.As(err, &apiError) && apiError.Status == http.StatusNotFound && apiError.Code == "not_found" {
				return nil, err
			}
			if controlplane.IsStatus(err, http.StatusNotFound) || controlplane.IsStatus(err, http.StatusMethodNotAllowed) {
				return map[string]bool{"unsupported": true}, nil
			}
			if err != nil {
				return nil, err
			}
			defer response.Body.Close()
			const maxBytes = 16 << 20
			body, err := io.ReadAll(io.LimitReader(response.Body, maxBytes+1))
			if err != nil {
				return nil, err
			}
			if response.StatusCode != http.StatusOK || len(body) > maxBytes || !json.Valid(body) {
				return nil, errors.New("invalid_resource_review_response")
			}
			return json.RawMessage(body), nil
		})
	}
}
