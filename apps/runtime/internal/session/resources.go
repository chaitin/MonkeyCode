/**
 * [INPUT]: 依赖账号资源目录、引擎、能力与管理器的状态锁。
 * [OUTPUT]: 提供资源准备、激活、热更新和客户端资源快照；服务端专家补目录当前的多语言、头像与标签；超出模型上限的连接器工具列为 tool_name_unsupported。
 * [POS]: session 的资源协调器；创建时继承 creation.go 的总截止时间。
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
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	resourcesync "github.com/chaitin/MonkeyAI/runtime/internal/sync"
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
	// toolNameLimit 随模型协议变：换了模型，失败后保留的请求不能原样重试
	toolNameLimit int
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
	// toolNameLimit 是会话当前模型协议接受的工具名最大长度（锁内调用）
	toolNameLimit func(s *LiveSession) int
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
// 同步后的目录才能点出是哪个凭证，用户若已重新授权也能直接成功。
func needsCatalogSync(err error) bool {
	if _, stale := staleCatalog(err); stale {
		return true
	}
	var apiErr *controlplane.Error
	return errors.As(err, &apiErr) && apiErr.Status == 403 && apiErr.Code == "authorization_required"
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
			return "无权使用所选连接器或凭证（服务端返回 HTTP 403），请在工具菜单中重新选择或刷新配置"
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
	source := r.deps.resources
	if r.deps.modelsCatalog != nil {
		models, ready := r.deps.modelsCatalog()
		writeResourceCatalog(r.deps.profileDir, "models", models, ready)
	}
	writeResourceCatalog(r.deps.profileDir, "skills", r.skillCatalog(), source == nil || source.Ready("skills"))
	writeResourceCatalog(r.deps.profileDir, "experts", r.expertCatalog(), source == nil || source.Ready("experts"))
	writeResourceCatalog(r.deps.profileDir, "rules", r.ruleCatalog(), source == nil || source.RulesReady())
	writeResourceCatalog(r.deps.profileDir, "connectors", r.connectorCatalog(), source == nil || source.Ready("connectors"))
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
		if server.Connector == nil || len(server.DroppedTools) == 0 || server.ToolFilter == nil || len(server.ToolFilter.Whitelist) > 0 {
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
func (r *Resources) state(s *LiveSession) map[string]any {
	prefs := r.preferences(s)
	r.mu.Lock()
	_, preparing := r.skillTasks[s.stored.ID]
	r.mu.Unlock()
	out := map[string]any{"sessionId": s.stored.ID, "instance": s.resourceInstance, "snapshot": nil, "updating": s.resourceTask != nil || preparing, "preferences": prefs, "preferencesRevision": preferencesRevision(s)}
	if r.deps.resources != nil {
		ids := []string{}
		for _, id := range sortedKeys(prefs.Enabled) {
			if prefs.Enabled[id] && strings.HasPrefix(id, "skill/") {
				ids = append(ids, id)
			}
		}
		out["skillPreparations"] = r.deps.resources.SkillStates(ids)
	}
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
		// runtimeName 让客户端把快照里的引擎服务名对回连接器，目录还没同步下来时也认得出
		engineNames := map[string]string{}
		for name, key := range s.serverKeys {
			engineNames[key] = name
		}
		connectors := resourcesync.StripRawTools(s.connectors)
		for _, connector := range connectors {
			if id, _ := connector["id"].(string); id != "" {
				if name, ok := engineNames[store.ConnectorServerKey(id)]; ok {
					connector["runtimeName"] = name
				}
			}
		}
		out["connectors"] = connectors
		issues := append(append([]map[string]any{}, s.connectorIssues...), s.toolNameIssues...)
		if r.deps.local.McpError() != "" {
			issues = append(append([]map[string]any{}, issues...), map[string]any{"code": "local_mcp_unreadable", "blocking": false})
		}
		out["connectorIssues"] = issues
	} else if r.deps.local.McpError() != "" {
		out["connectorIssues"] = []map[string]any{{"code": "local_mcp_unreadable", "blocking": false}}
	}
	if expert := s.resourceExpert; expert != nil {
		summary := map[string]any{"id": expert.ID, "name": expert.Definition.Name, "description": expert.Definition.Description, "skills": expert.Skills, "ruleIds": expert.Definition.RuleIDs, "connectors": expert.Definition.Connectors, "scope": expert.Scope, "origin": expert.Origin}
		// 服务端专家的翻译、头像与标签取目录当前值：只用于展示，会话里的专家快照不变
		if expert.Server && r.deps.resources != nil {
			if current, ok := r.deps.resources.ServerExpert(expert.ID); ok {
				for key, value := range resourcesync.ExpertDisplay(current) {
					summary[key] = value
				}
				display := resourcesync.ExpertSkillDisplay(current)
				skills := []map[string]any{}
				for _, skill := range expert.Skills {
					item := map[string]any{"id": skill.ID, "name": skill.Name, "description": skill.Description}
					if skill.Invokable != nil {
						item["invokable"] = *skill.Invokable
					}
					for key, value := range display[skill.ID] {
						item[key] = value
					}
					skills = append(skills, item)
				}
				summary["skills"] = skills
			}
		}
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
		name := ""
		if r.deps.resources != nil {
			for _, connector := range r.deps.resources.Connectors() {
				if connector["id"] == issue["connector_id"] {
					name, _ = connector["name"].(string)
				}
			}
		}
		messages := map[string]string{"credential_selection_required": "请选择本会话使用的凭证", "authorization_required": "需要配置或重新授权凭证", "missing_connector": "所需工具已不可用", "tools_unavailable": "没有可用操作，请在设置中测试此凭证", "expert_unavailable": "专家依赖暂不可用", "resolution_failed": "连接或所选凭证已不可用，请在工具菜单中重新选择或刷新配置", "tool_name_unsupported": "工具名不被当前模型接受，请换用其他模型或联系管理员调整工具名"}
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
	s.serverKeys = map[string]string{}
	s.toolNameIssues = nil
	for _, server := range config.MCPConfig.Servers {
		key := server.PreferenceKey
		if key == "" {
			key = server.Name
		}
		s.serverKeys[server.Name] = key
		// 名字不被模型接受而没下发的工具，按引擎实际收到的配置提示，不按当前状态重算
		if server.Connector != nil && len(server.DroppedTools) > 0 {
			s.toolNameIssues = append(s.toolNameIssues, map[string]any{"connector_id": server.Connector.ID, "code": "tool_name_unsupported", "tools": server.DroppedTools, "blocking": false})
		}
	}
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
	// 工具名上限随模型协议变，换模型后要按新上限重算连接器白名单
	data, _ := json.Marshal([]any{[]any{stamp.preferences, stamp.catalog, stamp.capabilities}, r.deps.apiKey(), summary, stamp.toolNameLimit})
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func (r *Resources) pendingStamp(s *LiveSession) pendingStamp {
	stamp := pendingStamp{preferences: preferencesRevision(s), catalog: r.library().CurrentRevision()}
	if r.deps.capabilities != nil {
		stamp.capabilities = r.deps.capabilities.Revision()
	}
	if r.deps.toolNameLimit != nil {
		stamp.toolNameLimit = r.deps.toolNameLimit(s)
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

// ---------- 新建会话 ----------

// prepareNew 在管理器锁外调用：确定专家、初始选择并解析连接，登记一份准备期引用（成功后由调用方释放）。
// 解析被服务端 404 拒绝说明目录过期：立即同步一次、按新目录重新准备再试一次；仍失败给可读提示。失败时这里自己释放引用。
// limit 是新会话模型的工具名上限。
func (r *Resources) prepareNew(ctx context.Context, expertID string, changes []store.PreferenceChange, hasChanges bool, deadline time.Time, limit int) (*Prepared, error) {
	if r.deps.capabilities != nil {
		r.deps.capabilities.Ready(ctx)
	}
	prepared, err := r.bounded(ctx, deadline, func(ctx context.Context) (*Prepared, error) { return r.prepare(ctx, expertID, changes, hasChanges) })
	if err != nil {
		return nil, err
	}
	resolved, err := r.resolvePrepared(ctx, prepared, limit)
	if err == nil {
		return resolved, nil
	}
	r.library().Release(prepared.PreparationID)
	if _, stale := staleCatalog(err); !stale {
		return nil, err
	}
	if r.deps.syncCatalogs != nil {
		r.deps.syncCatalogs(ctx)
	}
	prepared, err = r.bounded(ctx, deadline, func(ctx context.Context) (*Prepared, error) { return r.prepare(ctx, expertID, changes, hasChanges) })
	if err != nil {
		return nil, err
	}
	resolved, err = r.resolvePrepared(ctx, prepared, limit)
	if err == nil {
		return resolved, nil
	}
	r.library().Release(prepared.PreparationID)
	status, stale := staleCatalog(err)
	if !stale {
		return nil, err
	}
	return nil, fmt.Errorf("所选资源已在服务端删除或变更（HTTP %d），请重新选择专家、技能、规则或工具凭证后再试", status)
}

// bounded：新建会话的准备没有调用方可取消，下载进度续期空闲计时，另有总截止时间，超时即中止下载等待。
func (r *Resources) bounded(parent context.Context, deadline time.Time, run func(ctx context.Context) (*Prepared, error)) (*Prepared, error) {
	ctx, cancel := context.WithCancelCause(parent)
	defer cancel(nil)
	timeout := errors.New("资源准备超时，请检查网络后重试")
	expire := func() { cancel(timeout) }
	idle := time.AfterFunc(preparationIdle, expire)
	remaining := time.Until(deadline)
	if remaining < 0 {
		remaining = 0
	}
	total := time.AfterFunc(remaining, expire)
	var unsubscribe func()
	if r.deps.resources != nil {
		unsubscribe = r.deps.resources.Packages().Subscribe(func(resourcesync.PackagesChanged) { idle.Reset(preparationIdle) })
	}
	defer func() {
		idle.Stop()
		total.Stop()
		if unsubscribe != nil {
			unsubscribe()
		}
	}()
	prepared, err := run(ctx)
	if err != nil && ctx.Err() != nil {
		return nil, context.Cause(ctx)
	}
	return prepared, err
}

// prepareExpert：新建前确认服务端专家（选模型需要它的清单），与 prepareNew 共用同一个截止时间。
func (r *Resources) prepareExpert(ctx context.Context, expertID string, deadline time.Time) error {
	if r.deps.resources == nil {
		return nil
	}
	_, err := r.bounded(ctx, deadline, func(ctx context.Context) (*Prepared, error) { return nil, r.deps.resources.EnsureExpert(ctx, expertID) })
	return err
}

// serverExpertModel 是服务端专家清单里的默认模型；没有时为空。
func (r *Resources) serverExpertModel(expertID string) string {
	if r.deps.resources == nil {
		return ""
	}
	for _, expert := range r.deps.resources.ServerExperts() {
		if expert.ID == expertID && expert.Manifest != nil && expert.Manifest.DefaultModelID != nil {
			return *expert.Manifest.DefaultModelID
		}
	}
	return ""
}

// isServerExpert 判断专家是不是账号目录里的。
func (r *Resources) isServerExpert(expertID string) bool {
	if r.deps.resources == nil {
		return false
	}
	for _, expert := range r.deps.resources.ServerExperts() {
		if expert.ID == expertID {
			return true
		}
	}
	return false
}

func hasRemoteSkill(id string) bool { return strings.HasPrefix(id, "skill/server/") }

func (r *Resources) prepare(ctx context.Context, expertID string, changes []store.PreferenceChange, hasChanges bool) (*Prepared, error) {
	source := r.deps.resources
	needsSkills := false
	for id, enabled := range r.deps.local.ResourcePreferences().Enabled {
		if enabled && hasRemoteSkill(id) {
			needsSkills = true
		}
	}
	for _, change := range changes {
		if change.Kind == "resource" && change.Enabled != nil && *change.Enabled && hasRemoteSkill(change.ID) {
			needsSkills = true
		}
		if change.Kind == "skill_selection" {
			for _, id := range change.IDs {
				if hasRemoteSkill(id) {
					needsSkills = true
				}
			}
		}
	}
	if needsSkills && source != nil && !source.Ready("skills") {
		source.Refresh(ctx, "skills")
	}
	if ctx.Err() != nil {
		return nil, context.Cause(ctx)
	}
	defaults := r.library().CapturePreferences(nil)
	defaults.Enabled = map[string]bool{}
	if changed, err := r.prepareSelected(ctx, defaults, expertID, nil); err != nil {
		return nil, err
	} else if changed {
		r.RefreshCatalogs()
	}
	expert, err := r.library().Expert(expertID)
	if err != nil {
		return nil, err
	}
	preferences := r.library().CapturePreferences(expert)
	// 新对话默认启用的技能可能已被删除或取消分享；设置页已看不到它，无法再关掉，这里跳过而不是让新建失败
	if source != nil && source.Ready("skills") {
		visible := map[string]bool{}
		for _, skill := range source.ServerSkills() {
			visible["skill/server/"+skill.ID] = true
		}
		for id := range preferences.Enabled {
			if hasRemoteSkill(id) && !visible[id] {
				delete(preferences.Enabled, id)
				r.deps.log("[session/new] skip unavailable default skill " + id)
			}
		}
	}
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
	if changed, err := r.prepareSelected(ctx, preferences, expertID, nil); err != nil {
		return nil, err
	} else if changed {
		r.RefreshCatalogs()
	}
	preparationID := "create-" + uuid.NewString()
	r.library().Retain(preparationID, r.library().Configuration(1, r.deps.apiKey(), expert, &preferences, nil, 0), expert)
	return &Prepared{Expert: expert, Preferences: preferences, PreparationID: preparationID}, nil
}

// skillPreparationFailure 是某个技能准备失败的原因；界面按技能展示。
type skillPreparationFailure struct {
	resourceID string
	name       string
	cause      error
	removed    bool
	expert     string
}

func (e *skillPreparationFailure) Error() string {
	if e.expert != "" {
		return fmt.Sprintf("专家「%s」依赖的技能「%s」暂时无法加载：%s", e.expert, e.name, e.cause.Error())
	}
	return fmt.Sprintf("技能「%s」暂时无法加载：%s", e.name, e.cause.Error())
}

// prepareSelected 准备选择里的服务端技能与专家依赖；返回编目是否要刷新。
func (r *Resources) prepareSelected(ctx context.Context, preferences store.ResourcePreferences, expertID string, onProgress func()) (bool, error) {
	source := r.deps.resources
	if source == nil {
		return false, nil
	}
	changed := false
	type previousSkill struct {
		path, version string
		enabled       bool
	}
	previous := map[string]previousSkill{}
	for _, skill := range r.library().Snapshot().Skills {
		previous[skill.ID] = previousSkill{path: skill.Path, version: skill.Version, enabled: skill.Enabled}
	}
	if ctx.Err() != nil {
		return false, context.Cause(ctx)
	}
	selected := map[string]bool{}
	var order []string
	for _, id := range sortedKeys(preferences.Enabled) {
		if preferences.Enabled[id] && hasRemoteSkill(id) {
			skillID := strings.TrimPrefix(id, "skill/server/")
			if !selected[skillID] {
				selected[skillID] = true
				order = append(order, skillID)
			}
		}
	}
	if onProgress != nil {
		type progressEntry struct {
			bytes int64
			phase int
		}
		progress := map[string]progressEntry{}
		var progressMu sync.Mutex
		unsubscribe := source.Packages().Subscribe(func(notification resourcesync.PackagesChanged) {
			var dependencies []resourcesync.AgentSkill
			if expertID != "" {
				for _, expert := range source.ServerExperts() {
					if expert.ID == expertID && expert.Manifest != nil {
						dependencies = expert.Manifest.Skills
					}
				}
			}
			progressMu.Lock()
			defer progressMu.Unlock()
			for _, item := range notification.Items {
				id := strings.TrimPrefix(item.ResourceID, "skill/server/")
				relevant := false
				if hasRemoteSkill(item.ResourceID) {
					relevant = selected[id]
					for _, skill := range dependencies {
						if skill.ID == id {
							relevant = true
						}
					}
				}
				if expertID != "" && strings.HasPrefix(item.ResourceID, "expert/"+expertID+"/") {
					relevant = true
				}
				if !relevant {
					continue
				}
				key := item.ResourceID + "/" + item.PackageVersion
				old := progress[key]
				bytes := old.bytes
				if item.DownloadedBytes != nil && *item.DownloadedBytes > bytes {
					bytes = *item.DownloadedBytes
				}
				phase := old.phase
				switch item.Status {
				case "ready":
					if phase < 2 {
						phase = 2
					}
				case "verifying":
					if phase < 1 {
						phase = 1
					}
				}
				progress[key] = progressEntry{bytes: bytes, phase: phase}
				if bytes > old.bytes || phase > old.phase {
					onProgress()
				}
			}
		})
		defer unsubscribe()
	}
	if len(selected) > 0 && !source.Ready("skills") {
		source.Refresh(ctx, "skills")
		if ctx.Err() != nil {
			return false, context.Cause(ctx)
		}
		if !source.Ready("skills") {
			return false, errors.New("skills_directory_unavailable")
		}
		if onProgress != nil {
			onProgress()
		}
	}
	expertDependencies := map[string]string{}
	if expertID != "" {
		var local *ExpertDefinition
		localExperts, _ := LocalExperts(r.deps.profileDir)
		for i := range localExperts {
			if localExperts[i].ID == expertID {
				local = &localExperts[i]
			}
		}
		if local != nil {
			for _, id := range local.SkillIDs {
				if !hasRemoteSkill(id) {
					continue
				}
				skillID := strings.TrimPrefix(id, "skill/server/")
				if !selected[skillID] {
					expertDependencies[skillID] = local.Name
					selected[skillID] = true
					order = append(order, skillID)
				}
			}
		} else if !r.library().IsCapabilityExpert(expertID) {
			compiled := false
			for _, expert := range r.library().Snapshot().Experts {
				if expert.ID == expertID && expert.Enabled && expert.Error == "" {
					compiled = true
				}
			}
			changed = !source.ExpertPrepared(expertID) || !compiled
			if err := source.EnsureExpert(ctx, expertID); err != nil {
				return false, err
			}
		}
	}
	failures := make([]error, len(order))
	var wg sync.WaitGroup
	for index, id := range order {
		wg.Add(1)
		go func(index int, id string) {
			defer wg.Done()
			if err := source.EnsureSkill(ctx, id, 1); err != nil {
				if ctx.Err() != nil {
					failures[index] = context.Cause(ctx)
					return
				}
				// 历史选择可能不在内存目录里；EnsureSkill 失败前会刷新目录，名字要在这之后才查得到
				name := source.SkillName(id)
				if name == "" && expertID != "" {
					name = r.library().ExpertSkillName(expertID, "skill/server/"+id)
				}
				if name == "" {
					name = id
				}
				failures[index] = &skillPreparationFailure{resourceID: "skill/server/" + id, name: name, cause: err, removed: source.SkillsConfirmed() && !source.SkillListed(id), expert: expertDependencies[id]}
			}
		}(index, id)
	}
	wg.Wait()
	for _, err := range failures {
		if err != nil {
			return false, err
		}
	}
	if ctx.Err() != nil {
		return false, context.Cause(ctx)
	}
	for _, skill := range source.ServerSkills() {
		if !selected[skill.ID] {
			continue
		}
		old, had := previous["skill/server/"+skill.ID]
		if !had || !old.enabled || skill.PackageDir == nil || old.path != *skill.PackageDir || old.version != skill.Version {
			changed = true
		}
	}
	return changed, nil
}

func (r *Resources) resolvePrepared(ctx context.Context, prepared *Prepared, limit int) (*Prepared, error) {
	catalog := r.library().CurrentRevision()
	resolved, err := r.library().ResolveConnectors(ctx, prepared.Preferences, prepared.Expert)
	if err != nil {
		return nil, err
	}
	if problem := r.connectorProblem(resolved.Issues); problem != "" {
		return nil, errors.New(problem)
	}
	bound := prepared.Preferences.Clone()
	bound.ConnectorBindings = resolved.Bindings
	resolution := r.resolutionKey(bound, prepared.Expert, catalog)
	if r.deps.capabilities != nil {
		r.deps.capabilities.Ready(ctx)
	}
	// 能力在会话拿到 ID 和工作目录之后再装（NewSession），这里只是账号资源
	config := r.library().Configuration(1, r.deps.apiKey(), prepared.Expert, &bound, resolved.Connectors, limit)
	if problem := r.nameProblem(config, prepared.Expert); problem != "" {
		return nil, errors.New(problem)
	}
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
	r.sent(s, config)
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
	// 会话 id 在锁内取一次，整个函数都用它：下面几次放锁去调引擎、能力，会话记录可能正被别的请求（取消、改状态）改写
	id := s.stored.ID
	// 先认专家再读选择：读选择时要用专家依赖的连接器 ID 迁移旧版的选择
	expert, err := r.library().Expert(s.stored.ExpertID)
	if err != nil {
		r.deps.unlock()
		return nil, err
	}
	s.resourceExpert = expert
	preferences := r.preferences(s)
	baseRevision := int64(0)
	if s.stored.ResourceRevision != nil {
		baseRevision = *s.stored.ResourceRevision
	}
	r.library().Retain(id, r.library().Configuration(baseRevision+1, r.deps.apiKey(), expert, &preferences, nil, 0), expert)
	catalog := r.library().CurrentRevision()
	r.deps.unlock()
	resolved, err := r.library().ResolveConnectors(ctx, preferences, expert)
	if err != nil && needsCatalogSync(err) && r.deps.syncCatalogs != nil {
		// 目录过期或凭证失效：同步后按新目录再试一次，别急着把会话标成连接不可用
		r.deps.log(fmt.Sprintf("session %s: connector resolution rejected by the server (%v); syncing catalogs before retrying", id, err))
		r.deps.syncCatalogs(ctx)
		r.deps.lock()
		if r.deps.closing() || !r.deps.current(s) {
			r.deps.unlock()
			r.library().Release(id)
			return nil, errors.New("Session closed during activation")
		}
		if expert, err = r.library().Expert(s.stored.ExpertID); err != nil {
			r.deps.unlock()
			r.library().Release(id)
			return nil, err
		}
		s.resourceExpert = expert
		preferences = r.preferences(s)
		r.library().Retain(id, r.library().Configuration(baseRevision+1, r.deps.apiKey(), expert, &preferences, nil, 0), expert)
		catalog = r.library().CurrentRevision()
		r.deps.unlock()
		resolved, err = r.library().ResolveConnectors(ctx, preferences, expert)
	}
	if err != nil {
		r.library().Release(id)
		r.deps.log(fmt.Sprintf("session %s: connector resolution failed: %v", id, err))
		unauthorized := r.library().UnauthorizedBindings(preferences)
		r.deps.lock()
		s.connectorError = connectorResolutionMessage(err, unauthorized)
		s.connectorIssues = []map[string]any{{"code": "resolution_failed", "blocking": true}}
		s.hasConnectors = true
		r.notify(s)
		r.deps.unlock()
		return nil, errors.New(s.connectorError)
	}
	r.deps.lock()
	if r.deps.closing() || !r.deps.current(s) {
		r.deps.unlock()
		r.library().Release(id)
		return nil, errors.New("Session closed during activation")
	}
	r.rememberConnections(s, resolved)
	if s.connectorError != "" {
		problem := s.connectorError
		r.deps.unlock()
		r.library().Release(id)
		return nil, errors.New(problem)
	}
	baseRevision = 0
	if s.stored.ResourceRevision != nil {
		baseRevision = *s.stored.ResourceRevision
	}
	resourceConfig := r.decorate(r.library().Configuration(baseRevision+1, r.deps.apiKey(), expert, &preferences, resolved.Connectors, configuration.ModelConfig.ToolNameLimit()), preferences, ScopeOf(s))
	if problem := r.nameProblem(resourceConfig, expert); problem != "" {
		s.connectorError = problem
		r.notify(s)
		r.deps.unlock()
		r.library().Release(id)
		return nil, errors.New(problem)
	}
	r.instanceSeq++
	instance := r.instanceSeq
	s.resourceInstance = instance
	s.resourceSnapshot = nil
	// 激活按 meta 里已生效的 revision 起算，之前那个引擎实例上发过的尝试不再计入
	s.resourceAttempt = 0
	r.clearPending(s, false)
	r.library().Retain(id, resourceConfig, expert)
	view := viewOf(s)
	supportsImages := configuration.ModelConfig.SupportsImages != nil && *configuration.ModelConfig.SupportsImages
	params := engine.CreateSessionParams{Cwd: s.stored.Cwd, Resume: id, PermissionMode: s.stored.Mode, Model: configuration.Model, ModelConfig: configuration.ModelConfig, ExpertID: s.stored.ExpertID, ResourceConfig: resourceConfig, PreloadTools: r.preloadTools(resourceConfig, view.scope())}
	r.deps.unlock()
	if r.deps.capabilities != nil {
		if err := r.deps.capabilities.Prepare(ctx, view, resourceConfig, supportsImages); err != nil {
			r.library().Release(id)
			return nil, err
		}
	}
	created, err := r.deps.engine.CreateSession(ctx, params)
	if err != nil && engine.IsStrayInstance(err) {
		// 引擎里有一个运行时不知道的实例。运行时的记录才是权威：销毁它重来
		r.deps.log("session " + id + ": engine holds an instance the runtime does not track; destroying it before resuming")
		_ = r.deps.engine.DestroySession(ctx, id)
		created, err = r.deps.engine.CreateSession(ctx, params)
	}
	if err != nil {
		r.library().Release(id)
		return nil, err
	}
	r.deps.lock()
	if r.deps.closing() || !r.deps.current(s) || s.resourceInstance != instance {
		r.deps.unlock()
		_ = r.deps.engine.DestroySession(ctx, created.SessionID)
		r.library().Release(id)
		return nil, errors.New("Session closed during activation")
	}
	setPhase(s, PhaseReady, r.deps.log)
	s.capabilitySupportsImages = boolPtr(configuration.ModelConfig.SupportsImages != nil && *configuration.ModelConfig.SupportsImages)
	s.toolNameLimit = intPtr(configuration.ModelConfig.ToolNameLimit())
	s.resourceExpert = expert
	s.resourceError = ""
	r.sent(s, resourceConfig)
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
			r.library().Release(id)
			return nil, err
		}
	}
	r.queue(ctx, s)
	r.deps.lock()
	defer r.deps.unlock()
	if r.deps.closing() || !r.deps.current(s) || s.resourceInstance != instance {
		r.library().Release(id)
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
	syncedCatalogs := false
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
			catalogVersion := r.library().CurrentRevision()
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
				resolved, err = r.library().ResolveConnectors(ctx, preferences, expert)
				if err != nil {
					r.deps.log(fmt.Sprintf("session %s: connector resolution failed: %v", s.stored.ID, err))
					r.mu.Lock()
					delete(r.resolvedFor, s)
					r.mu.Unlock()
					if needsCatalogSync(err) && !syncedCatalogs && r.deps.syncCatalogs != nil {
						// 目录过期或凭证失效：同步一次后按新目录重新解析；只同步一次，免得服务端持续拒绝时空转
						syncedCatalogs = true
						r.deps.syncCatalogs(ctx)
						r.deps.lock()
						if current() {
							s.resourceWanted = true
						}
						r.deps.unlock()
						continue
					}
					resolved = &Resolved{Connectors: []map[string]any{}, Issues: []map[string]any{{"code": "resolution_failed", "blocking": true}}, Bindings: preferences.ConnectorBindings, Problem: connectorResolutionMessage(err, r.library().UnauthorizedBindings(preferences))}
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
			if version != preferencesRevision(s) || catalogVersion != r.library().CurrentRevision() {
				s.resourceWanted = true
				r.deps.unlock()
				continue
			}
			r.rememberConnections(s, resolved)
			prefs := r.preferences(s)
			config = r.decorate(r.library().Configuration(r.nextRevision(s), r.deps.apiKey(), s.resourceExpert, &prefs, resolved.Connectors, r.deps.toolNameLimit(s)), prefs, ScopeOf(s))
			// 专家必需的连接器一个工具都下发不了：照常下发（服务已停用），拦住发送并说明原因
			if problem := r.nameProblem(config, s.resourceExpert); problem != "" && s.connectorError == "" {
				s.connectorError = problem
			}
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
	s.serverKeys = nil
	s.toolNameIssues = nil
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
	failed := s.skillPreparationError != ""
	r.deps.unlock()
	if failed {
		if err := r.prepareSkills(ctx, s); err == nil {
			r.queue(ctx, s)
		}
	}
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
	skillChange := change.Kind == "skill_selection" || (change.Kind == "resource" && strings.HasPrefix(change.ID, "skill/"))
	if skillChange && r.deps.resources != nil && !r.deps.resources.Ready("skills") {
		r.deps.resources.Refresh(ctx, "skills")
	}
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
	if skillChange {
		r.mu.Lock()
		if task := r.skillTasks[s.stored.ID]; task != nil {
			task.cancel(errors.New("skill selection changed"))
		}
		r.mu.Unlock()
		r.deps.unlock()
		go func() {
			if err := r.prepareSkills(context.Background(), s); err == nil {
				r.queue(context.Background(), s)
			} else {
				r.deps.lock()
				r.notify(s)
				r.deps.unlock()
			}
		}()
		if change.Kind == "resource" && change.Enabled != nil && !*change.Enabled {
			r.queue(ctx, s)
		}
		r.deps.lock()
		r.notify(s)
		defer r.deps.unlock()
		return r.state(s), nil
	}
	r.notify(s)
	r.deps.unlock()
	r.queue(ctx, s)
	r.deps.lock()
	defer r.deps.unlock()
	return r.state(s), nil
}

// preparationExpert：活动会话保留专家快照；恢复时按当前目录版本匹配专家及依赖索引（锁内）。
func (r *Resources) preparationExpert(s *LiveSession) string {
	if isActive(s) && s.resourceExpert != nil {
		return ""
	}
	return s.stored.ExpertID
}

// needsPreparation：已准备且已发布到资源目录的同一版本，不必为下一条消息重新排队（锁内）。
func (r *Resources) needsPreparation(s *LiveSession) bool {
	r.mu.Lock()
	_, preparing := r.skillTasks[s.stored.ID]
	r.mu.Unlock()
	if preparing {
		return true
	}
	source := r.deps.resources
	if source == nil {
		return false
	}
	preferences := r.preferences(s)
	selected := map[string]bool{}
	for id, enabled := range preferences.Enabled {
		if enabled {
			selected[id] = true
		}
	}
	snapshot := r.library().Snapshot()
	if expertID := r.preparationExpert(s); expertID != "" {
		var expert *CompiledExpert
		for i := range snapshot.Experts {
			if snapshot.Experts[i].ID == expertID {
				expert = &snapshot.Experts[i]
			}
		}
		if expert == nil || !expert.Enabled || expert.Error != "" {
			return true
		}
		if expert.Server {
			if !source.ExpertPrepared(expertID) {
				return true
			}
		} else {
			for _, id := range expert.Definition.SkillIDs {
				selected[id] = true
			}
		}
	}
	prepared := map[string]*CompiledSkill{}
	for i := range snapshot.Skills {
		prepared[snapshot.Skills[i].ID] = &snapshot.Skills[i]
	}
	for id := range selected {
		if !hasRemoteSkill(id) {
			continue
		}
		skill := prepared[id]
		if skill == nil || !skill.Enabled || skill.Error != "" {
			return true
		}
		if !source.SkillPrepared(strings.TrimPrefix(id, "skill/server/"), &resourcesync.PreparedPackage{Path: skill.Path, Version: skill.Version}) {
			return true
		}
	}
	return false
}

// prepareSkills：消息只等它自己的明确选择，浏览从不调用。调用时不持锁。
func (r *Resources) prepareSkills(ctx context.Context, s *LiveSession) error {
	if ctx.Err() != nil {
		return context.Cause(ctx)
	}
	r.deps.lock()
	r.preferences(s)
	if s.stored.SkillSelectionNeedsReview != nil && *s.stored.SkillSelectionNeedsReview {
		r.deps.unlock()
		return errors.New("旧会话未记录技能选择，请在技能菜单确认本次使用的技能")
	}
	if !r.needsPreparation(s) {
		s.skillPreparationError = ""
		r.deps.unlock()
		return nil
	}
	version := preferencesRevision(s)
	s.skillPreparationError = ""
	r.deps.unlock()
	r.mu.Lock()
	pending := r.skillTasks[s.stored.ID]
	if pending == nil || pending.version != version || pending.isCancelled() {
		if pending != nil {
			pending.cancel(errors.New("superseded"))
		}
		taskCtx, cancel := context.WithCancelCause(context.Background())
		task := &skillTask{version: version, ctx: taskCtx, cancel: cancel, done: make(chan struct{})}
		r.skillTasks[s.stored.ID] = task
		pending = task
		r.mu.Unlock()
		go r.runSkillTask(taskCtx, s, task)
	} else {
		r.mu.Unlock()
	}
	select {
	case <-pending.done:
		return pending.err
	case <-ctx.Done():
		pending.cancel(context.Cause(ctx))
		return context.Cause(ctx)
	}
}

// isCancelled：任务被取消（可能还没收尾）或已结束，都不再复用。
func (t *skillTask) isCancelled() bool {
	select {
	case <-t.done:
		return true
	default:
		return t.ctx.Err() != nil
	}
}

// runSkillTask 跑一次技能准备：老会话可能留着很多技能，它们自己的下载进度续期空闲预算，另有总截止时间。
func (r *Resources) runSkillTask(ctx context.Context, s *LiveSession, task *skillTask) {
	timeout := errors.New("会话资源准备超时，请重试或在技能菜单检查本次选择")
	expire := func() { task.cancel(timeout) }
	idle := time.AfterFunc(preparationIdle, expire)
	deadline := time.AfterFunc(5*time.Minute, expire)
	progress := func() {
		if ctx.Err() == nil {
			idle.Reset(preparationIdle)
		}
	}
	defer func() {
		idle.Stop()
		deadline.Stop()
	}()
	// 选择里有目录已确认删除的技能时先移出，版本随之前进；目录没同步成功则保留选择
	prune := func(verify bool) {
		if r.removeMissingSkills(ctx, s, verify) {
			r.deps.lock()
			r.mu.Lock()
			task.version = preferencesRevision(s)
			r.mu.Unlock()
			r.deps.unlock()
		}
	}
	run := func() (bool, error) {
		prune(true)
		r.deps.lock()
		preferences := r.preferences(s)
		expertID := r.preparationExpert(s)
		r.deps.unlock()
		changed, err := r.prepareSelected(ctx, preferences, expertID, progress)
		if err == nil {
			return changed, nil
		}
		// 下载时才发现被删（目录已在 EnsureSkill 里重新同步）：移出后再准备一次
		var failure *skillPreparationFailure
		if !errors.As(err, &failure) || !failure.removed {
			return false, err
		}
		r.deps.log(fmt.Sprintf("session %s: skill preparation failed (%s): %v", s.stored.ID, failure.resourceID, failure.cause))
		before := task.version
		prune(false)
		if task.version == before {
			return false, err
		}
		r.deps.lock()
		preferences = r.preferences(s)
		expertID = r.preparationExpert(s)
		r.deps.unlock()
		return r.prepareSelected(ctx, preferences, expertID, progress)
	}
	changed, err := run()
	if err == nil && ctx.Err() != nil {
		err = context.Cause(ctx)
	}
	if err == nil {
		r.deps.lock()
		current := r.deps.current(s) && !r.deps.closing()
		r.deps.unlock()
		if current && changed {
			r.RefreshCatalogs()
			r.deps.broadcast("_monkeyai/config/changed", map[string]any{})
		}
	} else {
		r.deps.lock()
		if (ctx.Err() == nil || errors.Is(err, timeout)) && r.deps.current(s) && task.version == preferencesRevision(s) {
			var failure *skillPreparationFailure
			isSkill := errors.As(err, &failure)
			detail := err.Error()
			if isSkill {
				detail = failure.cause.Error()
				r.deps.log(fmt.Sprintf("session %s: resource preparation failed (%s): %s", s.stored.ID, failure.resourceID, detail))
			} else {
				r.deps.log(fmt.Sprintf("session %s: resource preparation failed: %s", s.stored.ID, detail))
			}
			switch {
			case errors.Is(err, timeout):
				s.skillPreparationError = timeout.Error()
			case isSkill:
				s.skillPreparationError = failure.Error()
			case err.Error() == "skills_directory_unavailable":
				s.skillPreparationError = "技能列表暂时无法加载，请检查网络连接后重试"
			default:
				s.skillPreparationError = "对话资源暂时无法加载，请重试"
			}
			err = errors.New(s.skillPreparationError)
		}
		r.deps.unlock()
		task.cancel(err)
	}
	task.err = err
	r.mu.Lock()
	if r.skillTasks[s.stored.ID] == task {
		delete(r.skillTasks, s.stored.ID)
	}
	r.mu.Unlock()
	close(task.done)
	r.deps.lock()
	r.notify(s)
	r.deps.unlock()
}

// removeMissingSkills 把目录已确认不再列出的服务端技能移出会话选择。只剩一个 ID 的选择无法让用户自己识别和取消，
// 所以自动清除；但只认同步成功的目录：verify 时先重新拉一次，拉取失败（网络或服务端问题）就保留选择。
func (r *Resources) removeMissingSkills(ctx context.Context, s *LiveSession, verify bool) bool {
	source := r.deps.resources
	if source == nil {
		return false
	}
	missing := func() []string {
		r.deps.lock()
		defer r.deps.unlock()
		var out []string
		if s.stored.ResourcePreferences == nil {
			return out
		}
		for _, id := range sortedKeys(s.stored.ResourcePreferences.Enabled) {
			if hasRemoteSkill(id) && !source.SkillListed(strings.TrimPrefix(id, "skill/server/")) {
				out = append(out, id)
			}
		}
		return out
	}
	if len(missing()) == 0 {
		return false
	}
	if verify {
		source.Refresh(ctx, "skills")
		if ctx.Err() != nil {
			return false
		}
	}
	removed := missing()
	r.deps.lock()
	defer r.deps.unlock()
	if !source.SkillsConfirmed() || len(removed) == 0 || !r.deps.current(s) || r.deps.closing() {
		return false
	}
	preferences := r.preferences(s)
	next := preferences.Clone()
	for _, id := range removed {
		delete(next.Enabled, id)
	}
	r.deps.writeState(s, store.StatePatch{"resourcePreferences": next, "resourcePreferencesRevision": preferencesRevision(s) + 1})
	r.deps.log(fmt.Sprintf("session %s: removed skills no longer in the directory: %s", s.stored.ID, strings.Join(removed, ", ")))
	// 只有启用中的选择会影响对话，值得告诉用户；关着的残留静默清理
	noticed := []map[string]any{}
	for _, id := range removed {
		if preferences.Enabled[id] {
			var name any
			if found := source.SkillName(strings.TrimPrefix(id, "skill/server/")); found != "" {
				name = found
			}
			noticed = append(noticed, map[string]any{"id": id, "name": name})
		}
	}
	if len(noticed) > 0 {
		s.removedSkills = map[string]any{"notice": uuid.NewString(), "at": time.Now().UnixMilli(), "skills": noticed}
	}
	return true
}

// invalidParams 是带原因码的参数错误（由管理器转成 JSON-RPC 错误）。
type invalidParams string

func (e invalidParams) Error() string { return string(e) }

var _ = time.Now
