// [INPUT]: 依赖引擎服务名分配、真实资源库与可控的连接器目录替身。
// [OUTPUT]: 验证服务名确定、短且只含协议接受的字符，撞名逐档加长（目录外的连接器也一起分配）；resource_config 用派生的
// 服务名并保留展示名称、按服务键读选择，保留长名称工具，仅对名称字符不受支持的必需连接器拦住发送。
// [POS]: 连接器名称适配、选择与工具可用性的回归测试。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"encoding/json"
	"regexp"
	"strings"
	"testing"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

// 用户反馈里那个连接器：旧名 ccy6t9i7xwzqradlmo4kl8txy，工具名 113 个字符
const reportedConnector = "061374c2-09a3-41e2-aea3-d41f98e18e96"

func TestServerNamesAreShortAndStable(t *testing.T) {
	names := assignServerNames(nil, []string{reportedConnector, connectorKept}, nil)
	if got := names.Connectors[reportedConnector]; got != "coqwcog" {
		t.Fatalf("connector server name changed: %s", got)
	}
	tool := "cs-5523262c2b45d5b38433c2757e__wanzhong__wanzhong__wzcrmbusinesschancehistorylist"
	if full := "mcp__" + names.Connectors[reportedConnector] + "__" + tool; len(full) != 95 {
		t.Fatalf("reported tool name should drop from 113 to 95, got %d", len(full))
	}
	shape := regexp.MustCompile(`^c[0-9a-z]{6}$`)
	for id, name := range names.Connectors {
		if !shape.MatchString(name) {
			t.Fatalf("%s got %q", id, name)
		}
	}
	reversed := assignServerNames(nil, []string{connectorKept, reportedConnector}, nil)
	if reversed.Connectors[reportedConnector] != names.Connectors[reportedConnector] || reversed.Connectors[connectorKept] != names.Connectors[connectorKept] {
		t.Fatal("names must not depend on catalog order")
	}
	if strings.ToUpper(reportedConnector) != reportedConnector && assignServerNames(nil, []string{strings.ToUpper(reportedConnector)}, nil).Connectors[strings.ToUpper(reportedConnector)] != "coqwcog" {
		t.Fatal("connector IDs are case-insensitive")
	}
}

func TestLocalServerNamesDeriveOnlyForInvalidCharacters(t *testing.T) {
	long := strings.Repeat("a", 60)
	names := assignServerNames([]string{"github", long, "飞书", "my.tools", "a__b"}, nil, nil)
	if names.Local["github"] != "github" || names.Local[long] != long {
		t.Fatalf("valid names are kept whatever their length: %v", names.Local)
	}
	shape := regexp.MustCompile(`^l[0-9a-z]{6}$`)
	for _, name := range []string{"飞书", "my.tools", "a__b"} {
		if !shape.MatchString(names.Local[name]) {
			t.Fatalf("%q must get a derived name, got %q", name, names.Local[name])
		}
	}
}

func TestServerNameCollisionsWidenTheHash(t *testing.T) {
	short := derivedName('c', reportedConnector, 6)
	// 本机服务恰好叫这个名字：本机名字先占位，连接器加长到 8 位
	names := assignServerNames([]string{short}, []string{reportedConnector}, nil)
	if names.Local[short] != short || names.Connectors[reportedConnector] != derivedName('c', reportedConnector, 8) {
		t.Fatalf("connector must widen past a taken name: %v", names)
	}
	// 两个种子在同一档撞上时整组加长，结果与顺序无关
	taken := map[string]bool{derivedName('c', "x", 6): true}
	out := map[string]string{}
	assignDerived('c', []string{"x"}, taken, out)
	if out["x"] != derivedName('c', "x", 8) {
		t.Fatalf("taken candidate must move to the next width: %v", out)
	}
	for _, width := range derivedWidths {
		taken[derivedName('c', "y", width)] = true
	}
	assignDerived('c', []string{"y"}, taken, out)
	if out["y"] != derivedName('c', "y", 0) || len(out["y"]) != 33 {
		t.Fatalf("all widths taken falls back to 32 hex digits: %q", out["y"])
	}
}

