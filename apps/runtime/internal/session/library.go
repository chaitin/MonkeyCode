/**
 * [INPUT]: 依赖账号资源目录、本机偏好、能力专家清单和各职责文件提供的资源编译与生命周期能力。
 * [OUTPUT]: 提供资源库、目录快照、专家查找、共用的规则投影和引擎服务名；普通规则默认关闭，保留显式选择与专家引用。
 * 查找失败时附上专家 ID，调用方可用 ErrExpertUnavailable 识别原因。
 * [POS]: session 的资源编目入口；包读写与编译交给 library_packages，连接器解析交给 library_connectors，引擎配置交给 library_configuration，选择校验、规则落盘和版本回收沿用各自入口。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package session

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	resourcesync "github.com/chaitin/MonkeyAI/runtime/internal/sync"
)

// ConversationRule 是会话里可选的一条规则。
type ConversationRule struct {
	ID            string `json:"id"`
	ReferenceID   string `json:"referenceId"`
	Name          string `json:"name"`
	Content       string `json:"content"`
	OwnershipType string `json:"ownership_type,omitempty"`
	User          any    `json:"user,omitempty"`
	Revision      *int64 `json:"revision,omitempty"`
	Scope         string `json:"scope,omitempty"`
	Origin        string `json:"origin,omitempty"`
	Source        string `json:"source"`
	Required      bool   `json:"required"`
	// 服务端规则的多语言展示文本；规则没有基础说明，只有翻译
	NameI18n        controlplane.Localized `json:"name_i18n,omitempty"`
	DescriptionI18n controlplane.Localized `json:"description_i18n,omitempty"`
}

// CompiledSkill 是引擎可读的一个技能包。
type CompiledSkill struct {
	ID          string `json:"id"`
	Path        string `json:"-"`
	Version     string `json:"version"`
	Enabled     bool   `json:"enabled"`
	Scope       string `json:"scope,omitempty"`
	Origin      string `json:"origin,omitempty"`
	Name        string `json:"name"`
	Description string `json:"description"`
	CommandName string `json:"commandName,omitempty"`
	Invokable   *bool  `json:"invokable,omitempty"`
	Error       string `json:"error,omitempty"`
	// 服务端技能的归属
	OwnershipType string `json:"ownership_type,omitempty"`
	User          any    `json:"user,omitempty"`
	SharedUsers   any    `json:"shared_users,omitempty"`
	SharedGroups  any    `json:"shared_groups,omitempty"`
	Revision      any    `json:"revision,omitempty"`
	// 服务端技能的多语言展示文本
	NameI18n        controlplane.Localized `json:"name_i18n,omitempty"`
	DescriptionI18n controlplane.Localized `json:"description_i18n,omitempty"`
}

// ConnectorDependency 是专家对连接器的依赖。
type ConnectorDependency struct {
	ConnectorID   string   `json:"connector_id"`
	Required      bool     `json:"required"`
	ToolAllowlist []string `json:"tool_allowlist"`
	ToolDenylist  []string `json:"tool_denylist"`
}

// ExpertDefinition 是专家的编写数据（LocalExpertDefinition）。
type ExpertDefinition struct {
	KnowledgeBaseIDs []string               `json:"knowledge_base_ids,omitempty"`
	ID               string                 `json:"id"`
	Name             string                 `json:"name"`
	Description      string                 `json:"description"`
	NameI18n         controlplane.Localized `json:"name_i18n,omitempty"`
	DescriptionI18n  controlplane.Localized `json:"description_i18n,omitempty"`
	Category         string                 `json:"category,omitempty"`
	Tags             []string               `json:"tags,omitempty"`
	Prompt           string                 `json:"prompt"`
	DefaultModel     string                 `json:"default_model"`
	BuiltinTools     store.ToolFilter       `json:"builtin_tools"`
	SkillIDs         []string               `json:"skill_ids"`
	RuleIDs          []string               `json:"rule_ids"`
	Connectors       []ConnectorDependency  `json:"connectors"`
}

// ExpertSkill 是专家摘要里的一个技能。
type ExpertSkill struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Description string `json:"description"`
	Invokable   *bool  `json:"invokable,omitempty"`
}

// CompiledExpert 是编好包的专家。
type CompiledExpert struct {
	ID            string
	Path          string
	Version       string
	Enabled       bool
	Scope         string
	Origin        string
	OwnershipType string
	User          any
	SharedUsers   any
	SharedGroups  any
	Definition    ExpertDefinition
	Skills        []ExpertSkill
	BundleRules   []BundleRule `json:"-"`
	Server        bool
	Capability    string
	Error         string
}

// ResourceSource 是账号资源目录（ResourceSync）里资源库要读的部分；没有账号时为 nil。
type ResourceSource interface {
	UserID() string
	Ready(kind string) bool
	RulesReady() bool
	Connectors() []map[string]any
	Resolve(ctx context.Context, input map[string]any) (*resourcesync.ExpertManifest, error)
	ServerRules() []resourcesync.ServerRule
	ServerSkills() []resourcesync.ServerSkill
	ServerExperts() []resourcesync.ServerExpert
	ExpertSkillPackages() []resourcesync.ExpertPackage
	SkillPrepared(id string, expected *resourcesync.PreparedPackage) bool
	PackagePaths() []string
	RetiredPackagePaths() []string
	ForgetPackages(paths []string)
	CanPrunePackages() bool
}

type cachedExpert struct {
	Key     string        `json:"key"`
	Version string        `json:"version"`
	Skills  []ExpertSkill `json:"skills"`
}

type lease struct {
	paths  map[string]bool
	config *engine.ResourceConfig
}

// Library 是本机资源库。
type Library struct {
	mu                    sync.Mutex
	Revision              int64
	contentKey            string
	Skills                []CompiledSkill
	Rules                 []ConversationRule
	Experts               []CompiledExpert
	known                 map[string]bool
	current               map[string]bool
	expertVersions        map[string]cachedExpert
	expertIndex           string
	leases                map[string]*lease
	sessionSources        map[string]map[string]bool
	root                  string
	ledger                string
	profileDir            string
	local                 *store.LocalConfig
	source                ResourceSource
	log                   func(string)
	lastLedger            string
	sessionSourcesDirty   bool
	sessionSourcesInvalid bool
	// capabilityExperts 给出在线能力带来的专家包；loadedExperts 按目录指纹缓存读过的包
	capabilityExperts func() []CapabilityExpert
	loadedExperts     map[string]cachedCapabilityExpert
}

// LibrarySnapshot 是某一刻的编目结果；读的人拿副本，不必持库的锁。
type LibrarySnapshot struct {
	Rules    []ConversationRule
	Skills   []CompiledSkill
	Experts  []CompiledExpert
	Revision int64
}

// Snapshot 在锁内复制当前编目。
func (l *Library) Snapshot() LibrarySnapshot {
	l.mu.Lock()
	defer l.mu.Unlock()
	return LibrarySnapshot{Rules: append([]ConversationRule{}, l.Rules...), Skills: append([]CompiledSkill{}, l.Skills...), Experts: append([]CompiledExpert{}, l.Experts...), Revision: l.Revision}
}

// CurrentRevision 是编目版本（锁内读）。
func (l *Library) CurrentRevision() int64 {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.Revision
}

// SetCapabilityExperts 登记能力专家包的来源（组合根在能力装配器就位后调用）。
func (l *Library) SetCapabilityExperts(source func() []CapabilityExpert) {
	l.mu.Lock()
	l.capabilityExperts = source
	l.mu.Unlock()
}

// NewLibrary 建资源库并读回账本。
func NewLibrary(profileDir string, local *store.LocalConfig, source ResourceSource, log func(string)) *Library {
	root := store.ResourceRoot(profileDir)
	l := &Library{known: map[string]bool{}, current: map[string]bool{}, expertVersions: map[string]cachedExpert{}, leases: map[string]*lease{}, sessionSources: map[string]map[string]bool{}, root: root, ledger: filepath.Join(root, ".resource-versions.json"), profileDir: profileDir, local: local, source: source, log: log}
	if data, err := os.ReadFile(filepath.Join(root, "experts", ".compiled.json")); err == nil {
		var experts map[string]cachedExpert
		if json.Unmarshal(data, &experts) == nil {
			for id, value := range experts {
				if value.Key != "" && regexp.MustCompile(`^[a-f0-9]{64}$`).MatchString(value.Version) {
					l.expertVersions[id] = value
				}
			}
		}
	}
	index, _ := json.Marshal(l.expertVersions)
	l.expertIndex = string(index)
	l.loadSessionSources()
	if data, err := os.ReadFile(l.ledger); err == nil {
		var paths []string
		if json.Unmarshal(data, &paths) == nil {
			for _, path := range paths {
				full := filepath.Join(root, filepath.FromSlash(path))
				if l.owned(full) {
					l.known[full] = true
				}
			}
		}
	}
	return l
}

var ownedPackage = regexp.MustCompile(`^(?:skills|experts)/(?:team|user|shared)/(?:local/)?[a-zA-Z0-9_-]{1,128}/[a-f0-9]{64}$`)
var ownedExpertSkill = regexp.MustCompile(`^experts/(?:team|user|shared)/[a-zA-Z0-9_-]{1,128}/skills/[a-zA-Z0-9_-]{1,128}/[a-f0-9]{64}$`)

func (l *Library) owned(path string) bool {
	rel, err := filepath.Rel(l.root, path)
	if err != nil {
		return false
	}
	rel = filepath.ToSlash(rel)
	return ownedPackage.MatchString(rel) || ownedExpertSkill.MatchString(rel)
}

// ConversationRules 将同一份目录行转换为设置页和会话共用的规则视图。
func ConversationRules(server []resourcesync.ServerRule, userRules string) []ConversationRule {
	rules := []ConversationRule{}
	for _, rule := range server {
		source := "team"
		if rule.OwnershipType == "user" {
			source = "personal"
		}
		rules = append(rules, ConversationRule{ID: "rule/server/" + rule.ID, ReferenceID: rule.ID, Name: rule.Name, Content: rule.Content, OwnershipType: rule.OwnershipType, User: rule.User, Revision: revisionOf(rule.Revision), Scope: rule.Scope, Origin: "server", Source: source, Required: rule.Required, NameI18n: rule.NameI18n, DescriptionI18n: rule.DescriptionI18n})
	}
	if strings.TrimSpace(userRules) != "" {
		rules = append(rules, ConversationRule{ID: "rule/local/my-rules", ReferenceID: "local/my-rules", Name: "我的规则", Content: userRules, Source: "personal", Origin: "local", Scope: "mine", Required: false})
	}
	return rules
}

// Refresh 重新编目：服务端目录与本机资源一起编成规则文件、技能包与专家包。
func (l *Library) Refresh() {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.current = map[string]bool{}
	if l.source != nil {
		paths := l.source.PackagePaths()
		for _, path := range paths {
			l.current[path] = true
		}
		for _, path := range append(append([]string{}, paths...), l.source.RetiredPackagePaths()...) {
			if l.owned(path) {
				l.known[path] = true
			}
		}
	}
	var serverRules []resourcesync.ServerRule
	if l.source != nil {
		serverRules = l.source.ServerRules()
	}
	l.Rules = ConversationRules(serverRules, l.local.MyRules())
	ruleContents := make(map[string]string, len(l.Rules))
	for _, rule := range l.Rules {
		ruleContents[rule.ReferenceID] = rule.Content
	}
	if err := syncRuleFiles(l.profileDir, l.Rules, l.source == nil || l.source.RulesReady(), l.log); err != nil {
		l.log("rule files: " + err.Error())
	}
	skills := []CompiledSkill{}
	if l.source != nil {
		for _, skill := range l.source.ServerSkills() {
			if !l.source.SkillPrepared(skill.ID, nil) {
				continue
			}
			version := skill.Version
			if version == "" {
				version = "unavailable"
			}
			path := filepath.Join(l.root, ".unavailable", hashHex([]byte(skill.ID+"/"+skill.Version)))
			if skill.PackageDir != nil {
				path = *skill.PackageDir
			}
			compiled := CompiledSkill{ID: "skill/server/" + skill.ID, Path: path, Scope: skill.Scope, Origin: "server", OwnershipType: skill.OwnershipType, User: skill.User, SharedUsers: skill.SharedUsers, SharedGroups: skill.SharedGroups, Revision: skill.Revision, Version: version, Name: skill.Name, Description: skill.Description, Invokable: skill.Invokable, Enabled: skill.PackageDir != nil, NameI18n: skill.NameI18n, DescriptionI18n: skill.DescriptionI18n}
			if skill.CommandName != nil {
				compiled.CommandName = *skill.CommandName
			}
			skills = append(skills, compiled)
		}
	}
	for _, skill := range LocalSkills(l.profileDir) {
		compiled, err := l.compileLocalSkill(skill)
		if err != nil {
			skills = append(skills, CompiledSkill{ID: skill.ID, Path: filepath.Join(l.root, ".unavailable", hashHex([]byte(skill.ID))), Version: "unavailable", Enabled: true, Scope: "mine", Origin: "local", Name: skill.Name, Description: skill.Description, Error: "skill_package_unavailable"})
			continue
		}
		skills = append(skills, compiled)
	}
	l.Skills = skills
	packages := map[string]*CompiledSkill{}
	for i := range l.Skills {
		if l.Skills[i].Error == "" {
			packages[l.Skills[i].ID] = &l.Skills[i]
		}
	}
	type pendingExpert struct {
		definition ExpertDefinition
		available  bool
		server     bool
		ownership  expertOwnership
		rules      map[string]string
	}
	var definitions []pendingExpert
	var serverSummary []any
	if l.source != nil {
		for _, expert := range l.source.ServerExperts() {
			// 公开目录可独立于执行包改名、翻译或调整来源；活动会话也要收到这些变化。
			serverSummary = append(serverSummary, []any{expert.ID, expert.Version, expert.Available, expert.Issues, expert.Name, expert.Description, expert.NameI18n, expert.DescriptionI18n, expert.Scope, expert.Origin})
			definition := ExpertDefinition{ID: expert.ID, Name: expert.Name, Description: expert.Description, BuiltinTools: store.ToolFilter{}, SkillIDs: []string{}, RuleIDs: []string{}, Connectors: []ConnectorDependency{}}
			private := map[string]string{}
			if m := expert.Manifest; m != nil {
				definition.Prompt = m.Prompt
				definition.KnowledgeBaseIDs = m.KnowledgeBaseIDs
				if m.DefaultModelID != nil {
					definition.DefaultModel = *m.DefaultModelID
				}
				for _, skill := range m.Skills {
					definition.SkillIDs = append(definition.SkillIDs, "skill/server/"+skill.ID)
				}
				for _, rule := range m.Rules {
					id, _ := rule["id"].(string)
					content, _ := rule["content"].(string)
					definition.RuleIDs = append(definition.RuleIDs, id)
					private[id] = content
				}
				for _, connector := range m.Connectors {
					id, _ := connector["id"].(string)
					required, _ := connector["required"].(bool)
					definition.Connectors = append(definition.Connectors, ConnectorDependency{ConnectorID: id, Required: required, ToolAllowlist: stringsOf(connector["tool_allowlist"]), ToolDenylist: stringsOf(connector["tool_denylist"])})
				}
			}
			definitions = append(definitions, pendingExpert{definition: definition, available: expert.Available && expert.Prepared, server: true, ownership: expertOwnership{Scope: expert.Scope, Origin: "server", OwnershipType: expert.OwnershipType, User: expert.User, SharedUsers: expert.SharedUsers, SharedGroups: expert.SharedGroups}, rules: private})
		}
	}
	ids := map[string]bool{}
	for _, item := range definitions {
		ids[item.definition.ID] = true
	}
	localDefinitions, err := LocalExperts(l.profileDir)
	if err != nil {
		l.log("local experts: " + err.Error())
	}
	for _, definition := range localDefinitions {
		if ids[definition.ID] {
			l.log("Duplicate expert ID: " + definition.ID)
			continue
		}
		ids[definition.ID] = true
		definitions = append(definitions, pendingExpert{definition: definition, available: true, server: false, ownership: expertOwnership{Scope: "mine", Origin: "local"}, rules: ruleContents})
	}
	experts := []CompiledExpert{}
	for _, item := range definitions {
		experts = append(experts, l.compileExpert(item.definition, item.available, item.server, item.ownership, item.rules, packages))
	}
	experts = l.compileCapabilityExperts(experts)
	l.Experts = experts
	if l.source == nil || l.source.Ready("experts") {
		for id := range l.expertVersions {
			if !ids[id] {
				delete(l.expertVersions, id)
			}
		}
	}
	var connectors []map[string]any
	if l.source != nil {
		connectors = l.source.Connectors()
	}
	// 目录内容没变时不前进版本，避免定时刷新让所有活动会话重新解析连接
	content, _ := json.Marshal([]any{l.Rules, l.Skills, expertSummaries(l.Experts), connectors, serverSummary, l.local.McpConfig()})
	contentKey := hashHex(content)
	if contentKey != l.contentKey {
		l.contentKey = contentKey
		l.Revision++
	}
	index, _ := json.Marshal(l.expertVersions)
	if string(index) != l.expertIndex {
		if err := store.WriteJSON(filepath.Join(l.root, "experts", ".compiled.json"), l.expertVersions); err != nil {
			l.log("expert index: " + err.Error())
		} else {
			l.expertIndex = string(index)
		}
	}
	l.collectLocked()
}

// expertOwnership 是专家的归属展示。
type expertOwnership struct {
	Scope         string
	Origin        string
	OwnershipType string
	User          any
	SharedUsers   any
	SharedGroups  any
}

func revisionOf(value any) *int64 {
	if number, ok := value.(float64); ok {
		revision := int64(number)
		return &revision
	}
	return nil
}

func stringsOf(value any) []string {
	out := []string{}
	for _, item := range listAny(value) {
		if s, ok := item.(string); ok {
			out = append(out, s)
		}
	}
	return out
}

func listAny(value any) []any {
	list, _ := value.([]any)
	return list
}

func expertSummaries(experts []CompiledExpert) []any {
	out := []any{}
	for _, expert := range experts {
		out = append(out, []any{expert.ID, expert.Version, expert.Enabled, expert.Error, expert.Scope, expert.Origin, expert.Definition.Name, expert.Definition.Description, expert.Definition.NameI18n, expert.Definition.DescriptionI18n})
	}
	return out
}

// IsCapabilityExpert 判断是不是能力带来的专家。
func (l *Library) IsCapabilityExpert(id string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	for _, expert := range l.Experts {
		if expert.ID == id && expert.Capability != "" {
			return true
		}
	}
	return false
}

// ExpertSkillName 是专家上次编译时记下的技能名称。
func (l *Library) ExpertSkillName(expertID, skillID string) string {
	l.mu.Lock()
	defer l.mu.Unlock()
	if remembered, ok := l.expertVersions[expertID]; ok {
		for _, skill := range remembered.Skills {
			if skill.ID == skillID {
				return skill.Name
			}
		}
	}
	for _, expert := range l.Experts {
		if expert.ID == expertID {
			for _, skill := range expert.Skills {
				if skill.ID == skillID {
					return skill.Name
				}
			}
		}
	}
	return ""
}

// Expert 找一个可用的专家；id 为空返回 nil；不可用报错。
func (l *Library) Expert(id string) (*CompiledExpert, error) {
	if id == "" {
		return nil, nil
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	for i := range l.Experts {
		if l.Experts[i].ID == id {
			if !l.Experts[i].Enabled || l.Experts[i].Error != "" {
				break
			}
			copied := l.Experts[i]
			return &copied, nil
		}
	}
	return nil, fmt.Errorf("%w: %s", resourcesync.ErrExpertUnavailable, id)
}

// ruleDefault：普通规则默认关闭；没有明确选择时，仅启用当前专家引用的规则。
func ruleDefault(rule *ConversationRule, expert *CompiledExpert) bool {
	if expert != nil {
		for _, id := range expert.Definition.RuleIDs {
			if id == rule.ReferenceID {
				return true
			}
		}
	}
	return false
}

// SelectedRules 是会话里生效的规则。
func (l *Library) SelectedRules(preferences store.ResourcePreferences, expert *CompiledExpert) []ConversationRule {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.selectedRulesLocked(preferences, expert)
}

func (l *Library) selectedRulesLocked(preferences store.ResourcePreferences, expert *CompiledExpert) []ConversationRule {
	var out []ConversationRule
	for i := range l.Rules {
		rule := &l.Rules[i]
		enabled, set := preferences.Enabled[rule.ID]
		if rule.Required || (set && enabled) || (!set && ruleDefault(rule, expert)) {
			out = append(out, *rule)
		}
	}
	return out
}

// RuleReferences 是给引擎的规则引用：先团队后个人，各组保持来源顺序。
func (l *Library) RuleReferences(preferences store.ResourcePreferences, expert *CompiledExpert) []engine.ResourceRef {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.ruleReferencesLocked(preferences, expert)
}

func (l *Library) ruleReferencesLocked(preferences store.ResourcePreferences, expert *CompiledExpert) []engine.ResourceRef {
	selected := map[string]bool{}
	for _, rule := range l.selectedRulesLocked(preferences, expert) {
		selected[rule.ID] = true
	}
	refs := []engine.ResourceRef{}
	for _, source := range []string{"team", "personal"} {
		for i := range l.Rules {
			rule := &l.Rules[i]
			if rule.Source != source {
				continue
			}
			refs = append(refs, engine.ResourceRef{ID: rule.ID, Path: RuleFilePath(l.profileDir, rule), Version: hashHex([]byte(rule.Content)), Enabled: selected[rule.ID]})
		}
	}
	return refs
}

// UnavailableRules 是启用了却没在引擎里生效的规则。
func (l *Library) UnavailableRules(snapshot *engine.ResourceSnapshot, preferences store.ResourcePreferences, expert *CompiledExpert) []ConversationRule {
	l.mu.Lock()
	defer l.mu.Unlock()
	failed := map[string]bool{}
	for _, ref := range l.ruleReferencesLocked(preferences, expert) {
		if !ref.Enabled {
			continue
		}
		var item *engine.ResourceItem
		for i := range snapshot.Items {
			if snapshot.Items[i].Kind == "rule" && snapshot.Items[i].ID == ref.ID {
				item = &snapshot.Items[i]
			}
		}
		if item == nil || !item.Enabled || !item.Available || item.Version != ref.Version || item.Digest != ref.Version {
			failed[ref.ID] = true
		}
	}
	var out []ConversationRule
	for _, rule := range l.Rules {
		if failed[rule.ID] {
			out = append(out, rule)
		}
	}
	return out
}

// ValidateRuleChange：必选规则不能在会话中修改。
func (l *Library) ValidateRuleChange(change store.PreferenceChange) error {
	if change.Kind != "resource" || !strings.HasPrefix(change.ID, "rule/") {
		return nil
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	for _, rule := range l.Rules {
		if rule.ID == change.ID {
			if rule.Required {
				return errors.New("必选规则始终生效，不能在会话中修改")
			}
			return nil
		}
	}
	return errors.New("规则不存在或已不可用")
}

func sortedKeys[V any](m map[string]V) []string {
	keys := make([]string, 0, len(m))
	for key := range m {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	return keys
}

// ConnectorIDs 是账号连接器目录里的 ID；没登录时为空。只读目录，不需要库的锁。
func (l *Library) ConnectorIDs() []string {
	var ids []string
	if l.source != nil {
		for _, connector := range l.source.Connectors() {
			if id, _ := connector["id"].(string); id != "" {
				ids = append(ids, id)
			}
		}
	}
	return ids
}

// ServerNames 是本机 MCP 与目录里连接器的引擎服务名。只读本机配置与目录，不需要库的锁。
func (l *Library) ServerNames() ServerNames {
	var local []string
	for _, server := range l.local.McpConfig() {
		local = append(local, server.Name)
	}
	return l.ServerNamesFor(local, nil)
}

// ServerNamesFor 按调用方已经读出的本机 MCP 名字分配服务名；同一次组装里名字和服务列表要出自同一份本机配置。
// extra 是目录外、但这次要下发的连接器 ID（目录还没同步时的解析结果），和目录一起分配才能保证不重名。
func (l *Library) ServerNamesFor(local []string, extra []string) ServerNames {
	return assignServerNames(local, l.ConnectorIDs(), extra)
}
