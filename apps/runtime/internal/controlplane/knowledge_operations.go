// [INPUT]: 依赖知识库操作参数、有效写权限与服务端 ids/expected_revisions 契约。
// [OUTPUT]: 转换移动、删除和重学请求，校验逐项回执；单篇失败返回错误，批量保留部分成功。
// [POS]: 客户端固定操作入口到服务端 REST 的适配边界；不补读文档，不重放写入。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package controlplane

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strings"

	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

func (c *ResourceClient) knowledgeDocumentOperation(ctx context.Context, action, kbID, documentID string, p map[string]any) (any, error) {
	batch := action == "documents/batch"
	operation := strings.TrimPrefix(action, "documents/")
	input := map[string]any{"ids": []any{documentID}}
	if batch || operation == "move" {
		var err error
		input, err = knowledgeOperationInput(p["input"], batch)
		if err != nil {
			return nil, err
		}
		if batch {
			operation = input["action"].(string)
			delete(input, "action")
		} else {
			input["ids"] = []any{documentID}
			if revision, exists := input["expected_revision"]; exists {
				input["expected_revisions"] = map[string]any{documentID: revision}
				delete(input, "expected_revision")
			}
		}
	} else if operation == "delete" {
		if value, exists := p["expectedRevision"]; exists {
			if revision, valid := safeInteger(value); !valid || revision < 1 {
				return nil, ErrKnowledgeInput
			}
			input["expected_revisions"] = map[string]any{documentID: value}
		}
	}
	path, err := knowledgePath(kbID, "")
	if err != nil {
		return nil, err
	}
	path += "/documents/" + operation
	if operation == "restudy" {
		path = "/api/v1/kb/documents/restudy"
		input["kb_id"] = kbID
	}
	body, err := json.Marshal(input)
	if err != nil {
		return nil, err
	}
	detail, err := c.knowledgeDetail(ctx, kbID, RequestOptions{})
	if err != nil {
		return nil, err
	}
	if err := c.knowledgeAllowed(detail.Resource, "can_write_content"); err != nil {
		return nil, err
	}
	out, _, err := c.knowledgeJSON(ctx, path, RequestOptions{Method: http.MethodPost, Body: body})
	if err != nil {
		return nil, err
	}
	if err := validateKnowledgeOperationResult(out, input["ids"].([]any)); err != nil {
		return nil, err
	}
	if failed := out["failed"].([]any); !batch && len(failed) > 0 {
		return nil, errors.New(failed[0].(map[string]any)["reason"].(string))
	}
	return out, nil
}

// 每个请求节点必须且只能出现在一个结果集合中，不能把缺失回执视为成功。
func validateKnowledgeOperationResult(out map[string]any, ids []any) error {
	succeeded, successOK := out["succeeded"].([]any)
	failed, failureOK := out["failed"].([]any)
	invalid := errors.New("invalid_knowledge_response")
	if !successOK || !failureOK || len(succeeded)+len(failed) != len(ids) {
		return invalid
	}
	pending := make(map[string]bool, len(ids))
	for _, value := range ids {
		id, _ := value.(string)
		pending[id] = true
	}
	consume := func(value any) bool {
		id, ok := value.(string)
		if !ok || !pending[id] {
			return false
		}
		delete(pending, id)
		return true
	}
	for _, value := range succeeded {
		if !consume(value) {
			return invalid
		}
	}
	for _, value := range failed {
		failure, ok := value.(map[string]any)
		reason, _ := failure["reason"].(string)
		if !ok || strings.TrimSpace(reason) == "" || !consume(failure["id"]) {
			return invalid
		}
	}
	return nil
}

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
