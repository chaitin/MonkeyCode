// [INPUT]: 依赖真实资源库、知识库连接器目录夹具和资源偏好。
// [OUTPUT]: 验证知识库沿既有连接器选择、API Key 与 MCP 工具配置进入会话。
// [POS]: 知识库执行接入回归；不新增引擎协议或自动启用资源。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

func TestKnowledgeUsesExistingConnectorExecution(t *testing.T) {
	const id = "c7b5d0e2-4a1f-4f3e-9b2a-0d6e8c5f1a73"
	tools := []any{}
	for _, name := range []string{"kb_list", "kb_list_documents", "kb_get_document", "kb_create_document", "kb_update_document", "kb_delete_document", "kb_search"} {
		tools = append(tools, map[string]any{"name": name, "enabled": true})
	}
	connector := map[string]any{
		"id": id, "name": "知识库", "authorization_mode": "none", "authorization_status": "not_required", "capabilities": []any{"catalog", "invoke"},
		"mcp_gateway": map[string]any{"authentication": "api_key", "transport": "streamable_http", "required_scope": "mcp:invoke", "url": "https://server.invalid/mcp/kb"},
		"tools":       tools,
	}
	profile := t.TempDir()
	local := store.NewLocalConfig(profile, make([]byte, 32), false)
	source := &connectorSource{ready: true, connectors: []map[string]any{connector}}
	library := NewLibrary(profile, local, source, func(string) {})
	preferences := store.ResourcePreferences{Enabled: map[string]bool{}}
	resolved, err := library.ResolveConnectors(t.Context(), preferences, nil)
	if err != nil || len(resolved.Connectors) != 0 {
		t.Fatal("knowledge was enabled implicitly", err)
	}
	preferences.Enabled[store.ConnectorEnabledKey(id)] = true
	resolved, err = library.ResolveConnectors(t.Context(), preferences, nil)
	if err != nil || len(resolved.Connectors) != 1 || len(resolved.Bindings) != 0 {
		t.Fatal("knowledge required independent credentials", resolved, err)
	}
	config := library.Configuration(1, "account-gateway-key", nil, &preferences, resolved.Connectors, 0)
	if len(config.MCPConfig.Servers) != 1 {
		t.Fatal("missing knowledge MCP")
	}
	server := config.MCPConfig.Servers[0]
	if server.URL != "https://server.invalid/mcp/kb" || server.Headers["Authorization"] != "Bearer account-gateway-key" || server.DisplayName != "知识库" || server.PreferenceKey != store.ConnectorServerKey(id) || server.Enabled == nil || !*server.Enabled {
		t.Fatalf("knowledge configuration lost contract: %+v", server)
	}
	if len(server.ToolFilter.Whitelist) != 7 {
		t.Fatal("knowledge tool catalog was changed", server.ToolFilter)
	}
}
