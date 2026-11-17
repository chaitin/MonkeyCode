// [INPUT]: 依赖同一 MCP gateway 的 kb_get、会话选库和列表/标签返回契约。
// [OUTPUT]: 聚合所选库的 MCP 详情，提供分页列表与去重标签，不缓存权限或正文。
// [POS]: policy.go 的两项无范围查询适配；执行期读取只经 proxy.go，不依赖 OAuth 控制面。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package knowledge

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"
)

func toolResult(payload any) map[string]any {
	data, _ := json.Marshal(payload)
	return map[string]any{"structuredContent": payload, "content": []any{map[string]any{"type": "text", "text": string(data)}}}
}

func (p *toolPolicy) selected(request *http.Request) ([]map[string]any, error) {
	items := []map[string]any{}
	for _, id := range p.ids {
		item, err := p.readSelected(request, id)
		if err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, nil
}

func (p *toolPolicy) tags(request *http.Request) (map[string]any, error) {
	items, err := p.selected(request)
	if err != nil {
		return nil, err
	}
	tags := []map[string]any{}
	seen := map[string]bool{}
	for _, item := range items {
		values, _ := item["tags"].([]any)
		for _, value := range values {
			tag, _ := value.(map[string]any)
			id, _ := tag["id"].(string)
			if id != "" && !seen[id] {
				tags = append(tags, tag)
				seen[id] = true
			}
		}
	}
	slices.SortFunc(tags, func(a, b map[string]any) int {
		left, _ := a["name"].(string)
		right, _ := b["name"].(string)
		if cmp := strings.Compare(strings.ToLower(left), strings.ToLower(right)); cmp != 0 {
			return cmp
		}
		left, _ = a["id"].(string)
		right, _ = b["id"].(string)
		return strings.Compare(left, right)
	})
	return toolResult(map[string]any{"tags": tags}), nil
}

// list 逐个读取所选库；服务端撤权后不泄露旧名称，也不回退到账号全部资料。
func (p *toolPolicy) list(request *http.Request, args map[string]any) (map[string]any, error) {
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
	books, err := p.selected(request)
	if err != nil {
		return nil, err
	}
	for _, item := range books {
		user, _ := item["user"].(map[string]any)
		category := "shared"
		if item["ownership_type"] == "system" {
			category = "team"
		} else if user["id"] == p.userID {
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
