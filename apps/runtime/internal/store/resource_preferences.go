// [INPUT]: 依赖资源偏好类型、资源 UUID 校验与知识库选择上限。
// [OUTPUT]: 提供资源选择校验、克隆和按顺序应用的单项或批量变更；序列化时保留显式清空的 ID 数组。
// [POS]: store 的资源偏好纯函数；LocalConfig 与会话存储负责落盘。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package store

import (
	"errors"
	"sort"
	"strings"
)

// ToolFilterInput 校验内置工具过滤器：只认 whitelist/blacklist，名字去空、不含 mcp__ 前缀与基础设施工具，排序去重。
func ToolFilterInput(input ToolFilter) (ToolFilter, error) {
	out := ToolFilter{}
	for _, names := range [][]string{input.Whitelist, input.Blacklist} {
		for _, name := range names {
			if name == "" || name != strings.TrimSpace(name) || strings.HasPrefix(name, "mcp__") || infrastructureTools[name] {
				return ToolFilter{}, errors.New("Invalid builtin tool name")
			}
		}
	}
	clean := func(names []string) []string {
		seen := map[string]bool{}
		result := []string{}
		for _, name := range names {
			if !seen[name] {
				seen[name] = true
				result = append(result, name)
			}
		}
		sort.Strings(result)
		return result
	}
	out.Whitelist = clean(input.Whitelist)
	out.Blacklist = clean(input.Blacklist)
	return out, nil
}

// ValidateResourcePreferences 校验资源选择的形状。
func ValidateResourcePreferences(value ResourcePreferences) (ResourcePreferences, error) {
	flags := func(input map[string]bool) (map[string]bool, error) {
		if input == nil {
			return nil, errors.New("Invalid resource choices")
		}
		out := map[string]bool{}
		for key, enabled := range input {
			if key == "" || len(key) > 256 {
				return nil, errors.New("Invalid resource choice")
			}
			out[key] = enabled
		}
		return out, nil
	}
	enabled, err := flags(value.Enabled)
	if err != nil {
		return ResourcePreferences{}, err
	}
	if value.ToolStates == nil {
		return ResourcePreferences{}, errors.New("Invalid tool choices")
	}
	toolStates := map[string]map[string]bool{}
	for id, tools := range value.ToolStates {
		clean, err := flags(tools)
		if err != nil {
			return ResourcePreferences{}, err
		}
		toolStates[id] = clean
	}
	if value.ConnectorBindings == nil {
		return ResourcePreferences{}, errors.New("Invalid credential choices")
	}
	bindings := map[string]string{}
	for id, credential := range value.ConnectorBindings {
		cleanID, err := ResourceID(id)
		if err != nil {
			return ResourcePreferences{}, err
		}
		cleanCredential, err := ResourceID(credential)
		if err != nil {
			return ResourcePreferences{}, err
		}
		bindings[cleanID] = cleanCredential
	}
	builtin, err := ToolFilterInput(value.BuiltinTools)
	if err != nil {
		return ResourcePreferences{}, err
	}
	knowledge, err := ValidateKnowledgeSelection(value.KnowledgeBaseIDs)
	if err != nil {
		return ResourcePreferences{}, err
	}
	return ResourcePreferences{MissingExpertKnowledge: value.MissingExpertKnowledge, Enabled: enabled, ToolStates: toolStates, BuiltinTools: builtin, ConnectorBindings: bindings, KnowledgeBaseIDs: knowledge, RequiredKnowledgeIDs: append([]string(nil), value.RequiredKnowledgeIDs...), UserKnowledgeIDs: append([]string(nil), value.UserKnowledgeIDs...)}, nil
}

// PreferenceChange 是会话内的一次资源选择变化。
type PreferenceChange struct {
	Kind         string   `json:"kind"`
	ID           string   `json:"id,omitempty"`
	IDs          []string `json:"ids,omitzero"`
	Enabled      *bool    `json:"enabled,omitempty"`
	Server       string   `json:"server,omitempty"`
	Name         string   `json:"name,omitempty"`
	ConnectorID  string   `json:"connectorId,omitempty"`
	CredentialID string   `json:"credentialId,omitempty"`
}

func cloneBoolMap(input map[string]bool) map[string]bool {
	out := map[string]bool{}
	for k, v := range input {
		out[k] = v
	}
	return out
}

