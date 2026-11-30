/**
 * [INPUT]: 依赖真实管理器、资源协调器与资源库，library_test.go 的账号目录替身，以及隔离的 Go 子进程引擎替身。
 * [OUTPUT]: 验证恢复会话与热更新被服务端以 404 拒绝解析时同步目录再试一次，失效绑定从会话里移除且会话正常激活；
 *           持续被拒绝时提示带上状态码；凭证需要重新认证（403）时提示点名对应连接器。
 *           升级前按旧服务名记的连接器选择在激活时迁到服务键并写回，引擎接受的配置记下服务名到服务键的对照。
 *           目录中的模型协议变化后，长名称工具始终保留且不产生名称长度问题。
 *           引擎替身可记录身份配置和摘要生成参数，供普通/单轮创建及恢复、热更新协议验证，并模拟专家切换回执前的自动开轮；清理等待退出回调完成后再删除资料目录。
 *           新建会话用上的凭证和会话里明确切换的凭证记成新会话默认绑定，恢复旧会话不记；记住凭证不启用之后的新会话。
 *           自动跟进的工具目录、续约指令及调用校验共用会话开关。
 * [POS]: 删除 MCP 连接器后旧会话一直报"连接或所选凭证已不可用"的端到端回归；不连接模型服务。
 * 管理器装配允许注入引擎参数，供专家恢复验收复用真实引擎；默认仍使用协议替身。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package session

import (
	"context"
	"encoding/json"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/identity"
	"github.com/chaitin/MonkeyAI/runtime/internal/models"
	"github.com/chaitin/MonkeyAI/runtime/internal/reporting"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

const (
	connectorExtra  = "44444444-4444-4444-8444-444444444444"
	credentialExtra = "dddddddd-dddd-4ddd-8ddd-dddddddddddd"
	storedSessionID = "33333333-3333-4333-8333-333333333333"
)

func TestAdaptiveScheduleToolPreferences(t *testing.T) {
	server := &engine.MCPServer{Name: ScheduleServerName, ToolStates: map[string]bool{"ScheduleWakeup": true}}
	r := newResources(resourcesDeps{})
	s := &LiveSession{stored: &store.SessionInfo{ID: "chat"}, turn: &activeTurn{unattended: true, adaptiveRun: "run"}}
	m := &Manager{sessions: map[string]*LiveSession{"chat": s}}
	for _, tc := range []struct {
		name, rule string
		prefs      store.ResourcePreferences
		canWake    bool
	}{
		{"沿用默认", adaptiveRule, store.ResourcePreferences{}, true},
		{"关闭续约工具", scheduledRule, store.ResourcePreferences{ToolStates: map[string]map[string]bool{ScheduleServerName: {"ScheduleWakeup": false, "CronCreate": true}}}, false},
		{"关闭连接器", scheduledRule, store.ResourcePreferences{Enabled: map[string]bool{"mcp/" + ScheduleServerName: false}}, false},
		{"重新开启", adaptiveRule, store.ResourcePreferences{Enabled: map[string]bool{"mcp/" + ScheduleServerName: true}}, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s.stored.ResourcePreferences = &tc.prefs
			config := r.decorateWithSchedule(&engine.ResourceConfig{}, tc.prefs, CapabilityScope{ID: "chat", unattended: true, adaptive: true}, nil, "", server)
			got := config.MCPConfig.Servers[0]
			if _, leaked := got.ToolStates["CronCreate"]; leaked {
				t.Fatal("自动跟进轮次包含了普通聊天的工具")
			}
			wakeEnabled := (got.Enabled == nil || *got.Enabled) && got.ToolStates["ScheduleWakeup"]
			if wakeEnabled != tc.canWake || config.Rules[len(config.Rules)-1] != scheduledTextRef("", tc.rule) {
				t.Fatal("工具可用性与续约指令不一致", got, config.Rules)
			}
			if _, _, _, ok := m.ScheduleCaller("chat", "ScheduleWakeup"); ok != tc.canWake {
				t.Fatal("调用入口未采用当前会话的开关")
			}
		})
	}
}

// catalogSync 记录运行时要求同步目录的次数；onSync 模拟服务端在这次同步里给出的新清单。
type catalogSync struct {
	mu     sync.Mutex
	calls  int
	onSync func()
}

func (c *catalogSync) count() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.calls
}

// switchableCatalog 是只有一个模型、协议可以被测试改掉的模型目录，用来模拟目录里的模型换了协议。
type switchableCatalog struct {
	mu       sync.Mutex
	protocol string
}

func (c *switchableCatalog) Models() []models.AgentModel {
	c.mu.Lock()
	defer c.mu.Unlock()
	return []models.AgentModel{{ID: "fixture", Model: "fixture", Protocol: c.protocol, ContextWindowTokens: 8192}}
}
func (c *switchableCatalog) Gateway() *models.Gateway {
	return &models.Gateway{BaseURL: "https://gateway.example.test"}
}
func (c *switchableCatalog) Key() *identity.GatewayKey {
	return &identity.GatewayKey{APIKey: "fixture"}
}
func (c *switchableCatalog) UserID() string { return "fixture" }
func (c *switchableCatalog) set(protocol string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.protocol = protocol
}

// resourcesManager 组一个能真正激活会话的管理器：引擎是只应答恢复与资源更新的子进程替身。
func resourcesManager(t *testing.T, source *connectorSource) (*Manager, *catalogSync) {
	t.Helper()
	return resourcesManagerWith(t, source, creationCatalog{})
}

func resourcesManagerWith(t *testing.T, source *connectorSource, catalog models.Catalog) (*Manager, *catalogSync) {
	t.Helper()
	binary, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	return resourcesManagerWithEngine(t, source, catalog, engine.Options{Bin: binary, Args: []string{"-test.run=^TestResourcesEngineProcess$", "--"}, Env: map[string]string{"MONKEYAI_TEST_RESOURCES_ENGINE": "1"}})
}

// 专家恢复验收复用同一管理器装配，只将协议替身换成显式指定的真实引擎。
func resourcesManagerWithEngine(t *testing.T, source *connectorSource, catalog models.Catalog, options engine.Options) (*Manager, *catalogSync) {
	t.Helper()
	profile := t.TempDir()
	local := store.NewLocalConfig(profile, make([]byte, 32), true)
	options.ProfileDir = profile
	e, err := engine.NewOhMyAgent(options)
	if err != nil {
		t.Fatal(err)
	}
	sessions, err := store.NewStore(profile, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(sessions.FlushAll)
	reporter, err := reporting.New(reporting.Options{ProfileDir: profile, Device: reporting.Device{MachineID: "20000000-0000-4000-8000-000000000002", ClientType: "desktop"}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(reporter.Stop)
	t.Cleanup(e.Stop)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if _, err := e.Start(ctx); err != nil {
		t.Fatal(err)
	}
	sync := &catalogSync{}
	var m *Manager
	deps := Deps{
		Reporting: reporter, Engine: e, Store: sessions, Models: models.NewRegistry(local, catalog), Local: local, ProfileDir: profile,
		Clients: NewRegistry(nil), APIKey: func() string { return "fixture" }, Log: func(string) {},
		EnsureEngine: func(context.Context) error { return nil }, Closing: func() bool { return false },
		SyncCatalogs: func(context.Context) {
			sync.mu.Lock()
			sync.calls++
			onSync := sync.onSync
			sync.mu.Unlock()
			if onSync != nil {
				onSync()
			}
			m.resources.RefreshCatalogs()
		},
	}
	deps.Library = NewLibrary(profile, local, source, deps.Log)
	m = NewManager(deps)
	exited := make(chan struct{})
	e.Handlers().Exit = append(e.Handlers().Exit, func(int) { close(exited) })
	t.Cleanup(func() {
		e.Stop()
		// Stop 等待进程退出，不代表管理器释放资源引用的回调已经完成。
		select {
		case <-exited:
		case <-time.After(5 * time.Second):
			t.Error("engine exit callbacks did not finish")
		}
	})
	return m, sync
}

// storedSession 写一个关闭后再打开的会话：两个连接器都开着，绑定里还留着 bindings 给的凭证。
func storedSession(t *testing.T, m *Manager, bindings map[string]string) *LiveSession {
	t.Helper()
	preferences := bothEnabled(bindings)
	one, two := int64(1), int64(2)
	now := time.Now().UTC().Format(time.RFC3339Nano)
	info := &store.SessionInfo{ID: storedSessionID, Cwd: t.TempDir(), Model: "fixture", ResourcePreferences: &preferences, ResourcePreferencesRevision: &one, SkillSelectionVersion: &two, Mode: "default", Status: "idle", CreatedAt: now, UpdatedAt: now, Files: []store.FileChange{}}
	if _, err := m.deps.Store.Create(info); err != nil {
		t.Fatal(err)
	}
	s, err := m.must(info.ID)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func storedBindings(t *testing.T, m *Manager) map[string]string {
	t.Helper()
	info, err := m.deps.Store.Get(storedSessionID)
	if err != nil || info == nil || info.ResourcePreferences == nil {
		t.Fatalf("stored session unavailable: %v", err)
	}
	return info.ResourcePreferences.ConnectorBindings
}

func lastRequestIDs(t *testing.T, source *connectorSource) string {
	t.Helper()
	requests := source.requests()
	if len(requests) == 0 {
		t.Fatal("no resolve request recorded")
	}
	return strings.Join(requests[len(requests)-1]["connector_ids"].([]string), ",")
}

func TestActivationResyncsCatalogsWhenServerRejectsStaleBinding(t *testing.T) {
	// 服务端已删除 connectorDeleted，本地目录还没同步到：第一次解析被 404 拒绝
	source := &connectorSource{}
	source.publish(independentConnector(connectorKept, credentialKept), independentConnector(connectorDeleted, credentialGone))
	source.reject(connectorDeleted)
	m, sync := resourcesManager(t, source)
	sync.onSync = func() { source.publish(independentConnector(connectorKept, credentialKept)) }
	s := storedSession(t, m, map[string]string{connectorKept: credentialKept, connectorDeleted: credentialGone})
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := m.ensureActive(ctx, s); err != nil {
		t.Fatalf("activation must recover after syncing the directory: %v", err)
	}
	m.mu.Lock()
	active, problem := isActive(s), s.connectorError
	m.mu.Unlock()
	if !active || problem != "" {
		t.Fatalf("session must be active without a connector problem, active %v problem %q", active, problem)
	}
	if sync.count() != 1 || len(source.requests()) != 2 {
		t.Fatalf("expected one catalog sync and two resolve requests, got %d and %d", sync.count(), len(source.requests()))
	}
	if ids := lastRequestIDs(t, source); ids != connectorKept {
		t.Fatalf("retry must leave the deleted connector out, got %q", ids)
	}
	if bindings := storedBindings(t, m); bindings[connectorKept] != credentialKept || bindings[connectorDeleted] != "" {
		t.Fatalf("stale binding must be removed from the stored session, got %v", bindings)
	}

	// 会话已激活后服务端又删掉 connectorKept：热更新同样同步后重试，而不是把会话标成连接不可用
	source.publish(independentConnector(connectorKept, credentialKept), independentConnector(connectorExtra, credentialExtra))
	source.reject(connectorKept)
	sync.onSync = func() { source.publish(independentConnector(connectorExtra, credentialExtra)) }
	if _, err := m.resources.change(ctx, s, store.PreferenceChange{Kind: "resource", ID: store.ConnectorEnabledKey(connectorExtra), Enabled: boolPtr(true)}, nil); err != nil {
		t.Fatal(err)
	}
	m.mu.Lock()
	problem, resourceProblem := s.connectorError, s.resourceError
	m.mu.Unlock()
	if problem != "" || resourceProblem != "" {
		t.Fatalf("hot update must recover after syncing the directory, got connector %q resource %q", problem, resourceProblem)
	}
	if sync.count() != 2 {
		t.Fatalf("hot update must sync the directory exactly once, got %d syncs", sync.count())
	}
	if ids := lastRequestIDs(t, source); ids != connectorExtra {
		t.Fatalf("retry must resolve only the connectors still in the directory, got %q", ids)
	}
	if bindings := storedBindings(t, m); bindings[connectorExtra] != credentialExtra || bindings[connectorKept] != "" {
		t.Fatalf("bindings must follow the directory after the hot update, got %v", bindings)
	}
}

func TestActivationReportsServerStatusWhenResolutionKeepsFailing(t *testing.T) {
	// 同步后服务端仍然拒绝：只同步一次，提示里带上状态码，会话保持未激活
	source := &connectorSource{}
	source.publish(independentConnector(connectorKept, credentialKept))
	source.reject(connectorKept)
	m, sync := resourcesManager(t, source)
	s := storedSession(t, m, map[string]string{connectorKept: credentialKept})
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	err := m.ensureActive(ctx, s)
	if err == nil || !strings.Contains(err.Error(), "HTTP 404") {
		t.Fatalf("activation must fail with the server status, got %v", err)
	}
	m.mu.Lock()
	active, problem := isActive(s), s.connectorError
	m.mu.Unlock()
	if active || problem != err.Error() {
		t.Fatalf("session must stay inactive with the same problem recorded, active %v problem %q", active, problem)
	}
	if sync.count() != 1 || len(source.requests()) != 2 {
		t.Fatalf("expected exactly one sync and one retry, got %d syncs and %d requests", sync.count(), len(source.requests()))
	}
}

func TestActivationNamesConnectorWhenCredentialNeedsAuthorization(t *testing.T) {
	// 凭证还在但已失效：服务端整体 403，不说是哪一个；运行时按同步后的目录点名
	source := &connectorSource{}
	source.publish(revoked(independentConnector(connectorKept, credentialKept), credentialKept))
	source.rejectUnauthorized(connectorKept)
	m, sync := resourcesManager(t, source)
	s := storedSession(t, m, map[string]string{connectorKept: credentialKept})
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	err := m.ensureActive(ctx, s)
	if err == nil || !strings.Contains(err.Error(), "Connector 1111") || !strings.Contains(err.Error(), "重新认证") {
		t.Fatalf("activation must name the connector whose credential needs authorization, got %v", err)
	}
	m.mu.Lock()
	active, problem := isActive(s), s.connectorError
	m.mu.Unlock()
	if active || problem != err.Error() {
		t.Fatalf("session must stay inactive with the same problem recorded, active %v problem %q", active, problem)
	}
	if sync.count() != 1 || len(source.requests()) != 2 {
		t.Fatalf("expected one sync and one retry before giving up, got %d syncs and %d requests", sync.count(), len(source.requests()))
	}
	if bindings := storedBindings(t, m); bindings[connectorKept] != credentialKept {
		t.Fatalf("a credential that still exists must stay bound for re-authorization, got %v", bindings)
	}
}

func TestActivationMigratesLegacyConnectorChoices(t *testing.T) {
	// 升级前的会话按旧服务名记连接器选择；打开后要按连接器 ID 认出来，迁到服务键并写回
	connector := map[string]any{
		"id": reportedConnector, "name": "万众", "authorization_mode": "none", "authorization_status": "not_required", "capabilities": []any{"invoke"},
		"mcp_gateway": map[string]any{"authentication": "api_key", "transport": "streamable_http", "required_scope": "mcp:invoke", "url": "https://gateway.invalid/mcp"},
		"tools":       []any{map[string]any{"name": "search"}},
	}
	source := &connectorSource{}
	source.publish(connector)
	m, _ := resourcesManager(t, source)
	legacy := "ccy6t9i7xwzqradlmo4kl8txy"
	preferences := store.ResourcePreferences{Enabled: map[string]bool{"mcp/" + legacy: true}, ToolStates: map[string]map[string]bool{legacy: {"search": true}}, ConnectorBindings: map[string]string{}}
	one, two := int64(1), int64(2)
	now := time.Now().UTC().Format(time.RFC3339Nano)
	info := &store.SessionInfo{ID: storedSessionID, Cwd: t.TempDir(), Model: "fixture", ResourcePreferences: &preferences, ResourcePreferencesRevision: &one, SkillSelectionVersion: &two, Mode: "default", Status: "idle", CreatedAt: now, UpdatedAt: now, Files: []store.FileChange{}}
	if _, err := m.deps.Store.Create(info); err != nil {
		t.Fatal(err)
	}
	s, err := m.must(storedSessionID)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := m.ensureActive(ctx, s); err != nil {
		t.Fatal(err)
	}
	if ids := lastRequestIDs(t, source); ids != reportedConnector {
		t.Fatalf("the migrated choice must still select the connector, got %q", ids)
	}
	stored, err := m.deps.Store.Get(storedSessionID)
	if err != nil {
		t.Fatal(err)
	}
	if !stored.ResourcePreferences.Enabled[store.ConnectorEnabledKey(reportedConnector)] || !stored.ResourcePreferences.ToolStates[store.ConnectorServerKey(reportedConnector)]["search"] {
		t.Fatalf("choices must be written back under the server key: %+v", stored.ResourcePreferences)
	}
	if _, left := stored.ResourcePreferences.Enabled["mcp/"+legacy]; left {
		t.Fatalf("legacy key must be gone: %v", stored.ResourcePreferences.Enabled)
	}
	if *stored.ResourcePreferencesRevision != 1 {
		t.Fatal("a representation change must not look like a user change")
	}
	// 用量上报按引擎接受的配置认连接器：短服务名对到服务键
	m.mu.Lock()
	key := s.serverKeys["coqwcog"]
	m.mu.Unlock()
	if key != store.ConnectorServerKey(reportedConnector) {
		t.Fatalf("accepted config must record server name to key, got %q", key)
	}
}

// 新建与明确切换会记住凭证，恢复旧会话不改默认绑定；这些操作都不改新会话的默认开关。
func TestUsedCredentialBecomesDefaultForNewSessions(t *testing.T) {
	source := &connectorSource{}
	source.publish(independentConnector(connectorKept, credentialKept, credentialExtra))
	m, _ := resourcesManager(t, source)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	remembered := func() map[string]string { return m.deps.Local.ResourcePreferences().ConnectorBindings }
	restored := storedSession(t, m, map[string]string{connectorKept: credentialExtra})
	if err := m.ensureActive(ctx, restored); err != nil {
		t.Fatal(err)
	}
	if got := remembered(); len(got) != 0 {
		t.Fatalf("restoring an old session must not change the default credential, got %v", got)
	}
	if prefs := m.deps.Library.CapturePreferences(nil); prefs.Enabled[store.ConnectorEnabledKey(connectorKept)] {
		t.Fatal("two credentials without a remembered choice must leave the connector off by default")
	}
	changes := []any{map[string]any{"kind": "connector_credential", "connectorId": connectorKept, "credentialId": credentialExtra}}
	created, err := m.NewSession(ctx, t.TempDir(), map[string]any{"model": "fixture", "resourceChanges": changes}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if got := remembered(); got[connectorKept] != credentialExtra {
		t.Fatalf("the credential chosen for a new session must become the default, got %v", got)
	}
	prefs := m.deps.Library.CapturePreferences(nil)
	if prefs.ConnectorBindings[connectorKept] != credentialExtra || prefs.Enabled[store.ConnectorEnabledKey(connectorKept)] {
		t.Fatalf("the next new session must remember the credential without enabling the connector, got %v %v", prefs.ConnectorBindings, prefs.Enabled)
	}
	live := m.Find(created["sessionId"].(string))
	if live == nil {
		t.Fatal("created session must be live")
	}
	if _, err := m.resources.change(ctx, live, store.PreferenceChange{Kind: "connector_credential", ConnectorID: connectorKept, CredentialID: credentialKept}, nil); err != nil {
		t.Fatal(err)
	}
	if got := remembered(); got[connectorKept] != credentialKept {
		t.Fatalf("switching the credential inside a session must update the default, got %v", got)
	}
	if m.deps.Library.CapturePreferences(nil).Enabled[store.ConnectorEnabledKey(connectorKept)] {
		t.Fatal("switching a session credential must not enable future conversations")
	}
}

func TestAppliedModelConfigKeepsLongTools(t *testing.T) {
	// 延期切换模型协议不应改变长名称工具的可用性。
	long := strings.Repeat("x", 90)
	connector := map[string]any{
		"id": reportedConnector, "name": "万众", "authorization_mode": "none", "authorization_status": "not_required", "capabilities": []any{"invoke"},
		"mcp_gateway": map[string]any{"authentication": "api_key", "transport": "streamable_http", "required_scope": "mcp:invoke", "url": "https://gateway.invalid/mcp"},
		"tools":       []any{map[string]any{"name": "search"}, map[string]any{"name": long}},
	}
	source := &connectorSource{}
	source.publish(connector)
	catalog := &switchableCatalog{protocol: "openai_chat_completions"}
	m, _ := resourcesManagerWith(t, source, catalog)
	preferences := store.ResourcePreferences{Enabled: map[string]bool{store.ConnectorEnabledKey(reportedConnector): true}, ToolStates: map[string]map[string]bool{}, ConnectorBindings: map[string]string{}}
	one, two := int64(1), int64(2)
	now := time.Now().UTC().Format(time.RFC3339Nano)
	info := &store.SessionInfo{ID: storedSessionID, Cwd: t.TempDir(), Model: "fixture", ResourcePreferences: &preferences, ResourcePreferencesRevision: &one, SkillSelectionVersion: &two, Mode: "default", Status: "idle", CreatedAt: now, UpdatedAt: now, Files: []store.FileChange{}}
	if _, err := m.deps.Store.Create(info); err != nil {
		t.Fatal(err)
	}
	s, err := m.must(storedSessionID)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	if err := m.ensureActive(ctx, s); err != nil {
		t.Fatal(err)
	}
	dropped := func() []string {
		m.mu.Lock()
		defer m.mu.Unlock()
		var out []string
		for _, issue := range s.toolNameIssues {
			out = append(out, issue["tools"].([]string)...)
		}
		return out
	}
	if got := dropped(); len(got) != 0 {
		t.Fatalf("Chat Completions must keep long tools: %v", got)
	}
	// 目录变化会把活动会话标成待应用；轮次结束后由 ensureActive 应用
	switchTo := func(protocol string) {
		catalog.set(protocol)
		m.mu.Lock()
		s.modelConfigStale = true
		m.mu.Unlock()
		if err := m.ensureActive(ctx, s); err != nil {
			t.Fatal(err)
		}
	}
	switchTo("openai_responses")
	if got := dropped(); len(got) != 0 {
		t.Fatalf("Responses must keep long tools: %v", got)
	}
	switchTo("openai_chat_completions")
	if got := dropped(); len(got) != 0 {
		t.Fatalf("switching back must keep long tools: %v", got)
	}
}

// ---------- 隔离引擎替身：接受恢复，对资源更新与查询给空应答 ----------
func TestResourcesEngineProcess(t *testing.T) {
	if os.Getenv("MONKEYAI_TEST_RESOURCES_ENGINE") == "" {
		return
	}
	encoder := json.NewEncoder(os.Stdout)
	_ = encoder.Encode(map[string]any{"jsonrpc": "2.0", "method": "system/ready", "params": map[string]any{"capabilities": []string{"sessionResources", "session/switchExpert", "session/expert/status", "session/generate_id"}}})
	decoder := json.NewDecoder(os.Stdin)
	states := map[string]map[string]any{}
	statusCalls := 0
	for {
		var request struct {
			ID     json.RawMessage `json:"id"`
			Method string          `json:"method"`
			Params struct {
				SessionID        string          `json:"session_id"`
				ExpertID         string          `json:"expert_id"`
				Resume           string          `json:"resume"`
				Config           json.RawMessage `json:"resource_config"`
				ToolUseSummaries *bool           `json:"tool_use_summaries"`
			} `json:"params"`
		}
		if decoder.Decode(&request) != nil {
			break
		}
		if len(request.ID) == 0 {
			continue
		}
		if path := os.Getenv("MONKEYAI_TEST_IDENTITY_LOG"); path != "" && len(request.Params.Config) > 0 {
			file, err := os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
			if err != nil {
				t.Fatal(err)
			}
			if _, err := file.Write(append(request.Params.Config, '\n')); err != nil {
				t.Fatal(err)
			}
			if err := file.Close(); err != nil {
				t.Fatal(err)
			}
		}
		result := map[string]any{}
		if request.Method == "session/generate_id" {
			result["session_id"] = "55555555-5555-4555-8555-555555555555"
		}
		if request.Method == "session/create" {
			if path := os.Getenv("MONKEYAI_TEST_SUMMARY_LOG"); path != "" {
				file, err := os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
				if err != nil {
					t.Fatal(err)
				}
				if err := json.NewEncoder(file).Encode(request.Params.ToolUseSummaries); err != nil {
					t.Fatal(err)
				}
				if err := file.Close(); err != nil {
					t.Fatal(err)
				}
			}
			id := request.Params.Resume
			if id == "" {
				id = request.Params.SessionID
			}
			if id == "" {
				id = "55555555-5555-4555-8555-555555555555"
			}
			result["session_id"] = id
			result["resumed"] = request.Params.Resume != ""
			result["expert_id"] = request.Params.ExpertID
			var config engine.ResourceConfig
			if err := json.Unmarshal(request.Params.Config, &config); err != nil {
				t.Fatal(err)
			}
			states[id] = map[string]any{"session_id": id, "expert_id": request.Params.ExpertID, "resource_revision": config.Revision}
		}
		mode := os.Getenv("MONKEYAI_TEST_EXPERT_SWITCH")
		fail := func(message string) {
			_ = encoder.Encode(map[string]any{"jsonrpc": "2.0", "id": request.ID, "error": map[string]any{"code": -32000, "message": message}})
		}
		if request.Method == "session/switchExpert" {
			if mode == "reject" {
				fail("switch rejected")
				continue
			}
			var config engine.ResourceConfig
			if err := json.Unmarshal(request.Params.Config, &config); err != nil {
				t.Fatal(err)
			}
			states[request.Params.SessionID] = map[string]any{"session_id": request.Params.SessionID, "expert_id": request.Params.ExpertID, "resource_revision": config.Revision}
			result = map[string]any{"session_id": request.Params.SessionID, "expert_id": request.Params.ExpertID, "resources": map[string]any{"revision": config.Revision, "state_version": config.Revision}}
			if mode == "turn-before-reply" {
				// 引擎先发布已提交的资源，再开放自动轮次；切换回执可以晚于开轮事件。
				items := []engine.ResourceItem{}
				for _, expert := range config.Experts {
					items = append(items, engine.ResourceItem{ID: expert.ID, Kind: "expert", Version: expert.Version, Enabled: expert.Enabled, Available: true})
				}
				_ = encoder.Encode(map[string]any{"jsonrpc": "2.0", "method": "session/resources/changed", "params": map[string]any{"session_id": request.Params.SessionID, "revision": config.Revision, "state_version": config.Revision, "items": items}})
				_ = encoder.Encode(map[string]any{"jsonrpc": "2.0", "method": "turn/started", "params": map[string]any{"session_id": request.Params.SessionID, "source": "notification"}})
			}
			if mode == "lost-reply" {
				fail("receipt lost after commit")
				continue
			}
		}
		if request.Method == "session/expert/status" {
			statusCalls++
			if mode == "unknown" && statusCalls == 1 {
				fail("state temporarily unavailable")
				continue
			}
			result = states[request.Params.SessionID]
		}
		_ = encoder.Encode(map[string]any{"jsonrpc": "2.0", "id": request.ID, "result": result})
	}
	os.Exit(0)
}
