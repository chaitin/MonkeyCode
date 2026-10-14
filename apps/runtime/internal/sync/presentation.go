/**
 * [INPUT]: 依赖服务端专家目录行与它已读取的清单。
 * [OUTPUT]: 提供 ExpertDisplay、ExpertSkillDescriptions 与 ServerExpert 查找，给设置视图和会话状态补展示字段。
 * [POS]: sync 的专家展示投影；多语言、头像与标签只用于展示，不进包版本或会话配置。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package sync

import "github.com/chaitin/MonkeyAI/runtime/internal/controlplane"

// ExpertDisplay 是专家摘要要补的展示字段；没有的字段不出现，界面按缺省处理。
func ExpertDisplay(expert ServerExpert) map[string]any {
	out := map[string]any{}
	if expert.NameI18n != nil {
		out["name_i18n"] = expert.NameI18n
	}
	if expert.DescriptionI18n != nil {
		out["description_i18n"] = expert.DescriptionI18n
	}
	if expert.AvatarPath != "" {
		out["avatar_path"] = expert.AvatarPath
	}
	if len(expert.Tags) > 0 {
		out["tags"] = expert.Tags
	}
	return out
}

// ExpertSkillDescriptions 是专家清单里各技能说明的翻译，按 skill/server/<id> 索引；清单还没读到时为空。
func ExpertSkillDescriptions(expert ServerExpert) map[string]controlplane.Localized {
	out := map[string]controlplane.Localized{}
	if expert.Manifest == nil {
		return out
	}
	for _, skill := range expert.Manifest.Skills {
		if skill.DescriptionI18n != nil {
			out["skill/server/"+skill.ID] = skill.DescriptionI18n
		}
	}
	return out
}

// ServerExpert 按 id 找服务端专家（副本）。
func (r *ResourceSync) ServerExpert(id string) (ServerExpert, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, expert := range r.experts {
		if expert.ID == id {
			return expert, true
		}
	}
	return ServerExpert{}, false
}
