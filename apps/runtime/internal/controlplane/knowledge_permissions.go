// [INPUT]: 依赖服务端知识库权限、完整授权快照和强 ETag 校验。
// [OUTPUT]: 分离内容写入与整库管理，读取及按原版本保存个人库授权。
// [POS]: 知识库授权边界；仅缺省权限的旧服务端回退创建者规则，不重放写入。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package controlplane

import (
	"context"
	"encoding/json"
	"errors"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"net/http"
)

func (c *ResourceClient) knowledgeAllowed(resource map[string]any, permission string) error {
	value, present := resource["permissions"]
	if !present {
		return c.owner(resource)
	}
	permissions, _ := value.(map[string]any)
	if permissions[permission] != true || (permission == "can_write_content" && (permissions["can_read"] != true || resource["enabled"] == false)) {
		return errors.New("kb_write_forbidden")
	}
	return nil
}

func knowledgeGrants(value any) ([]any, error) {
	grants, ok := value.([]any)
	if !ok || grants == nil {
		return nil, ErrKnowledgeInput
	}
	seen := map[string]bool{}
	for _, value := range grants {
		grant, ok := value.(map[string]any)
		if !ok || (grant["access_level"] != "read_only" && grant["access_level"] != "read_write") {
			return nil, ErrKnowledgeInput
		}
		subject := ""
		for key, value := range grant {
			switch key {
			case "access_level":
				continue
			case "user_id", "group_id":
				id, ok := value.(string)
				canonical, err := store.ResourceID(id)
				if !ok || err != nil || subject != "" {
					return nil, ErrKnowledgeInput
				}
				subject = key + ":" + canonical
				if key == "group_id" && canonical == "00000000-0000-0000-0000-000000000000" {
					subject = "all_users"
				}
			case "all_users":
				if value != true || subject != "" {
					return nil, ErrKnowledgeInput
				}
				subject = "all_users"
			default:
				return nil, ErrKnowledgeInput
			}
		}
		if subject == "" || seen[subject] {
			return nil, ErrKnowledgeInput
		}
		seen[subject] = true
	}
	return grants, nil
}

func (c *ResourceClient) knowledgePermissions(ctx context.Context, action, id string, p map[string]any) (any, error) {
	path := "/api/v1/kb/permissions/list?kb_id=" + id
	options := RequestOptions{}
	if action == "permissions/update" {
		grants, err := knowledgeGrants(p["grants"])
		if err != nil {
			return nil, err
		}
		etag, _ := p["etag"].(string)
		options.Headers, err = revisionHeader(etag, "")
		if err != nil {
			return nil, err
		}
		detail, err := c.knowledgeDetail(ctx, id, RequestOptions{})
		if err != nil {
			return nil, err
		}
		if err := c.knowledgeAllowed(detail.Resource, "can_manage_permissions"); err != nil {
			return nil, err
		}
		path = "/api/v1/kb/permissions/update"
		options.Method = http.MethodPut
		options.Body, err = json.Marshal(map[string]any{"kb_id": id, "grants": grants})
		if err != nil {
			return nil, err
		}
	}
	out, etag, err := c.knowledgeJSON(ctx, path, options)
	if err != nil {
		return nil, err
	}
	revision, valid := safeInteger(out["revision"])
	if _, ok := out["grants"].([]any); !ok || !valid || revision < 1 || etag != `"`+itoa(revision)+`"` {
		return nil, errors.New("invalid_knowledge_response")
	}
	out["etag"] = etag
	return out, nil
}
