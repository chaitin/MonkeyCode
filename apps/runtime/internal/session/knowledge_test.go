// [INPUT]: 依赖真实资源库、知识库连接器目录夹具和资源偏好。
// [OUTPUT]: 验证默认库继承与失效过滤、显式覆盖、旧会话隔离、旧开关失效、会话网关与七项工具配置。
// [POS]: 知识库执行接入回归；服务端继续执行工具，runtime 限制会话范围。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"context"
	"errors"
	"reflect"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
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

func TestKnowledgeDefaultsApplyOnlyToNewSessions(t *testing.T) {
	const kbID = "10000000-0000-4000-8000-000000000001"
	source := &connectorSource{ready: true, connectors: []map[string]any{knowledgeConnectorFixture()}}
	m, _ := resourcesManager(t, source)
	g := knowledge.New(func(_ context.Context, id string) (map[string]any, error) {
		return map[string]any{"id": id, "enabled": true}, nil
	}, "me")
	g.Attach("http://127.0.0.1:12345")
	m.deps.Knowledge, m.resources.deps.knowledge = g, g
	defaults := m.deps.Local.ResourcePreferences()
	defaults.KnowledgeBaseIDs = []string{kbID}
	if _, err := m.deps.Local.SetResourcePreferences(defaults); err != nil {
		t.Fatal(err)
	}
	create := func(params map[string]any) *store.SessionInfo {
		t.Helper()
		params["model"] = "fixture"
		created, err := m.NewSession(t.Context(), t.TempDir(), params, nil)
		if err != nil {
			t.Fatal(err)
		}
		info, err := m.deps.Store.Get(created["sessionId"].(string))
		if err != nil {
			t.Fatal(err)
		}
		return info
	}
	inherited := create(map[string]any{})
	if !reflect.DeepEqual(inherited.ResourcePreferences.KnowledgeBaseIDs, []string{kbID}) {
		t.Fatal("new session did not inherit knowledge defaults")
	}
	prepare := func(changes []store.PreferenceChange) store.ResourcePreferences {
		t.Helper()
		prepared, err := m.resources.prepare(t.Context(), "", changes, len(changes) > 0, m.deps.Local.ResourcePreferences())
		if err != nil {
			t.Fatal(err)
		}
		m.resources.library().Release(prepared.PreparationID)
		return prepared.Preferences
	}
	cleared := prepare([]store.PreferenceChange{{Kind: "knowledge_selection", IDs: []string{}}})
	if len(cleared.KnowledgeBaseIDs) != 0 || !reflect.DeepEqual(m.deps.Local.ResourcePreferences().KnowledgeBaseIDs, []string{kbID}) {
		t.Fatal("explicit clearing changed global defaults or was ignored")
	}
	defaults.KnowledgeBaseIDs = nil
	if _, err := m.deps.Local.SetResourcePreferences(defaults); err != nil {
		t.Fatal(err)
	}
	unchanged, _ := m.deps.Store.Get(inherited.ID)
	if !reflect.DeepEqual(unchanged.ResourcePreferences.KnowledgeBaseIDs, []string{kbID}) {
		t.Fatal("changing defaults changed an existing session")
	}
	if next := prepare(nil); len(next.KnowledgeBaseIDs) != 0 {
		t.Fatal("disabled defaults remained in a new session")
	}
}

func TestExistingSessionsNeverAdoptKnowledgeDefaults(t *testing.T) {
	const defaultID = "10000000-0000-4000-8000-000000000001"
	const selectedID = "10000000-0000-4000-8000-000000000002"
	profile := t.TempDir()
	local := store.NewLocalConfig(profile, make([]byte, 32), false)
	defaults := local.ResourcePreferences()
	defaults.KnowledgeBaseIDs = []string{defaultID}
	if _, err := local.SetResourcePreferences(defaults); err != nil {
		t.Fatal(err)
	}
	r := newResources(resourcesDeps{
		library: NewLibrary(profile, local, nil, func(string) {}),
		writeState: func(s *LiveSession, patch store.StatePatch) error {
			if prefs, ok := patch["resourcePreferences"].(store.ResourcePreferences); ok {
				s.stored.ResourcePreferences = &prefs
			}
			if version, ok := patch["skillSelectionVersion"].(int); ok {
				storedVersion := int64(version)
				s.stored.SkillSelectionVersion = &storedVersion
			}
			return nil
		},
	})
	for _, tc := range []struct {
		name  string
		prefs *store.ResourcePreferences
		want  []string
	}{
		{name: "legacy"},
		{name: "empty", prefs: &store.ResourcePreferences{}},
		{name: "selected", prefs: &store.ResourcePreferences{KnowledgeBaseIDs: []string{selectedID}}, want: []string{selectedID}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := &LiveSession{stored: &store.SessionInfo{ResourcePreferences: tc.prefs}}
			prefs := r.preferences(s)
			if !reflect.DeepEqual(prefs.KnowledgeBaseIDs, tc.want) || !reflect.DeepEqual(s.stored.ResourcePreferences.KnowledgeBaseIDs, tc.want) {
				t.Fatal("existing session adopted knowledge defaults", prefs.KnowledgeBaseIDs)
			}
		})
	}
}

func TestUnavailableKnowledgeDefaultsAreSkippedButExplicitChoicesAndTransientErrorsFail(t *testing.T) {
	const available = "10000000-0000-4000-8000-000000000001"
	const missing = "10000000-0000-4000-8000-000000000002"
	for _, status := range []int{0, 403, 404, 401, 503} {
		g := knowledge.New(func(_ context.Context, id string) (map[string]any, error) {
			if id == available {
				return map[string]any{"id": id, "enabled": true}, nil
			}
			if status == 0 {
				return map[string]any{"id": id, "enabled": false}, nil
			}
			return nil, &controlplane.Error{Status: status}
		}, "me")
		r := newResources(resourcesDeps{knowledge: g})
		defaults := store.ResourcePreferences{KnowledgeBaseIDs: []string{available, missing}}
		err := r.validateKnowledgeSelection(t.Context(), &defaults, false)
		if status == 401 || status == 503 {
			if err == nil || len(defaults.KnowledgeBaseIDs) != 2 {
				t.Fatalf("temporary failure erased defaults: status=%d ids=%v err=%v", status, defaults.KnowledgeBaseIDs, err)
			}
		} else if err != nil || !reflect.DeepEqual(defaults.KnowledgeBaseIDs, []string{available}) {
			t.Fatalf("unavailable default not filtered: status=%d ids=%v err=%v", status, defaults.KnowledgeBaseIDs, err)
		}
		explicit := store.ResourcePreferences{KnowledgeBaseIDs: []string{available, missing}}
		if err := r.validateKnowledgeSelection(t.Context(), &explicit, true); err == nil || len(explicit.KnowledgeBaseIDs) != 2 {
			t.Fatal("explicit selection silently lost unavailable knowledge", status)
		}
	}
}