func TestConfigurationUsesServerNamesAndPreferenceKeys(t *testing.T) {
	profile := t.TempDir()
	local := store.NewLocalConfig(profile, make([]byte, 32), false)
	if _, err := local.SetMcp([]store.MCPServer{{Name: "飞书", Transport: "stdio", Command: "fixture"}, {Name: "github", Transport: "stdio", Command: "fixture"}}); err != nil {
		t.Fatal(err)
	}
	connector := map[string]any{
		"id": reportedConnector, "name": "万众", "authorization_mode": "none", "authorization_status": "not_required", "capabilities": []any{"invoke"},
		"mcp_gateway": map[string]any{"authentication": "api_key", "transport": "streamable_http", "required_scope": "mcp:invoke", "url": "https://gateway.invalid/mcp"},
		"tools": []any{
			map[string]any{"name": "search"},
			map[string]any{"name": "cs-5523262c2b45d5b38433c2757e__wanzhong__wanzhong__wzcrmbusinesschancehistorylist"},
			map[string]any{"name": "off", "enabled": false},
		},
	}
	library := NewLibrary(profile, local, &connectorSource{ready: true, connectors: []map[string]any{connector}}, func(string) {})
	prefs := store.ResourcePreferences{
		Enabled:           map[string]bool{store.ConnectorEnabledKey(reportedConnector): true, "mcp/飞书": true, "mcp/github": false},
		ToolStates:        map[string]map[string]bool{store.ConnectorServerKey(reportedConnector): {"search": false}, "飞书": {"send": false}},
		ConnectorBindings: map[string]string{},
	}
	config := library.Configuration(1, "gateway-key", nil, &prefs, []map[string]any{connector})
	servers := map[string]int{}
	for i, server := range config.MCPConfig.Servers {
		servers[server.PreferenceKey] = i
	}
	feishu := config.MCPConfig.Servers[servers["飞书"]]
	if !regexp.MustCompile(`^l[0-9a-z]{6}$`).MatchString(feishu.Name) || feishu.DisplayName != "飞书" || !*feishu.Enabled || feishu.ToolStates["send"] {
		t.Fatalf("local server with an invalid name: %+v", feishu)
	}
	if github := config.MCPConfig.Servers[servers["github"]]; github.Name != "github" || *github.Enabled {
		t.Fatalf("valid local name is kept and its choice applies: %+v", github)
	}
	wanzhong := config.MCPConfig.Servers[servers[store.ConnectorServerKey(reportedConnector)]]
	if wanzhong.Name != "coqwcog" || wanzhong.DisplayName != "万众" || !*wanzhong.Enabled || wanzhong.ToolStates["search"] {
		t.Fatalf("connector reads its choices by server key: %+v", wanzhong)
	}
	if len(wanzhong.ToolFilter.Whitelist) != 2 || len(wanzhong.DroppedTools) != 0 || len(wanzhong.ToolFilter.Blacklist) != 0 {
		t.Fatalf("long tools must remain available: %+v", wanzhong)
	}
	// 送给引擎的 JSON 不带服务键
	if data, _ := json.Marshal(config); strings.Contains(string(data), "server/") || strings.Contains(string(data), "PreferenceKey") {
		t.Fatalf("preference keys must not reach the engine: %s", data)
	}
}

func TestConfigurationDisablesConnectorWithoutToolsByID(t *testing.T) {
	profile := t.TempDir()
	local := store.NewLocalConfig(profile, make([]byte, 32), true)
	connector := map[string]any{
		"id": reportedConnector, "authorization_mode": "none", "authorization_status": "not_required", "capabilities": []any{"invoke"},
		"mcp_gateway": map[string]any{"authentication": "api_key", "transport": "streamable_http", "required_scope": "mcp:invoke", "url": "https://gateway.invalid/mcp"},
		"tools":       []any{map[string]any{"name": "search", "enabled": false}},
	}
	library := NewLibrary(profile, local, &connectorSource{ready: true, connectors: []map[string]any{connector}}, func(string) {})
	prefs := store.ResourcePreferences{Enabled: map[string]bool{store.ConnectorEnabledKey(reportedConnector): true}, ToolStates: map[string]map[string]bool{}, ConnectorBindings: map[string]string{}}
	config := library.Configuration(1, "gateway-key", nil, &prefs, []map[string]any{connector})
	if len(config.MCPConfig.Servers) != 1 || *config.MCPConfig.Servers[0].Enabled {
		t.Fatalf("a connector with no usable tools stays off: %+v", config.MCPConfig.Servers)
	}
}

