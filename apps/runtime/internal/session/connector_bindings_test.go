/**
 * [INPUT]: 依赖真实资源库、会话管理器、隔离引擎替身与可分别控制本机目录和服务端授权方式的目录替身。
 * [OUTPUT]: 验证非独立授权绑定清理、关闭全部 MCP 和首次目录发布时保留独立凭证；新建完成不以已使用或未使用的凭证覆盖并发默认选择；新建、恢复、热更新和专家切换覆盖授权方式变化，切换下发启用的必需 MCP，失败保留原选择。
 * [POS]: 连接器授权方式变更的回归；检查解析请求、引擎挂载和会话持久化，避免移除绑定时误关专家依赖。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package session

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	resourcesync "github.com/chaitin/MonkeyAI/runtime/internal/sync"
)

// ---------- 服务端契约替身 ----------

func nonIndependentConnector(id, mode string) map[string]any {
	status := "authorized"
	if mode == "none" {
		status = "not_required"
	}
	return map[string]any{
		"id": id, "name": "Connector " + id[:4], "authorization_mode": mode, "authorization_status": status,
		"capabilities": []any{"invoke"},
		"mcp_gateway":  map[string]any{"authentication": "api_key", "transport": "streamable_http", "required_scope": "mcp:invoke", "url": "https://gateway.invalid/mcp/" + id},
		"tools":        []any{map[string]any{"name": "search", "enabled": true}},
	}
}

// 服务端目录与客户端目录分开，模拟授权方式已变更而客户端仍持有旧目录。
func resolveWithAuthorizationModes(connectors ...map[string]any) func(map[string]any) (*resourcesync.ExpertManifest, error) {
	server := &connectorSource{ready: true, connectors: connectors}
	return func(input map[string]any) (*resourcesync.ExpertManifest, error) {
		bindings := input["connector_bindings"].(map[string]string)
		for _, connector := range connectors {
			if bindings[connector["id"].(string)] != "" && connector["authorization_mode"] != "independent" {
				return nil, &controlplane.Error{Status: 400, Code: "credential_binding_unsupported", Message: "此连接不使用独立凭证绑定"}
			}
		}
		if input["expert_id"] != nil {
			// 服务端专家的依赖由专家清单选中，无需重复列在 connector_ids。
			ids := append([]string{}, input["connector_ids"].([]string)...)
			ids = append(ids, connectorKept, connectorDeleted)
			return server.answer(map[string]any{"connector_ids": ids, "connector_bindings": bindings}), nil
		}
		return server.answer(input), nil
	}
}

// ---------- 绑定与选择 ----------

func TestResolveConnectorsDropsNonIndependentBindings(t *testing.T) {
	for _, mode := range []string{"none", "centralized"} {
		for _, selection := range []string{"disabled", "enabled", "local-expert", "server-expert"} {
			t.Run(mode+"/"+selection, func(t *testing.T) {
				connectors := []map[string]any{
					nonIndependentConnector(connectorKept, mode), nonIndependentConnector(connectorDeleted, mode),
					independentConnector(connectorExtra, credentialExtra, credentialOther),
				}
				source := &connectorSource{ready: true, connectors: connectors, resolve: resolveWithAuthorizationModes(connectors...)}
				library, _ := connectorLibrary(t, source)
				preferences := bothEnabled(map[string]string{connectorKept: credentialKept, connectorDeleted: credentialGone, connectorExtra: credentialOther})
				preferences.Enabled[store.ConnectorEnabledKey(connectorExtra)] = true
				preferences.Enabled[store.ConnectorEnabledKey(connectorKept)] = selection == "enabled"
				preferences.Enabled[store.ConnectorEnabledKey(connectorDeleted)] = selection == "enabled"
				var expert *CompiledExpert
				if selection == "local-expert" || selection == "server-expert" {
					expert = &CompiledExpert{ID: "custom-expert", Server: selection == "server-expert", Definition: ExpertDefinition{Connectors: []ConnectorDependency{
						{ConnectorID: connectorKept, Required: true}, {ConnectorID: connectorDeleted, Required: true},
					}}}
				}
				before := preferences.Clone()
				resolved, err := library.ResolveConnectors(context.Background(), preferences, expert)
				if err != nil {
					t.Fatalf("non-independent connectors must resolve without credential bindings: %v", err)
				}
				ids, bindings := requestedIDs(t, source)
				wantBindings := map[string]string{connectorExtra: credentialOther}
				if !reflect.DeepEqual(bindings, wantBindings) || !reflect.DeepEqual(resolved.Bindings, wantBindings) {
					t.Fatalf("only the selected independent credential may remain: sent=%v persisted=%v", bindings, resolved.Bindings)
				}
				wantIDs := []string{connectorKept, connectorDeleted, connectorExtra}
				if selection == "disabled" || selection == "server-expert" {
					wantIDs = []string{connectorExtra}
				}
				if !reflect.DeepEqual(ids, wantIDs) {
					t.Fatalf("binding cleanup must preserve connector selection: got=%v want=%v", ids, wantIDs)
				}
				wantCount := 3
				if selection == "disabled" {
					wantCount = 1
				}
				if len(resolved.Connectors) != wantCount || len(resolved.Issues) != 0 {
					t.Fatalf("required connectors must remain available: %+v", resolved)
				}
				if selection == "server-expert" && source.requests()[0]["expert_id"] != expert.ID {
					t.Fatal("server expert identity must remain in the resolution request")
				}
				if !reflect.DeepEqual(preferences, before) {
					t.Fatal("resolution must not mutate the caller's preferences")
				}
			})
		}
	}
}

// ---------- 专家创建 ----------

func TestDisabledConnectorsKeepValidBindingsWithoutResolution(t *testing.T) {
	for _, state := range []string{"ready", "unready", "no-source"} {
		t.Run(state, func(t *testing.T) {
			source := &connectorSource{ready: state == "ready", connectors: []map[string]any{
				independentConnector(connectorKept, credentialKept, credentialOther), nonIndependentConnector(connectorDeleted, "none"),
			}}
			library, _ := connectorLibrary(t, source)
			if state == "no-source" {
				library.source = nil
			}
			preferences := bothEnabled(map[string]string{connectorKept: credentialOther, connectorDeleted: credentialGone})
			preferences.Enabled = map[string]bool{}
			resolved, err := library.ResolveConnectors(context.Background(), preferences, nil)
			if err != nil {
				t.Fatal(err)
			}
			want := preferences.Clone().ConnectorBindings
			if state == "ready" {
				delete(want, connectorDeleted)
			}
			if !reflect.DeepEqual(resolved.Bindings, want) || len(source.requests()) != 0 {
				t.Fatalf("disabled connectors must retain valid choices without resolving: got=%v want=%v requests=%v", resolved.Bindings, want, source.requests())
			}
		})
	}
}

// 模拟首次发布恰好发生在读取目录和检查就绪之间。
type publishingConnectorSource struct{ *connectorSource }

func (s *publishingConnectorSource) Connectors() []map[string]any {
	previous := s.connectorSource.Connectors()
	s.publish(independentConnector(connectorKept, credentialKept, credentialOther))
	return previous
}

func TestFirstCatalogPublicationDoesNotDiscardCredentialSelection(t *testing.T) {
	source := &connectorSource{}
	library, _ := connectorLibrary(t, source)
	library.source = &publishingConnectorSource{source}
	preferences := bothEnabled(map[string]string{connectorKept: credentialOther})
	resolved, err := library.ResolveConnectors(context.Background(), preferences, nil)
	if err != nil {
		t.Fatal(err)
	}
	if resolved.Bindings[connectorKept] != credentialOther || len(resolved.Connectors) != 1 {
		t.Fatalf("first publication must not erase or replace the selected identity: %+v", resolved)
	}
	_, bindings := requestedIDs(t, source)
	if bindings[connectorKept] != credentialOther {
		t.Fatalf("the selected credential must reach the server: %v", bindings)
	}
}

func TestNewSessionDoesNotOverwriteConcurrentCredentialDefault(t *testing.T) {
	for name, enabled := range map[string]bool{"disabled": false, "enabled": true} {
		t.Run(name, func(t *testing.T) {
			source := &connectorSource{ready: true, connectors: []map[string]any{
				independentConnector(connectorKept, credentialKept, credentialOther), nonIndependentConnector(connectorDeleted, "none"),
			}}
			m, _ := resourcesManager(t, source)
			preferences := bothEnabled(map[string]string{connectorKept: credentialKept})
			preferences.Enabled[store.ConnectorEnabledKey(connectorKept)] = enabled
			if _, err := m.deps.Local.SetResourcePreferences(preferences); err != nil {
				t.Fatal(err)
			}
			// 本次准备已捕获 A；另一会话在此时将之后新会话的默认凭证改成 B。
			source.resolve = func(input map[string]any) (*resourcesync.ExpertManifest, error) {
				if _, err := m.deps.Local.RememberConnectorBindings(map[string]string{connectorKept: credentialOther}); err != nil {
					t.Fatal(err)
				}
				return source.answer(input), nil
			}
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			created, err := m.NewSession(ctx, t.TempDir(), map[string]any{"model": "fixture"}, nil)
			if err != nil {
				t.Fatal(err)
			}
			info, err := m.deps.Store.Get(created["sessionId"].(string))
			if err != nil || info.ResourcePreferences.ConnectorBindings[connectorKept] != credentialKept {
				t.Fatalf("the session must retain its captured choice: %+v %v", info, err)
			}
			if got := m.deps.Local.ResourcePreferences().ConnectorBindings[connectorKept]; got != credentialOther {
				t.Fatalf("a late creation must not overwrite the concurrent default: %s", got)
			}
		})
	}
}

func TestNewExpertSessionWithUnauthenticatedConnectors(t *testing.T) {
	for _, test := range []struct {
		name         string
		oldBindings  bool
		staleCatalog bool
		unready      bool
	}{
		{name: "fresh-choices"},
		{name: "current-catalog", oldBindings: true},
		{name: "stale-catalog", oldBindings: true, staleCatalog: true},
		{name: "unready-catalog", oldBindings: true, unready: true},
	} {
		t.Run(test.name, func(t *testing.T) {
			connectors := []map[string]any{nonIndependentConnector(connectorKept, "none"), nonIndependentConnector(connectorDeleted, "none")}
			source := &connectorSource{ready: !test.unready, connectors: connectors, resolve: resolveWithAuthorizationModes(connectors...)}
			if test.staleCatalog {
				source.publish(independentConnector(connectorKept, credentialKept), independentConnector(connectorDeleted, credentialGone))
			}
			m, sync := resourcesManager(t, source)
			sync.onSync = func() { source.publish(connectors...) }
			if _, err := SetLocalExperts(m.deps.ProfileDir, []any{map[string]any{
				"id": "custom-expert", "name": "Custom Expert", "prompt": "Use the selected tools", "default_model": "",
				"builtin_tools": map[string]any{}, "skill_ids": []any{}, "rule_ids": []any{},
				"connectors": []any{map[string]any{"connector_id": connectorKept, "required": true}, map[string]any{"connector_id": connectorDeleted, "required": true}},
			}}, nil); err != nil {
				t.Fatal(err)
			}
			m.resources.RefreshCatalogs()
			defaults := bothEnabled(map[string]string{connectorKept: credentialKept, connectorDeleted: credentialGone})
			defaults.Enabled = map[string]bool{}
			if !test.oldBindings {
				defaults.ConnectorBindings = map[string]string{}
			}
			if _, err := m.deps.Local.SetResourcePreferences(defaults); err != nil {
				t.Fatal(err)
			}
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			created, err := m.NewSession(ctx, t.TempDir(), map[string]any{"model": "fixture", "profile": "custom-expert"}, nil)
			if err != nil {
				t.Fatalf("an expert with two unauthenticated MCPs must create a session: %v", err)
			}
			wantSyncs := 0
			if test.staleCatalog || test.unready {
				wantSyncs = 1
			}
			requests := source.requests()
			if sync.count() != wantSyncs || len(requests) != wantSyncs+1 {
				t.Fatalf("unexpected recovery attempts: syncs=%d requests=%d", sync.count(), len(requests))
			}
			if wantSyncs == 1 && !reflect.DeepEqual(requests[0]["connector_bindings"], defaults.ConnectorBindings) {
				t.Fatal("a stale or unready directory must retain choices until the refreshed catalog proves them obsolete")
			}
			if len(requests[len(requests)-1]["connector_bindings"].(map[string]string)) != 0 {
				t.Fatal("the successful resolution must not send stale bindings")
			}
			id := created["sessionId"].(string)
			info, err := m.deps.Store.Get(id)
			if err != nil || info == nil || info.ResourcePreferences == nil || len(info.ResourcePreferences.ConnectorBindings) != 0 {
				t.Fatalf("created session must persist clean bindings: info=%+v err=%v", info, err)
			}
			live := m.Find(id)
			m.mu.Lock()
			for _, connectorID := range []string{connectorKept, connectorDeleted} {
				key := store.ConnectorServerKey(connectorID)
				if !info.ResourcePreferences.Enabled[store.ConnectorEnabledKey(connectorID)] || live.serverKeys[m.deps.Library.ServerNames().Connector(connectorID)] != key {
					t.Errorf("expert dependency must be enabled and accepted by the engine: %s", connectorID)
				}
			}
			m.mu.Unlock()
			assertNoPreparationLeases(t, m.deps.Library)
		})
	}
}

// ---------- 恢复与热更新 ----------

func TestExistingSessionRecoversWhenConnectorAuthorizationModeChanges(t *testing.T) {
	for _, hotUpdate := range []bool{false, true} {
		t.Run(map[bool]string{false: "restore", true: "hot-update"}[hotUpdate], func(t *testing.T) {
			source := &connectorSource{}
			source.publish(independentConnector(connectorKept, credentialKept), independentConnector(connectorDeleted, credentialGone), independentConnector(connectorExtra, credentialExtra))
			m, sync := resourcesManager(t, source)
			live := storedSession(t, m, map[string]string{connectorKept: credentialKept, connectorDeleted: credentialGone})
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			if hotUpdate {
				if err := m.ensureActive(ctx, live); err != nil {
					t.Fatal(err)
				}
			}
			requestsBefore := len(source.requests())
			connectors := []map[string]any{nonIndependentConnector(connectorKept, "none"), nonIndependentConnector(connectorDeleted, "centralized"), independentConnector(connectorExtra, credentialExtra)}
			source.mu.Lock()
			source.resolve = resolveWithAuthorizationModes(connectors...)
			source.mu.Unlock()
			sync.onSync = func() { source.publish(connectors...) }
			if hotUpdate {
				if _, err := m.resources.change(ctx, live, store.PreferenceChange{Kind: "resource", ID: store.ConnectorEnabledKey(connectorExtra), Enabled: boolPtr(true)}, nil); err != nil {
					t.Fatal(err)
				}
			} else if err := m.ensureActive(ctx, live); err != nil {
				t.Fatalf("restoring the session must recover after refreshing authorization modes: %v", err)
			}
			m.mu.Lock()
			active, connectorProblem, resourceProblem := isActive(live), live.connectorError, live.resourceError
			m.mu.Unlock()
			if !active || connectorProblem != "" || resourceProblem != "" {
				t.Fatalf("session must remain available: active=%v connector=%q resource=%q", active, connectorProblem, resourceProblem)
			}
			attempts := source.requests()[requestsBefore:]
			if sync.count() != 1 || len(attempts) < 2 || !hotUpdate && len(attempts) != 2 {
				t.Fatalf("mode changes must recover after one sync: syncs=%d attempts=%d", sync.count(), len(attempts))
			}
			// 热更新采用清理后的偏好后会再校验配置；后续请求不能继续携带旧绑定。
			for _, request := range attempts[1:] {
				bindings := request["connector_bindings"].(map[string]string)
				if bindings[connectorKept] != "" || bindings[connectorDeleted] != "" {
					t.Fatalf("refreshed requests must not repeat unsupported bindings: %v", bindings)
				}
			}
			wantBindings := map[string]string{}
			if hotUpdate {
				wantBindings[connectorExtra] = credentialExtra
			}
			if got := storedBindings(t, m); !reflect.DeepEqual(got, wantBindings) {
				t.Fatalf("only independent bindings may be persisted: got=%v want=%v", got, wantBindings)
			}
		})
	}
}

// ---------- 会话内切换专家 ----------

func TestExpertSwitchEnablesRequiredConnectorsAndRefreshesChangedModes(t *testing.T) {
	for _, stale := range []bool{false, true} {
		t.Run(map[bool]string{false: "current-catalog", true: "stale-catalog"}[stale], func(t *testing.T) {
			capture := filepath.Join(t.TempDir(), "config.jsonl")
			t.Setenv("MONKEYAI_TEST_IDENTITY_LOG", capture)
			source := &connectorSource{}
			source.publish(independentConnector(connectorKept, credentialKept), independentConnector(connectorDeleted, credentialGone))
			m, sync := resourcesManager(t, source)
			live := storedSession(t, m, map[string]string{connectorKept: credentialKept, connectorDeleted: credentialGone})
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			if err := m.ensureActive(ctx, live); err != nil {
				t.Fatal(err)
			}
			if _, err := SetLocalExperts(m.deps.ProfileDir, []any{map[string]any{
				"id": "custom-expert", "name": "Custom Expert", "prompt": "Use the required tools", "default_model": "",
				"builtin_tools": map[string]any{}, "skill_ids": []any{}, "rule_ids": []any{},
				"connectors": []any{map[string]any{"connector_id": connectorKept, "required": true}, map[string]any{"connector_id": connectorDeleted, "required": true}},
			}}, nil); err != nil {
				t.Fatal(err)
			}
			m.resources.RefreshCatalogs()
			preferences := bothEnabled(map[string]string{connectorKept: credentialKept, connectorDeleted: credentialGone})
			preferences.Enabled = map[string]bool{}
			m.mu.Lock()
			err := m.writeState(live, store.StatePatch{"resourcePreferences": preferences}, false)
			m.mu.Unlock()
			if err != nil {
				t.Fatal(err)
			}
			connectors := []map[string]any{nonIndependentConnector(connectorKept, "none"), nonIndependentConnector(connectorDeleted, "none")}
			if !stale {
				source.publish(connectors...)
			}
			source.mu.Lock()
			source.resolve = resolveWithAuthorizationModes(connectors...)
			source.mu.Unlock()
			sync.onSync = func() { source.publish(connectors...) }
			if _, err := m.SetExpert(ctx, live.stored.ID, "custom-expert", nil, nil); err != nil {
				t.Fatalf("expert switch must recover from obsolete credential bindings: %v", err)
			}
			info, err := m.deps.Store.Get(live.stored.ID)
			if err != nil || info.ExpertID != "custom-expert" || len(info.ResourcePreferences.ConnectorBindings) != 0 {
				t.Fatalf("switch must persist the target expert and cleaned bindings: %+v %v", info, err)
			}
			for _, id := range []string{connectorKept, connectorDeleted} {
				if !info.ResourcePreferences.Enabled[store.ConnectorEnabledKey(id)] {
					t.Errorf("required connector must be enabled in persistent preferences: %s", id)
				}
			}
			data, err := os.ReadFile(capture)
			if err != nil {
				t.Fatal(err)
			}
			found := false
			for _, line := range strings.Split(strings.TrimSpace(string(data)), "\n") {
				var config engine.ResourceConfig
				if err := json.Unmarshal([]byte(line), &config); err != nil {
					t.Fatal(err)
				}
				if config.ExpertDisplay == nil || config.ExpertDisplay.ID != "custom-expert" {
					continue
				}
				found = true
				if len(config.MCPConfig.Servers) != 2 {
					t.Fatalf("expert configuration must include both MCPs: %+v", config.MCPConfig)
				}
				for _, server := range config.MCPConfig.Servers {
					if server.Enabled == nil || !*server.Enabled {
						t.Errorf("required MCP was sent disabled: %s", server.Name)
					}
				}
			}
			wantSyncs := 0
			if stale {
				wantSyncs = 1
			}
			if !found || sync.count() != wantSyncs {
				t.Fatalf("missing expert configuration or unexpected refreshes: found=%v syncs=%d", found, sync.count())
			}
		})
	}
}

func TestExpertSwitchResolutionFailurePreservesOriginalSelection(t *testing.T) {
	for _, scenario := range []string{"persistent-rejection", "invalid-binding", "cancelled", "target-removed"} {
		t.Run(scenario, func(t *testing.T) {
			m, live := expertSwitchFixture(t)
			source := m.deps.Library.source.(*connectorSource)
			source.publish(independentConnector(connectorKept, credentialKept))
			preferences := bothEnabled(map[string]string{connectorKept: credentialKept})
			m.mu.Lock()
			err := m.writeState(live, store.StatePatch{"resourcePreferences": preferences}, false)
			m.mu.Unlock()
			if err != nil {
				t.Fatal(err)
			}
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			failure := &controlplane.Error{Status: 400, Code: "credential_binding_unsupported", Message: "此连接不使用独立凭证绑定"}
			if scenario == "invalid-binding" {
				failure.Code = "credential_binding_invalid"
			}
			source.resolve = func(map[string]any) (*resourcesync.ExpertManifest, error) {
				if scenario == "cancelled" {
					cancel()
				}
				return nil, failure
			}
			syncs := 0
			m.resources.deps.syncCatalogs = func(context.Context) {
				syncs++
				if scenario == "target-removed" {
					if _, err := SetLocalExperts(m.deps.ProfileDir, []any{}, nil); err != nil {
						t.Fatal(err)
					}
				}
				m.resources.RefreshCatalogs()
			}
			_, err = m.SetExpert(ctx, live.stored.ID, "reviewer", nil, nil)
			if err == nil {
				t.Fatal("a failed resolution must not switch experts")
			}
			wantSyncs, wantRequests := 0, 1
			switch scenario {
			case "persistent-rejection":
				wantSyncs, wantRequests = 1, 2
				if !errors.Is(err, failure) {
					t.Fatalf("the original rejection must survive the bounded retry: %v", err)
				}
			case "target-removed":
				wantSyncs = 1
			case "cancelled":
				if !errors.Is(err, context.Canceled) {
					t.Fatalf("cancellation must stop recovery: %v", err)
				}
			}
			if syncs != wantSyncs || len(source.requests()) != wantRequests {
				t.Fatalf("unexpected recovery attempts: syncs=%d requests=%d", syncs, len(source.requests()))
			}
			info, err := m.deps.Store.Get(live.stored.ID)
			if err != nil || info.ExpertID != "" || info.PendingExpertSwitch != nil || !reflect.DeepEqual(*info.ResourcePreferences, preferences) {
				t.Fatalf("failed preparation must preserve the prior expert and preferences: %+v %v", info, err)
			}
		})
	}
}
