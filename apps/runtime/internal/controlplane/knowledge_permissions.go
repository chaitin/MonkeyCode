// [INPUT]: 依赖服务端知识库权限、完整授权快照和强 ETag 校验。
// [OUTPUT]: 读取个人库授权与待审对象。首版草稿可读取无版本快照；写入仍按原版本校验逐项结果。
// [POS]: 知识库授权边界；仅缺省权限的旧服务端回退创建者规则，不重放写入。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package controlplane

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"

	"github.com/chaitin/MonkeyAI/runtime/internal/store"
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

func knowledgeGrants(value any) (map[string]string, error) {
	grants, ok := value.([]any)
	if !ok || grants == nil {
		return nil, ErrKnowledgeInput
	}
	levels := map[string]string{}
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
			case "all_users":
				if value != true || subject != "" {
					return nil, ErrKnowledgeInput
				}
				subject = "group_id:" + rootGroupID
			default:
				return nil, ErrKnowledgeInput
			}
		}
		if subject == "" || levels[subject] != "" {
			return nil, ErrKnowledgeInput
		}
		levels[subject] = grant["access_level"].(string)
	}
	return levels, nil
}

// 已撤销的对象可以出现在结果中；其余对象必须逐项对应本次快照。
func matchesKnowledgeGrants(results any, id, approval string, levels map[string]string) bool {
	rows, ok := results.([]any)
	if !ok || len(rows) == 0 {
		return false
	}
	seen := make(map[string]bool, len(rows))
	matched, pending := 0, false
	for _, value := range rows {
		row, _ := value.(map[string]any)
		subject, _ := row["subject_id"].(string)
		kind, _ := row["subject_type"].(string)
		subject, err := store.ResourceID(subject)
		key := kind + "_id:" + subject
		if err != nil || (kind != "user" && kind != "group") || row["resource_type"] != "kb" || row["resource_id"] != id || seen[key] {
			return false
		}
		seen[key] = true
		switch row["status"] {
		case "revoked":
			if levels[key] != "" {
				return false
			}
			continue
		case "pending":
			if approval == "" || row["approval_id"] != approval {
				return false
			}
			pending = true
		case "denied", "effective":
		default:
			return false
		}
		if level := levels[key]; level == "" || row["access_level"] != level {
			return false
		}
		matched++
	}
	return matched == len(levels) && pending == (approval != "")
}

func (c *ResourceClient) knowledgePermissions(ctx context.Context, action, id string, p map[string]any) (any, error) {
	path := "/api/v1/kb/permissions/list?kb_id=" + id
	options := RequestOptions{}
	var levels map[string]string
	if action == "permissions/update" {
		var err error
		levels, err = knowledgeGrants(p["grants"])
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
		options.Body, err = json.Marshal(map[string]any{"kb_id": id, "grants": p["grants"]})
		if err != nil {
			return nil, err
		}
	}
	out, response, err := c.knowledgeJSON(ctx, path, options)
	if err != nil {
		return nil, err
	}
	if action == "permissions/update" && response.StatusCode == http.StatusAccepted {
		approval, err := contentApproval(out, id)
		if err != nil {
			return nil, err
		}
		if !matchesKnowledgeGrants(out["results"], id, approval.ApprovalID, levels) {
			return nil, errors.New("invalid_knowledge_response")
		}
		return map[string]any{"resource_id": approval.ResourceID, "approval_id": approval.ApprovalID, "results": out["results"]}, nil
	}
	if rows, present := out["results"]; levels != nil && present && !matchesKnowledgeGrants(rows, id, "", levels) {
		return nil, errors.New("invalid_knowledge_response")
	}
	etag := response.Header.Get("ETag")
	if action == "permissions/list" && out["revision"] == nil && etag == "" {
		grants, hasGrants := out["grants"].([]any)
		if _, hasPending := out["pending_shares"].([]any); hasPending && hasGrants && len(grants) == 0 {
			return out, nil
		}
	}
	revision, valid := safeInteger(out["revision"])
	if _, ok := out["grants"].([]any); !ok || !valid || revision < 1 || etag != `"`+itoa(revision)+`"` {
		return nil, errors.New("invalid_knowledge_response")
	}
	out["etag"] = etag
	return out, nil
}
