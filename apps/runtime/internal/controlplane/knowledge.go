// [INPUT]: 依赖账号 API、知识库权限、强 ETag 校验和图标表单编码。
// [OUTPUT]: 提供知识库及目录节点的分页读取和按权限写入；图标随元信息保存，正文图片委托账号读取，保留原 ETag、文档版本和父节点。整库保存区分正式版本与待审草稿。重命名只提交标题和读取版本。原件读取和文件导入交给 knowledge_files。
// [POS]: 知识库控制面适配。正文创建、更新和读取共用 16 MiB 正文预算。JSON 请求固定访问原路径，移动、删除和重学委托 knowledge_operations。 作者首版编辑使用审核单核对同一草稿。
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

const (
	knowledgeMetadataMaxBytes = 1 << 20
	knowledgeDocumentMaxBytes = 16 << 20
	knowledgeJSONMaxBytes     = 8 << 20
	// 服务端提取的正文最多 16 MiB，每个字节最多可编码为六字节 JSON 转义。
	knowledgeDocumentJSONMaxBytes = 6*knowledgeDocumentMaxBytes + (1 << 20)
)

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

func knowledgeInput(input any, document bool, documentID string) (map[string]any, error) {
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
		} else {
			text, valid := value.(string)
			limit := knowledgeMetadataMaxBytes
			if key == "content" {
				limit = knowledgeDocumentMaxBytes
				if strings.IndexByte(text, 0) >= 0 {
					return nil, ErrKnowledgeInput
				}
			}
			if !valid || len(text) > limit || !utf8.ValidString(text) {
				return nil, ErrKnowledgeInput
			}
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
	if document && documentID != "" && (len(values) == 1 || (len(values) == 2 && values["expected_revision"] != nil)) {
		return values, nil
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
func (c *ResourceClient) knowledgeJSON(ctx context.Context, path string, options RequestOptions) (map[string]any, *http.Response, error) {
	return c.readKnowledgeJSON(ctx, path, options, knowledgeJSONMaxBytes)
}

func (c *ResourceClient) readKnowledgeJSON(ctx context.Context, path string, options RequestOptions, max int64) (map[string]any, *http.Response, error) {
	options.NoRedirect = true
	response, err := c.fetchDetail(ctx, path, options)
	if err != nil {
		return nil, nil, err
	}
	defer response.Body.Close()
	if response.StatusCode == http.StatusNoContent {
		return map[string]any{}, response, nil
	}
	data, err := io.ReadAll(io.LimitReader(response.Body, max+1))
	var out map[string]any
	if err != nil || int64(len(data)) > max || json.Unmarshal(data, &out) != nil || out == nil {
		return nil, nil, errors.New("invalid_knowledge_response")
	}
	return out, response, nil
}

func (c *ResourceClient) knowledgeDetail(ctx context.Context, id string, options RequestOptions) (*ResourceDetail, error) {
	return c.readKnowledgeDetail(ctx, id, options, false)
}

func (c *ResourceClient) readKnowledgeDetail(ctx context.Context, id string, options RequestOptions, editing bool) (*ResourceDetail, error) {
	path, err := knowledgePath(id, "")
	if err != nil {
		return nil, err
	}
	out, response, err := c.knowledgeJSON(ctx, path, options)
	if err != nil {
		return nil, err
	}
	if response.StatusCode == http.StatusAccepted && (options.Method == http.MethodPost || options.Method == http.MethodPut) {
		approval, err := contentApproval(out, id)
		if err != nil {
			return nil, err
		}
		return &ResourceDetail{ApprovalReceipt: approval}, nil
	}
	etag := response.Header.Get("ETag")
	revision, valid := safeInteger(out["revision"])
	resourceID, _ := out["id"].(string)
	if _, err := store.ResourceID(resourceID); err != nil || (id != "" && resourceID != id) {
		return nil, errors.New("invalid_knowledge_response")
	}
	if editing && etag == "" && IsOwnerCreationDraft(out, id, c.userID) {
		return &ResourceDetail{Resource: out}, nil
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
	if action == "documents/original" {
		rawURL, _ := p["url"].(string)
		return c.knowledgeOriginal(ctx, id, documentID, rawURL)
	}
	if strings.HasPrefix(action, "imports/") {
		return c.knowledgeImport(ctx, path, action, p)
	}
	if action == "assets/get" {
		name, _ := p["name"].(string)
		return c.knowledgeAsset(ctx, id, name)
	}
	if action == "permissions/list" || action == "permissions/update" {
		return c.knowledgePermissions(ctx, action, id, p)
	}
	if slices.Contains([]string{"documents/delete", "documents/move", "documents/restudy", "documents/batch"}, action) {
		return c.knowledgeDocumentOperation(ctx, action, id, documentID, p)
	}
	if documents && documentID == "" {
		path += "/documents"
	}
	if action == "get" {
		return c.readKnowledgeDetail(ctx, id, RequestOptions{}, p["forEdit"] == true)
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
	if strings.HasSuffix(action, "save") {
		input, err := knowledgeInput(p["input"], documents, documentID)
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
	} else if action != "documents/get" {
		return nil, ErrKnowledgeInput
	}
	if options.Method != http.MethodGet {
		approvalID, _ := p["draftApprovalId"].(string)
		if !documents && id != "" && (action != "save" || approvalID == "" || p["etag"] != nil && p["etag"] != "") {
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
			detail, err := c.readKnowledgeDetail(ctx, id, RequestOptions{}, action == "save" && approvalID != "")
			if err != nil {
				return nil, err
			}
			permission := "can_manage_knowledge_base"
			if documents {
				permission = "can_write_content"
			} else if action == "delete" {
				permission = "can_delete_knowledge_base"
			}
			firstDraft := IsOwnerCreationDraft(detail.Resource, id, c.userID)
			if action == "save" && options.Headers.Get("If-Match") == "" && (!firstDraft || detail.Resource["approval_id"] != approvalID) {
				return nil, errors.New("resource_revision_required")
			}
			if !firstDraft {
				if err := c.knowledgeAllowed(detail.Resource, permission); err != nil {
					return nil, err
				}
			}
		}
	}
	if action == "save" {
		return c.knowledgeDetail(ctx, id, options)
	}
	limit := int64(knowledgeJSONMaxBytes)
	if documents {
		limit = knowledgeDocumentJSONMaxBytes
	}
	out, _, err := c.readKnowledgeJSON(ctx, path, options, limit)
	if err == nil && documents && (out["kb_id"] != id || (documentID != "" && out["id"] != documentID)) {
		return nil, errors.New("invalid_knowledge_response")
	}
	return out, err
}
