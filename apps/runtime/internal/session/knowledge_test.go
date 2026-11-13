// [INPUT]: 依赖真实资源库、知识库连接器目录夹具和资源偏好。
// [OUTPUT]: 验证独立选库、旧开关失效、会话网关与七项工具配置。
// [POS]: 知识库执行接入回归；服务端继续执行工具，runtime 限制会话范围。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"context"
	"errors"
	"reflect"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/knowledge"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

func knowledgeConnectorFixture() map[string]any {
	const id = "c7b5d0e2-4a1f-4f3e-9b2a-0d6e8c5f1a73"
	tools := []any{}
	for _, name := range []string{"kb_list", "kb_list_documents", "kb_get_document", "kb_create_document", "kb_update_document", "kb_delete_document", "kb_search"} {
		tools = append(tools, map[string]any{"name": name, "enabled": true})
	}
	return map[string]any{
		"id": id, "name": "知识库", "authorization_mode": "none", "authorization_status": "not_required", "capabilities": []any{"catalog", "invoke"},
		"mcp_gateway": map[string]any{"authentication": "api_key", "transport": "streamable_http", "required_scope": "mcp:invoke", "url": "https://server.invalid/mcp/kb"},
		"tools":       tools,
	}
}

func TestKnowledgeUsesExistingConnectorExecution(t *testing.T) {
	const id = store.KnowledgeBaseConnectorID
	connector := knowledgeConnectorFixture()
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
	if err != nil || len(resolved.Connectors) != 0 {
		t.Fatal("legacy toggle enabled unrestricted knowledge", err)
	}
	preferences.KnowledgeBaseIDs = []string{"10000000-0000-4000-8000-000000000001"}
	preferences.Enabled[store.ConnectorEnabledKey(id)] = false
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
	gateway := knowledge.New(nil, "user")
	gateway.Attach("http://127.0.0.1:12345")
	r := newResources(resourcesDeps{knowledge: gateway})
	configured := r.decorate(config, preferences, CapabilityScope{ID: "session"}, nil, "zh-CN").MCPConfig.Servers[0]
	if configured.URL != "http://127.0.0.1:12345/knowledge/mcp" || configured.Headers["Authorization"] == "Bearer account-gateway-key" {
		t.Fatal("knowledge bypassed session scope")
	}
	preferences.KnowledgeBaseIDs = nil
	if len(r.decorate(config, preferences, CapabilityScope{ID: "session"}, nil, "zh-CN").MCPConfig.Servers) != 0 {
		t.Fatal("empty selection kept knowledge enabled")
	}
}

func TestKnowledgeCreationAndSelectionUseSessionScope(t *testing.T) {
	const kbID = "10000000-0000-4000-8000-000000000001"
	source := &connectorSource{ready: true, connectors: []map[string]any{knowledgeConnectorFixture()}}
	m, _ := resourcesManager(t, source)
	g := knowledge.New(func(_ context.Context, id string) (map[string]any, error) {
		if id != kbID {
			return nil, errors.New("permission denied")
		}
		return map[string]any{"id": id, "enabled": true}, nil
	}, "me")
	g.Attach("http://127.0.0.1:12345")
	m.deps.Knowledge, m.resources.deps.knowledge = g, g
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	created, err := m.NewSession(ctx, t.TempDir(), map[string]any{"model": "fixture", "resourceChanges": []any{map[string]any{"kind": "knowledge_selection", "ids": []string{kbID}}}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	id := created["sessionId"].(string)
	info, err := m.deps.Store.Get(id)
	if err != nil || !reflect.DeepEqual(info.ResourcePreferences.KnowledgeBaseIDs, []string{kbID}) {
		t.Fatal(info, err)
	}
	if _, err := m.ChangeResources(ctx, id, store.PreferenceChange{Kind: "knowledge_selection", IDs: []string{"10000000-0000-4000-8000-000000000002"}}, nil); err == nil {
		t.Fatal("unauthorized selection accepted")
	}
	info, _ = m.deps.Store.Get(id)
	if !reflect.DeepEqual(info.ResourcePreferences.KnowledgeBaseIDs, []string{kbID}) {
		t.Fatal("failed choice changed saved scope")
	}
	if err := m.CloseSession(ctx, id); err != nil {
		t.Fatal(err)
	}
	if _, err := m.LoadSession(ctx, id, nil); err != nil {
		t.Fatal(err)
	}
	info, _ = m.deps.Store.Get(id)
	if !reflect.DeepEqual(info.ResourcePreferences.KnowledgeBaseIDs, []string{kbID}) {
		t.Fatal("reopen lost selection")
	}
	if _, err := m.ChangeResources(ctx, id, store.PreferenceChange{Kind: "knowledge_selection", IDs: []string{}}, nil); err != nil {
		t.Fatal(err)
	}
	info, _ = m.deps.Store.Get(id)
	if len(info.ResourcePreferences.KnowledgeBaseIDs) != 0 {
		t.Fatal("clear did not persist")
	}
}
