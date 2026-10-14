/**
 * [INPUT]: 依赖服务端专家目录行与它已读取的清单。
 * [OUTPUT]: 提供 ExpertDisplay、ExpertSkillDisplay 与 ServerExpert 查找，给设置视图和会话状态补展示字段。
 * [POS]: sync 的专家展示投影；多语言、头像与标签只用于展示，不进包版本或会话配置。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package sync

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

// ExpertSkillDisplay 是专家清单里各技能的展示字段，按 skill/server/<id> 索引；清单还没读到时为空。
// 摘要里技能的 name 是命令名、不翻译；title 是显示名（与命令名不同时才带），name_i18n 翻译显示名，description_i18n 翻译说明。
func ExpertSkillDisplay(expert ServerExpert) map[string]map[string]any {
	out := map[string]map[string]any{}
	if expert.Manifest == nil {
		return out
	}
	for _, skill := range expert.Manifest.Skills {
		item := map[string]any{}
		command := skill.Name
		if skill.CommandName != nil {
			command = *skill.CommandName
		}
		if skill.Name != "" && skill.Name != command {
			item["title"] = skill.Name
		}
		if skill.NameI18n != nil {
			item["name_i18n"] = skill.NameI18n
		}
		if skill.DescriptionI18n != nil {
			item["description_i18n"] = skill.DescriptionI18n
		}
		if len(item) > 0 {
			out["skill/server/"+skill.ID] = item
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
