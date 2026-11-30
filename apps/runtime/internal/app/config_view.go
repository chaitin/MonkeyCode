// [INPUT]: 依赖同步层已区分旧版默认值和明确禁用的模型目录、资源和能力快照、本机配置与会话共用的规则投影。
// [OUTPUT]: 声明设备支持逐项修改资源默认值，并按部署身份声明账号目录写入能力。构造设置视图、账号恢复动作、模型目录与专家依赖缺失信息，提供各用途可用的默认模型，保留本机及能力专家的名称和简介翻译，提供新目标默认预算；预算配置读取失败时不伪装成无上限。
// [POS]: App 的资源视图投影；资源写入由 resources.go 承担。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package app

import (
	"encoding/json"
	"strings"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/remote"
	"github.com/chaitin/MonkeyAI/runtime/internal/session"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	configsync "github.com/chaitin/MonkeyAI/runtime/internal/sync"
)

// modelsCatalog 给资源清单用的模型列表，以及目录是否就绪。
func (a *App) modelsCatalog() ([]session.CatalogResource, bool) {
	out := []session.CatalogResource{}
	for _, model := range a.models.List() {
		data, _ := json.Marshal(model)
		var raw map[string]any
		_ = json.Unmarshal(data, &raw)
		entry := session.CatalogResource{ID: model.ID, Name: model.DisplayName, Scope: model.Scope, Origin: model.Origin, OwnershipType: model.OwnershipType, Revision: raw["revision"]}
		if user, ok := raw["user"].(map[string]any); ok {
			entry.User = user
		}
		if shared, ok := raw["shared_users"].([]any); ok {
			entry.SharedUsers = shared
		}
		if shared, ok := raw["shared_groups"].([]any); ok {
			entry.SharedGroups = shared
		}
		out = append(out, entry)
	}
	ready := a.configSync != nil && a.configSync.Status().Version != nil
	return out, ready
}

func toMap(value any) map[string]any {
	data, _ := json.Marshal(value)
	var out map[string]any
	_ = json.Unmarshal(data, &out)
	if out == nil {
		out = map[string]any{}
	}
	return out
}

// missingExpertSkills：本机专家引用的技能已被确认删除（目录同步成功且不再列出）；目录没同步成功时不下结论。
func (a *App) missingExpertSkills() map[string]any {
	out := map[string]any{}
	if a.resources == nil || !a.resources.SkillsConfirmed() {
		return out
	}
	experts, _ := session.LocalExperts(a.opts.ProfileDir)
	for _, expert := range experts {
		missing := []map[string]any{}
		for _, id := range expert.SkillIDs {
			if !strings.HasPrefix(id, "skill/server/") || a.resources.SkillListed(strings.TrimPrefix(id, "skill/server/")) {
				continue
			}
			var name any
			if found := a.resources.SkillName(strings.TrimPrefix(id, "skill/server/")); found != "" {
				name = found
			} else if found := a.library.ExpertSkillName(expert.ID, id); found != "" {
				name = found
			}
			missing = append(missing, map[string]any{"id": id, "name": name})
		}
		if len(missing) > 0 {
			out[expert.ID] = missing
		}
	}
	return out
}

// nextConfigRevision 为视图或读取回执保留序号，不表示服务端目录已同步成功。
func (a *App) nextConfigRevision() int64 {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.viewRev++
	return a.viewRev
}

func visibleLocalPickerExpert(e session.CompiledExpert, hasSkill func(string) bool) bool {
	if e.Server {
		return false
	}
	if e.Enabled && e.Error == "" {
		return true
	}
	if e.Error != "expert_skill_unavailable" {
		return false
	}
	for _, id := range e.Definition.SkillIDs {
		if !hasSkill(id) {
			return false
		}
	}
	return true
}

