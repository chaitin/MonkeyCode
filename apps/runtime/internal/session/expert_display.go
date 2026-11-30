// [INPUT]: 依赖专家清单、客户端当前展示语言与引擎展示数据契约。
// [OUTPUT]: 按与界面相同的回退顺序选择专家名称和简介，不修改原始专家定义。
// [POS]: 专家展示到模型上下文的投影边界。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"sort"
	"strings"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
)

func expertDisplay(expert *CompiledExpert, language string) *engine.ExpertDisplay {
	if expert == nil {
		return nil
	}
	definition := expert.Definition
	return &engine.ExpertDisplay{
		ID:          definition.ID,
		Name:        LocalizedExpertText(definition.NameI18n, language, definition.Name),
		Description: LocalizedExpertText(definition.DescriptionI18n, language, definition.Description),
	}
}

// LocalizedExpertText 与客户端共用回退顺序；JSON 输出的语言键按字典序排列。
func LocalizedExpertText(values controlplane.Localized, language, fallback string) string {
	keys := make([]string, 0, len(values))
	for tag, value := range values {
		if strings.TrimSpace(value) != "" {
			keys = append(keys, tag)
		}
	}
	sort.Strings(keys)
	wanted := strings.ToLower(language)
	family := strings.SplitN(wanted, "-", 2)[0]
	for _, key := range keys {
		if strings.EqualFold(key, wanted) {
			return values[key]
		}
	}
	for _, key := range keys {
		if strings.EqualFold(key, family) {
			return values[key]
		}
	}
	for _, key := range keys {
		if strings.SplitN(strings.ToLower(key), "-", 2)[0] == family {
			return values[key]
		}
	}
	return fallback
}