// Clone 深拷贝。
func (p ResourcePreferences) Clone() ResourcePreferences {
	out := ResourcePreferences{Enabled: cloneBoolMap(p.Enabled), ToolStates: map[string]map[string]bool{}, ConnectorBindings: map[string]string{}}
	out.KnowledgeBaseIDs = append([]string(nil), p.KnowledgeBaseIDs...)
	out.MissingExpertKnowledge = p.MissingExpertKnowledge
	out.RequiredKnowledgeIDs = append([]string(nil), p.RequiredKnowledgeIDs...)
	out.UserKnowledgeIDs = append([]string(nil), p.UserKnowledgeIDs...)
	for k, v := range p.ToolStates {
		out.ToolStates[k] = cloneBoolMap(v)
	}
	for k, v := range p.ConnectorBindings {
		out.ConnectorBindings[k] = v
	}
	if p.BuiltinTools.Whitelist != nil {
		out.BuiltinTools.Whitelist = append([]string{}, p.BuiltinTools.Whitelist...)
	}
	if p.BuiltinTools.Blacklist != nil {
		out.BuiltinTools.Blacklist = append([]string{}, p.BuiltinTools.Blacklist...)
	}
	return out
}

// ChangeResourcePreferences 应用一次变化并校验结果。
func ChangeResourcePreferences(previous ResourcePreferences, change PreferenceChange) (ResourcePreferences, error) {
	return ApplyResourceChanges(previous, []PreferenceChange{change})
}

// ApplyResourceChanges 在同一份副本上按顺序应用变更，出错时保留原始偏好。
func ApplyResourceChanges(previous ResourcePreferences, changes []PreferenceChange) (ResourcePreferences, error) {
	next := previous.Clone()
	for i, change := range changes {
		if err := next.applyChange(change); err != nil {
			return ResourcePreferences{}, err
		}
		next.BuiltinTools = migrateToolFilter(next.BuiltinTools)
		if change.Kind == "builtin_tool" && i < len(changes)-1 {
			// 后续开关可能删除刚写入的名字，先按单项变更的规则校验。
			filter, err := ToolFilterInput(next.BuiltinTools)
			if err != nil {
				return ResourcePreferences{}, err
			}
			next.BuiltinTools = filter
		}
	}
	return ValidateResourcePreferences(next)
}

func (next *ResourcePreferences) applyChange(change PreferenceChange) error {
	if change.Kind != "connector_credential" && change.Kind != "skill_selection" && change.Kind != "knowledge_selection" && change.Enabled == nil {
		return errors.New("Invalid resource choice")
	}
	key := func(value string) (string, error) {
		if value == "" || len(value) > 256 || value != strings.TrimSpace(value) {
			return "", errors.New("Invalid resource identity")
		}
		return value, nil
	}
	switch change.Kind {
	case "knowledge_selection":
		ids, err := ValidateKnowledgeSelection(change.IDs)
		if err != nil {
			return err
		}
		next.KnowledgeBaseIDs = ids
	case "skill_selection":
		if len(change.IDs) > 10000 {
			return errors.New("Invalid skill selection")
		}
		for id := range next.Enabled {
			if strings.HasPrefix(id, "skill/") {
				delete(next.Enabled, id)
			}
		}
		for _, id := range change.IDs {
			clean, err := key(id)
			if err != nil {
				return err
			}
			if !strings.HasPrefix(clean, "skill/") {
				return errors.New("Invalid skill identity")
			}
			next.Enabled[clean] = true
		}
	case "connector_credential":
		id, err := ResourceID(change.ConnectorID)
		if err != nil {
			return err
		}
		credential, err := ResourceID(change.CredentialID)
		if err != nil {
			return err
		}
		if next.ConnectorBindings[id] != credential {
			delete(next.ToolStates, ConnectorServerKey(id))
		}
		next.ConnectorBindings[id] = credential
		next.Enabled[ConnectorEnabledKey(id)] = true
	case "resource":
		id, err := key(change.ID)
		if err != nil {
			return err
		}
		next.Enabled[id] = *change.Enabled
	case "mcp_tool":
		server, err := key(change.Server)
		if err != nil {
			return err
		}
		name, err := key(change.Name)
		if err != nil {
			return err
		}
		if next.ToolStates[server] == nil {
			next.ToolStates[server] = map[string]bool{}
		}
		next.ToolStates[server][name] = *change.Enabled
	case "builtin_tool":
		name, err := key(change.Name)
		if err != nil {
			return err
		}
		if infrastructureTools[name] {
			return errors.New("Invalid builtin tool name")
		}
		if *change.Enabled && len(next.BuiltinTools.Whitelist) > 0 {
			next.BuiltinTools.Whitelist = append(next.BuiltinTools.Whitelist, name)
		}
		blacklist := []string{}
		if *change.Enabled {
			for _, item := range next.BuiltinTools.Blacklist {
				if item != name {
					blacklist = append(blacklist, item)
				}
			}
		} else {
			blacklist = append(append(blacklist, next.BuiltinTools.Blacklist...), name)
		}
		next.BuiltinTools.Blacklist = blacklist
	default:
		return errors.New("Invalid resource choice kind")
	}
	return nil
}