func TestConfigurationNeverReleasesInvalidToolNames(t *testing.T) {
	profile := t.TempDir()
	local := store.NewLocalConfig(profile, make([]byte, 32), true)
	long := "admin.tools.list"
	gateway := map[string]any{"authentication": "api_key", "transport": "streamable_http", "required_scope": "mcp:invoke", "url": "https://gateway.invalid/mcp"}
	only := map[string]any{"id": reportedConnector, "authorization_mode": "none", "authorization_status": "not_required", "capabilities": []any{"invoke"}, "mcp_gateway": gateway,
		"tools": []any{map[string]any{"name": long}}}
	library := NewLibrary(profile, local, &connectorSource{ready: true, connectors: []map[string]any{only}}, func(string) {})
	prefs := store.ResourcePreferences{Enabled: map[string]bool{store.ConnectorEnabledKey(reportedConnector): true}, ToolStates: map[string]map[string]bool{}, ConnectorBindings: map[string]string{}}
	// 名称字符全部不受支持：空白名单不能使它们被重新放行。
	server := library.Configuration(1, "gateway-key", nil, &prefs, []map[string]any{only}).MCPConfig.Servers[0]
	if *server.Enabled || len(server.ToolFilter.Whitelist) != 0 || strings.Join(server.ToolFilter.Blacklist, ",") != long {
		t.Fatalf("a connector whose tool names are all invalid must stay off with them blacklisted: %+v %+v", server, server.ToolFilter)
	}
	// 专家的白名单不能重新放行不支持的名称字符。
	mixed := map[string]any{"id": reportedConnector, "authorization_mode": "none", "authorization_status": "not_required", "capabilities": []any{"invoke"}, "mcp_gateway": gateway,
		"tools": []any{map[string]any{"name": long}, map[string]any{"name": "search"}}}
	expert := &CompiledExpert{ID: "expert", Definition: ExpertDefinition{Connectors: []ConnectorDependency{{ConnectorID: reportedConnector, Required: true, ToolAllowlist: []string{long, "search"}}}}}
	server = library.Configuration(1, "gateway-key", expert, &prefs, []map[string]any{mixed}).MCPConfig.Servers[0]
	if !*server.Enabled || strings.Join(server.ToolFilter.Whitelist, ",") != "search" || strings.Join(server.ToolFilter.Blacklist, ",") != long {
		t.Fatalf("expert allowlist must not bring back invalid tool names: %+v", server.ToolFilter)
	}
	// 没有专家时同样保留名称有效的工具。
	server = library.Configuration(1, "gateway-key", nil, &prefs, []map[string]any{mixed}).MCPConfig.Servers[0]
	if !*server.Enabled || strings.Join(server.ToolFilter.Whitelist, ",") != "search" {
		t.Fatalf("connector with some invalid tool names keeps its usable tools: %+v", server.ToolFilter)
	}
}

func TestLocalNamesEndingWithUnderscoreAreDerived(t *testing.T) {
	// mcp__github___search 在第一个 __ 处切开会变成服务 github、工具 _search
	names := assignServerNames([]string{"github_", "_github"}, nil, nil)
	if !regexp.MustCompile(`^l[0-9a-z]{6}$`).MatchString(names.Local["github_"]) {
		t.Fatalf("a trailing underscore must get a derived name: %v", names.Local)
	}
	if names.Local["_github"] != "_github" {
		t.Fatalf("a leading underscore still splits correctly and is kept: %v", names.Local)
	}
}

func TestConfigurationKeepsLongRequiredTools(t *testing.T) {
	profile := t.TempDir()
	local := store.NewLocalConfig(profile, make([]byte, 32), true)
	library := NewLibrary(profile, local, nil, func(string) {})
	prefs := store.ResourcePreferences{Enabled: map[string]bool{store.ConnectorEnabledKey(reportedConnector): true}}
	for _, length := range []int{65, 128, 4096} {
		name := strings.Repeat("x", length)
		connector := map[string]any{
			"id": reportedConnector, "authorization_mode": "none", "authorization_status": "not_required", "capabilities": []any{"invoke"},
			"mcp_gateway": map[string]any{"authentication": "api_key", "transport": "streamable_http", "required_scope": "mcp:invoke", "url": "https://gateway.invalid/mcp"},
			"tools":       []any{map[string]any{"name": name}},
		}
		expert := &CompiledExpert{ID: "expert", Definition: ExpertDefinition{Connectors: []ConnectorDependency{{ConnectorID: reportedConnector, Required: true, ToolAllowlist: []string{name}}}}}
		config := library.Configuration(1, "gateway-key", expert, &prefs, []map[string]any{connector})
		server := config.MCPConfig.Servers[0]
		if !*server.Enabled || server.NameBlocked || len(server.DroppedTools) != 0 ||
			len(server.ToolFilter.Blacklist) != 0 || strings.Join(server.ToolFilter.Whitelist, ",") != name {
			t.Fatalf("tool of length %d was not preserved: %+v", length, server)
		}
		if problem := (&Resources{}).nameProblem(config, expert); problem != "" {
			t.Fatalf("long required tool blocked sending: %s", problem)
		}
	}
}

