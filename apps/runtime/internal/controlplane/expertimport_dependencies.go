// [INPUT]: 当前账号的完整分页目录、专家包内技能 ZIP 和规则正文。
// [OUTPUT]: 按个人所有权、名称和包摘要或规则正文核对可复用的依赖 ID。
// [POS]: 专家导入的只读核对步骤；每次提交每类读取一次，同名不同内容保留原件。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package controlplane

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"strings"

	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

type importDependencyIndex map[string]map[string]Document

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
