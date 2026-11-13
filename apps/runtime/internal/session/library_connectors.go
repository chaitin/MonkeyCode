/**
 * [INPUT]: 依赖账号连接器目录、资源解析接口、会话偏好和专家依赖。
 * [OUTPUT]: 按会话选库启用知识库服务，提供连接器解析与凭证失效名称；目录就绪后移除非独立授权、已删除连接器或凭证的绑定；未启用的有效绑定仍保留，连接选择和专家工具范围不变。
 * [POS]: Library 的连接器解析边界；只为独立授权保留凭证绑定，目录未就绪时保留原选择；新建、恢复与热更新共用，阻塞日志只含资源身份与选择范围。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package session

import (
	"context"
	"errors"
	"fmt"
	"sort"
	"strings"

	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	resourcesync "github.com/chaitin/MonkeyAI/runtime/internal/sync"
)

// Resolved 是连接器解析的结果。
type Resolved struct {
	Connectors []map[string]any
	Issues     []map[string]any
	Bindings   map[string]string
	// Problem 是解析没能完成时给用户看的话；为空时按 Issues 推导
	Problem string
}

// ResolveConnectors 解析会话的连接器；没有账号目录时只报缺失的必需依赖。
// 目录就绪后，已删除连接器、已删除凭证和非独立授权连接的绑定不再送去解析，也不再写回会话。
// 服务端会因这些绑定拒绝整次解析；专家必需的连接器仍须保留。
func (l *Library) ResolveConnectors(ctx context.Context, preferences store.ResourcePreferences, expert *CompiledExpert) (*Resolved, error) {
	var dependencies []ConnectorDependency
	if expert != nil {
		dependencies = expert.Definition.Connectors
	}
	var catalog []map[string]any
	catalogReady := false
	if l.source != nil {
		// 先检查就绪，避免首次同步在两次读取之间完成后，将之前的空目录当成完整目录。
		catalogReady = l.source.Ready("connectors")
		catalog = l.source.Connectors()
	}
	stale := staleBindings(preferences.ConnectorBindings, catalog, catalogReady)
	if len(stale) > 0 && l.log != nil {
		l.log("connector resolution: dropped bindings no longer applicable in the directory: " + strings.Join(sortedKeys(stale), ", "))
	}
	selected := map[string]bool{}
	var order []string
	add := func(id string) {
		if id == store.KnowledgeBaseConnectorID && len(preferences.KnowledgeBaseIDs) == 0 {
			return
		}
		if !selected[id] {
			selected[id] = true
			order = append(order, id)
		}
	}
	for _, connector := range catalog {
		id, _ := connector["id"].(string)
		if preferences.Enabled[store.ConnectorEnabledKey(id)] || id == store.KnowledgeBaseConnectorID && len(preferences.KnowledgeBaseIDs) > 0 {
			add(id)
		}
	}
	for _, id := range sortedKeys(preferences.ConnectorBindings) {
		if !stale[id] && preferences.Enabled[store.ConnectorEnabledKey(id)] {
			add(id)
		}
	}
	for _, c := range dependencies {
		if c.Required || preferences.Enabled[store.ConnectorEnabledKey(c.ConnectorID)] {
			add(c.ConnectorID)
		}
	}
	bindings := map[string]string{}
	merged := map[string]string{}
	for id, credential := range preferences.ConnectorBindings {
		if stale[id] {
			continue
		}
		merged[id] = credential
		if selected[id] {
			bindings[id] = credential
		}
	}
	if l.source == nil {
		issues := []map[string]any{}
		for _, c := range dependencies {
			if c.Required {
				issues = append(issues, map[string]any{"connector_id": c.ConnectorID, "code": "missing_connector", "blocking": true})
			}
		}
		return &Resolved{Connectors: []map[string]any{}, Issues: issues, Bindings: merged}, nil
	}
	serverExpert := expert != nil && expert.Server
	if len(selected) == 0 && !serverExpert {
		return &Resolved{Connectors: []map[string]any{}, Issues: []map[string]any{}, Bindings: merged}, nil
	}
	ruleIDs := []string{}
	for _, rule := range l.SelectedRules(preferences, expert) {
		if strings.HasPrefix(rule.ID, "rule/server/") {
			ruleIDs = append(ruleIDs, rule.ReferenceID)
		}
	}
	skillIDs := []string{}
	l.mu.Lock()
	for _, skill := range l.Skills {
		if strings.HasPrefix(skill.ID, "skill/server/") && preferences.Enabled[skill.ID] {
			skillIDs = append(skillIDs, strings.TrimPrefix(skill.ID, "skill/server/"))
		}
	}
	l.mu.Unlock()
	connectorIDs := []string{}
	for _, id := range order {
		dependent := false
		for _, c := range dependencies {
			if c.ConnectorID == id {
				dependent = true
			}
		}
		if !serverExpert || !dependent {
			connectorIDs = append(connectorIDs, id)
		}
	}
	input := map[string]any{"rule_ids": ruleIDs, "skill_ids": skillIDs, "connector_ids": connectorIDs, "connector_bindings": bindings}
	if serverExpert {
		input["expert_id"] = expert.ID
	}
	result, err := l.source.Resolve(ctx, input)
	if err != nil {
		return nil, err
	}
	issues := []map[string]any{}
	for _, issue := range result.Issues {
		id, _ := issue["connector_id"].(string)
		if blocking, _ := issue["blocking"].(bool); blocking && l.log != nil {
			// 只记录身份与选择，避免凭据、网关地址或响应正文进入诊断日志。
			code, _ := issue["code"].(string)
			expertID := ""
			if expert != nil {
				expertID = expert.ID
			}
			l.log(fmt.Sprintf("connector resolution issue: connector_id=%q code=%q selected=%t selected_connector_ids=%q expert_id=%q", id, code, selected[id], order, expertID))
		}
		if id == "" || selected[id] {
			issues = append(issues, issue)
		}
	}
	connectors := []map[string]any{}
	for _, connector := range result.Connectors {
		id, _ := connector["id"].(string)
		if !selected[id] {
			continue
		}
		var dependency *ConnectorDependency
		for i := range dependencies {
			if dependencies[i].ConnectorID == id {
				dependency = &dependencies[i]
			}
		}
		if dependency != nil {
			tools := []any{}
			raw, hasRaw := connector[resourcesync.RawToolsKey].([]string)
			kept := []string{}
			for index, item := range listAny(connector["tools"]) {
				tool, _ := item.(map[string]any)
				name, _ := tool["name"].(string)
				if (len(dependency.ToolAllowlist) == 0 || containsString(dependency.ToolAllowlist, name)) && !containsString(dependency.ToolDenylist, name) {
					tools = append(tools, item)
					if hasRaw && index < len(raw) {
						kept = append(kept, raw[index])
					}
				}
			}
			connector["tools"] = tools
			if hasRaw {
				connector[resourcesync.RawToolsKey] = kept
			}
		}
		if connector["authorization_mode"] == "independent" {
			credential, _ := connector["credential_id"].(string)
			if credential == "" || (bindings[id] != "" && bindings[id] != credential) {
				return nil, errors.New("Invalid credential resolution")
			}
			bindings[id] = credential
		}
		if dependency != nil && dependency.Required && !anyToolEnabled(connector) {
			issues = append(issues, map[string]any{"connector_id": id, "code": "tools_unavailable", "blocking": true})
		}
		connectors = append(connectors, connector)
	}
	for _, d := range dependencies {
		if !d.Required {
			continue
		}
		present := false
		for _, connector := range connectors {
			if connector["id"] == d.ConnectorID {
				present = true
			}
		}
		blocked := false
		for _, issue := range issues {
			if b, _ := issue["blocking"].(bool); b && issue["connector_id"] == d.ConnectorID {
				blocked = true
			}
		}
		if !present && !blocked {
			issues = append(issues, map[string]any{"connector_id": d.ConnectorID, "code": "missing_connector", "blocking": true})
		}
	}
	anyBlocking := false
	for _, issue := range issues {
		if b, _ := issue["blocking"].(bool); b {
			anyBlocking = true
		}
	}
	generalIssue := false
	for _, issue := range result.Issues {
		if id, ok := issue["connector_id"].(string); !ok || id == "" {
			generalIssue = true
		}
	}
	if !result.Available && !anyBlocking && generalIssue {
		issues = append(issues, map[string]any{"code": "expert_unavailable", "blocking": true})
	}
	for id, credential := range bindings {
		merged[id] = credential
	}
	return &Resolved{Connectors: connectors, Issues: issues, Bindings: merged}, nil
}

// UnauthorizedBindings 列出绑定的凭证按目录已需要重新认证的连接器名字（按名字排序）。
// 服务端整体以 403 拒绝解析时不会说是哪一个，用它告诉用户；目录里没有名字就给 ID。
func (l *Library) UnauthorizedBindings(preferences store.ResourcePreferences) []string {
	if l.source == nil {
		return nil
	}
	var out []string
	for _, connector := range l.source.Connectors() {
		id, _ := connector["id"].(string)
		credential := preferences.ConnectorBindings[id]
		if credential == "" || !preferences.Enabled[store.ConnectorEnabledKey(id)] {
			continue
		}
		for _, item := range listAny(connector["credentials"]) {
			c, _ := item.(map[string]any)
			if c == nil || c["id"] != credential || c["authorization_status"] == "authorized" {
				continue
			}
			name, _ := connector["name"].(string)
			if name == "" {
				name = id
			}
			out = append(out, name)
		}
	}
	sort.Strings(out)
	return out
}

// staleBindings 找出目录中已不适用的绑定：连接器被删、改为非独立授权，或独立凭证被删。
// 目录未就绪时不下判断，沿用原绑定。
func staleBindings(bindings map[string]string, catalog []map[string]any, ready bool) map[string]bool {
	out := map[string]bool{}
	if !ready {
		return out
	}
	known := map[string]map[string]any{}
	for _, connector := range catalog {
		if id, _ := connector["id"].(string); id != "" {
			known[id] = connector
		}
	}
	for id, credential := range bindings {
		connector, listed := known[id]
		if !listed {
			out[id] = true
			continue
		}
		if connector["authorization_mode"] != "independent" {
			out[id] = true
			continue
		}
		found := false
		for _, item := range listAny(connector["credentials"]) {
			if c, _ := item.(map[string]any); c != nil && c["id"] == credential {
				found = true
			}
		}
		if !found {
			out[id] = true
		}
	}
	return out
}
