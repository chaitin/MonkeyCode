// [INPUT]: 依赖账号知识库客户端、当前账号身份和 ACP 参数表。
// [OUTPUT]: 注册知识库、图标、正文图片、内容和读写授权的账号方法，保留图标上传、权限和版本错误，暴露会话范围 MCP 入口。
// [POS]: 账号代理边界；写入前核对服务器与用户，远程执行通道不开放。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"context"
	"errors"
	"net/http"
	"strings"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
)

// KnowledgeHTTP 仅供本机引擎访问；网关自行验证会话凭据。
func (a *App) KnowledgeHTTP(w http.ResponseWriter, r *http.Request) { a.knowledge.ServeHTTP(w, r) }

func (a *App) registerKnowledge() {
	for _, action := range []string{"list", "get", "image", "assets/get", "save", "delete", "permissions/list", "permissions/update", "documents/restudy", "documents/list", "documents/get", "documents/save", "documents/delete", "documents/move", "documents/batch"} {
		a.withParams("_monkeyai/kb/"+action, func(ctx context.Context, conn *jsonrpc.Conn, p params) (any, error) {
			if a.api == nil {
				return nil, jsonrpc.InvalidRequest("auth_required")
			}
			if p["userId"] != a.opts.UserID || strings.TrimRight(p["serverUrl"].(string), "/") != strings.TrimRight(a.api.ServerURL, "/") {
				return nil, jsonrpc.InvalidRequest("account_changed")
			}
			if action == "image" {
				if a.resources == nil {
					return nil, errors.New("resource_image_unavailable")
				}
				return a.resources.KnowledgeImage(ctx, p["id"].(string))
			}
			result, err := controlplane.NewResourceClient(a.api, a.opts.UserID).Knowledge(ctx, action, p)
			if action == "list" && controlplane.IsStatus(err, 404) {
				return nil, jsonrpc.InvalidRequest("knowledge_unavailable")
			}
			var apiErr *controlplane.Error
			if errors.As(err, &apiErr) {
				switch {
				case apiErr.Status == 412 && action == "permissions/update":
					return nil, jsonrpc.InvalidRequest("kb_permissions_conflict")
				case apiErr.Status == 412 && strings.HasPrefix(action, "documents/"):
					return nil, jsonrpc.InvalidRequest("document_revision_conflict")
				case apiErr.Code == "kb_write_forbidden", apiErr.Code == "precondition_required":
					return nil, jsonrpc.InvalidRequest(apiErr.Code)
				case apiErr.Code == "kb_avatar_invalid", apiErr.Code == "kb_avatar_too_large", apiErr.Code == "kb_avatar_unavailable", apiErr.Code == "kb_form_invalid":
					return nil, jsonrpc.InvalidRequest(apiErr.Code)
				}
			}
			return result, err
		})
	}
}
