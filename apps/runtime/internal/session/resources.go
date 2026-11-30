/**
 * [INPUT]: 依赖账号资源目录、引擎、能力、会话工作目录与管理器的状态锁。
 * [OUTPUT]: 定义资源协调依赖、目录快照和配置采用标记；设备计划工具采用会话开关并排除同名引擎工具。下发知识库配置前绑定会话范围及工作目录；资源快照先比较配置修订再比较执行器内版本，接收快照与配置后同步工具身份；展示清单原子写入并记录错误，部署身份与客户端展示及输出语言纳入热更新指纹，明确切换记为默认绑定，创建完成只初始化缺省绑定。
 * [POS]: 资源协调器的组合边界；旧会话迁移不继承默认知识库；共用目录重试规则覆盖删除、凭证失效和不支持绑定的授权方式变更；准备、激活、选择及状态投影由职责文件承接。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package session

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/knowledge"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	resourcesync "github.com/chaitin/MonkeyAI/runtime/internal/sync"
	"github.com/chaitin/MonkeyAI/runtime/internal/text"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"
)

// 会话资源协调（与 server/session-resources.ts 对应）：把账号资源目录、会话的资源选择和连接器解析组合成引擎的
// resource_config，负责激活时下发、变化时热更新、状态快照合并，以及把实际生效状态广播给客户端。
// LiveSession 上 resource* / connector* 字段只由这里读写（在管理器的锁下）。

// NewSessionPreparationMs 是新建会话准备资源的总时限。
const NewSessionPreparationMs = 120_000

// 失败重试与快速路径共用工具归属，避免重发上一套定时工具。
type pendingStamp struct {
	deviceSchedules bool
	adaptive        bool
	unattended      bool
	identity        string
	language        string
	preferences     int64
	catalog         int64
	capabilities    int64
}

// Prepared 是新建会话前准备好的资源。
type Prepared struct {
	Expert        *CompiledExpert
	Preferences   store.ResourcePreferences
	PreparationID string
	Resolved      *Resolved
	Config        *engine.ResourceConfig
	Resolution    string
}

// StoredThinking 对服务端声明档位的模型保留继承意图。
func (c *Configuration) StoredThinking() *engine.Thinking {
	if c.followModelDefault {
		return nil
	}
	return c.ModelConfig.Thinking
}

// Configuration 是会话的模型配置。
type Configuration struct {
	followModelDefault bool
	Model              string
	ModelConfig        *engine.ModelConfig
	sourcePreferences  *store.ResourcePreferences
}

// resourcesDeps 是协调器从管理器拿的依赖。
type resourcesDeps struct {
	skillTools       func(string) *engine.MCPServer
	expertCandidates func(string) []engine.ExpertCandidate
	scheduleTools    func(id string, adaptive, active bool) *engine.MCPServer
	knowledge        *knowledge.Gateway
	engine           *engine.OhMyAgent
	library          *Library
	local            *store.LocalConfig
	profileDir       string
	closing          func() bool
	current          func(s *LiveSession) bool
	find             func(sessionID string) *LiveSession
	active           func() []*LiveSession
	writeState       func(s *LiveSession, patch store.StatePatch) error
	reportTools      func(s *LiveSession)
	broadcast        func(method string, params any)
	log              func(line string)
	apiKey           func() string
	identity         func() string
	language         func(string) string
	// capabilities 把在线能力装进配置；supportsImages 是会话当前模型能否看图（锁内调用）
	capabilities   *Capabilities
	supportsImages func(s *LiveSession) bool
	// resources 是账号资源目录（没登录时为 nil）；syncCatalogs 立即同步一次服务端目录；modelsCatalog 给出模型清单与目录是否就绪
	resources     *resourcesync.ResourceSync
	syncCatalogs  func(ctx context.Context)
	modelsCatalog func() ([]catalogResource, bool)
	// lock / unlock 是管理器的锁：协调器的入口在锁外调用，内部按需加锁
	lock   func()
	unlock func()
}

// Resources 是会话资源协调器。
type Resources struct {
	deps        resourcesDeps
	instanceSeq int64
	applied     map[*LiveSession]string
	resolvedFor map[*LiveSession]*resolvedEntry
	skillTasks  map[string]*skillTask
	mu          sync.Mutex
}

// skillTask 是一个会话正在进行的技能准备。
type skillTask struct {
	version int64
	ctx     context.Context
	cancel  context.CancelCauseFunc
	done    chan struct{}
	err     error
}

const (
	// 资源准备最多 120 秒；后续能力与引擎初始化继续使用创建请求的剩余预算。
	newSessionPreparation = time.Duration(NewSessionPreparationMs) * time.Millisecond
	preparationIdle       = 30 * time.Second
)

// staleCatalog：解析被服务端 404 拒绝说明目录过期。
func staleCatalog(err error) (int, bool) {
	var apiErr *controlplane.Error
	if errors.As(err, &apiErr) && apiErr.Status == 404 {
		return apiErr.Status, true
	}
	return 0, false
}

// needsCatalogSync 判断解析失败是否值得同步一次目录再试：404 是目录过期；403 要求重新认证时，
// 同步后的目录才能点出是哪个凭证；400 拒绝独立绑定时，按最新授权方式清掉不再适用的绑定。
func needsCatalogSync(err error) bool {
	if _, stale := staleCatalog(err); stale {
		return true
	}
	var apiErr *controlplane.Error
	if !errors.As(err, &apiErr) {
		return false
	}
	return apiErr.Status == 403 && apiErr.Code == "authorization_required" ||
		apiErr.Status == 400 && apiErr.Code == "credential_binding_unsupported"
}

// connectorResolutionMessage 把连接器解析失败说成用户能处理的话：404 是所选资源已不在服务端，
// 403 要求重新认证时点名目录里凭证已失效的连接器，网络失败和其他状态码不该让用户去改选择。
func connectorResolutionMessage(err error, unauthorized []string) string {
	var apiErr *controlplane.Error
	if errors.As(err, &apiErr) {
		switch {
		case apiErr.Status == 404:
			return "连接或所选凭证已不可用（服务端返回 HTTP 404），请在工具菜单中重新选择或刷新配置"
		case apiErr.Status == 403 && apiErr.Code == "authorization_required":
			if len(unauthorized) > 0 {
				return "凭证需要重新认证：" + strings.Join(unauthorized, "、") + "。请在工具菜单中重新授权或更换凭证"
			}
			return "所选凭证需要重新认证，请在工具菜单中重新授权或更换凭证"
		case apiErr.Status == 403:
			return "无权使用所选资源或凭证（服务端返回 HTTP 403），请检查资源权限或重新选择"
		case apiErr.Status == 0:
			return "连接器解析失败：网络请求未完成，请检查网络后重试"
		default:
			return fmt.Sprintf("连接器解析失败（服务端返回 HTTP %d），请稍后重试或刷新配置", apiErr.Status)
		}
	}
	return "连接或所选凭证已不可用，请在工具菜单中重新选择或刷新配置"
}

type resolvedEntry struct {
	key      string
	resolved *Resolved
}

func newResources(deps resourcesDeps) *Resources {
	return &Resources{deps: deps, applied: map[*LiveSession]string{}, resolvedFor: map[*LiveSession]*resolvedEntry{}, skillTasks: map[string]*skillTask{}}
}

func (r *Resources) library() *Library { return r.deps.library }

// decorate 按会话把部署身份与在线能力装进配置；普通与单轮会话共用。
func (r *Resources) scheduleServer(scope CapabilityScope) *engine.MCPServer {
	if r.deps.scheduleTools == nil || scope.ID == "" || scope.NamedOnly || (scope.unattended && !scope.adaptive) {
		return nil
	}
	return r.deps.scheduleTools(scope.ID, scope.adaptive, scope.active)
}

func (r *Resources) decorate(config *engine.ResourceConfig, preferences store.ResourcePreferences, scope CapabilityScope, expert *CompiledExpert, language string) *engine.ResourceConfig {
	return r.decorateWithSchedule(config, preferences, scope, expert, language, r.scheduleServer(scope))
}

func (r *Resources) decorateWithSchedule(config *engine.ResourceConfig, preferences store.ResourcePreferences, scope CapabilityScope, expert *CompiledExpert, language string, server *engine.MCPServer) *engine.ResourceConfig {
	servers := config.MCPConfig.Servers[:0]
	knowledgeEnabled := false
	for _, server := range config.MCPConfig.Servers {
		if server.Connector != nil && server.Connector.ID == store.KnowledgeBaseConnectorID {
			if len(preferences.KnowledgeBaseIDs) == 0 || r.deps.knowledge == nil {
				continue
			}
			server = r.deps.knowledge.Bind(scope.ID, scope.Cwd, server, preferences.KnowledgeBaseIDs)
			knowledgeEnabled = true
		}
		servers = append(servers, server)
	}
	config.MCPConfig.Servers = servers
	if !knowledgeEnabled && r.deps.knowledge != nil {
		r.deps.knowledge.Forget(scope.ID)
	}
	config.Identity = r.identity()
	config.ResponseLanguage = language
	config.ExpertDisplay = expertDisplay(expert, language)
	if r.deps.capabilities != nil {
		config = r.deps.capabilities.Decorate(config, preferences, scope)
	}
	if r.deps.skillTools != nil && scope.ID != "" && !scope.NamedOnly && !scope.unattended {
		if server := r.deps.skillTools(scope.ID); server != nil {
			if scope.taskExpert {
				config.Identity += "\n\n# 当前专家调用范围\n你仅接手了当前任务，没有改变聊天默认专家。对这项任务的补充、修改和追问由你继续处理。如果用户改做无关任务，请先调用 ExpertSwitch（mode=return、continue_task=true），让原专家接手新请求；用户明确点名其他专家时按其要求交接。"
			}
			if r.deps.expertCandidates != nil && r.deps.engine != nil && r.deps.engine.Info().Has("expertCatalog") {
				rows := r.deps.expertCandidates(language)
				config.ExpertCatalog = &rows
			}
			config.MCPConfig.Servers = append(config.MCPConfig.Servers, *server)
		}
	}
	if scope.unattended {
		applyScheduledPolicy(config, r.deps.profileDir)
	}
	if server != nil {
		enabled, overrides := schedulePreferences(&preferences)
		configured := *server
		configured.Enabled = &enabled
		configured.ToolStates = maps.Clone(server.ToolStates)
		for name := range configured.ToolStates {
			if on, set := overrides[name]; set {
				configured.ToolStates[name] = on
			}
		}
		config.MCPConfig.Servers = append(config.MCPConfig.Servers, configured)
		if scope.unattended && scope.adaptive && enabled && configured.ToolStates["ScheduleWakeup"] {
			config.Rules[len(config.Rules)-1] = scheduledTextRef(r.deps.profileDir, adaptiveRule)
		}
		// 同一聊天只保留一套定时工具，旧聊天的引擎调度器仍可独立执行。
		config.BuiltinTools.Blacklist = append(slices.Clone(config.BuiltinTools.Blacklist), "CronCreate", "CronList", "CronDelete", "ScheduleWakeup")
	}
	return config
}

func (r *Resources) language(id string) string {
	if r.deps.language == nil {
		return ""
	}
	return r.deps.language(id)
}

func (r *Resources) identity() string {
	if r.deps.identity == nil {
		return ""
	}
	return r.deps.identity()
}

// preloadTools：显式选择的工具与能力要求的入口工具在最终策略内预加载。
func (r *Resources) preloadTools(config *engine.ResourceConfig, scope CapabilityScope) []string {
	var entryPoints []string
	if r.deps.capabilities != nil {
		entryPoints = r.deps.capabilities.PreloadTools(config, scope)
	}
	selected := map[string]bool{}
	for _, server := range config.MCPConfig.Servers {
		if server.Enabled != nil && !*server.Enabled {
			continue
		}
		prefix := "mcp__" + server.Name + "__"
		var names []string
		for name, enabled := range server.ToolStates {
			if enabled {
				names = append(names, name)
			}
		}
		for _, name := range entryPoints {
			if strings.HasPrefix(name, prefix) {
				names = append(names, strings.TrimPrefix(name, prefix))
			}
		}
		for _, name := range names {
			if name == "" {
				continue
			}
			if value, set := server.ToolStates[name]; set && !value {
				continue
			}
			if server.ToolFilter != nil {
				if containsString(server.ToolFilter.Blacklist, name) {
					continue
				}
				if len(server.ToolFilter.Whitelist) > 0 && !containsString(server.ToolFilter.Whitelist, name) {
					continue
				}
			}
			selected[prefix+name] = true
		}
	}
	out := []string{}
	for name := range selected {
		out = append(out, name)
	}
	sort.Strings(out)
	return out
}

// RefreshCatalogs 让账号目录里的资源清单与内存视图一致。
func (r *Resources) RefreshCatalogs() {
	r.library().Refresh()
	source := r.deps.resources
	if r.deps.modelsCatalog != nil {
		models, ready := r.deps.modelsCatalog()
		r.writeResourceCatalog(r.deps.profileDir, "models", models, ready)
	}
	r.writeResourceCatalog(r.deps.profileDir, "skills", r.skillCatalog(), source == nil || source.Ready("skills"))
	r.writeResourceCatalog(r.deps.profileDir, "experts", r.expertCatalog(), source == nil || source.Ready("experts"))
	r.writeResourceCatalog(r.deps.profileDir, "rules", r.ruleCatalog(), source == nil || source.RulesReady())
	r.writeResourceCatalog(r.deps.profileDir, "connectors", r.connectorCatalog(), source == nil || source.Ready("connectors"))
}

// CatalogResource 是资源清单里的一条（给组合根填模型清单用）。
type CatalogResource = catalogResource

type catalogResource struct {
	ID            string `json:"id"`
	Name          string `json:"name"`
	Description   string `json:"description"`
	Scope         string `json:"scope"`
	Origin        string `json:"origin"`
	OwnershipType string `json:"ownership_type,omitempty"`
	User          any    `json:"user,omitempty"`
	SharedUsers   any    `json:"shared_users,omitempty"`
	SharedGroups  any    `json:"shared_groups,omitempty"`
	Revision      any    `json:"revision,omitempty"`
	Version       string `json:"version,omitempty"`
	Path          string `json:"path,omitempty"`
	Available     *bool  `json:"available,omitempty"`
}

func person(value any) any {
	user, ok := value.(map[string]any)
	if !ok {
		return nil
	}
	out := map[string]any{"id": user["id"], "name": user["name"]}
	if email, ok := user["email"].(string); ok && email != "" {
		out["email"] = email
	}
	return out
}

func persons(value any) any {
	list, ok := value.([]any)
	if !ok {
		return nil
	}
	out := []any{}
	for _, item := range list {
		out = append(out, person(item))
	}
	return out
}

func groups(value any) any {
	list, ok := value.([]any)
	if !ok {
		return nil
	}
	out := []any{}
	for _, item := range list {
		if group, ok := item.(map[string]any); ok {
			out = append(out, map[string]any{"id": group["id"], "name": group["name"], "parent_id": group["parent_id"]})
		}
	}
	return out
}

func (r *Resources) skillCatalog() []catalogResource {
	out := []catalogResource{}
	for _, skill := range r.library().Snapshot().Skills {
		available := skill.Error == ""
		out = append(out, catalogResource{ID: skill.ID, Name: skill.Name, Description: skill.Description, Scope: skill.Scope, Origin: skill.Origin, OwnershipType: skill.OwnershipType, User: person(skill.User), SharedUsers: persons(skill.SharedUsers), SharedGroups: groups(skill.SharedGroups), Revision: skill.Revision, Version: skill.Version, Path: skill.Path, Available: &available})
	}
	return out
}

func (r *Resources) expertCatalog() []catalogResource {
	out := []catalogResource{}
	for _, expert := range r.library().Snapshot().Experts {
		available := expert.Error == ""
		out = append(out, catalogResource{ID: expert.ID, Name: expert.Definition.Name, Description: expert.Definition.Description, Scope: expert.Scope, Origin: expert.Origin, OwnershipType: expert.OwnershipType, User: person(expert.User), SharedUsers: persons(expert.SharedUsers), SharedGroups: groups(expert.SharedGroups), Version: expert.Version, Path: expert.Path, Available: &available})
	}
	return out
}

func (r *Resources) ruleCatalog() []catalogResource {
	out := []catalogResource{}
	rules := r.library().Snapshot().Rules
	for i := range rules {
		rule := &rules[i]
		entry := catalogResource{ID: rule.ID, Name: rule.Name, Scope: rule.Scope, Origin: rule.Origin, OwnershipType: rule.OwnershipType, User: person(rule.User), Path: RuleFilePath(r.deps.profileDir, rule)}
		if rule.Revision != nil {
			entry.Revision = *rule.Revision
		}
		out = append(out, entry)
	}
	return out
}

func (r *Resources) connectorCatalog() []catalogResource {
	out := []catalogResource{}
	if r.deps.resources != nil {
		for _, connector := range r.deps.resources.Connectors() {
			id, _ := connector["id"].(string)
			name, _ := connector["name"].(string)
			description, _ := connector["description"].(string)
			ownershipType, _ := connector["ownership_type"].(string)
			scope, _ := connector["scope"].(string)
			out = append(out, catalogResource{ID: id, Name: name, Description: description, Scope: scope, Origin: "server", OwnershipType: ownershipType, User: person(connector["user"]), SharedUsers: persons(connector["shared_users"]), SharedGroups: groups(connector["shared_groups"]), Revision: connector["revision"]})
		}
	}
	for _, server := range r.deps.local.McpConfig() {
		out = append(out, catalogResource{ID: "mcp/" + server.Name, Name: server.Name, Scope: "mine", Origin: "local", Path: store.LocalMcpFile(r.deps.profileDir)})
	}
	return out
}

// writeResourceCatalog 只是给人看的清单，不是离线权威，也不是引擎配置。
func (r *Resources) writeResourceCatalog(profileDir, kind string, resources []catalogResource, serverReady bool) {
	root := store.ResourceRoot(profileDir)
	path := filepath.Join(root, kind, ".catalog.json")
	var previous struct {
		Resources []catalogResource `json:"resources"`
	}
	previousData, err := os.ReadFile(path)
	hasPrevious := err == nil && json.Unmarshal(previousData, &previous) == nil
	entries := []catalogResource{}
	if !serverReady && hasPrevious {
		for _, resource := range previous.Resources {
			if resource.Origin == "server" {
				entries = append(entries, resource)
			}
		}
	}
	for _, resource := range resources {
		if serverReady || resource.Origin != "server" {
			entry := resource
			if resource.Path != "" {
				absolute := resource.Path
				if !filepath.IsAbs(absolute) {
					absolute = filepath.Join(root, absolute)
				}
				if _, err := os.Stat(absolute); err == nil {
					if rel, err := filepath.Rel(root, absolute); err == nil && !filepath.IsAbs(rel) && rel != ".." && !hasPrefix(filepath.ToSlash(rel), "../") {
						entry.Path = filepath.ToSlash(rel)
					} else {
						entry.Path = ""
					}
				} else {
					entry.Path = ""
				}
			}
			entries = append(entries, entry)
		}
	}
	sort.SliceStable(entries, func(i, j int) bool {
		a, b := entries[i], entries[j]
		if c := text.CompareCodePoints(a.Scope, b.Scope); c != 0 {
			return c < 0
		}
		if c := text.CompareCodePoints(a.Origin, b.Origin); c != 0 {
			return c < 0
		}
		return text.CompareCodePoints(a.ID, b.ID) < 0
	})
	if !hasPrevious && len(entries) == 0 {
		return
	}
	value := map[string]any{"kind": kind, "resources": entries}
	if hasPrevious {
		current, _ := json.Marshal(map[string]any{"kind": kind, "resources": previous.Resources})
		wanted, _ := json.Marshal(value)
		if string(current) == string(wanted) {
			return
		}
	}
	if err := store.WriteJSON(path, value); err != nil {
		r.deps.log("resource catalog " + kind + ": " + err.Error())
	}
}

func hasPrefix(s, prefix string) bool { return len(s) >= len(prefix) && s[:len(prefix)] == prefix }

// Apply：资源目录变化后刷新清单、通知设置页，并给所有活动会话热更新。
func (r *Resources) Apply(ctx context.Context) {
	if r.deps.closing() {
		return
	}
	r.RefreshCatalogs()
	r.deps.broadcast("_monkeyai/config/changed", map[string]any{})
	var wg sync.WaitGroup
	for _, s := range r.deps.active() {
		wg.Add(1)
		go func(s *LiveSession) {
			defer wg.Done()
			r.queue(ctx, s)
		}(s)
	}
	wg.Wait()
}

// preferences 是会话的资源选择（锁内）。
func (r *Resources) preferences(s *LiveSession) store.ResourcePreferences {
	if s.stored.ResourcePreferences == nil {
		prefs := r.library().CapturePreferences(nil)
		// 旧会话没有选过知识库，新对话默认值不能扩大其资料范围。
		prefs.KnowledgeBaseIDs = nil
		for id := range prefs.Enabled {
			if hasPrefix(id, "skill/") {
				delete(prefs.Enabled, id)
			}
		}
		if s.stored.ResourceIDs != nil {
			for _, id := range *s.stored.ResourceIDs {
				if hasPrefix(id, "skill/") {
					prefs.Enabled[id] = true
				}
			}
		}
		r.deps.writeState(s, store.StatePatch{"resourcePreferences": prefs, "resourcePreferencesRevision": 1, "skillSelectionVersion": 2, "skillSelectionNeedsReview": s.stored.ResourceIDs == nil})
	} else if s.stored.SkillSelectionVersion == nil {
		r.deps.writeState(s, store.StatePatch{"skillSelectionVersion": 2})
	}
	// 旧版按服务名记的连接器选择迁到服务键；表示变了、选择没变，不加修订号
	ids := r.library().ConnectorIDs()
	if s.resourceExpert != nil {
		for _, dependency := range s.resourceExpert.Definition.Connectors {
			ids = append(ids, dependency.ConnectorID)
		}
	}
	migrated, changed := store.MigratePreferences(*s.stored.ResourcePreferences, ids)
	if changed {
		// 写失败也按迁移后的选择用，下次读出再写
		r.deps.writeState(s, store.StatePatch{"resourcePreferences": migrated})
	}
	return migrated
}

// nameProblem：专家必需的连接器因名字不被会话模型接受而一个工具都下发不了时，给出拦住发送的原因。
func (r *Resources) nameProblem(config *engine.ResourceConfig, expert *CompiledExpert) string {
	if expert == nil {
		return ""
	}
	var issues []map[string]any
	for _, server := range config.MCPConfig.Servers {
		if server.Connector == nil || !server.NameBlocked {
			continue
		}
		for _, dependency := range expert.Definition.Connectors {
			if dependency.Required && dependency.ConnectorID == server.Connector.ID {
				issues = append(issues, map[string]any{"connector_id": server.Connector.ID, "code": "tool_name_unsupported", "blocking": true})
			}
		}
	}
	return r.connectorProblem(issues)
}

func preferencesRevision(s *LiveSession) int64 {
	if s.stored.ResourcePreferencesRevision == nil {
		return 1
	}
	return *s.stored.ResourcePreferencesRevision
}

// state 是给客户端的会话资源状态（锁内）。
// notify 把资源状态广播给客户端（锁内）。
func (r *Resources) notify(s *LiveSession) {
	if !r.deps.closing() && r.deps.current(s) {
		r.deps.broadcast("_monkeyai/session/resources/changed", r.state(s))
	}
}

// accept 接收引擎的资源快照（锁内）。
func (r *Resources) accept(s *LiveSession, snapshot *engine.ResourceSnapshot) {
	if snapshot == nil {
		return
	}
	if previous := s.resourceSnapshot; previous != nil && (previous.Revision > snapshot.Revision || (previous.Revision == snapshot.Revision && previous.StateVersion >= snapshot.StateVersion)) {
		return
	}
	s.resourceSnapshot = snapshot
	if r.deps.reportTools != nil {
		r.deps.reportTools(s)
	}
	r.library().Settled(s.stored.ID, snapshot)
	r.notify(s)
}

// ruleProblem：启用的规则没在引擎里生效时的提示（锁内）。
func (r *Resources) ruleProblem(s *LiveSession) string {
	if !isActive(s) {
		return ""
	}
	prefs := r.preferences(s)
	var failed []ConversationRule
	if s.resourceSnapshot != nil {
		failed = r.library().UnavailableRules(s.resourceSnapshot, prefs, s.resourceExpert)
	} else {
		failed = r.library().SelectedRules(prefs, s.resourceExpert)
	}
	if len(failed) == 0 {
		return ""
	}
	names := ""
	for i, rule := range failed {
		if i > 0 {
			names += "、"
		}
		names += rule.Name
	}
	return "规则尚未生效：" + names + "。请刷新配置后重试"
}

func (r *Resources) connectorProblem(issues []map[string]any) string {
	for _, issue := range issues {
		if blocking, _ := issue["blocking"].(bool); !blocking {
			continue
		}
		code, _ := issue["code"].(string)
		name := ""
		if r.deps.resources != nil {
			for _, connector := range r.deps.resources.Connectors() {
				if connector["id"] == issue["connector_id"] {
					name, _ = connector["name"].(string)
				}
			}
		}
		messages := map[string]string{"credential_selection_required": "有多份凭证，请在连接器菜单里选择本会话使用的一份", "authorization_required": "需要配置或重新授权凭证", "missing_connector": "所需工具已不可用", "tools_unavailable": "没有可用操作，请在设置中测试此凭证", "expert_unavailable": "专家依赖暂不可用", "resolution_failed": "连接或所选凭证已不可用，请在工具菜单中重新选择或刷新配置", "tool_name_unsupported": "工具名含不支持的字符，请联系管理员调整工具名"}
		message, ok := messages[code]
		if !ok {
			message = "所选资源暂不可用"
		}
		if name != "" {
			return name + "：" + message
		}
		return message
	}
	return ""
}

func (r *Resources) resolutionKey(preferences store.ResourcePreferences, expert *CompiledExpert, catalog int64) string {
	var expertID, expertVersion any
	if expert != nil {
		expertID, expertVersion = expert.ID, expert.Version
	}
	data, _ := json.Marshal([]any{preferences, expertID, expertVersion, catalog})
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

// sent 记下引擎已接受的配置：指纹判断要不要重发，服务名到服务键的对照给用量上报与客户端认出连接器和本机服务，
// 没下发的工具给界面提示（锁内）。
func (r *Resources) sent(s *LiveSession, config *engine.ResourceConfig) {
	s.resourceSignature = fingerprint(config)
	s.serverKeys = serverKeysOf(config)
	s.serverKeysRevision = config.Revision
	s.toolNameIssues = nil
	for _, server := range config.MCPConfig.Servers {
		// 名字不被模型接受而没下发的工具，按引擎实际收到的配置提示，不按当前状态重算
		if server.Connector != nil && len(server.DroppedTools) > 0 {
			s.toolNameIssues = append(s.toolNameIssues, map[string]any{"connector_id": server.Connector.ID, "code": "tool_name_unsupported", "tools": server.DroppedTools, "blocking": false})
		}
	}
	if r.deps.reportTools != nil {
		r.deps.reportTools(s)
	}
}

func fingerprint(config *engine.ResourceConfig) string {
	copied := *config
	copied.Revision = 0
	data, _ := json.Marshal(copied)
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func (r *Resources) configurationStamp(s *LiveSession, deviceSchedules bool) string {
	stamp := r.pendingStamp(s, deviceSchedules)
	var summary any
	if r.deps.capabilities != nil {
		summary = r.deps.capabilities.Summary()
	}
	data, _ := json.Marshal([]any{[]any{stamp.preferences, stamp.catalog, stamp.capabilities}, r.deps.apiKey(), summary, stamp.identity, stamp.language, stamp.unattended, stamp.adaptive, stamp.deviceSchedules})
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func (r *Resources) pendingStamp(s *LiveSession, deviceSchedules bool) pendingStamp {
	stamp := pendingStamp{deviceSchedules: deviceSchedules, preferences: preferencesRevision(s), catalog: r.library().CurrentRevision()}
	scope := ScopeOf(s)
	stamp.unattended, stamp.adaptive = scope.unattended, scope.adaptive
	stamp.identity = r.identity()
	stamp.language = r.language(s.stored.ID)
	if r.deps.capabilities != nil {
		stamp.capabilities = r.deps.capabilities.Revision()
	}
	return stamp
}

func (r *Resources) nextRevision(s *LiveSession) int64 {
	revision := int64(0)
	if s.stored.ResourceRevision != nil {
		revision = *s.stored.ResourceRevision
	}
	if s.resourceAttempt > revision {
		revision = s.resourceAttempt
	}
	return revision + 1
}

func (r *Resources) clearPending(s *LiveSession, discard bool) {
	if discard && s.resourcePending != nil {
		r.library().Discard(s.stored.ID, s.resourcePending.Revision)
	}
	s.resourcePending = nil
	s.resourcePendingStamp = nil
}

func (r *Resources) ids(config *engine.ResourceConfig) []string {
	out := []string{}
	for _, ref := range append(append(append([]engine.ResourceRef{}, config.Rules...), config.Skills...), config.Experts...) {
		if ref.Enabled {
			out = append(out, ref.ID)
		}
	}
	return out
}

func (r *Resources) accepted(s *LiveSession, config *engine.ResourceConfig) {
	r.sent(s, config)
	r.clearPending(s, false)
	s.resourceError = ""
	r.deps.writeState(s, store.StatePatch{"resourceRevision": config.Revision, "resourceIds": r.ids(config)})
}

func (r *Resources) rememberConnections(s *LiveSession, result *Resolved) {
	s.connectors = result.Connectors
	s.connectorIssues = result.Issues
	s.hasConnectors = true
	s.connectorError = r.connectorProblem(result.Issues)
	if result.Problem != "" {
		s.connectorError = result.Problem
	}
	previous := r.preferences(s)
	before, _ := json.Marshal(previous.ConnectorBindings)
	after, _ := json.Marshal(result.Bindings)
	if string(before) != string(after) {
		next := previous.Clone()
		next.ConnectorBindings = result.Bindings
		r.deps.writeState(s, store.StatePatch{"resourcePreferences": next, "resourcePreferencesRevision": preferencesRevision(s) + 1})
	}
}

// rememberBindings 保存明确选择；创建完成只初始化缺少的默认值，避免迟到回执覆盖新选择。
// 恢复旧会话不记。不持锁调用；记下了就通知界面刷新配置。
func (r *Resources) rememberBindings(bindings map[string]string, initializeOnly bool) {
	if r.deps.local == nil || len(bindings) == 0 {
		return
	}
	remember := r.deps.local.RememberConnectorBindings
	if initializeOnly {
		remember = r.deps.local.InitializeConnectorBindings
	}
	changed, err := remember(bindings)
	if err != nil {
		if r.deps.log != nil {
			r.deps.log("remember credentials: " + err.Error())
		}
		return
	}
	if changed && r.deps.broadcast != nil {
		r.deps.broadcast("_monkeyai/config/changed", map[string]any{})
	}
}

// ---------- 新建会话 ----------
