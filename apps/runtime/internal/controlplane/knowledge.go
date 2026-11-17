// [INPUT]: 依赖账号 API、知识库权限、强 ETag 校验和图标表单编码。
// [OUTPUT]: 提供知识库及目录节点的分页读取和按权限写入；图标随元信息保存，正文图片委托账号读取，保留原 ETag、文档版本和父节点。
// [POS]: 知识库控制面适配；正文不进入配置目录，写入不自动重放。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package controlplane

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

const knowledgeDocumentMaxBytes = 1 << 20

var ErrKnowledgeInput = errors.New("invalid_knowledge_input")

func knowledgePath(id, documentID string) (string, error) {
	path := "/api/v1/kb"
	for i, value := range []string{id, documentID} {
		if value == "" {
			continue
		}
		if _, err := store.ResourceID(value); err != nil || (i == 1 && id == "") {
			return "", ErrKnowledgeInput
		}
		if i == 1 {
			path += "/documents"
		}
		path += "/" + value
	}
	return path, nil
}

func knowledgeQuery(p map[string]any, documents bool) (string, error) {
	query := url.Values{}
	for key, max := range map[string]int64{"page": 1000000, "page_size": 100} {
		number, ok := safeInteger(p[key])
		if !ok || number < 1 || number > max {
			return "", ErrKnowledgeInput
		}
		query.Set(key, strconv.FormatInt(number, 10))
	}
	if q, ok := p["q"].(string); ok {
		if len(q) > 16000 {
			return "", ErrKnowledgeInput
		}
		query.Set("q", q)
	}
	if documents {
		if status, _ := p["status"].(string); status != "" {
			if !slices.Contains([]string{"pending", "learning", "learned", "failed"}, status) {
				return "", ErrKnowledgeInput
			}
			query.Set("status", status)
		}
	} else {
		owner, _ := p["owner"].(string)
		if !slices.Contains([]string{"all", "team", "mine", "shared"}, owner) {
			return "", ErrKnowledgeInput
		}
		query.Set("owner", owner)
		if tags, ok := p["tag_ids"].([]any); ok {
			if len(tags) > 100 {
				return "", ErrKnowledgeInput
			}
			for _, tag := range tags {
				id, ok := tag.(string)
				if _, err := store.ResourceID(id); !ok || err != nil {
					return "", ErrKnowledgeInput
				}
				query.Add("tag_ids", id)
			}
		}
	}
	return "?" + query.Encode(), nil
}

func knowledgeInput(input any, document bool) (map[string]any, error) {
	values, ok := input.(map[string]any)
	if !ok {
		return nil, ErrKnowledgeInput
	}
	allowed := []string{"name", "description", "avatar"}
	if document {
		allowed = []string{"title", "content", "source_type", "file_name", "mime_type", "size_bytes", "parent_id", "node_type", "expected_revision"}
	}
	for key, value := range values {
		if !slices.Contains(allowed, key) {
			return nil, ErrKnowledgeInput
		}
		if key == "avatar" {
			// 图标由 knowledgeSaveBody 执行有界解码，不能进入文档输入。
			continue
		} else if key == "parent_id" {
			if value == nil {
				continue
			}
			id, ok := value.(string)
			if _, err := store.ResourceID(id); !ok || err != nil {
				return nil, ErrKnowledgeInput
			}
		} else if key == "expected_revision" {
			if n, valid := safeInteger(value); !valid || n < 1 {
				return nil, ErrKnowledgeInput
			}
		} else if key == "size_bytes" {
			if n, valid := safeInteger(value); !valid || n < 0 || n > knowledgeDocumentMaxBytes {
				return nil, ErrKnowledgeInput
			}
		} else if text, valid := value.(string); !valid || !utf8.ValidString(text) || len(text) > knowledgeDocumentMaxBytes {
			return nil, ErrKnowledgeInput
		}
	}
	nameKey := "name"
	if document {
		nameKey = "title"
	}
	name, _ := values[nameKey].(string)
	if strings.TrimSpace(name) == "" || utf8.RuneCountInString(name) > 200 {
		return nil, ErrKnowledgeInput
	}
	if document {
		content, _ := values["content"].(string)
		source, _ := values["source_type"].(string)
		nodeType, _ := values["node_type"].(string)
		if !slices.Contains([]string{"", "document", "folder"}, nodeType) || !slices.Contains([]string{"text", "file", "url"}, source) {
			return nil, ErrKnowledgeInput
		}
		if nodeType == "folder" {
			if content != "" || source != "text" {
				return nil, ErrKnowledgeInput
			}
		} else if strings.TrimSpace(content) == "" {
			return nil, ErrKnowledgeInput
		}
	}
	return values, nil
}

// knowledgeJSON 保留原响应 ETag；读取预算覆盖文档正文的 JSON 转义。
func (c *ResourceClient) knowledgeJSON(ctx context.Context, path string, options RequestOptions) (map[string]any, string, error) {
	options.NoRedirect = true
	response, err := c.fetchDetail(ctx, path, options)
	if err != nil {
		return nil, "", err
	}
	defer response.Body.Close()
	if response.StatusCode == http.StatusNoContent {
		return map[string]any{}, "", nil
	}
	const max = 8 << 20
	data, err := io.ReadAll(io.LimitReader(response.Body, max+1))
	var out map[string]any
	if err != nil || len(data) > max || json.Unmarshal(data, &out) != nil || out == nil {
		return nil, "", errors.New("invalid_knowledge_response")
	}
	return out, response.Header.Get("ETag"), nil
}

