// [INPUT]: 当前账号的完整分页目录、专家包内技能 ZIP 和规则正文。
// [OUTPUT]: 预览和提交共用受限依赖检查。按名称、个人所有权和内容核对可复用 ID，返回首个受阻资源。
// [POS]: 专家导入的只读核对步骤；每次提交每类读取一次，同名不同内容保留原件。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package controlplane

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

type importDependencyIndex map[string]map[string]Document

type ExpertDependencyCheck struct {
	FailedResource string `json:"failedResource,omitempty"`
	Error          string `json:"error,omitempty"`
	reused         map[string]string
}

// CheckExpertDependencies 只读核对禁止新建的依赖。提交时重新核对，并绑定这次读到的 ID。
func (c *ResourceClient) CheckExpertDependencies(ctx context.Context, pkg *store.ExpertPackage, reuseOnly []string) ExpertDependencyCheck {
	result := ExpertDependencyCheck{reused: make(map[string]string)}
	index := importDependencyIndex{}
	check := func(kind, name string, data []byte, input map[string]any) bool {
		key := kind + ":" + name
		id, err := index.match(ctx, c, kind, name, data, input)
		if err != nil {
			result.FailedResource, result.Error = key, err.Error()
		} else if id == "" {
			result.FailedResource, result.Error = key, "member_resource_denied"
		} else {
			result.reused[key] = id
		}
		return result.Error == ""
	}
	if slices.Contains(reuseOnly, "skill") {
		for _, skill := range pkg.Skills {
			if !check("skill", skill.Name, skill.Package, nil) {
				return result
			}
		}
	}
	if slices.Contains(reuseOnly, "rule") {
		for _, rule := range pkg.Rules {
			if !check("rule", rule.Name, nil, map[string]any{"content": rule.Content}) {
				return result
			}
		}
	}
	return result
}

func (index importDependencyIndex) match(ctx context.Context, c *ResourceClient, kind, name string, data []byte, input map[string]any) (string, error) {
	rows := index[kind]
	if rows == nil {
		key := resourcePaths[kind]
		catalog := &Catalog{}
		_, err := catalog.RefreshList(ctx, c.api, "/api/v1/"+key+"?owner=mine", key, func(doc Document) (Document, error) { return doc, nil })
		if err != nil {
			return "", errors.New("expert_import_catalog_unavailable")
		}
		rows = map[string]Document{}
		for _, item := range catalog.Current()[key].([]any) {
			row, ok := item.(map[string]any)
			if !ok || c.owner(row) != nil {
				continue
			}
			rowName, _ := row["name"].(string)
			folded := strings.ToLower(strings.TrimSpace(rowName))
			if _, exists := rows[folded]; exists {
				rows[folded] = nil
			} else {
				rows[folded] = row
			}
		}
		index[kind] = rows
	}
	row, found := rows[strings.ToLower(name)]
	if !found {
		return "", nil
	}
	if row == nil || row["name"] != name {
		return "", errors.New("expert_import_dependency_conflict")
	}
	if kind == "skill" && row["package_sha256"] != fmt.Sprintf("%x", sha256.Sum256(data)) ||
		kind == "rule" && row["content"] != input["content"] {
		return "", errors.New("expert_import_dependency_conflict")
	}
	id, _ := row["id"].(string)
	if _, err := store.ResourceID(id); err != nil {
		return "", errors.New("expert_import_catalog_unavailable")
	}
	return id, nil
}
