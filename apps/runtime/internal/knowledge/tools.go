// [INPUT]: 依赖服务端带 kb_id 的文档接口、工具目录与会话范围。
// [OUTPUT]: 固定检索范围，校验文档请求的 kb_id 后直接转发，列出所选库。
// [POS]: Gateway 的工具策略；按新版接口直接转发，服务端校验文档归属和权限。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package knowledge

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
)

var toolNames = []string{"kb_list", "kb_search", "kb_list_documents", "kb_get_document", "kb_create_document", "kb_update_document", "kb_delete_document"}
var errScope = errors.New("只能访问本会话选中的知识库，请先用 kb_list 查看可用范围")

func documentTool(name string) bool {
	return name == "kb_get_document" || name == "kb_update_document" || name == "kb_delete_document"
}

func allowed(entry *scope, name string) bool {
	if !slices.Contains(toolNames, name) {
		return false
	}
	if entry.upstream.Enabled != nil && !*entry.upstream.Enabled {
		return false
	}
	if value, ok := entry.upstream.ToolStates[name]; ok && !value {
		return false
	}
	if filter := entry.upstream.ToolFilter; filter != nil {
		if slices.Contains(filter.Blacklist, name) || len(filter.Whitelist) > 0 && !slices.Contains(filter.Whitelist, name) {
			return false
		}
	}
	return true
}

func (g *Gateway) tools(ctx context.Context, entry *scope) (map[string]any, error) {
	result, err := g.forward(ctx, entry, "tools/list", map[string]any{})
	if err != nil {
		return nil, err
	}
	tools, ok := result["tools"].([]any)
	if !ok {
		return nil, errors.New("无效的知识库工具目录")
	}
	selected := []any{}
	for _, value := range tools {
		tool, _ := value.(map[string]any)
		name, _ := tool["name"].(string)
		if !allowed(entry, name) {
			continue
		}
		schema, _ := tool["inputSchema"].(map[string]any)
		properties, _ := schema["properties"].(map[string]any)
		if property, ok := properties["kb_id"].(map[string]any); ok {
			property["enum"] = entry.ids
		}
		if property, ok := properties["kb_ids"].(map[string]any); ok {
			if items, ok := property["items"].(map[string]any); ok {
				items["enum"] = entry.ids
			}
		}
		selected = append(selected, tool)
	}
	return map[string]any{"tools": selected}, nil
}

func toolResult(payload any) map[string]any {
	data, _ := json.Marshal(payload)
	return map[string]any{"structuredContent": payload, "content": []any{map[string]any{"type": "text", "text": string(data)}}}
}

func (g *Gateway) call(ctx context.Context, entry *scope, params json.RawMessage) (map[string]any, error) {
	var input struct {
		Name      string         `json:"name"`
		Arguments map[string]any `json:"arguments"`
	}
	if json.Unmarshal(params, &input) != nil || !allowed(entry, input.Name) {
		return nil, errors.New("此知识库工具未启用")
	}
	args := input.Arguments
	if args == nil {
		args = map[string]any{}
	}
	if input.Name == "kb_list" {
		return g.list(ctx, entry, args)
	}
	switch input.Name {
	case "kb_search":
		ids := entry.ids
		if raw, exists := args["kb_ids"]; exists {
			values, ok := raw.([]any)
			if !ok {
				return nil, errScope
			}
			if len(values) > 0 {
				ids = []string{}
				for _, value := range values {
					id, ok := value.(string)
					if !ok || !slices.Contains(entry.ids, id) {
						return nil, errScope
					}
					ids = append(ids, id)
				}
			}
		}
		args["kb_ids"] = ids
	case "kb_list_documents", "kb_create_document", "kb_get_document", "kb_update_document", "kb_delete_document":
		id, _ := args["kb_id"].(string)
		if !slices.Contains(entry.ids, id) {
			return nil, errScope
		}
		if documentTool(input.Name) {
			documentID, _ := args["document_id"].(string)
			if strings.TrimSpace(documentID) == "" {
				return nil, errors.New("document_id 不能为空")
			}
		}
	}
	result, err := g.forward(ctx, entry, "tools/call", map[string]any{"name": input.Name, "arguments": args})
	if err == nil && input.Name == "kb_get_document" && result["isError"] != true {
		document, _ := result["structuredContent"].(map[string]any)
		kbID, _ := document["kb_id"].(string)
		if document["id"] != args["document_id"] || kbID != args["kb_id"] {
			return nil, errScope
		}
	}
	return result, err
}

// list 逐个读取所选库；服务端撤权后不泄露旧名称，也不回退到账号全部资料。
func (g *Gateway) list(ctx context.Context, entry *scope, args map[string]any) (map[string]any, error) {
	if g.lookup == nil {
		return nil, errors.New("知识库目录暂不可用")
	}
	page, size := 1, 20
	for key, target := range map[string]*int{"page": &page, "page_size": &size} {
		if value, exists := args[key]; exists {
			n, ok := value.(float64)
			if !ok || n < 1 || n > 1000000 || n != float64(int(n)) {
				return nil, errors.New("无效的知识库分页")
			}
			*target = int(n)
		}
	}
	if size > 100 {
		return nil, errors.New("知识库每页最多 100 项")
	}
	query, _ := args["q"].(string)
	query = strings.ToLower(strings.TrimSpace(query))
	owner, _ := args["owner"].(string)
	if !slices.Contains([]string{"", "all", "team", "mine", "shared"}, owner) {
		return nil, errors.New("无效的知识库归属")
	}
	tags := []string{}
	if tag, _ := args["tag_id"].(string); tag != "" {
		tags = append(tags, strings.Split(tag, ",")...)
	}
	if values, ok := args["tag_ids"].([]any); ok {
		for _, value := range values {
			if tag, ok := value.(string); ok {
				tags = append(tags, strings.Split(tag, ",")...)
			}
		}
	}
	items := []map[string]any{}
	for _, id := range entry.ids {
		item, err := g.lookup(ctx, id)
		if err != nil {
			return nil, errors.New("所选知识库暂不可用或权限已变更，请重新选择")
		}
		if item["enabled"] != true || item["id"] != id {
			return nil, errScope
		}
		user, _ := item["user"].(map[string]any)
		category := "shared"
		if item["ownership_type"] == "system" {
			category = "team"
		} else if user["id"] == g.userID {
			category = "mine"
		}
		if owner != "" && owner != "all" && category != owner {
			continue
		}
		name, _ := item["name"].(string)
		description, _ := item["description"].(string)
		if !strings.Contains(strings.ToLower(name+" "+description), query) {
			continue
		}
		if !hasTags(item, tags) {
			continue
		}
		items = append(items, item)
	}
	total := len(items)
	start := min((page-1)*size, total)
	data, _ := json.Marshal(items)
	return toolResult(map[string]any{"knowledge_bases": items[start:min(start+size, total)], "total_count": total, "page": page, "page_size": size, "version": fmt.Sprintf("%x", sha256.Sum256(data))}), nil
}

func hasTags(item map[string]any, selected []string) bool {
	if len(selected) == 0 {
		return true
	}
	values, _ := item["tags"].([]any)
	for _, value := range values {
		tag, _ := value.(map[string]any)
		for _, id := range selected {
			if tag["id"] == strings.TrimSpace(id) {
				return true
			}
		}
	}
	return false
}
