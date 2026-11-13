// [INPUT]: 依赖知识库移动/批量请求和资源标识校验。
// [OUTPUT]: 校验操作、节点数量、父节点、排序邻居与原版本，复制允许的字段。
// [POS]: 知识库写入的输入边界；权限与 HTTP 发送仍由 knowledge.go 负责。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package controlplane

import (
	"slices"

	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

func knowledgeOperationInput(value any, batch bool) (map[string]any, error) {
	input, ok := value.(map[string]any)
	if !ok {
		return nil, ErrKnowledgeInput
	}
	allowed := []string{"parent_id", "prev_id", "next_id", "expected_revision"}
	if batch {
		allowed = []string{"action", "ids", "parent_id", "expected_revisions"}
	}
	out := map[string]any{}
	for key, value := range input {
		if !slices.Contains(allowed, key) {
			return nil, ErrKnowledgeInput
		}
		if key == "parent_id" && value == nil {
			out[key] = nil
			continue
		}
		if key == "expected_revision" {
			if n, valid := safeInteger(value); !valid || n < 1 {
				return nil, ErrKnowledgeInput
			}
			out[key] = value
			continue
		}
		if key == "action" || key == "ids" || key == "expected_revisions" {
			out[key] = value
			continue
		}
		id, ok := value.(string)
		if _, err := store.ResourceID(id); !ok || err != nil {
			return nil, ErrKnowledgeInput
		}
		out[key] = id
	}
	if !batch || input["action"] == "move" {
		if _, ok := input["parent_id"]; !ok {
			return nil, ErrKnowledgeInput
		}
	}
	if batch {
		action, _ := input["action"].(string)
		ids, ok := input["ids"].([]any)
		if !slices.Contains([]string{"move", "delete"}, action) || !ok || len(ids) == 0 || len(ids) > 200 {
			return nil, ErrKnowledgeInput
		}
		seen := map[string]bool{}
		for _, value := range ids {
			id, ok := value.(string)
			if _, err := store.ResourceID(id); !ok || err != nil || seen[id] {
				return nil, ErrKnowledgeInput
			}
			seen[id] = true
		}
		if value, present := input["expected_revisions"]; present {
			revisions, ok := value.(map[string]any)
			if !ok || len(revisions) != len(ids) {
				return nil, ErrKnowledgeInput
			}
			for id, value := range revisions {
				if n, valid := safeInteger(value); !seen[id] || !valid || n < 1 {
					return nil, ErrKnowledgeInput
				}
			}
		}
	}
	return out, nil
}
