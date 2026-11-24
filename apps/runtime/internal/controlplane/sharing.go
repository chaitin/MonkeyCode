// [INPUT]: 依赖账号 API、资源标识校验与服务端分组摘要。
// [OUTPUT]: 提供共享对象校验、请求体构造、分组授权投影、完整分组列表与限量搜索。
// [POS]: 资源客户端共用的授权边界；保留用户和分组区别，根组表示全部成员。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package controlplane

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"

	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

const rootGroupID = "00000000-0000-0000-0000-000000000000"

type GroupSummary struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	ParentID string `json:"parent_id,omitempty"`
}

type ResourceRecipients struct {
	Users  []UserSummary  `json:"users"`
	Groups []GroupSummary `json:"groups"`
}

// ShareTargets 保留用户与分组授权的区别，不展开分组成员。
type ShareTargets struct {
	UserIDs  []string `json:"user_ids,omitempty"`
	GroupIDs []string `json:"group_ids,omitempty"`
}

func ValidateShareTargets(userIDs, groupIDs []string, self string, remove bool) (ShareTargets, error) {
	out := ShareTargets{}
	if count := len(userIDs) + len(groupIDs); count < 1 || count > 100 {
		return out, errors.New("Select 1–100 users or groups")
	}
	for _, target := range []struct {
		ids   []string
		out   *[]string
		group bool
	}{{userIDs, &out.UserIDs, false}, {groupIDs, &out.GroupIDs, true}} {
		seen := map[string]bool{}
		for _, raw := range target.ids {
			id, err := store.ResourceID(raw)
			if err != nil {
				return out, err
			}
			// 根组是合法共享对象：服务端把它转成 all_users 授权，等于共享给全部成员
			if !target.group && !remove && strings.EqualFold(id, self) {
				return out, errors.New("Cannot share a resource with yourself")
			}
			if !seen[id] {
				seen[id] = true
				*target.out = append(*target.out, id)
			}
		}
	}
	return out, nil
}

func (targets ShareTargets) Body(kind, id string) map[string]any {
	body := map[string]any{"resources": []map[string]any{{"type": kind, "id": id}}}
	if len(targets.UserIDs) > 0 {
		body["user_ids"] = targets.UserIDs
	}
	if len(targets.GroupIDs) > 0 {
		body["group_ids"] = targets.GroupIDs
	}
	return body
}

// GroupRecipients 以授权 ID 为准；缺失摘要的授权仍可用 ID 撤销。
func GroupRecipients(ids []any, shared any) ([]GroupSummary, error) {
	known := map[string]GroupSummary{}
	rows, _ := shared.([]any)
	for _, row := range rows {
		group, _ := row.(map[string]any)
		id, _ := group["id"].(string)
		name, _ := group["name"].(string)
		parent, _ := group["parent_id"].(string)
		known[strings.ToLower(id)] = GroupSummary{ID: strings.ToLower(id), Name: name, ParentID: parent}
	}
	out := []GroupSummary{}
	seen := map[string]bool{}
	for _, raw := range ids {
		value, _ := raw.(string)
		id, err := store.ResourceID(value)
		if err != nil {
			return nil, err
		}
		if seen[id] {
			continue
		}
		seen[id] = true
		group := known[id]
		group.ID = id
		if group.Name == "" {
			group.Name = id
		}
		out = append(out, group)
	}
	return out, nil
}

// ErrGroupListUnsupported 表示服务端仍要求搜索关键词，不支持不带关键词列出分组。
var ErrGroupListUnsupported = errors.New("Server requires a group search keyword")

// SearchGroups 以空关键词列出全部分组，仅在按名称搜索时限制结果数量。
// 旧服务端对缺少 q 的请求回 400，这里转成 ErrGroupListUnsupported 让客户端退回关键词搜索。
func (c *ResourceClient) SearchGroups(ctx context.Context, query string, limit int) ([]GroupSummary, error) {
	q := strings.TrimSpace(query)
	if len(q) > 200 {
		return nil, errors.New("Group search query must be at most 200 bytes")
	}
	if limit == 0 {
		limit = 20
	}
	if limit < 1 || limit > 100 {
		return nil, errors.New("Group search limit must be 1–100")
	}
	path := "/api/v1/groups"
	if q != "" {
		params := url.Values{"q": {q}, "limit": {fmt.Sprint(limit)}}
		path += "?" + params.Encode()
	}
	var response map[string]any
	if err := c.api.Request(ctx, path, http.MethodGet, nil, &response); err != nil {
		if q == "" && IsStatus(err, http.StatusBadRequest) {
			return nil, ErrGroupListUnsupported
		}
		return nil, err
	}
	rows, ok := response["groups"].([]any)
	if !ok {
		return nil, errors.New("Invalid group search response")
	}
	groups := []GroupSummary{}
	seen := map[string]bool{}
	for _, row := range rows {
		group, _ := row.(map[string]any)
		name, hasName := group["name"].(string)
		rawID, _ := group["id"].(string)
		id, err := store.ResourceID(rawID)
		if err != nil || !hasName {
			return nil, errors.New("Invalid group search response")
		}
		if seen[id] {
			continue
		}
		// 服务端列出全部分组时会带上虚拟根组作为树根，根组和顶层分组的 parent_id 可能是 null；没有父组就留空。
		// 根组保留给客户端画树，勾选它等于共享给全部成员。
		parentID := ""
		if parent, _ := group["parent_id"].(string); parent != "" {
			if parentID, err = store.ResourceID(parent); err != nil {
				return nil, errors.New("Invalid group search response")
			}
		}
		seen[id] = true
		groups = append(groups, GroupSummary{ID: id, Name: name, ParentID: parentID})
	}
	if q != "" && len(groups) > limit {
		groups = groups[:limit]
	}
	return groups, nil
}
