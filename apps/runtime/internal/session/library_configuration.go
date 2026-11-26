/**
 * [INPUT]: 依赖 Library 的编目、会话选择、已解析连接器、引擎协议和 serverhttp 已验证的产品 CA 源。
 * [OUTPUT]: 生成 resource_config；保留长名称工具，仅过滤不支持的名称字符，保留连接器展示名称和用途、本机 TLS 开关，对产品 CA 源下发 insecure。
 * [POS]: Library 到引擎的配置边界；合并本机与服务端 MCP，按库 ID 启用知识库，落实专家必需依赖和工具范围，不发起资源解析或改写偏好。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package session

import (
	"encoding/json"
	"strings"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/serverhttp"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	resourcesync "github.com/chaitin/MonkeyAI/runtime/internal/sync"
)

func jsonText(value any) string {
	data, err := json.Marshal(value)
	if err != nil {
		return "null"
	}
	return string(data)
}

// enabledToolNames 是解析结果里没被停用的工具名。
func enabledToolNames(connector map[string]any) []string {
	names := []string{}
	for _, item := range listAny(connector["tools"]) {
		tool, _ := item.(map[string]any)
		if enabled, ok := tool["enabled"].(bool); ok && !enabled {
			continue
		}
		if name, ok := tool["name"].(string); ok {
			names = append(names, name)
		}
	}
	return names
}

func anyToolEnabled(connector map[string]any) bool {
	for _, item := range listAny(connector["tools"]) {
		tool, _ := item.(map[string]any)
		if enabled, ok := tool["enabled"].(bool); !ok || enabled {
			return true
		}
	}
	return false
}

// SplitToolNames 只过滤协议不接受的字符；名称长度由引擎的模型别名适配，不影响工具可用性。
func SplitToolNames(tools []string) (kept, dropped []string) {
	kept = []string{}
	for _, tool := range tools {
		if !modelSafe.MatchString(tool) {
			dropped = append(dropped, tool)
			continue
		}
		kept = append(kept, tool)
	}
	return kept, dropped
}

// exactToolNames 留下引擎接受的工具名写法（非空、两端没有空白）；其余的不进过滤器，免得整份配置被拒。
func exactToolNames(names []string) []string {
	var out []string
	for _, name := range names {
		if name != "" && strings.TrimSpace(name) == name {
			out = append(out, name)
		}
	}
	return out
}

// Configuration 算出会话的 resource_config；名称字符不受支持的连接器工具记在 DroppedTools 上。
func (l *Library) Configuration(revision int64, gatewayKey string, expert *CompiledExpert, preferences *store.ResourcePreferences, resolved []map[string]any) *engine.ResourceConfig {
	l.mu.Lock()
	defer l.mu.Unlock()
	var prefs store.ResourcePreferences
	defaultEnabled := preferences == nil
	if preferences != nil {
		prefs = *preferences
	} else {
		prefs = l.local.ResourcePreferences()
	}
	locals := l.local.McpConfig()
	localNames := make([]string, 0, len(locals))
	for _, server := range locals {
		localNames = append(localNames, server.Name)
	}
	resolvedIDs := make([]string, 0, len(resolved))
	for _, connector := range resolved {
		if id, _ := connector["id"].(string); id != "" {
			resolvedIDs = append(resolvedIDs, id)
		}
	}
	names := l.ServerNamesFor(localNames, resolvedIDs)
	servers := []engine.MCPServer{}
	for _, server := range locals {
		server.PreferenceKey = server.Name
		server.DisplayName = server.Name
		server.Name = names.Local[server.Name]
		servers = append(servers, server)
	}
	// availableTools 是每个连接器没被停用的工具，用来判断「一个工具都下发不了」是不是名字造成的
	availableTools := map[string][]string{}
	var connectors []map[string]any
	if l.source != nil {
		connectors = l.source.Connectors()
	}
	for _, connector := range resolved {
		if gatewayKey == "" || !resourcesync.IsCallableConnector(connector) {
			continue
		}
		id, _ := connector["id"].(string)
		serverName := names.Connector(id)
		available := enabledToolNames(connector)
		tools, dropped := SplitToolNames(available)
		filter := &engine.ToolFilter{Whitelist: tools}
		if blocked := exactToolNames(dropped); len(blocked) > 0 {
			// 不支持的名称同时进黑名单：专家或能力改写白名单后也不能重新放行
			filter.Blacklist = blocked
		}
		availableTools[id] = available
		var credential map[string]any
		for _, known := range connectors {
			if known["id"] != id {
				continue
			}
			for _, item := range listAny(known["credentials"]) {
				if c, _ := item.(map[string]any); c != nil && c["id"] == connector["credential_id"] {
					credential = c
				}
			}
		}
		// 引擎只在工具过滤变化时复用连接；公开的目录指纹让重新授权或结构变化时重连并发现当前工具
		var credentialRevision, configRevision any
		if credential != nil {
			credentialRevision, configRevision = credential["revision"], credential["config_revision"]
		}
		// 与 TS 的 JSON.stringify 同一串字节：tools 用服务端原文，键序不变
		fingerprint := []byte("[" + jsonText(connector["credential_id"]) + "," + jsonText(credentialRevision) + "," + jsonText(configRevision) + "," + jsonText(connector["tools_version"]) + "," + resourcesync.ToolsJSON(connector) + "]")
		gateway, _ := connector["mcp_gateway"].(map[string]any)
		gatewayURL, _ := gateway["url"].(string)
		displayName, _ := connector["name"].(string)
		description, _ := connector["description"].(string)
		// 解析结果可能只含连接信息，展示元数据从同 ID 的账号目录补齐。
		for _, known := range connectors {
			if known["id"] == id {
				if displayName == "" {
					displayName, _ = known["name"].(string)
				}
				if description == "" {
					description, _ = known["description"].(string)
				}
				break
			}
		}
		enabled := len(tools) > 0
		servers = append(servers, engine.MCPServer{Name: serverName, DisplayName: displayName, Description: description, Transport: "streamable-http", URL: gatewayURL, TLSInsecureSkipVerify: serverhttp.UsesProductCA(gatewayURL), Headers: map[string]string{"Authorization": "Bearer " + gatewayKey, "X-MonkeyAI-Resource-Version": hashHex(fingerprint)}, Enabled: &enabled, ToolFilter: filter, Connector: &engine.MCPConnector{ID: id, Provider: id}, PreferenceKey: store.ConnectorServerKey(id), DroppedTools: dropped})
	}
	// 服务名按分配规则不会重复；万一重复，留第一个，引擎遇到重名会拒绝整份配置
	unique := map[string]bool{}
	kept := servers[:0]
	for _, server := range servers {
		if !unique[server.Name] {
			unique[server.Name] = true
			kept = append(kept, server)
		}
	}
	servers = kept
	for i := range servers {
		server := &servers[i]
		policyDisabled := false
		// nameBlocked：连接器本来有可用的工具，却因为名字不被模型接受一个都下发不了。白名单为空在引擎里表示不限，
		// 专家的白名单又会改写过滤器，所以按可用工具与丢弃记录判断，不看过滤器
		nameBlocked := false
		if server.Connector != nil {
			for _, connector := range resolved {
				id, _ := connector["id"].(string)
				if id == server.Connector.ID && !anyToolEnabled(connector) {
					policyDisabled = true
				}
			}
			if available := availableTools[server.Connector.ID]; len(available) > 0 && len(server.DroppedTools) == len(available) {
				nameBlocked = true
			}
		}
		if expert != nil && server.Connector != nil {
			for _, provider := range expert.Definition.Connectors {
				if provider.ConnectorID != server.Connector.ID {
					continue
				}
				// 显式过滤会在引擎里覆盖专家默认值：这里先取交集
				inheritedWhitelist := provider.ToolAllowlist
				explicitWhitelist := []string{}
				explicitBlacklist := []string{}
				if server.ToolFilter != nil {
					explicitWhitelist = server.ToolFilter.Whitelist
					explicitBlacklist = server.ToolFilter.Blacklist
				}
				var whitelist []string
				switch {
				case len(inheritedWhitelist) > 0 && len(explicitWhitelist) > 0:
					whitelist = []string{}
					for _, name := range inheritedWhitelist {
						if containsString(explicitWhitelist, name) {
							whitelist = append(whitelist, name)
						}
					}
					if len(whitelist) == 0 {
						policyDisabled = true
						// 专家允许的工具里有没被停用的，只是名字都不被接受
						for _, name := range inheritedWhitelist {
							if containsString(availableTools[server.Connector.ID], name) {
								nameBlocked = true
							}
						}
					}
				case len(inheritedWhitelist) > 0:
					whitelist = append([]string{}, inheritedWhitelist...)
				default:
					whitelist = append([]string{}, explicitWhitelist...)
				}
				blacklist := []string{}
				seen := map[string]bool{}
				for _, name := range append(append([]string{}, provider.ToolDenylist...), explicitBlacklist...) {
					if !seen[name] {
						seen[name] = true
						blacklist = append(blacklist, name)
					}
				}
				if whitelist == nil {
					whitelist = []string{}
				}
				server.ToolFilter = &engine.ToolFilter{Whitelist: whitelist, Blacklist: blacklist}
			}
		}
		enabled := false
		if value, set := prefs.Enabled["mcp/"+server.PreferenceKey]; set {
			enabled = value
		} else if defaultEnabled {
			enabled = server.Enabled == nil || *server.Enabled
		}
		server.NameBlocked = nameBlocked
		enabled = !policyDisabled && !nameBlocked && enabled
		if server.Connector != nil && server.Connector.ID == store.KnowledgeBaseConnectorID {
			enabled = !policyDisabled && !nameBlocked && len(prefs.KnowledgeBaseIDs) > 0
		}
		server.Enabled = &enabled
		states := map[string]bool{}
		if defaultEnabled {
			for name, value := range server.ToolStates {
				states[name] = value
			}
		}
		for name, value := range prefs.ToolStates[server.PreferenceKey] {
			states[name] = value
		}
		server.ToolStates = states
	}
	requiredSkills := map[string]bool{}
	if expert != nil {
		for _, id := range expert.Definition.SkillIDs {
			requiredSkills[id] = true
		}
	}
	skills := []engine.ResourceRef{}
	for _, skill := range l.Skills {
		if !skill.Enabled || skill.Error != "" || !prefs.Enabled[skill.ID] || requiredSkills[skill.ID] {
			continue
		}
		enabled := skill.Enabled
		if value, set := prefs.Enabled[skill.ID]; set {
			enabled = enabled && value
		} else {
			enabled = enabled && defaultEnabled
		}
		skills = append(skills, engine.ResourceRef{ID: skill.ID, Path: skill.Path, Version: skill.Version, Enabled: enabled})
	}
	experts := []engine.ResourceRef{}
	for _, e := range l.Experts {
		if expert != nil && e.ID == expert.ID {
			continue
		}
		experts = append(experts, engine.ResourceRef{ID: e.ID, Path: e.Path, Version: e.Version, Enabled: e.Enabled})
	}
	if expert != nil {
		experts = append(experts, engine.ResourceRef{ID: expert.ID, Path: expert.Path, Version: expert.Version, Enabled: expert.Enabled})
	}
	builtin := engine.ToolFilter{Whitelist: prefs.BuiltinTools.Whitelist, Blacklist: prefs.BuiltinTools.Blacklist}
	return &engine.ResourceConfig{Revision: revision, Rules: l.ruleReferencesLocked(prefs, expert), Skills: skills, SkillCatalog: l.skillCandidatesLocked(expert), Experts: experts, BuiltinTools: builtin, MCPConfig: engine.MCPConfig{Servers: servers}}
}

// 搜索只传当前目录的公开元数据，不为构造候选去下载包。
func (l *Library) skillCandidatesLocked(expert *CompiledExpert) []engine.SkillCandidate {
	seen := map[string]bool{}
	if expert != nil {
		for _, id := range expert.Definition.SkillIDs {
			seen[id] = true
		}
	}
	var out []engine.SkillCandidate
	add := func(id, name, description, command, source string, invokable *bool, valid bool) {
		if seen[id] {
			return
		}
		seen[id] = true
		if !valid || (invokable != nil && !*invokable) {
			return
		}
		if command != "" {
			name = command
		}
		if name != "" {
			out = append(out, engine.SkillCandidate{ID: id, Name: name, Description: description, Source: source})
		}
	}
	for _, sk := range l.Skills {
		if sk.Origin == "server" {
			continue
		}
		add(sk.ID, sk.Name, sk.Description, sk.CommandName, sk.Origin, sk.Invokable, sk.Error == "" && sk.Enabled)
	}
	if l.source != nil && l.source.Ready("skills") {
		for _, sk := range l.source.ServerSkills() {
			cmd := ""
			if sk.CommandName != nil {
				cmd = *sk.CommandName
			}
			add("skill/server/"+sk.ID, sk.Name, sk.Description, cmd, sk.Scope, sk.Invokable, true)
		}
	}
	return out
}