// pickerExpertSummaries 投影选择器详情；聊天索引只需同一可见范围内的文字。
func pickerExpertSummaries(library session.LibrarySnapshot, serverSkills []configsync.ServerSkill, serverExperts []configsync.ServerExpert) []map[string]any {
	skillMetadata := map[string]map[string]any{}
	for _, skill := range serverSkills {
		name := skill.Name
		if skill.CommandName != nil {
			name = *skill.CommandName
		}
		invokable := false
		if skill.Invokable != nil {
			invokable = *skill.Invokable
		}
		skillMetadata["skill/server/"+skill.ID] = map[string]any{"id": "skill/server/" + skill.ID, "name": name, "description": skill.Description, "invokable": invokable}
	}
	for _, skill := range library.Skills {
		if skill.Error != "" {
			continue
		}
		name := skill.Name
		if skill.CommandName != "" {
			name = skill.CommandName
		}
		invokable := false
		if skill.Invokable != nil {
			invokable = *skill.Invokable
		}
		skillMetadata[skill.ID] = map[string]any{"id": skill.ID, "name": name, "description": skill.Description, "invokable": invokable}
	}
	expertSummaries := []map[string]any{}
	for _, e := range library.Experts {
		if !visibleLocalPickerExpert(e, func(id string) bool { return skillMetadata[id] != nil }) {
			continue
		}
		var skills any = e.Skills
		if !e.Enabled {
			list := []map[string]any{}
			for _, id := range e.Definition.SkillIDs {
				list = append(list, skillMetadata[id])
			}
			skills = list
		}
		summary := map[string]any{"id": e.ID, "name": e.Definition.Name, "description": e.Definition.Description, "skills": skills, "ruleIds": e.Definition.RuleIDs, "connectors": e.Definition.Connectors, "scope": e.Scope, "origin": e.Origin}
		summary["knowledgeBaseIds"] = e.Definition.KnowledgeBaseIDs
		if e.Definition.NameI18n != nil {
			summary["name_i18n"] = e.Definition.NameI18n
		}
		if e.Definition.DescriptionI18n != nil {
			summary["description_i18n"] = e.Definition.DescriptionI18n
		}
		if e.User != nil {
			summary["user"] = e.User
		}
		if e.OwnershipType != "" {
			summary["ownership_type"] = e.OwnershipType
		}
		expertSummaries = append(expertSummaries, summary)
	}
	for _, e := range serverExperts {
		if !e.Available {
			continue
		}
		summary := map[string]any{"id": e.ID, "name": e.Name, "description": e.Description, "scope": e.Scope, "origin": e.Origin}
		for key, value := range configsync.ExpertDisplay(e) {
			summary[key] = value
		}
		for _, issue := range e.Issues {
			if issue["code"] == "knowledge_access_missing" {
				summary["missingKnowledgeAccess"] = true
			}
		}
		skills := []map[string]any{}
		if m := e.Manifest; m != nil {
			for _, issue := range m.Issues {
				if issue["code"] == "knowledge_access_missing" {
					summary["missingKnowledgeAccess"] = true
				}
			}
			// 技能名是命令名不翻译；显示名与翻译放在 title、name_i18n、description_i18n
			display := configsync.ExpertSkillDisplay(e)
			for _, skill := range m.Skills {
				name := skill.Name
				if skill.CommandName != nil {
					name = *skill.CommandName
				}
				item := map[string]any{"id": "skill/server/" + skill.ID, "name": name, "description": skill.Description}
				if skill.Invokable != nil {
					item["invokable"] = *skill.Invokable
				}
				for key, value := range display["skill/server/"+skill.ID] {
					item[key] = value
				}
				skills = append(skills, item)
			}
			ruleIDs := []any{}
			for _, rule := range m.Rules {
				ruleIDs = append(ruleIDs, rule["id"])
			}
			summary["ruleIds"] = ruleIDs
			summary["knowledgeBaseIds"] = m.KnowledgeBaseIDs
			deps := []map[string]any{}
			for _, connector := range m.Connectors {
				deps = append(deps, map[string]any{"connector_id": connector["id"], "required": connector["required"], "tool_allowlist": connector["tool_allowlist"], "tool_denylist": connector["tool_denylist"]})
			}
			summary["connectors"] = deps
		}
		summary["skills"] = skills
		if e.User != nil {
			summary["user"] = e.User
		}
		if e.OwnershipType != "" {
			summary["ownership_type"] = e.OwnershipType
		}
		expertSummaries = append(expertSummaries, summary)
	}
	return expertSummaries
}