func TestToolNamesLeaveLengthToTheEngine(t *testing.T) {
	long := strings.Repeat("x", 4096)
	kept, dropped := SplitToolNames([]string{"search", long, "admin.tools.list", "列表"})
	if strings.Join(kept, ",") != "search,"+long || strings.Join(dropped, ",") != "admin.tools.list,列表" {
		t.Fatalf("only invalid characters may be dropped: %v %v", kept, dropped)
	}
}

func TestRequiredConnectorWithoutSendableToolsBlocksSending(t *testing.T) {
	profile := t.TempDir()
	local := store.NewLocalConfig(profile, make([]byte, 32), true)
	gateway := map[string]any{"authentication": "api_key", "transport": "streamable_http", "required_scope": "mcp:invoke", "url": "https://gateway.invalid/mcp"}
	connector := map[string]any{"id": reportedConnector, "name": "万众", "authorization_mode": "none", "authorization_status": "not_required", "capabilities": []any{"invoke"}, "mcp_gateway": gateway,
		"tools": []any{map[string]any{"name": "admin.tools.list"}}}
	library := NewLibrary(profile, local, &connectorSource{ready: true, connectors: []map[string]any{connector}}, func(string) {})
	prefs := store.ResourcePreferences{Enabled: map[string]bool{}, ToolStates: map[string]map[string]bool{}, ConnectorBindings: map[string]string{}}
	required := &CompiledExpert{ID: "expert", Definition: ExpertDefinition{Connectors: []ConnectorDependency{{ConnectorID: reportedConnector, Required: true}}}}
	optional := &CompiledExpert{ID: "expert", Definition: ExpertDefinition{Connectors: []ConnectorDependency{{ConnectorID: reportedConnector}}}}
	r := &Resources{}
	if problem := r.nameProblem(library.Configuration(1, "gateway-key", required, &prefs, []map[string]any{connector}), required); !strings.Contains(problem, "工具名含不支持的字符") {
		t.Fatalf("a required connector with no sendable tools must block with a readable reason, got %q", problem)
	}
	if problem := r.nameProblem(library.Configuration(1, "gateway-key", optional, &prefs, []map[string]any{connector}), optional); problem != "" {
		t.Fatalf("an optional connector is just turned off, got %q", problem)
	}
	// 专家白名单会把过滤器改回它自己的清单：判断不能看白名单，要看可用的工具是不是都因名字被去掉
	long := "admin.tools.list"
	allowlisted := &CompiledExpert{ID: "expert", Definition: ExpertDefinition{Connectors: []ConnectorDependency{{ConnectorID: reportedConnector, Required: true, ToolAllowlist: []string{long}}}}}
	config := library.Configuration(1, "gateway-key", allowlisted, &prefs, []map[string]any{connector})
	if server := config.MCPConfig.Servers[0]; *server.Enabled || !server.NameBlocked {
		t.Fatalf("the connector must stay off and be marked as blocked by its names: %+v", server)
	}
	if problem := r.nameProblem(config, allowlisted); !strings.Contains(problem, "工具名含不支持的字符") {
		t.Fatalf("an expert allowlist must not hide the block, got %q", problem)
	}
	// 专家只允许字符不受支持的工具时，不能用其他有效工具掩盖问题。
	mixed := map[string]any{"id": reportedConnector, "name": "万众", "authorization_mode": "none", "authorization_status": "not_required", "capabilities": []any{"invoke"}, "mcp_gateway": gateway,
		"tools": []any{map[string]any{"name": long}, map[string]any{"name": "search"}}}
	if problem := r.nameProblem(library.Configuration(1, "gateway-key", allowlisted, &prefs, []map[string]any{mixed}), allowlisted); !strings.Contains(problem, "工具名含不支持的字符") {
		t.Fatalf("an allowlist naming only invalid tool names blocks too, got %q", problem)
	}
	// 专家允许的工具根本不存在：不可用，但不是名字的问题，不按名字拦
	ghost := &CompiledExpert{ID: "expert", Definition: ExpertDefinition{Connectors: []ConnectorDependency{{ConnectorID: reportedConnector, Required: true, ToolAllowlist: []string{"ghost"}}}}}
	if problem := r.nameProblem(library.Configuration(1, "gateway-key", ghost, &prefs, []map[string]any{mixed}), ghost); problem != "" {
		t.Fatalf("a stale allowlist is not a naming problem, got %q", problem)
	}
}

