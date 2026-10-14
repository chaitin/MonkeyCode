/**
 * [INPUT]: 依赖控制面目录里原样下发的 name_i18n / description_i18n 映射与 tags 列表。
 * [OUTPUT]: 提供 Localized 与 SanitizeLocalized、SanitizeTags、ResourcePath，供目录投影与界面视图共用。
 * [POS]: controlplane 的展示字段清洗；格式不对只丢自身，不让一个字段连累整行资源。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package controlplane

import (
	"encoding/json"
	"maps"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"
)

// 服务端按 BCP 47 规范化语言标签并限制条目与长度；这里再兜一层，异常数据不进界面
const (
	maxLocalizedEntries = 32
	maxLocalizedRunes   = 4000
)

var languageTag = regexp.MustCompile(`^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8}){0,4}$`)

// Localized 是资源的多语言文本（语言标签 → 文本）。解码时只留合法标签到非空字符串的条目，
// 整体不是对象就当作没有；空映射序列化前置为 nil，配合 omitempty 不下发。
type Localized map[string]string

// UnmarshalJSON 宽松解码：格式不对不报错，避免一行资源因展示字段被整体丢弃。
func (l *Localized) UnmarshalJSON(data []byte) error {
	var raw any
	if json.Unmarshal(data, &raw) != nil {
		*l = nil
		return nil
	}
	*l = SanitizeLocalized(raw)
	return nil
}

// SanitizeLocalized 清洗一份原始映射；没有可用条目时返回 nil。
func SanitizeLocalized(value any) Localized {
	raw, ok := value.(map[string]any)
	if !ok {
		if typed, isTyped := value.(Localized); isTyped {
			raw = map[string]any{}
			for key, text := range typed {
				raw[key] = text
			}
		} else if typed, isTyped := value.(map[string]string); isTyped {
			raw = map[string]any{}
			for key, text := range typed {
				raw[key] = text
			}
		} else {
			return nil
		}
	}
	out := Localized{}
	// 按标签排序再截断：map 遍历无序，否则每次刷新留下的语言不同，目录指纹跟着变
	for _, key := range slices.Sorted(maps.Keys(raw)) {
		item := raw[key]
		text, isString := item.(string)
		if !isString || !languageTag.MatchString(key) || strings.TrimSpace(text) == "" || utf8.RuneCountInString(text) > maxLocalizedRunes {
			continue
		}
		if len(out) >= maxLocalizedEntries {
			break
		}
		out[key] = text
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

// LocalizedFields 把一行原始资源里的两份映射清洗后放回去：可用的保留，不可用的删掉键。
func LocalizedFields(row map[string]any) {
	for _, key := range []string{"name_i18n", "description_i18n"} {
		if _, present := row[key]; !present {
			continue
		}
		if clean := SanitizeLocalized(row[key]); clean != nil {
			row[key] = toAny(clean)
		} else {
			delete(row, key)
		}
	}
}

func toAny(l Localized) map[string]any {
	out := map[string]any{}
	for key, text := range l {
		out[key] = text
	}
	return out
}

// SanitizeTags 只留 id 与名称都非空的标签，按 id 去重；dropped 表示有条目被丢弃（便于上报一次）。
// 原值不是列表时返回空列表并记为 dropped。
func SanitizeTags(value any) (tags []map[string]any, dropped bool) {
	tags = []map[string]any{}
	list, isList := value.([]any)
	if !isList {
		return tags, value != nil
	}
	seen := map[string]bool{}
	for _, item := range list {
		tag, isObject := item.(map[string]any)
		id, hasID := tag["id"].(string)
		name, hasName := tag["name"].(string)
		if !isObject || !hasID || id == "" || !hasName || strings.TrimSpace(name) == "" || seen[id] {
			dropped = true
			continue
		}
		seen[id] = true
		tags = append(tags, map[string]any{"id": id, "name": name})
	}
	return tags, dropped
}

// ResourcePath 判断服务端给的读取路径能否交给 Fetch：必须是本服务器的绝对路径。
func ResourcePath(value any) (string, bool) {
	path, ok := value.(string)
	return path, ok && strings.HasPrefix(path, "/") && !strings.HasPrefix(path, "//")
}