func (c *ResourceClient) knowledgeDetail(ctx context.Context, id string, options RequestOptions) (*ResourceDetail, error) {
	path, err := knowledgePath(id, "")
	if err != nil {
		return nil, err
	}
	out, etag, err := c.knowledgeJSON(ctx, path, options)
	if err != nil {
		return nil, err
	}
	revision, valid := safeInteger(out["revision"])
	resourceID, _ := out["id"].(string)
	if _, err := store.ResourceID(resourceID); err != nil || (id != "" && resourceID != id) {
		return nil, errors.New("invalid_knowledge_response")
	}
	if !valid || revision < 1 || etag != `"`+itoa(revision)+`"` {
		return nil, errors.New("resource_revision_unavailable")
	}
	return &ResourceDetail{Resource: out, ETag: etag}, nil
}

func (c *ResourceClient) Knowledge(ctx context.Context, action string, p map[string]any) (any, error) {
	id, _ := p["id"].(string)
	documentID, _ := p["documentId"].(string)
	documents := strings.HasPrefix(action, "documents/")
	if (action != "list" && action != "save" && id == "") || (slices.Contains([]string{"documents/get", "documents/delete", "documents/move", "documents/restudy"}, action) && documentID == "") {
		return nil, ErrKnowledgeInput
	}
	path, err := knowledgePath(id, documentID)
	if err != nil {
		return nil, err
	}
	if action == "assets/get" {
		name, _ := p["name"].(string)
		return c.knowledgeAsset(ctx, id, name)
	}
	if action == "permissions/list" || action == "permissions/update" {
		return c.knowledgePermissions(ctx, action, id, p)
	}
	if documents && documentID == "" {
		path += "/documents"
	}
	if action == "get" {
		return c.knowledgeDetail(ctx, id, RequestOptions{})
	}
	if action == "list" || action == "documents/list" {
		query, err := knowledgeQuery(p, documents)
		if err != nil {
			return nil, err
		}
		out, _, err := c.knowledgeJSON(ctx, path+query, RequestOptions{})
		if err == nil {
			key := "knowledge_bases"
			if documents {
				key = "items"
			}
			items, valid := out[key].([]any)
			total, totalValid := safeInteger(out["total_count"])
			if !valid || !totalValid || total < 0 || out["page"] != p["page"] || out["page_size"] != p["page_size"] || len(items) > int(p["page_size"].(float64)) {
				return nil, errors.New("invalid_knowledge_response")
			}
			for _, value := range items {
				item, ok := value.(map[string]any)
				resourceID, _ := item["id"].(string)
				if _, idErr := store.ResourceID(resourceID); !ok || idErr != nil || (documents && item["kb_id"] != id) {
					return nil, errors.New("invalid_knowledge_response")
				}
			}
		}
		return out, err
	}
	options := RequestOptions{Method: http.MethodGet}
	if action == "documents/restudy" {
		path = "/api/v1/kb/documents/restudy"
		options.Method = http.MethodPost
		options.Body, err = json.Marshal(map[string]any{"kb_id": id, "document_id": documentID})
		if err != nil {
			return nil, err
		}
	} else if action == "documents/move" || action == "documents/batch" {
		input, inputErr := knowledgeOperationInput(p["input"], action == "documents/batch")
		if inputErr != nil {
			return nil, inputErr
		}
		path, _ = knowledgePath(id, "")
		if action == "documents/move" {
			input["id"] = documentID
			path += "/documents/move"
		} else {
			path += "/documents/batch"
		}
		options.Method = http.MethodPost
		options.Body, err = json.Marshal(input)
		if err != nil {
			return nil, err
		}
	} else if strings.HasSuffix(action, "save") {
		input, err := knowledgeInput(p["input"], documents)
		if err != nil {
			return nil, err
		}
		if documents {
			options.Body, err = json.Marshal(input)
		} else {
			options.Body, options.Headers, err = knowledgeSaveBody(input)
		}
		if err != nil {
			return nil, err
		}
		options.Method = http.MethodPost
		if (!documents && id != "") || documentID != "" {
			options.Method = http.MethodPut
		}
	} else if strings.HasSuffix(action, "delete") {
		options.Method = http.MethodDelete
		if documents {
			if value, exists := p["expectedRevision"]; exists {
				revision, valid := safeInteger(value)
				if !valid || revision < 1 {
					return nil, ErrKnowledgeInput
				}
				options.Headers, err = revisionHeader(`"`+itoa(revision)+`"`, "")
				if err != nil {
					return nil, err
				}
			}
		}
	} else if action != "documents/get" {
		return nil, ErrKnowledgeInput
	}
	if options.Method != http.MethodGet {
		if !documents && id != "" {
			etag, _ := p["etag"].(string)
			headers, err := revisionHeader(etag, "")
			if err != nil {
				return nil, err
			}
			for key, value := range options.Headers {
				headers[key] = value
			}
			options.Headers = headers
		}
		if id != "" {
			detail, err := c.knowledgeDetail(ctx, id, RequestOptions{})
			if err != nil {
				return nil, err
			}
			permission := "can_manage_knowledge_base"
			if documents {
				permission = "can_write_content"
			} else if action == "delete" {
				permission = "can_delete_knowledge_base"
			}
			if err := c.knowledgeAllowed(detail.Resource, permission); err != nil {
				return nil, err
			}
		}
	}
	if action == "save" {
		return c.knowledgeDetail(ctx, id, options)
	}
	out, _, err := c.knowledgeJSON(ctx, path, options)
	if err == nil && documents && action != "documents/batch" && options.Method != http.MethodDelete && (out["kb_id"] != id || (documentID != "" && out["id"] != documentID)) {
		return nil, errors.New("invalid_knowledge_response")
	}
	return out, err
}
