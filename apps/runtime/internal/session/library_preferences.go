/**
 * [INPUT]: 依赖本机默认选择、账号资源目录、专家依赖和 store 的偏好校验。
 * [OUTPUT]: 提供资源选择捕获与变更校验；知识库范围不继承默认值；新建重试固定默认值，仍按最新目录和专家约束校验；凭证拒绝带连接器名称。
 * [POS]: Library 的资源选择边界；编目由 library.go 驱动，连接器解析由 library_connectors 承担，新建与会话内变更共用校验。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package session

import (
	"errors"
	"fmt"
	"strings"

	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

// CapturePreferences：新会话拿一份默认选择的副本，包括当前可见的资源。
func (l *Library) CapturePreferences(expert *CompiledExpert) store.ResourcePreferences {
	return l.capturePreferences(expert, l.local.ResourcePreferences())
}

// capturePreferences 用指定的默认选择编目；新建重试复用同一份默认值，目录与专家约束仍取当前版本。
func (l *Library) capturePreferences(expert *CompiledExpert, defaults store.ResourcePreferences) store.ResourcePreferences {
	l.mu.Lock()
	defer l.mu.Unlock()
	result := defaults.Clone()
	// 知识库按会话点名，不继承旧连接器总开关或其他会话的范围。
	result.KnowledgeBaseIDs = nil
	delete(result.Enabled, store.ConnectorEnabledKey(store.KnowledgeBaseConnectorID))
	// 先用目录和专家依赖的 ID 迁移旧选择，再补默认值；
	// 目录尚未同步时，也能保留按旧服务名保存的显式开关。
	ids := l.ConnectorIDs()
	if expert != nil {
		for _, dependency := range expert.Definition.Connectors {
			ids = append(ids, dependency.ConnectorID)
		}
	}
	result, _ = store.MigratePreferences(result, ids)
	for i := range l.Rules {
		rule := &l.Rules[i]
		if rule.Required {
			continue
		}
		if _, set := result.Enabled[rule.ID]; !set {
			result.Enabled[rule.ID] = ruleDefault(rule, expert)
		}
	}
	for _, server := range l.local.McpConfig() {
		key := "mcp/" + server.Name
		if _, set := result.Enabled[key]; !set {
			result.Enabled[key] = server.Enabled == nil || *server.Enabled
		}
		merged := map[string]bool{}
		for name, enabled := range server.ToolStates {
			merged[name] = enabled
		}
		for name, enabled := range result.ToolStates[server.Name] {
			merged[name] = enabled
		}
		result.ToolStates[server.Name] = merged
	}
	if l.source != nil {
		for _, connector := range l.source.Connectors() {
			id, _ := connector["id"].(string)
			key := store.ConnectorEnabledKey(id)
			if _, set := result.Enabled[key]; !set {
				result.Enabled[key] = false
			}
		}
	}
	if expert != nil {
		for _, dependency := range expert.Definition.Connectors {
			key := store.ConnectorEnabledKey(dependency.ConnectorID)
			if dependency.Required {
				result.Enabled[key] = true
			} else if _, set := result.Enabled[key]; !set {
				result.Enabled[key] = false
			}
		}
	}
	clean, err := store.ValidateResourcePreferences(result)
	if err != nil {
		return result
	}
	return clean
}

// ValidateChange 校验一次会话内的资源选择变化。
func (l *Library) ValidateChange(change store.PreferenceChange, expert *CompiledExpert) error {
	var selectedSkills []string
	if change.Kind == "skill_selection" {
		selectedSkills = change.IDs
	} else if change.Kind == "resource" && change.Enabled != nil && *change.Enabled {
		selectedSkills = []string{change.ID}
	}
	if l.source != nil && l.source.Ready("skills") {
		visible := map[string]bool{}
		for _, skill := range l.source.ServerSkills() {
			visible["skill/server/"+skill.ID] = true
		}
		for _, id := range selectedSkills {
			if strings.HasPrefix(id, "skill/server/") && !visible[id] {
				return errors.New("所选技能已不可用，请刷新技能列表后重新选择")
			}
		}
	}
	if err := l.ValidateRuleChange(change); err != nil {
		return err
	}
	if change.Kind == "resource" && change.Enabled != nil && !*change.Enabled && expert != nil {
		for _, c := range expert.Definition.Connectors {
			if c.Required && store.ConnectorEnabledKey(c.ConnectorID) == change.ID {
				return errors.New("专家必需的工具不能关闭")
			}
		}
	}
	if change.Kind == "connector_credential" {
		valid := false
		name := change.ConnectorID
		if l.source != nil {
			for _, connector := range l.source.Connectors() {
				if connector["id"] != change.ConnectorID {
					continue
				}
				if value, _ := connector["name"].(string); value != "" {
					name = value
				}
				if connector["authorization_mode"] != "independent" {
					continue
				}
				for _, item := range listAny(connector["credentials"]) {
					credential, _ := item.(map[string]any)
					if credential != nil && credential["id"] == change.CredentialID && credential["authorization_status"] == "authorized" && credential["mcp_gateway"] != nil {
						valid = true
					}
				}
			}
		}
		if !valid {
			return fmt.Errorf("连接器「%s」的凭证不存在或需要重新认证，请在工具菜单中重新选择或授权", name)
		}
	}
	return nil
}