func TestConnectorsOutsideTheCatalogAreNamedTogether(t *testing.T) {
	// 目录还没同步下来时，这两个只来自解析结果的连接器 6 位哈希相同，逐个补名会撞上，整组分配就会加长
	a, b := "00000000-0000-4000-8000-000000005330", "00000000-0000-4000-8000-000000007dcb"
	if derivedName('c', a, 6) != derivedName('c', b, 6) {
		t.Fatal("the fixture IDs are expected to collide at six characters")
	}
	names := assignServerNames(nil, nil, []string{a, b})
	if names.Connectors[a] == names.Connectors[b] || len(names.Connectors[a]) != 9 || len(names.Connectors[b]) != 9 {
		t.Fatalf("colliding off-catalog connectors must widen: %v", names.Connectors)
	}
	profile := t.TempDir()
	local := store.NewLocalConfig(profile, make([]byte, 32), true)
	gateway := map[string]any{"authentication": "api_key", "transport": "streamable_http", "required_scope": "mcp:invoke", "url": "https://gateway.invalid/mcp"}
	resolved := []map[string]any{}
	for _, id := range []string{a, b} {
		resolved = append(resolved, map[string]any{"id": id, "authorization_mode": "none", "authorization_status": "not_required", "capabilities": []any{"invoke"}, "mcp_gateway": gateway, "tools": []any{map[string]any{"name": "search"}}})
	}
	library := NewLibrary(profile, local, &connectorSource{}, func(string) {})
	prefs := store.ResourcePreferences{Enabled: map[string]bool{store.ConnectorEnabledKey(a): true, store.ConnectorEnabledKey(b): true}, ToolStates: map[string]map[string]bool{}, ConnectorBindings: map[string]string{}}
	config := library.Configuration(1, "gateway-key", nil, &prefs, resolved)
	if len(config.MCPConfig.Servers) != 2 || config.MCPConfig.Servers[0].Name == config.MCPConfig.Servers[1].Name {
		t.Fatalf("both connectors must reach the engine under distinct names: %+v", config.MCPConfig.Servers)
	}
}

func TestAcceptedConfigRecordsServerKeysAndDroppedTools(t *testing.T) {
	s := &LiveSession{}
	config := &engine.ResourceConfig{MCPConfig: engine.MCPConfig{Servers: []engine.MCPServer{
		{Name: "coqwcog", PreferenceKey: store.ConnectorServerKey(reportedConnector), Connector: &engine.MCPConnector{ID: reportedConnector}, DroppedTools: []string{"admin.tools.list"}},
		{Name: "l1a2b3c", PreferenceKey: "飞书"},
		{Name: "monkeyai_browser", ToolNamespace: "monkey_browser"},
	}}}
	(&Resources{}).sent(s, config)
	if s.serverKeys["coqwcog"] != store.ConnectorServerKey(reportedConnector) || s.serverKeys["l1a2b3c"] != "飞书" || s.serverKeys["monkeyai_browser"] != "monkeyai_browser" || s.serverKeys["monkey_browser"] != "monkeyai_browser" {
		t.Fatalf("server names must map to preference keys: %v", s.serverKeys)
	}
	if len(s.toolNameIssues) != 1 || s.toolNameIssues[0]["connector_id"] != reportedConnector || s.toolNameIssues[0]["blocking"] != false {
		t.Fatalf("dropped tools are reported from the accepted config: %v", s.toolNameIssues)
	}
}

func TestCapturePreferencesMigratesBeforeFillingExpertDefaults(t *testing.T) {
	profile := t.TempDir()
	local := store.NewLocalConfig(profile, make([]byte, 32), true)
	// 旧版里关掉了这个连接器；目录还没同步下来，只有专家依赖认得出它
	if _, err := local.SetResourcePreferences(store.ResourcePreferences{Enabled: map[string]bool{"mcp/ccy6t9i7xwzqradlmo4kl8txy": false}, ToolStates: map[string]map[string]bool{}, ConnectorBindings: map[string]string{}}); err != nil {
		t.Fatal(err)
	}
	library := NewLibrary(profile, local, &connectorSource{}, func(string) {})
	expert := &CompiledExpert{ID: "expert", Definition: ExpertDefinition{Connectors: []ConnectorDependency{{ConnectorID: reportedConnector}}}}
	prefs := library.CapturePreferences(expert)
	if value, set := prefs.Enabled[store.ConnectorEnabledKey(reportedConnector)]; !set || value {
		t.Fatalf("the user's old off must survive the expert's optional default: %v", prefs.Enabled)
	}
	if _, left := prefs.Enabled["mcp/ccy6t9i7xwzqradlmo4kl8txy"]; left {
		t.Fatalf("legacy key must be migrated: %v", prefs.Enabled)
	}
}