// configView 是设置页视图。
func (a *App) configView() map[string]any {
	revision := a.nextConfigRevision()
	library := a.library.Snapshot()
	source := a.resources
	var serverSkills []configsync.ServerSkill
	var serverExperts []configsync.ServerExpert
	var serverRules []configsync.ServerRule
	var connectors []map[string]any
	if source != nil {
		serverSkills = source.ServerSkills()
		serverExperts = source.ServerExperts()
		serverRules = source.ServerRules()
		connectors = source.Connectors()
	}
	serverExpertIDs := map[string]bool{}
	for _, expert := range serverExperts {
		serverExpertIDs[expert.ID] = true
	}
	resourceSkills := []map[string]any{}
	for _, skill := range library.Skills {
		resourceSkills = append(resourceSkills, toMap(skill))
	}
	expertSummaries := pickerExpertSummaries(library, serverSkills, serverExperts)
	compiledByID := map[string]*session.CompiledExpert{}
	for i := range library.Experts {
		compiledByID[library.Experts[i].ID] = &library.Experts[i]
	}
	serverSkillRows := []map[string]any{}
	for _, skill := range serverSkills {
		row := toMap(skill)
		delete(row, "package_dir")
		row["resourceId"] = "skill/server/" + skill.ID
		row["ready"] = source.SkillPrepared(skill.ID, nil)
		serverSkillRows = append(serverSkillRows, row)
	}
	serverExpertRows := []map[string]any{}
	for _, expert := range serverExperts {
		row := toMap(expert)
		delete(row, "manifest")
		issues := []any{}
		for _, issue := range expert.Issues {
			issues = append(issues, issue)
		}
		if compiled := compiledByID[expert.ID]; expert.Prepared && compiled != nil && compiled.Error != "" {
			issues = append(issues, compiled.Error)
		}
		row["issues"] = issues
		row["prompt"] = ""
		row["default_model_id"] = ""
		names := []string{}
		if m := expert.Manifest; m != nil {
			row["prompt"] = m.Prompt
			if m.DefaultModelID != nil {
				row["default_model_id"] = *m.DefaultModelID
			}
			for _, skill := range m.Skills {
				names = append(names, skill.Name)
			}
		}
		row["skills"] = names
		serverExpertRows = append(serverExpertRows, row)
	}
	// runtimeName 是引擎里的服务名，客户端只拿它对齐会话快照与工具调用；资源选择按服务键记。
	// 本机服务只读一次，名字和列表出自同一份配置
	localServers := a.local.McpView()
	localNames := make([]string, 0, len(localServers))
	for _, server := range localServers {
		localNames = append(localNames, server.Name)
	}
	serverNames := a.library.ServerNamesFor(localNames, nil)
	connectorRows := []map[string]any{}
	for _, connector := range connectors {
		row := map[string]any{}
		for key, value := range connector {
			row[key] = value
		}
		id, _ := connector["id"].(string)
		row["runtimeName"] = serverNames.Connector(id)
		connectorRows = append(connectorRows, row)
	}
	expertsOut := []map[string]any{}
	for _, e := range serverExperts {
		if !e.Available {
			continue
		}
		var item map[string]any
		if compiled := compiledByID[e.ID]; compiled != nil {
			item = toMap(compiled.Definition)
		} else {
			item = map[string]any{"id": e.ID, "name": e.Name, "description": e.Description, "prompt": "", "default_model": "", "builtin_tools": map[string]any{}, "skill_ids": []any{}, "rule_ids": []any{}, "connectors": []any{}}
		}
		if e.OwnershipType != "" {
			item["ownership_type"] = e.OwnershipType
		}
		if e.User != nil {
			item["user"] = e.User
		}
		if e.SharedUsers != nil {
			item["shared_users"] = e.SharedUsers
		}
		if e.SharedGroups != nil {
			item["shared_groups"] = e.SharedGroups
		}
		// experts[] 沿用本机专家定义的类型（tags 是字符串）；服务端专家的标签对象只在 server.experts 与 expertSummaries
		for key, value := range configsync.ExpertDisplay(e) {
			if key != "tags" {
				item[key] = value
			}
		}
		item["source"] = "server"
		expertsOut = append(expertsOut, item)
	}
	for _, e := range library.Experts {
		if e.Capability == "" || !e.Enabled || e.Error != "" {
			continue
		}
		item := toMap(e.Definition)
		item["ownership_type"] = "system"
		item["source"] = "builtin"
		item["scope"] = "team"
		item["origin"] = "local"
		expertsOut = append(expertsOut, item)
	}
	localExperts, _ := session.LocalExperts(a.opts.ProfileDir)
	for _, expert := range localExperts {
		if serverExpertIDs[expert.ID] || a.library.IsCapabilityExpert(expert.ID) {
			continue
		}
		item := toMap(expert)
		item["source"] = "user"
		item["origin"] = "local"
		item["scope"] = "mine"
		expertsOut = append(expertsOut, item)
	}
	expertIssues := map[string]any{}
	for _, expert := range library.Experts {
		if expert.Error != "" {
			expertIssues[expert.ID] = expert.Error
		}
	}
	mcp := []map[string]any{}
	for _, server := range localServers {
		item := toMap(server)
		item["scope"] = "mine"
		item["origin"] = "local"
		item["runtimeName"] = serverNames.Local[server.Name]
		mcp = append(mcp, item)
	}
	var status any
	var accountRecovery string
	if a.api != nil {
		accountRecovery = a.api.Recovery()
	}
	if a.configSync != nil {
		status = a.configSync.Status()
	}
	var mcpError any
	if errText := a.local.McpError(); errText != "" {
		mcpError = errText
	}
	skills := []map[string]any{}
	for _, skill := range session.LocalSkills(a.opts.ProfileDir) {
		skills = append(skills, toMap(skill))
	}
	var skillPackages any = []any{}
	var syncStatus any = map[string]any{}
	if source != nil {
		skillPackages = source.Packages().States()
		syncStatus = source.Status()
	}
	if serverRules == nil {
		serverRules = []configsync.ServerRule{}
	}
	var goalPreferences any
	if preferences, err := a.local.GoalPreferences(); err == nil {
		goalPreferences = preferences
	}
	return map[string]any{
		"viewRevision":       revision,
		"skillPackages":      skillPackages,
		"resourceSyncStatus": syncStatus,
		"accountRecovery":    accountRecovery,
		"capabilities":       a.capabilities.Summary(),
		"models": map[string]any{
			"default_model_id":       a.models.DefaultID(),
			"default_image_model_id": a.models.DefaultMediaID("image"),
			"default_video_model_id": a.models.DefaultMediaID("video"),
			"all":                    a.models.List(),
			"thinking":               a.local.ModelThinking(),
			"status":                 status,
		},
		"mcp":                    mcp,
		"mcpError":               mcpError,
		"rules":                  a.local.MyRules(),
		"defaultResourceChanges": true,
		"accountResourceWrites":  a.opts.DeploymentMode == remote.DesktopManaged && a.resourceClient != nil,
		"resourcePreferences":    a.local.ResourcePreferences(),
		"resourceSkills":         resourceSkills,
		"resourceRules":          session.ConversationRules(serverRules, a.local.MyRules()),
		"rulesReady":             source == nil || source.RulesReady(),
		"expertSummaries":        expertSummaries,
		"server":                 map[string]any{"rules": serverRules, "skills": serverSkillRows, "experts": serverExpertRows, "connectors": connectorRows},
		"workspace":              map[string]any{"additional_directories": a.local.AdditionalDirectories(), "last_workspace": a.local.LastWorkspace()},
		"display":                a.local.DisplayPreferences(),
		"goals":                  goalPreferences,
		"experts":                expertsOut,
		"expertIssues":           expertIssues,
		"expertMissingSkills":    a.missingExpertSkills(),
		"skills":                 skills,
		"skillsDir":              store.LocalSkillsDir(a.opts.ProfileDir),
		"engineDir":              engine.EngineDir(a.opts.ProfileDir),
	}
}
