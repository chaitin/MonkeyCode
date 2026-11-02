// [INPUT]: 依赖会话配置版本、资源选择、服务名称映射和目录展示信息。
// [OUTPUT]: 在锁内投影配置与资源；专家切换和未知提交计入更新状态，补齐含本机翻译的专家展示和工具名问题。
// [POS]: 资源协调器的只读投影；供查询、写入回执和通知共用。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	resourcesync "github.com/chaitin/MonkeyAI/runtime/internal/sync"
	"strings"
)

func (r *Resources) state(s *LiveSession) map[string]any {
	prefs := r.preferences(s)
	r.mu.Lock()
	_, preparing := r.skillTasks[s.stored.ID]
	r.mu.Unlock()
	out := map[string]any{"sessionId": s.stored.ID, "instance": s.resourceInstance, "snapshot": nil, "updating": s.resourceTask != nil || preparing || s.expertSwitching || s.stored.PendingExpertSwitch != nil, "preferences": prefs, "preferencesRevision": preferencesRevision(s), "configurationRevision": s.stored.ConfigurationRevision}
	if r.deps.resources != nil {
		ids := []string{}
		for _, id := range sortedKeys(prefs.Enabled) {
			if prefs.Enabled[id] && strings.HasPrefix(id, "skill/") {
				ids = append(ids, id)
			}
		}
		out["skillPreparations"] = r.deps.resources.SkillStates(ids)
	}
	if s.resourceSnapshot != nil {
		out["snapshot"] = s.resourceSnapshot
	}
	var errText *string
	switch {
	case s.skillPreparationError != "":
		errText = &s.skillPreparationError
	case s.resourceError != "":
		errText = &s.resourceError
	case s.connectorError != "":
		errText = &s.connectorError
	case s.resourceTask == nil:
		if problem := r.ruleProblem(s); problem != "" {
			errText = &problem
		}
	}
	if errText != nil {
		out["error"] = *errText
	} else {
		out["error"] = nil
	}
	if s.hasConnectors {
		// runtimeName 让客户端把快照里的引擎服务名对回连接器，目录还没同步下来时也认得出
		engineNames := map[string]string{}
		for name, key := range s.serverKeys {
			engineNames[key] = name
		}
		connectors := resourcesync.StripRawTools(s.connectors)
		for _, connector := range connectors {
			if id, _ := connector["id"].(string); id != "" {
				if name, ok := engineNames[store.ConnectorServerKey(id)]; ok {
					connector["runtimeName"] = name
				}
			}
		}
		out["connectors"] = connectors
		issues := append(append([]map[string]any{}, s.connectorIssues...), s.toolNameIssues...)
		if r.deps.local.McpError() != "" {
			issues = append(append([]map[string]any{}, issues...), map[string]any{"code": "local_mcp_unreadable", "blocking": false})
		}
		out["connectorIssues"] = issues
	} else if r.deps.local.McpError() != "" {
		out["connectorIssues"] = []map[string]any{{"code": "local_mcp_unreadable", "blocking": false}}
	}
	if expert := s.resourceExpert; expert != nil {
		summary := map[string]any{"id": expert.ID, "name": expert.Definition.Name, "description": expert.Definition.Description, "skills": expert.Skills, "ruleIds": expert.Definition.RuleIDs, "connectors": expert.Definition.Connectors, "scope": expert.Scope, "origin": expert.Origin}
		if expert.Definition.NameI18n != nil {
			summary["name_i18n"] = expert.Definition.NameI18n
		}
		if expert.Definition.DescriptionI18n != nil {
			summary["description_i18n"] = expert.Definition.DescriptionI18n
		}
		// 服务端专家的翻译、头像与标签取目录当前值：只用于展示，会话里的专家快照不变
		if expert.Server && r.deps.resources != nil {
			if current, ok := r.deps.resources.ServerExpert(expert.ID); ok {
				for key, value := range resourcesync.ExpertDisplay(current) {
					summary[key] = value
				}
				display := resourcesync.ExpertSkillDisplay(current)
				skills := []map[string]any{}
				for _, skill := range expert.Skills {
					item := map[string]any{"id": skill.ID, "name": skill.Name, "description": skill.Description}
					if skill.Invokable != nil {
						item["invokable"] = *skill.Invokable
					}
					for key, value := range display[skill.ID] {
						item[key] = value
					}
					skills = append(skills, item)
				}
				summary["skills"] = skills
			}
		}
		if expert.User != nil {
			summary["user"] = expert.User
		}
		if expert.OwnershipType != "" {
			summary["ownership_type"] = expert.OwnershipType
		}
		out["expert"] = summary
	}
	if s.stored.SkillSelectionNeedsReview != nil {
		out["skillSelectionNeedsReview"] = *s.stored.SkillSelectionNeedsReview
	}
	if s.removedSkills != nil {
		out["removedSkills"] = s.removedSkills
	}
	return out
}
