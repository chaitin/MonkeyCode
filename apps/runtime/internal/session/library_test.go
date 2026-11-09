/**
 * [INPUT]: 依赖真实资源库与一个可控的账号目录替身（连接器清单、就绪状态、解析请求记录）。
 * [OUTPUT]: 验证目录里已删除的连接器或凭证绑定不再送去解析也不再写回，目录未就绪时沿用原绑定，解析失败提示带上服务端状态码，
 *           以及 403 要求重新认证时能按目录点出是哪个连接器的凭证；默认关闭可调用连接器，保留显式选择和专家必需依赖。
 * [POS]: 连接器解析的回归测试；复现删除 MCP 连接器后会话一直报"连接或所选凭证已不可用"的问题。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package session

import (
	"context"
	"errors"
	"sort"
	"strings"
	"sync"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	resourcesync "github.com/chaitin/MonkeyAI/runtime/internal/sync"
)

const (
	connectorKept    = "11111111-1111-4111-8111-111111111111"
	connectorDeleted = "22222222-2222-4222-8222-222222222222"
	credentialKept   = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
	credentialOther  = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
	credentialGone   = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"
)

// connectorSource 是只关心连接器的目录替身；解析缺省按请求里的 connector_ids 回答，独立授权的连接器带上目录里第一个凭证。
type connectorSource struct {
	mu         sync.Mutex
	ready      bool
	connectors []map[string]any
	inputs     []map[string]any
	resolve    func(input map[string]any) (*resourcesync.ExpertManifest, error)
}

func (s *connectorSource) UserID() string   { return "fixture" }
func (s *connectorSource) RulesReady() bool { return true }
func (s *connectorSource) Ready(string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.ready
}
func (s *connectorSource) Connectors() []map[string]any {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]map[string]any{}, s.connectors...)
}
func (s *connectorSource) ServerRules() []resourcesync.ServerRule                   { return nil }
func (s *connectorSource) ServerSkills() []resourcesync.ServerSkill                 { return nil }
func (s *connectorSource) ServerExperts() []resourcesync.ServerExpert               { return nil }
func (s *connectorSource) ExpertSkillPackages() []resourcesync.ExpertPackage        { return nil }
func (s *connectorSource) SkillPrepared(string, *resourcesync.PreparedPackage) bool { return false }
func (s *connectorSource) PackagePaths() []string                                   { return nil }
func (s *connectorSource) RetiredPackagePaths() []string                            { return nil }
func (s *connectorSource) ForgetPackages([]string)                                  {}
func (s *connectorSource) CanPrunePackages() bool                                   { return false }

// publish 模拟一次成功的目录同步：换上新清单并标记就绪。
func (s *connectorSource) publish(connectors ...map[string]any) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.ready = true
	s.connectors = connectors
}

// reject 让解析在请求里出现某个连接器时像服务端那样以 404 拒绝。
func (s *connectorSource) reject(id string) {
	s.rejectWith(id, &controlplane.Error{Status: 404, Code: "not_found", Message: "资源不存在或无权访问"})
}

// rejectUnauthorized 模拟服务端对需要重新认证的凭证整体返回 403。
func (s *connectorSource) rejectUnauthorized(id string) {
	s.rejectWith(id, &controlplane.Error{Status: 403, Code: "authorization_required", Message: "所选凭证需要认证"})
}

func (s *connectorSource) rejectWith(id string, failure error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.resolve = func(input map[string]any) (*resourcesync.ExpertManifest, error) {
		for _, requested := range input["connector_ids"].([]string) {
			if requested == id {
				return nil, failure
			}
		}
		return s.answer(input), nil
	}
}

func (s *connectorSource) requests() []map[string]any {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]map[string]any{}, s.inputs...)
}

func (s *connectorSource) Resolve(_ context.Context, input map[string]any) (*resourcesync.ExpertManifest, error) {
	// 真实请求在发送时已序列化；这里拷一份，免得解析后对绑定的改写污染记录
	recorded := map[string]any{"connector_ids": append([]string{}, input["connector_ids"].([]string)...), "expert_id": input["expert_id"]}
	bindings := map[string]string{}
	for id, credential := range input["connector_bindings"].(map[string]string) {
		bindings[id] = credential
	}
	recorded["connector_bindings"] = bindings
	s.mu.Lock()
	s.inputs = append(s.inputs, recorded)
	resolve := s.resolve
	s.mu.Unlock()
	if resolve != nil {
		return resolve(input)
	}
	return s.answer(input), nil
}

func (s *connectorSource) answer(input map[string]any) *resourcesync.ExpertManifest {
	requested := map[string]bool{}
	for _, id := range input["connector_ids"].([]string) {
		requested[id] = true
	}
	bindings, _ := input["connector_bindings"].(map[string]string)
	connectors := []map[string]any{}
	for _, connector := range s.Connectors() {
		id, _ := connector["id"].(string)
		if !requested[id] {
			continue
		}
		copied := map[string]any{}
		for key, value := range connector {
			copied[key] = value
		}
		if copied["authorization_mode"] == "independent" {
			// 像服务端一样：绑定了哪份就用哪份，没绑定用第一份
			if credentials := listAny(copied["credentials"]); len(credentials) > 0 {
				chosen := credentials[0].(map[string]any)["id"]
				for _, item := range credentials {
					if c, _ := item.(map[string]any); c != nil && c["id"] == bindings[id] {
						chosen = c["id"]
					}
				}
				copied["credential_id"] = chosen
			}
		}
		connectors = append(connectors, copied)
	}
	return &resourcesync.ExpertManifest{Available: true, Connectors: connectors, Issues: []map[string]any{}}
}

func independentConnector(id string, credentials ...string) map[string]any {
	list := []any{}
	for _, credential := range credentials {
		list = append(list, map[string]any{"id": credential, "authorization_status": "authorized", "mcp_gateway": map[string]any{}})
	}
	return map[string]any{"id": id, "name": "Connector " + id[:4], "authorization_mode": "independent", "credentials": list, "tools": []any{}}
}

// revoked 把连接器上某个凭证标成需要重新认证，模拟目录同步后看到的状态。
func revoked(connector map[string]any, credential string) map[string]any {
	for _, item := range listAny(connector["credentials"]) {
		if c, _ := item.(map[string]any); c != nil && c["id"] == credential {
			c["authorization_status"] = "authorization_required"
		}
	}
	return connector
}

func connectorLibrary(t *testing.T, source *connectorSource) (*Library, *[]string) {
	t.Helper()
	profile := t.TempDir()
	logs := &[]string{}
	local := store.NewLocalConfig(profile, make([]byte, 32), true)
	return NewLibrary(profile, local, source, func(line string) { *logs = append(*logs, line) }), logs
}

func TestConnectorDefaultsRequireAnEnableChoice(t *testing.T) {
	for _, mode := range []string{"none", "centralized", "independent"} {
		t.Run(mode, func(t *testing.T) {
			connector := independentConnector(connectorKept, credentialKept)
			connector["ownership_type"] = "system"
			connector["authorization_mode"] = mode
			connector["authorization_status"] = "authorized"
			if mode == "none" {
				connector["authorization_status"] = "not_required"
			}
			connector["capabilities"] = []any{"catalog", "invoke"}
			connector["mcp_gateway"] = map[string]any{"url": "https://example.invalid/mcp", "transport": "streamable_http", "authentication": "api_key", "required_scope": "mcp:invoke"}
			source := &connectorSource{ready: true, connectors: []map[string]any{connector}}
			library, _ := connectorLibrary(t, source)
			key := store.ConnectorEnabledKey(connectorKept)
			if library.CapturePreferences(nil).Enabled[key] {
				t.Fatal("callable catalog connectors must stay off without an enable choice")
			}
			if _, err := library.local.RememberConnectorBindings(map[string]string{connectorKept: credentialKept}); err != nil {
				t.Fatal(err)
			}
			if library.CapturePreferences(nil).Enabled[key] {
				t.Fatal("remembering a credential must not enable the connector")
			}
			for _, enabled := range []bool{true, false} {
				prefs := library.local.ResourcePreferences()
				prefs.Enabled[key] = enabled
				if _, err := library.local.SetResourcePreferences(prefs); err != nil {
					t.Fatal(err)
				}
				if got := library.CapturePreferences(nil).Enabled[key]; got != enabled {
					t.Fatalf("explicit default must survive catalog capture: got %v, want %v", got, enabled)
				}
			}
			expert := &CompiledExpert{Definition: ExpertDefinition{Connectors: []ConnectorDependency{{ConnectorID: connectorKept, Required: true}}}}
			if !library.CapturePreferences(expert).Enabled[key] {
				t.Fatal("required expert dependencies must still be enabled")
			}
			disabled := false
			if err := library.ValidateChange(store.PreferenceChange{Kind: "resource", ID: key, Enabled: &disabled}, expert); err == nil {
				t.Fatal("a required expert dependency must reject disabling")
			}
			if err := library.ValidateChange(store.PreferenceChange{Kind: "resource", ID: key, Enabled: &disabled}, nil); err != nil {
				t.Fatalf("ordinary connectors remain switchable: %v", err)
			}
		})
	}
}

func TestOptionalExpertConnectorMissingFromCatalogStaysOff(t *testing.T) {
	library, _ := connectorLibrary(t, &connectorSource{ready: true})
	expert := &CompiledExpert{Definition: ExpertDefinition{Connectors: []ConnectorDependency{{ConnectorID: connectorKept}}}}
	if library.CapturePreferences(expert).Enabled[store.ConnectorEnabledKey(connectorKept)] {
		t.Fatal("an optional expert dependency must not bypass the disabled default when absent from the catalog")
	}
}

func bothEnabled(bindings map[string]string) store.ResourcePreferences {
	return store.ResourcePreferences{
		Enabled:           map[string]bool{store.ConnectorEnabledKey(connectorKept): true, store.ConnectorEnabledKey(connectorDeleted): true},
		ToolStates:        map[string]map[string]bool{},
		ConnectorBindings: bindings,
	}
}

func requestedIDs(t *testing.T, source *connectorSource) ([]string, map[string]string) {
	t.Helper()
	requests := source.requests()
	if len(requests) != 1 {
		t.Fatalf("expected one resolve request, got %d", len(requests))
	}
	ids := append([]string{}, requests[0]["connector_ids"].([]string)...)
	sort.Strings(ids)
	return ids, requests[0]["connector_bindings"].(map[string]string)
}

func TestResolveConnectorsDropsBindingsForDeletedConnectors(t *testing.T) {
	source := &connectorSource{ready: true, connectors: []map[string]any{independentConnector(connectorKept, credentialKept)}}
	library, logs := connectorLibrary(t, source)
	// 会话里还留着已在服务端删除的连接器绑定；工具菜单里看不到它，用户无从取消
	resolved, err := library.ResolveConnectors(context.Background(), bothEnabled(map[string]string{connectorKept: credentialKept, connectorDeleted: credentialGone}), nil)
	if err != nil {
		t.Fatal(err)
	}
	ids, bindings := requestedIDs(t, source)
	if strings.Join(ids, ",") != connectorKept {
		t.Fatalf("deleted connector must not be sent for resolution, got %v", ids)
	}
	if _, sent := bindings[connectorDeleted]; sent || bindings[connectorKept] != credentialKept {
		t.Fatalf("unexpected bindings sent: %v", bindings)
	}
	if _, kept := resolved.Bindings[connectorDeleted]; kept || resolved.Bindings[connectorKept] != credentialKept {
		t.Fatalf("stale binding must not be written back to the session: %v", resolved.Bindings)
	}
	if len(resolved.Connectors) != 1 || resolved.Connectors[0]["id"] != connectorKept {
		t.Fatalf("unexpected connectors: %v", resolved.Connectors)
	}
	if len(*logs) != 1 || !strings.Contains((*logs)[0], connectorDeleted) {
		t.Fatalf("dropping a binding must be logged with its id, got %v", *logs)
	}
}

func TestResolveConnectorsDropsBindingsForDeletedCredentials(t *testing.T) {
	source := &connectorSource{ready: true, connectors: []map[string]any{independentConnector(connectorKept, credentialOther)}}
	library, _ := connectorLibrary(t, source)
	// 连接器还在，但会话绑定的凭证已删除：连接器照常解析，让服务端按现有凭证回答
	resolved, err := library.ResolveConnectors(context.Background(), bothEnabled(map[string]string{connectorKept: credentialGone}), nil)
	if err != nil {
		t.Fatal(err)
	}
	ids, bindings := requestedIDs(t, source)
	if strings.Join(ids, ",") != connectorKept || len(bindings) != 0 {
		t.Fatalf("connector must stay selected without the stale credential, got ids %v bindings %v", ids, bindings)
	}
	if resolved.Bindings[connectorKept] != credentialOther {
		t.Fatalf("binding must follow the credential the server resolved, got %v", resolved.Bindings)
	}
}

func TestResolveConnectorsKeepsBindingsUntilDirectoryIsReady(t *testing.T) {
	source := &connectorSource{ready: false, connectors: []map[string]any{independentConnector(connectorKept, credentialKept)}}
	library, logs := connectorLibrary(t, source)
	// 目录还没同步成功时不能把绑定当成失效：否则离线启动会清掉所有凭证选择
	resolved, err := library.ResolveConnectors(context.Background(), bothEnabled(map[string]string{connectorKept: credentialKept, connectorDeleted: credentialGone}), nil)
	if err != nil {
		t.Fatal(err)
	}
	ids, bindings := requestedIDs(t, source)
	if strings.Join(ids, ",") != connectorKept+","+connectorDeleted || bindings[connectorDeleted] != credentialGone {
		t.Fatalf("unready directory must keep the original selection, got ids %v bindings %v", ids, bindings)
	}
	if resolved.Bindings[connectorDeleted] != credentialGone || len(*logs) != 0 {
		t.Fatalf("unready directory must keep the original bindings, got %v logs %v", resolved.Bindings, *logs)
	}
}

func TestConnectorResolutionMessageNamesServerStatus(t *testing.T) {
	rejected := connectorResolutionMessage(&controlplane.Error{Status: 404, Message: "not found"}, nil)
	if !strings.Contains(rejected, "HTTP 404") || !strings.Contains(rejected, "连接或所选凭证已不可用") {
		t.Fatalf("server rejection must carry the status for support, got %q", rejected)
	}
	unauthorized := &controlplane.Error{Status: 403, Code: "authorization_required", Message: "所选凭证需要认证"}
	if named := connectorResolutionMessage(unauthorized, []string{"Tavily"}); !strings.Contains(named, "Tavily") || !strings.Contains(named, "重新认证") || strings.Contains(named, "稍后重试") {
		t.Fatalf("a credential needing authorization must be named with re-auth guidance, got %q", named)
	}
	if anonymous := connectorResolutionMessage(unauthorized, nil); !strings.Contains(anonymous, "重新认证") || strings.Contains(anonymous, "HTTP") {
		t.Fatalf("without a name the message still asks for re-authorization, got %q", anonymous)
	}
	if forbidden := connectorResolutionMessage(&controlplane.Error{Status: 403, Code: "forbidden", Message: "forbidden"}, nil); !strings.Contains(forbidden, "HTTP 403") || strings.Contains(forbidden, "稍后重试") {
		t.Fatalf("other 403s must not suggest retrying, got %q", forbidden)
	}
	if network := connectorResolutionMessage(&controlplane.Error{Status: 0, Message: "network request failed"}, nil); !strings.Contains(network, "网络") || strings.Contains(network, "重新选择") {
		t.Fatalf("network failures must not send the user to reselect tools, got %q", network)
	}
	if outage := connectorResolutionMessage(&controlplane.Error{Status: 503, Message: "unavailable"}, nil); !strings.Contains(outage, "HTTP 503") || strings.Contains(outage, "重新选择") {
		t.Fatalf("server outages must name the status without blaming the selection, got %q", outage)
	}
	if plain := connectorResolutionMessage(errors.New("Invalid credential resolution"), nil); strings.Contains(plain, "HTTP") || !strings.Contains(plain, "连接或所选凭证已不可用") {
		t.Fatalf("non-server failures keep the plain wording, got %q", plain)
	}
}

func TestUnauthorizedBindingsNamesConnectorsNeedingAuthorization(t *testing.T) {
	source := &connectorSource{ready: true, connectors: []map[string]any{
		revoked(independentConnector(connectorKept, credentialKept), credentialKept),
		independentConnector(connectorDeleted, credentialGone),
	}}
	library, _ := connectorLibrary(t, source)
	// 两个连接器都绑定了凭证：第一个凭证已失效要点名，第二个凭证正常不提
	if names := library.UnauthorizedBindings(bothEnabled(map[string]string{connectorKept: credentialKept, connectorDeleted: credentialGone})); strings.Join(names, ",") != "Connector 1111" {
		t.Fatalf("only the connector whose bound credential needs authorization is named, got %v", names)
	}
	// 关掉的连接器不参与解析，也不该被点名
	disabled := bothEnabled(map[string]string{connectorKept: credentialKept})
	disabled.Enabled[store.ConnectorEnabledKey(connectorKept)] = false
	if names := library.UnauthorizedBindings(disabled); len(names) != 0 {
		t.Fatalf("disabled connectors must not be named, got %v", names)
	}
}
