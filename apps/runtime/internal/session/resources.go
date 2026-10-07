package session

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/chaitin/MonkeyAI/runtime/internal/text"
)

// 会话资源协调（与 server/session-resources.ts 对应）：把账号资源目录、会话的资源选择和连接器解析组合成引擎的
// resource_config，负责激活时下发、变化时热更新、状态快照合并，以及把实际生效状态广播给客户端。
// LiveSession 上 resource* / connector* 字段只由这里读写（在管理器的锁下）。

// NewSessionPreparationMs 是新建会话准备资源的总时限。
const NewSessionPreparationMs = 120_000

type pendingStamp struct {
	preferences  int64
	catalog      int64
	capabilities int64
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

// Configuration 是会话的模型配置。
type Configuration struct {
	Model       string
	ModelConfig *engine.ModelConfig
}

// resourcesDeps 是协调器从管理器拿的依赖。
type resourcesDeps struct {
	engine     *engine.OhMyAgent
	library    *Library
	local      *store.LocalConfig
	profileDir string
	closing    func() bool
	current    func(s *LiveSession) bool
	find       func(sessionID string) *LiveSession
	active     func() []*LiveSession
	writeState func(s *LiveSession, patch store.StatePatch)
	broadcast  func(method string, params any)
	log        func(line string)
	apiKey     func() string
	// capabilities 把在线能力装进配置；supportsImages 是会话当前模型能否看图（锁内调用）
	capabilities   *Capabilities
	supportsImages func(s *LiveSession) bool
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
	mu          sync.Mutex
}

type resolvedEntry struct {
	key      string
	resolved *Resolved
}

func newResources(deps resourcesDeps) *Resources {
	return &Resources{deps: deps, applied: map[*LiveSession]string{}, resolvedFor: map[*LiveSession]*resolvedEntry{}}
}

func (r *Resources) library() *Library { return r.deps.library }

// decorate 按会话把在线能力装进配置；新建会话在拿到 ID 之前也能调用。
func (r *Resources) decorate(config *engine.ResourceConfig, preferences store.ResourcePreferences, scope CapabilityScope) *engine.ResourceConfig {
	if r.deps.capabilities == nil {
		return config
	}
	return r.deps.capabilities.Decorate(config, preferences, scope)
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
	writeResourceCatalog(r.deps.profileDir, "skills", r.skillCatalog(), true)
	writeResourceCatalog(r.deps.profileDir, "experts", r.expertCatalog(), true)
	writeResourceCatalog(r.deps.profileDir, "rules", r.ruleCatalog(), true)
	writeResourceCatalog(r.deps.profileDir, "connectors", r.connectorCatalog(), true)
}

type catalogResource struct {
	ID            string `json:"id"`
	Name          string `json:"name"`
	Description   string `json:"description"`
	Scope         string `json:"scope"`
	Origin        string `json:"origin"`
	OwnershipType string `json:"ownership_type,omitempty"`
	Version       string `json:"version,omitempty"`
	Path          string `json:"path,omitempty"`
	Available     *bool  `json:"available,omitempty"`
}

func (r *Resources) skillCatalog() []catalogResource {
	out := []catalogResource{}
	for _, skill := range r.library().Skills {
		available := skill.Error == ""
		out = append(out, catalogResource{ID: skill.ID, Name: skill.Name, Description: skill.Description, Scope: skill.Scope, Origin: skill.Origin, Version: skill.Version, Path: skill.Path, Available: &available})
	}
	return out
}

func (r *Resources) expertCatalog() []catalogResource {
	out := []catalogResource{}
	for _, expert := range r.library().Experts {
		available := expert.Error == ""
		out = append(out, catalogResource{ID: expert.ID, Name: expert.Definition.Name, Description: expert.Definition.Description, Scope: expert.Scope, Origin: expert.Origin, Version: expert.Version, Path: expert.Path, Available: &available})
	}
	return out
}

func (r *Resources) ruleCatalog() []catalogResource {
	out := []catalogResource{}
	for i := range r.library().Rules {
		rule := &r.library().Rules[i]
		out = append(out, catalogResource{ID: rule.ID, Name: rule.Name, Scope: rule.Scope, Origin: rule.Origin, OwnershipType: rule.OwnershipType, Path: RuleFilePath(r.deps.profileDir, rule)})
	}
	return out
}

func (r *Resources) connectorCatalog() []catalogResource {
	out := []catalogResource{}
	for _, server := range r.deps.local.McpConfig() {
		out = append(out, catalogResource{ID: "mcp/" + server.Name, Name: server.Name, Scope: "mine", Origin: "local", Path: store.LocalMcpFile(r.deps.profileDir)})
	}
	return out
}

// writeResourceCatalog 只是给人看的清单，不是离线权威，也不是引擎配置。
func writeResourceCatalog(profileDir, kind string, resources []catalogResource, serverReady bool) {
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
	data, _ := json.MarshalIndent(value, "", "  ")
	if hasPrevious {
		current, _ := json.Marshal(map[string]any{"kind": kind, "resources": previous.Resources})
		wanted, _ := json.Marshal(value)
		if string(current) == string(wanted) {
			return
		}
	}
	_ = os.MkdirAll(filepath.Dir(path), 0o700)
	_ = os.WriteFile(path, append(data, '\n'), 0o600)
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
	return *s.stored.ResourcePreferences
}

func preferencesRevision(s *LiveSession) int64 {
	if s.stored.ResourcePreferencesRevision == nil {
		return 1
	}
	return *s.stored.ResourcePreferencesRevision
}

// state 是给客户端的会话资源状态（锁内）。
func (r *Resources) state(s *LiveSession) map[string]any {
	prefs := r.preferences(s)
	out := map[string]any{"sessionId": s.stored.ID, "instance": s.resourceInstance, "snapshot": nil, "updating": s.resourceTask != nil, "preferences": prefs, "preferencesRevision": preferencesRevision(s)}
	if s.resourceSnapshot != nil {
		out["snapshot"] = s.resourceSnapshot
	}
	var errText *string
	switch {
	case s.skillPreparationError != "":
		errText = &s.skillPreparationError
	case s.resourceError != "":
		errText = &s.resourceError
	case s.connectorError != "":
		errText = &s.connectorError
	case s.resourceTask == nil:
		if problem := r.ruleProblem(s); problem != "" {
			errText = &problem
		}
	}
	if errText != nil {
		out["error"] = *errText
	} else {
		out["error"] = nil
	}
	if s.hasConnectors {
		out["connectors"] = s.connectors
		issues := s.connectorIssues
		if r.deps.local.McpError() != "" {
			issues = append(append([]map[string]any{}, issues...), map[string]any{"code": "local_mcp_unreadable", "blocking": false})
		}
		out["connectorIssues"] = issues
	} else if r.deps.local.McpError() != "" {
		out["connectorIssues"] = []map[string]any{{"code": "local_mcp_unreadable", "blocking": false}}
	}
	if expert := s.resourceExpert; expert != nil {
		summary := map[string]any{"id": expert.ID, "name": expert.Definition.Name, "description": expert.Definition.Description, "skills": expert.Skills, "ruleIds": expert.Definition.RuleIDs, "connectors": expert.Definition.Connectors, "scope": expert.Scope, "origin": expert.Origin}
		if expert.User != nil {
			summary["user"] = expert.User
		}
		if expert.OwnershipType != "" {
			summary["ownership_type"] = expert.OwnershipType
		}
		out["expert"] = summary
	}
	if s.stored.SkillSelectionNeedsReview != nil {
		out["skillSelectionNeedsReview"] = *s.stored.SkillSelectionNeedsReview
	}
	if s.removedSkills != nil {
		out["removedSkills"] = s.removedSkills
	}
	return out
}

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
	if s.resourceSnapshot != nil && s.resourceSnapshot.StateVersion >= snapshot.StateVersion {
		return
	}
	s.resourceSnapshot = snapshot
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
		messages := map[string]string{"credential_selection_required": "请选择本会话使用的凭证", "authorization_required": "需要配置或重新授权凭证", "missing_connector": "所需工具已不可用", "tools_unavailable": "没有可用操作，请在设置中测试此凭证", "expert_unavailable": "专家依赖暂不可用"}
		message, ok := messages[code]
		if !ok {
			message = "所选资源暂不可用"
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

func fingerprint(config *engine.ResourceConfig) string {
	copied := *config
	copied.Revision = 0
	data, _ := json.Marshal(copied)
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func (r *Resources) configurationStamp(s *LiveSession) string {
	stamp := r.pendingStamp(s)
	var summary any
	if r.deps.capabilities != nil {
		summary = r.deps.capabilities.Summary()
	}
	data, _ := json.Marshal([]any{[]any{stamp.preferences, stamp.catalog, stamp.capabilities}, r.deps.apiKey(), summary})
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func (r *Resources) pendingStamp(s *LiveSession) pendingStamp {
	stamp := pendingStamp{preferences: preferencesRevision(s), catalog: r.library().Revision}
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
	s.resourceSignature = fingerprint(config)
	r.clearPending(s, false)
	s.resourceError = ""
	r.deps.writeState(s, store.StatePatch{"resourceRevision": config.Revision, "resourceIds": r.ids(config)})
}

func (r *Resources) rememberConnections(s *LiveSession, result *Resolved) {
	s.connectors = result.Connectors
	s.connectorIssues = result.Issues
	s.hasConnectors = true
	s.connectorError = r.connectorProblem(result.Issues)
	previous := r.preferences(s)
	before, _ := json.Marshal(previous.ConnectorBindings)
	after, _ := json.Marshal(result.Bindings)
	if string(before) != string(after) {
		next := previous.Clone()
		next.ConnectorBindings = result.Bindings
		r.deps.writeState(s, store.StatePatch{"resourcePreferences": next, "resourcePreferencesRevision": preferencesRevision(s) + 1})
	}
}

// ---------- 新建会话 ----------

// prepareNew 在管理器锁外调用：确定专家、初始选择并解析连接，登记一份准备期引用。
func (r *Resources) prepareNew(ctx context.Context, expertID string, changes []store.PreferenceChange, hasChanges bool) (*Prepared, error) {
	if r.deps.capabilities != nil {
		r.deps.capabilities.Ready(ctx)
	}
	prepared, err := r.prepare(expertID, changes, hasChanges)
	if err != nil {
		return nil, err
	}
	resolved, err := r.resolvePrepared(prepared)
	if err != nil {
		r.library().Release(prepared.PreparationID)
		return nil, err
	}
	return resolved, nil
}

func (r *Resources) prepare(expertID string, changes []store.PreferenceChange, hasChanges bool) (*Prepared, error) {
	expert, err := r.library().Expert(expertID)
	if err != nil {
		return nil, err
	}
	preferences := r.library().CapturePreferences(expert)
	if hasChanges {
		if len(changes) > 1000 {
			return nil, invalidParams("invalid_resource_choices")
		}
		for _, change := range changes {
			next, err := store.ChangeResourcePreferences(preferences, change)
			if err != nil {
				return nil, err
			}
			preferences = next
			if err := r.library().ValidateChange(change, expert); err != nil {
				return nil, err
			}
		}
	}
	preparationID := "create-" + uuid.NewString()
	r.library().Retain(preparationID, r.library().Configuration(1, r.deps.apiKey(), expert, &preferences, nil), expert)
	return &Prepared{Expert: expert, Preferences: preferences, PreparationID: preparationID}, nil
}

func (r *Resources) resolvePrepared(prepared *Prepared) (*Prepared, error) {
	catalog := r.library().Revision
	resolved, err := r.library().ResolveConnectors(prepared.Preferences, prepared.Expert)
	if err != nil {
		return nil, err
	}
	if problem := r.connectorProblem(resolved.Issues); problem != "" {
		return nil, errors.New(problem)
	}
	bound := prepared.Preferences.Clone()
	bound.ConnectorBindings = resolved.Bindings
	resolution := r.resolutionKey(bound, prepared.Expert, catalog)
	config := r.library().Configuration(1, r.deps.apiKey(), prepared.Expert, &bound, resolved.Connectors)
	r.library().Retain(prepared.PreparationID, config, prepared.Expert)
	return &Prepared{Expert: prepared.Expert, Preferences: bound, PreparationID: prepared.PreparationID, Resolved: resolved, Config: config, Resolution: resolution}, nil
}

// adopt：新建成功，登记会话的资源字段并接收引擎返回的首个快照（锁内）。
// adopt 让新建的会话接手准备好的资源；config 是装了能力之后真正下发给引擎的配置。
func (r *Resources) adopt(s *LiveSession, prepared *Prepared, config *engine.ResourceConfig, snapshot *engine.ResourceSnapshot) {
	blocking := false
	for _, issue := range prepared.Resolved.Issues {
		if b, _ := issue["blocking"].(bool); b {
			blocking = true
		}
	}
	if prepared.Resolution != "" && !blocking {
		r.mu.Lock()
		r.resolvedFor[s] = &resolvedEntry{key: prepared.Resolution, resolved: prepared.Resolved}
		r.mu.Unlock()
	}
	s.resourceExpert = prepared.Expert
	s.connectors = prepared.Resolved.Connectors
	s.connectorIssues = prepared.Resolved.Issues
	s.hasConnectors = true
	s.resourceSignature = fingerprint(config)
	r.instanceSeq++
	s.resourceInstance = r.instanceSeq
	r.library().Retain(s.stored.ID, config, prepared.Expert)
	if snapshot != nil {
		r.accept(s, snapshot)
	}
}

func (r *Resources) release(id string) { r.library().Release(id) }

// ---------- 激活 ----------

// activate 在引擎里恢复会话实例；并发调用共享同一次。调用时不持锁。
func (r *Resources) activate(ctx context.Context, s *LiveSession, configuration *Configuration) (*engine.Session, error) {
	r.deps.lock()
	if s.activating != nil {
		pending := s.activating
		r.deps.unlock()
		<-pending.done
		return pending.result, pending.err
	}
	pending := &activation{done: make(chan struct{})}
	s.activating = pending
	r.deps.unlock()
	result, err := r.activateSession(ctx, s, configuration)
	r.deps.lock()
	pending.result, pending.err = result, err
	if s.activating == pending {
		s.activating = nil
	}
	r.deps.unlock()
	close(pending.done)
	return result, err
}

func (r *Resources) activateSession(ctx context.Context, s *LiveSession, configuration *Configuration) (*engine.Session, error) {
	if r.deps.closing() {
		return nil, errors.New("Runtime is shutting down")
	}
	r.deps.lock()
	setPhase(s, PhaseActivating, r.deps.log)
	r.deps.unlock()
	result, err := r.activateInEngine(ctx, s, configuration)
	r.deps.lock()
	if s.phase == PhaseActivating {
		setPhase(s, PhaseCreated, r.deps.log)
	}
	r.deps.unlock()
	return result, err
}

func (r *Resources) activateInEngine(ctx context.Context, s *LiveSession, configuration *Configuration) (*engine.Session, error) {
	r.deps.lock()
	preferences := r.preferences(s)
	expert, err := r.library().Expert(s.stored.ExpertID)
	if err != nil {
		r.deps.unlock()
		return nil, err
	}
	s.resourceExpert = expert
	baseRevision := int64(0)
	if s.stored.ResourceRevision != nil {
		baseRevision = *s.stored.ResourceRevision
	}
	r.library().Retain(s.stored.ID, r.library().Configuration(baseRevision+1, r.deps.apiKey(), expert, &preferences, nil), expert)
	catalog := r.library().Revision
	r.deps.unlock()
	resolved, err := r.library().ResolveConnectors(preferences, expert)
	if err != nil {
		r.library().Release(s.stored.ID)
		r.deps.lock()
		s.connectorError = "连接或所选凭证已不可用，请在工具菜单中重新选择或刷新配置"
		s.connectorIssues = []map[string]any{{"code": "resolution_failed", "blocking": true}}
		s.hasConnectors = true
		r.notify(s)
		r.deps.unlock()
		return nil, errors.New(s.connectorError)
	}
	r.deps.lock()
	if r.deps.closing() || !r.deps.current(s) {
		r.deps.unlock()
		r.library().Release(s.stored.ID)
		return nil, errors.New("Session closed during activation")
	}
	r.rememberConnections(s, resolved)
	if s.connectorError != "" {
		problem := s.connectorError
		r.deps.unlock()
		r.library().Release(s.stored.ID)
		return nil, errors.New(problem)
	}
	baseRevision = 0
	if s.stored.ResourceRevision != nil {
		baseRevision = *s.stored.ResourceRevision
	}
	resourceConfig := r.decorate(r.library().Configuration(baseRevision+1, r.deps.apiKey(), expert, &preferences, resolved.Connectors), preferences, ScopeOf(s))
	r.instanceSeq++
	instance := r.instanceSeq
	s.resourceInstance = instance
	s.resourceSnapshot = nil
	// 激活按 meta 里已生效的 revision 起算，之前那个引擎实例上发过的尝试不再计入
	s.resourceAttempt = 0
	r.clearPending(s, false)
	r.library().Retain(s.stored.ID, resourceConfig, expert)
	view := viewOf(s)
	supportsImages := configuration.ModelConfig.SupportsImages != nil && *configuration.ModelConfig.SupportsImages
	params := engine.CreateSessionParams{Cwd: s.stored.Cwd, Resume: s.stored.ID, PermissionMode: s.stored.Mode, Model: configuration.Model, ModelConfig: configuration.ModelConfig, ExpertID: s.stored.ExpertID, ResourceConfig: resourceConfig, PreloadTools: r.preloadTools(resourceConfig, view.scope())}
	r.deps.unlock()
	if r.deps.capabilities != nil {
		if err := r.deps.capabilities.Prepare(ctx, view, resourceConfig, supportsImages); err != nil {
			r.library().Release(s.stored.ID)
			return nil, err
		}
	}
	created, err := r.deps.engine.CreateSession(ctx, params)
	if err != nil && engine.IsStrayInstance(err) {
		// 引擎里有一个运行时不知道的实例。运行时的记录才是权威：销毁它重来
		r.deps.log("session " + s.stored.ID + ": engine holds an instance the runtime does not track; destroying it before resuming")
		_ = r.deps.engine.DestroySession(ctx, s.stored.ID)
		created, err = r.deps.engine.CreateSession(ctx, params)
	}
	if err != nil {
		r.library().Release(s.stored.ID)
		return nil, err
	}
	r.deps.lock()
	if r.deps.closing() || !r.deps.current(s) || s.resourceInstance != instance {
		r.deps.unlock()
		_ = r.deps.engine.DestroySession(ctx, created.SessionID)
		r.library().Release(s.stored.ID)
		return nil, errors.New("Session closed during activation")
	}
	setPhase(s, PhaseReady, r.deps.log)
	s.capabilitySupportsImages = boolPtr(configuration.ModelConfig.SupportsImages != nil && *configuration.ModelConfig.SupportsImages)
	s.resourceExpert = expert
	s.resourceError = ""
	s.resourceSignature = fingerprint(resourceConfig)
	patch := store.StatePatch{"resourceRevision": resourceConfig.Revision, "resourceIds": r.ids(resourceConfig)}
	if created.ExpertID != "" {
		patch["expertId"] = created.ExpertID
	}
	r.deps.writeState(s, patch)
	if created.Resources != nil {
		r.accept(s, created.Resources)
	}
	blocking := false
	for _, issue := range resolved.Issues {
		if b, _ := issue["blocking"].(bool); b {
			blocking = true
		}
	}
	if !blocking {
		bound := preferences.Clone()
		bound.ConnectorBindings = resolved.Bindings
		r.mu.Lock()
		r.resolvedFor[s] = &resolvedEntry{key: r.resolutionKey(bound, expert, catalog), resolved: resolved}
		r.mu.Unlock()
	}
	view = viewOf(s)
	r.deps.unlock()
	if r.deps.capabilities != nil {
		if err := r.deps.capabilities.Commit(ctx, view, resourceConfig, supportsImages); err != nil {
			r.library().Release(s.stored.ID)
			return nil, err
		}
	}
	r.queue(ctx, s)
	r.deps.lock()
	defer r.deps.unlock()
	if r.deps.closing() || !r.deps.current(s) || s.resourceInstance != instance {
		r.library().Release(s.stored.ID)
		return nil, errors.New("Session closed during activation")
	}
	return created, nil
}

// ---------- 热更新 ----------

// queue 把当前选择同步给引擎；同一会话串行，请求期间的改动会再跑一轮。调用时不持锁；返回时本轮已结束。
func (r *Resources) queue(ctx context.Context, s *LiveSession) {
	r.deps.lock()
	if !isActive(s) || r.deps.closing() {
		r.deps.unlock()
		return
	}
	stamp := r.configurationStamp(s)
	r.mu.Lock()
	applied := r.applied[s]
	r.mu.Unlock()
	if s.resourceTask == nil && s.resourcePending == nil && s.resourceError == "" && s.connectorError == "" && r.ruleProblem(s) == "" && applied == stamp {
		r.deps.unlock()
		return
	}
	s.resourceWanted = true
	if s.resourceTask != nil {
		task := s.resourceTask
		r.deps.unlock()
		<-task
		return
	}
	task := make(chan struct{})
	s.resourceTask = task
	instance := s.resourceInstance
	retryRules := r.ruleProblem(s) != ""
	r.notify(s)
	r.deps.unlock()
	current := func() bool {
		return !r.deps.closing() && isActive(s) && s.resourceInstance == instance && r.deps.current(s)
	}
	defer func() {
		r.deps.lock()
		if s.resourceTask == task {
			s.resourceTask = nil
		}
		if current() && s.resourceError == "" && s.connectorError == "" && stamp == r.configurationStamp(s) {
			r.mu.Lock()
			r.applied[s] = stamp
			r.mu.Unlock()
		}
		r.notify(s)
		r.deps.unlock()
		close(task)
	}()
	for {
		r.deps.lock()
		if !(s.resourceWanted && current()) {
			r.deps.unlock()
			return
		}
		s.resourceWanted = false
		if r.deps.capabilities != nil {
			r.deps.unlock()
			r.deps.capabilities.Ready(ctx)
			r.deps.lock()
			if !current() {
				r.deps.unlock()
				return
			}
		}
		// 失败后保留的请求只在选择与目录都没动过时原样重试；用户改了开关就必须作废
		if s.resourcePending != nil && s.resourcePendingStamp != nil && *s.resourcePendingStamp != r.pendingStamp(s) {
			r.clearPending(s, true)
		}
		config := s.resourcePending
		var resolvedConnectors []map[string]any
		if config == nil {
			preferences := r.preferences(s).Clone()
			version := preferencesRevision(s)
			catalogVersion := r.library().Revision
			key := r.resolutionKey(preferences, s.resourceExpert, catalogVersion)
			r.mu.Lock()
			reusable := r.resolvedFor[s]
			r.mu.Unlock()
			expert := s.resourceExpert
			r.deps.unlock()
			var resolved *Resolved
			if reusable != nil && reusable.key == key {
				resolved = reusable.resolved
			} else {
				var err error
				resolved, err = r.library().ResolveConnectors(preferences, expert)
				if err != nil {
					resolved = &Resolved{Connectors: []map[string]any{}, Issues: []map[string]any{{"code": "resolution_failed", "blocking": true}}, Bindings: preferences.ConnectorBindings}
					r.mu.Lock()
					delete(r.resolvedFor, s)
					r.mu.Unlock()
				} else {
					blocking := false
					for _, issue := range resolved.Issues {
						if b, _ := issue["blocking"].(bool); b {
							blocking = true
						}
					}
					r.mu.Lock()
					if blocking {
						delete(r.resolvedFor, s)
					} else {
						r.resolvedFor[s] = &resolvedEntry{key: key, resolved: resolved}
					}
					r.mu.Unlock()
				}
			}
			r.deps.lock()
			if !current() {
				r.deps.unlock()
				return
			}
			if version != preferencesRevision(s) || catalogVersion != r.library().Revision {
				s.resourceWanted = true
				r.deps.unlock()
				continue
			}
			r.rememberConnections(s, resolved)
			prefs := r.preferences(s)
			config = r.decorate(r.library().Configuration(r.nextRevision(s), r.deps.apiKey(), s.resourceExpert, &prefs, resolved.Connectors), prefs, ScopeOf(s))
			resolvedConnectors = resolved.Connectors
		}
		_ = resolvedConnectors
		signature := fingerprint(config)
		if signature == s.resourceSignature && s.resourceError == "" && !retryRules {
			if r.deps.capabilities == nil {
				r.deps.unlock()
				continue
			}
			view := viewOf(s)
			supportsImages := r.deps.supportsImages(s)
			r.deps.unlock()
			if err := r.deps.capabilities.Commit(ctx, view, config, supportsImages); err != nil {
				r.deps.lock()
				if current() {
					s.resourceError = err.Error()
				}
				r.deps.unlock()
			}
			continue
		}
		retryRules = false
		s.resourcePending = config
		stampNow := r.pendingStamp(s)
		s.resourcePendingStamp = &stampNow
		if config.Revision > s.resourceAttempt {
			s.resourceAttempt = config.Revision
		}
		r.library().Retain(s.stored.ID, config, s.resourceExpert)
		view := viewOf(s)
		supportsImages := r.deps.supportsImages(s)
		r.deps.unlock()
		var err error
		if r.deps.capabilities != nil {
			err = r.deps.capabilities.Prepare(ctx, view, config, supportsImages)
		}
		if err == nil {
			err = r.deps.engine.UpdateResources(ctx, s.stored.ID, config)
		}
		if err == nil {
			r.deps.lock()
			if !current() {
				r.deps.unlock()
				return
			}
			if r.deps.capabilities != nil {
				r.deps.unlock()
				err = r.deps.capabilities.Commit(ctx, view, config, supportsImages)
				r.deps.lock()
				if !current() {
					r.deps.unlock()
					return
				}
			}
			if err == nil {
				r.accepted(s, config)
				s.resourceWanted = true // 复查请求在途期间的改动
				r.deps.unlock()
				snapshot, listErr := r.deps.engine.ListResources(ctx, s.stored.ID)
				r.deps.lock()
				if listErr == nil {
					r.accept(s, snapshot)
				}
				r.deps.unlock()
				continue
			}
			r.deps.unlock()
		}
		r.deps.lock()
		if !current() {
			r.deps.unlock()
			return
		}
		s.resourceError = err.Error()
		pending := s.resourcePending
		r.deps.unlock()
		if pending == nil {
			continue
		}
		snapshot, listErr := r.deps.engine.ListResources(ctx, s.stored.ID)
		r.deps.lock()
		if !current() {
			r.deps.unlock()
			return
		}
		if listErr == nil {
			if snapshot.Revision == pending.Revision {
				if r.deps.capabilities != nil {
					view := viewOf(s)
					supportsImages := r.deps.supportsImages(s)
					r.deps.unlock()
					commitErr := r.deps.capabilities.Commit(ctx, view, pending, supportsImages)
					r.deps.lock()
					if !current() {
						r.deps.unlock()
						return
					}
					if commitErr != nil {
						// 保留原样的请求，下一轮幂等重试
						r.deps.unlock()
						continue
					}
				}
				r.accepted(s, pending)
				s.resourceWanted = true
			} else {
				var rpcErr *engine.RPCError
				if errors.As(err, &rpcErr) && rpcErr.Code == -32602 {
					r.clearPending(s, true)
				}
			}
			r.accept(s, snapshot)
		}
		r.deps.unlock()
	}
}

// ---------- 生命周期钩子（锁内） ----------

func (r *Resources) onEngineExit(s *LiveSession) {
	r.mu.Lock()
	delete(r.applied, s)
	delete(r.resolvedFor, s)
	r.mu.Unlock()
	r.instanceSeq++
	s.resourceInstance = r.instanceSeq
	s.resourceSnapshot = nil
	s.resourceSignature = ""
	s.resourceAttempt = 0
	r.clearPending(s, false)
	r.library().Release(s.stored.ID)
	r.notify(s)
}

func (r *Resources) onClosing(s *LiveSession) {
	r.mu.Lock()
	delete(r.applied, s)
	delete(r.resolvedFor, s)
	r.mu.Unlock()
	r.instanceSeq++
	s.resourceInstance = r.instanceSeq
}

func (r *Resources) onClosed(s *LiveSession) {
	s.resourceSnapshot = nil
	s.resourceError = ""
	r.notify(s)
	if s.activating == nil {
		r.library().Release(s.stored.ID)
	}
}

// refreshState：引擎里的会话实例已确认存在时补查一次实际状态。调用时不持锁。
func (r *Resources) refreshState(ctx context.Context, s *LiveSession) (map[string]any, error) {
	r.deps.lock()
	active := isActive(s)
	r.deps.unlock()
	if active {
		snapshot, err := r.deps.engine.ListResources(ctx, s.stored.ID)
		r.deps.lock()
		if err == nil {
			r.accept(s, snapshot)
		}
		state := r.state(s)
		r.deps.unlock()
		return state, nil
	}
	r.deps.lock()
	defer r.deps.unlock()
	return r.state(s), nil
}

// change：会话内改资源选择，保存选择、热更新、返回最新状态。调用时不持锁。
func (r *Resources) change(ctx context.Context, s *LiveSession, change store.PreferenceChange) (map[string]any, error) {
	r.deps.lock()
	preferences, err := store.ChangeResourcePreferences(r.preferences(s), change)
	if err != nil {
		r.deps.unlock()
		return nil, err
	}
	if err := r.library().ValidateChange(change, s.resourceExpert); err != nil {
		r.deps.unlock()
		return nil, err
	}
	patch := store.StatePatch{"resourcePreferences": preferences, "resourcePreferencesRevision": preferencesRevision(s) + 1, "skillSelectionVersion": 2}
	if change.Kind == "skill_selection" {
		patch["skillSelectionNeedsReview"] = false
	}
	r.deps.writeState(s, patch)
	s.connectorError = ""
	r.notify(s)
	r.deps.unlock()
	r.queue(ctx, s)
	r.deps.lock()
	defer r.deps.unlock()
	return r.state(s), nil
}

// needsPreparation：没有服务端目录时不需要准备。
func (r *Resources) needsPreparation(s *LiveSession) bool { return false }

// prepareSkills：消息只等它自己的明确选择；没有服务端目录时立即返回。
func (r *Resources) prepareSkills(s *LiveSession) error {
	r.deps.lock()
	defer r.deps.unlock()
	r.preferences(s)
	if s.stored.SkillSelectionNeedsReview != nil && *s.stored.SkillSelectionNeedsReview {
		return errors.New("旧会话未记录技能选择，请在技能菜单确认本次使用的技能")
	}
	s.skillPreparationError = ""
	return nil
}

// invalidParams 是带原因码的参数错误（由管理器转成 JSON-RPC 错误）。
type invalidParams string

func (e invalidParams) Error() string { return string(e) }

var _ = time.Now
