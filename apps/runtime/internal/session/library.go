/**
 * [INPUT]: 依赖账号资源目录、本机偏好和能力专家清单。
 * [OUTPUT]: 提供技能、规则、专家及连接器的引擎资源配置与引擎服务名；服务端连接器未明确选择时默认关闭，专家必需依赖强制开启；连接器携带工具发现用的展示名称和用途。
 * [POS]: session 的资源编目与身份来源；会话和统计适配读取其快照，阻塞解析只记录连接器身份与选择范围。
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
	"regexp"
	"sort"
	"strings"
	"sync"

	"github.com/google/uuid"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	resourcesync "github.com/chaitin/MonkeyAI/runtime/internal/sync"
	"github.com/chaitin/MonkeyAI/runtime/internal/text"
)

// 本机资源库（与 sync/resource-library.ts 对应）：把账号目录与本机资源编成引擎可读的包与规则文件，
// 算出会话的 resource_config；租约保护准备期间与活动会话引用的版本目录。
// 这一版只有本机来源（规则、导入的技能、本机专家）；服务端目录由 ResourceSource 接入。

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
	ID           string                `json:"id"`
	Name         string                `json:"name"`
	Description  string                `json:"description"`
	Category     string                `json:"category,omitempty"`
	Tags         []string              `json:"tags,omitempty"`
	Prompt       string                `json:"prompt"`
	DefaultModel string                `json:"default_model"`
	BuiltinTools store.ToolFilter      `json:"builtin_tools"`
	SkillIDs     []string              `json:"skill_ids"`
	RuleIDs      []string              `json:"rule_ids"`
	Connectors   []ConnectorDependency `json:"connectors"`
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
	Server        bool
	Capability    string
	Error         string
}

// Resolved 是连接器解析的结果。
type Resolved struct {
	Connectors []map[string]any
	Issues     []map[string]any
	Bindings   map[string]string
	// Problem 是解析没能完成时给用户看的话；为空时按 Issues 推导
	Problem string
}

// zipEntry 是包里的一个文件。
type zipEntry struct {
	name string
	data []byte
}

func hashHex(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

// packageVersion：文件按路径的码点序排列后逐个摘要；TS 与 Go 内核算出同一个值。
func packageVersion(files []zipEntry) string {
	sorted := append([]zipEntry{}, files...)
	sort.SliceStable(sorted, func(i, j int) bool { return text.CompareCodePoints(sorted[i].name, sorted[j].name) < 0 })
	digest := sha256.New()
	for _, file := range sorted {
		header, _ := json.Marshal([]any{file.name, len(file.data)})
		digest.Write(header)
		digest.Write(file.data)
	}
	return hex.EncodeToString(digest.Sum(nil))
}

// readSkillDirectory 读一个目录里的全部普通文件（相对路径用 /）。
func readSkillDirectory(root string) ([]zipEntry, error) {
	var entries []zipEntry
	var total int64
	err := filepath.Walk(root, func(path string, info os.FileInfo, err error) error {
		if err != nil {
			return err
		}
		if info.Mode()&os.ModeSymlink != 0 {
			return errors.New("Skill packages cannot include symbolic links")
		}
		if info.IsDir() {
			return nil
		}
		if !info.Mode().IsRegular() {
			return errors.New("Skill packages can only include regular files")
		}
		total += info.Size()
		if total > 50*1024*1024 || len(entries) >= 500 {
			return errors.New("Skill packages allow at most 500 files and 50 MiB of contents")
		}
		data, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		relative, _ := filepath.Rel(root, path)
		entries = append(entries, zipEntry{name: filepath.ToSlash(relative), data: data})
		return nil
	})
	return entries, err
}

// publishPackage：版本目录就是资源本身，直接交给引擎。
func publishPackage(directory string, files []zipEntry, version string) (string, error) {
	if version == "" {
		version = packageVersion(files)
	}
	path := filepath.Join(directory, version)
	if _, err := os.Stat(path); err == nil {
		return path, nil
	}
	temporary := path + "." + uuid.NewString()
	defer os.RemoveAll(temporary)
	for _, file := range files {
		dest := filepath.Join(temporary, filepath.FromSlash(file.name))
		if rel, err := filepath.Rel(temporary, dest); err != nil || strings.HasPrefix(rel, "..") {
			return "", errors.New("Invalid package path")
		}
		if err := os.MkdirAll(filepath.Dir(dest), 0o700); err != nil {
			return "", err
		}
		if err := os.WriteFile(dest, file.data, 0o600); err != nil {
			return "", err
		}
	}
	if err := os.Rename(temporary, path); err != nil {
		return "", err
	}
	return path, nil
}

var skillNamePattern = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$`)
var storageIDPattern = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$`)

func storageID(id string) string {
	if storageIDPattern.MatchString(id) {
		return id
	}
	return hashHex([]byte(id))
}

func resourceGroup(category string) string {
	if category == "mine" {
		return "user"
	}
	return category
}

// ResourceFolder 是某类资源某个 id 的目录。
func ResourceFolder(profileDir, kind, category, id, origin string) string {
	parts := []string{store.ResourceRoot(profileDir), kind, resourceGroup(category)}
	if origin == "local" {
		parts = append(parts, "local")
	}
	parts = append(parts, storageID(id))
	return filepath.Join(parts...)
}

// SkillMeta 解析 SKILL.md 的 frontmatter。
type SkillMeta struct {
	Name        string
	Description string
	Invokable   bool
}

// ParseSkillMeta 读 name / description / visibility；与 store.SkillFrontmatter 同一套 YAML 解析。
func ParseSkillMeta(markdown string) (SkillMeta, error) {
	name, description, invokable, err := store.SkillFrontmatter(markdown)
	if err != nil {
		return SkillMeta{}, err
	}
	return SkillMeta{Name: name, Description: description, Invokable: invokable}, nil
}

// LocalSkill 是本机导入的技能记录（resource.json）。
type LocalSkill struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Description string `json:"description"`
	Path        string `json:"path"`
	Version     string `json:"version"`
	Origin      string `json:"origin"`
	Scope       string `json:"scope"`
	Error       string `json:"error,omitempty"`
}

// LocalSkills 列出本机导入的技能。
func LocalSkills(profileDir string) []LocalSkill {
	dir := store.LocalSkillsDir(profileDir)
	entries, err := os.ReadDir(dir)
	if err != nil {
		return []LocalSkill{}
	}
	out := []LocalSkill{}
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		folder := filepath.Join(dir, entry.Name())
		data, err := os.ReadFile(filepath.Join(folder, "resource.json"))
		if err != nil {
			continue
		}
		var metadata struct {
			Version     string `json:"version"`
			Name        string `json:"name"`
			Description string `json:"description"`
		}
		if json.Unmarshal(data, &metadata) != nil || metadata.Version == "" {
			continue
		}
		skill := LocalSkill{ID: "skill/local/" + entry.Name(), Name: metadata.Name, Description: metadata.Description, Path: filepath.Join(folder, metadata.Version), Version: metadata.Version, Origin: "local", Scope: "mine"}
		if _, err := os.Stat(skill.Path); err != nil {
			skill.Error = "skill_package_missing"
		}
		out = append(out, skill)
	}
	sort.SliceStable(out, func(i, j int) bool { return text.CompareNames(out[i].Name, out[j].Name) < 0 })
	return out
}

// ImportLocalSkill 把一个目录或 ZIP 导入成本机技能。
func ImportLocalSkill(profileDir, source string) ([]LocalSkill, error) {
	raw, err := store.ReadSkillEntries(source)
	if err != nil {
		return nil, err
	}
	entries := make([]zipEntry, 0, len(raw))
	for _, item := range raw {
		entries = append(entries, zipEntry{name: item.Name, data: item.Data})
	}
	var manifest *zipEntry
	for i := range entries {
		if entries[i].name == "SKILL.md" {
			manifest = &entries[i]
		}
	}
	if manifest == nil {
		return nil, errors.New("目录里没有 SKILL.md")
	}
	meta, err := ParseSkillMeta(string(manifest.data))
	if err != nil {
		return nil, err
	}
	if !skillNamePattern.MatchString(meta.Name) {
		return nil, errors.New("Invalid skill name")
	}
	target := filepath.Join(store.LocalSkillsDir(profileDir), meta.Name)
	version := packageVersion(entries)
	if _, err := publishPackage(target, entries, version); err != nil {
		return nil, err
	}
	record := map[string]any{"id": "skill/local/" + meta.Name, "name": meta.Name, "description": meta.Description, "invokable": meta.Invokable, "version": version, "origin": "local", "scope": "mine"}
	data, _ := json.MarshalIndent(record, "", "  ")
	if err := os.WriteFile(filepath.Join(target, "resource.json"), append(data, '\n'), 0o600); err != nil {
		return nil, err
	}
	return LocalSkills(profileDir), nil
}

// RemoveLocalSkill 移除本机技能（只删记录，包目录由回收处理）。
func RemoveLocalSkill(profileDir, id string) []LocalSkill {
	for _, skill := range LocalSkills(profileDir) {
		if skill.ID == id || skill.Name == id {
			_ = os.Remove(filepath.Join(filepath.Dir(skill.Path), "resource.json"))
		}
	}
	return LocalSkills(profileDir)
}

var localExpertID = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,63}$`)

// SetLocalExperts 校验并写入本机专家目录；reserved 是账号与能力已占用的 id。
func SetLocalExperts(profileDir string, experts []any, reserved map[string]bool) ([]ExpertDefinition, error) {
	ids := map[string]bool{}
	clean := []map[string]any{}
	for _, item := range experts {
		e, ok := item.(map[string]any)
		if !ok {
			return nil, errors.New("Invalid expert catalog")
		}
		id, _ := e["id"].(string)
		id = strings.TrimSpace(id)
		if id == "" || !localExpertID.MatchString(id) || reserved[id] || ids[id] {
			return nil, errors.New("Invalid or duplicate expert ID")
		}
		name, _ := e["name"].(string)
		prompt, hasPrompt := e["prompt"].(string)
		defaultModel, hasModel := e["default_model"].(string)
		if strings.TrimSpace(name) == "" || !hasPrompt || strings.TrimSpace(prompt) == "" || !hasModel {
			return nil, errors.New("Expert needs a name and prompt")
		}
		rawConnectors, ok := e["connectors"].([]any)
		if !ok {
			return nil, errors.New("Invalid connector dependencies")
		}
		ids[id] = true
		connectors := []map[string]any{}
		seen := map[string]bool{}
		for _, raw := range rawConnectors {
			p, _ := raw.(map[string]any)
			connectorID, _ := p["connector_id"].(string)
			if !ruleUUID.MatchString(connectorID) {
				return nil, errors.New("Invalid connector dependency")
			}
			required := false
			if value, present := p["required"]; present {
				flag, ok := value.(bool)
				if !ok {
					return nil, errors.New("Invalid connector dependency")
				}
				required = flag
			}
			allow, err := idStrings(p["tool_allowlist"], true)
			if err != nil {
				return nil, err
			}
			deny, err := idStrings(p["tool_denylist"], true)
			if err != nil {
				return nil, err
			}
			lower := strings.ToLower(connectorID)
			if seen[lower] {
				return nil, errors.New("Duplicate connector dependency")
			}
			seen[lower] = true
			connectors = append(connectors, map[string]any{"connector_id": lower, "required": required, "tool_allowlist": allow, "tool_denylist": deny})
		}
		description, _ := e["description"].(string)
		out := map[string]any{"id": id, "name": strings.TrimSpace(name), "description": strings.TrimSpace(description), "prompt": prompt}
		if category, ok := e["category"].(string); ok && category != "" {
			out["category"] = category
		}
		if rawTags, present := e["tags"]; present && rawTags != nil {
			tags, err := idStrings(rawTags, false)
			if err != nil {
				return nil, err
			}
			out["tags"] = tags
		}
		out["default_model"] = defaultModel
		filter, err := builtinToolFilter(e["builtin_tools"])
		if err != nil {
			return nil, err
		}
		out["builtin_tools"] = filter
		skillIDs, err := idStrings(e["skill_ids"], false)
		if err != nil {
			return nil, err
		}
		ruleIDs, err := idStrings(e["rule_ids"], false)
		if err != nil {
			return nil, err
		}
		out["skill_ids"] = skillIDs
		out["rule_ids"] = ruleIDs
		out["connectors"] = connectors
		clean = append(clean, out)
	}
	if err := store.WriteJSON(store.LocalExpertsFile(profileDir), clean); err != nil {
		return nil, err
	}
	return LocalExperts(profileDir)
}

// idStrings：资源 ID 列表，去重；optional 时缺省为空。
func idStrings(value any, optional bool) ([]string, error) {
	if value == nil && optional {
		return []string{}, nil
	}
	list, ok := value.([]any)
	if !ok {
		return nil, errors.New("Expected resource IDs")
	}
	out := []string{}
	seen := map[string]bool{}
	for _, item := range list {
		s, ok := item.(string)
		if !ok || strings.TrimSpace(s) == "" {
			return nil, errors.New("Expected resource IDs")
		}
		if !seen[s] {
			seen[s] = true
			out = append(out, s)
		}
	}
	return out, nil
}

// builtinToolFilter 校验内置工具过滤：只认 whitelist / blacklist，名字不能是 MCP 工具或基础设施工具。
func builtinToolFilter(value any) (map[string]any, error) {
	input, ok := value.(map[string]any)
	if !ok {
		return nil, errors.New("Invalid tool filter")
	}
	for key := range input {
		if key != "whitelist" && key != "blacklist" {
			return nil, errors.New("Invalid tool filter")
		}
	}
	out := map[string]any{}
	for _, key := range []string{"whitelist", "blacklist"} {
		names := []string{}
		if raw, present := input[key]; present && raw != nil {
			list, ok := raw.([]any)
			if !ok {
				return nil, errors.New("Invalid builtin tool name")
			}
			seen := map[string]bool{}
			for _, item := range list {
				name, ok := item.(string)
				if !ok || name == "" || name != strings.TrimSpace(name) || strings.HasPrefix(name, "mcp__") || store.IsInfrastructureTool(name) {
					return nil, errors.New("Invalid builtin tool name")
				}
				if !seen[name] {
					seen[name] = true
					names = append(names, name)
				}
			}
		}
		sort.Strings(names)
		out[key] = names
	}
	return out, nil
}

// LocalExperts 读本机专家定义（按 id 码点序）。
func LocalExperts(profileDir string) ([]ExpertDefinition, error) {
	data, err := os.ReadFile(store.LocalExpertsFile(profileDir))
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return []ExpertDefinition{}, nil
		}
		return nil, err
	}
	var experts []ExpertDefinition
	if err := json.Unmarshal(data, &experts); err != nil {
		return nil, errors.New("Invalid local expert catalog")
	}
	if experts == nil {
		experts = []ExpertDefinition{}
	}
	sort.SliceStable(experts, func(i, j int) bool { return text.CompareCodePoints(experts[i].ID, experts[j].ID) < 0 })
	return experts, nil
}

var ruleUUID = regexp.MustCompile(`^[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$`)
var managedRulePath = regexp.MustCompile(`^(?:(?:team|user)/(?:[a-f0-9]{64}|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})\.md|user/local/my-rules\.md)$`)

func ruleFilesDir(profileDir string) string {
	return filepath.Join(store.ResourceRoot(profileDir), "rules")
}

func relativeRulePath(rule *ConversationRule) string {
	if rule.Origin == "local" && rule.ReferenceID == "local/my-rules" {
		return "user/local/my-rules.md"
	}
	id := hashHex([]byte(rule.ID))
	if ruleUUID.MatchString(rule.ReferenceID) {
		id = strings.ToLower(rule.ReferenceID)
	}
	if rule.Source == "team" {
		return "team/" + id + ".md"
	}
	return "user/" + id + ".md"
}

// RuleFilePath 是规则在磁盘上的位置。
func RuleFilePath(profileDir string, rule *ConversationRule) string {
	return filepath.Join(ruleFilesDir(profileDir), filepath.FromSlash(relativeRulePath(rule)))
}

// syncRuleFiles 物化规则目录，与任何会话的启用选择无关。
func syncRuleFiles(profileDir string, rules []ConversationRule, prune bool) error {
	directory := ruleFilesDir(profileDir)
	indexPath := filepath.Join(directory, ".monkeyai-managed.json")
	var index []string
	if data, err := os.ReadFile(indexPath); err == nil {
		var raw []any
		if json.Unmarshal(data, &raw) != nil {
			return errors.New("Invalid managed rule index")
		}
		for _, item := range raw {
			s, ok := item.(string)
			if !ok {
				return errors.New("Invalid managed rule index")
			}
			index = append(index, s)
		}
	}
	var previous []string
	for _, path := range index {
		if managedRulePath.MatchString(path) {
			previous = append(previous, path)
		}
	}
	next := map[string]string{}
	var order []string
	for i := range rules {
		path := relativeRulePath(&rules[i])
		if _, dup := next[path]; dup {
			return errors.New("Duplicate rule file: " + rules[i].ID)
		}
		next[path] = rules[i].Content
		order = append(order, path)
	}
	for _, relative := range order {
		path := filepath.Join(directory, filepath.FromSlash(relative))
		if existing, err := os.ReadFile(path); err == nil && string(existing) == next[relative] {
			continue
		}
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
			return err
		}
		temporary := path + "." + uuid.NewString() + ".tmp"
		if err := os.WriteFile(temporary, []byte(next[relative]), 0o600); err != nil {
			os.Remove(temporary)
			return err
		}
		if err := os.Rename(temporary, path); err != nil {
			os.Remove(temporary)
			return err
		}
	}
	if prune {
		for _, path := range previous {
			if _, keep := next[path]; !keep {
				_ = os.Remove(filepath.Join(directory, filepath.FromSlash(path)))
			}
		}
	}
	seen := map[string]bool{}
	var paths []string
	if !prune {
		for _, path := range previous {
			if !seen[path] {
				seen[path] = true
				paths = append(paths, path)
			}
		}
	}
	for _, path := range order {
		if !seen[path] {
			seen[path] = true
			paths = append(paths, path)
		}
	}
	sort.Strings(paths)
	if paths == nil {
		paths = []string{}
	}
	current, _ := json.Marshal(index)
	wanted, _ := json.Marshal(paths)
	if string(current) != string(wanted) {
		data, _ := json.MarshalIndent(paths, "", "  ")
		if err := os.MkdirAll(directory, 0o700); err != nil {
			return err
		}
		return os.WriteFile(indexPath, append(data, '\n'), 0o600)
	}
	return nil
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
	mu             sync.Mutex
	Revision       int64
	contentKey     string
	Skills         []CompiledSkill
	Rules          []ConversationRule
	Experts        []CompiledExpert
	known          map[string]bool
	current        map[string]bool
	expertVersions map[string]cachedExpert
	expertIndex    string
	leases         map[string]*lease
	sessionSources map[string]map[string]bool
	root           string
	ledger         string
	profileDir     string
	local          *store.LocalConfig
	source         ResourceSource
	log            func(string)
	lastLedger     string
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
	if data, err := os.ReadFile(filepath.Join(root, ".session-resource-versions.json")); err == nil {
		var sources map[string][]string
		if json.Unmarshal(data, &sources) == nil {
			for id, paths := range sources {
				set := map[string]bool{}
				for _, path := range paths {
					full := filepath.Join(root, filepath.FromSlash(path))
					if l.owned(full) {
						set[full] = true
					}
				}
				l.sessionSources[id] = set
			}
		}
	}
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
	rules := []ConversationRule{}
	ruleContents := map[string]string{}
	if l.source != nil {
		for _, rule := range l.source.ServerRules() {
			source := "team"
			if rule.OwnershipType == "user" {
				source = "personal"
			}
			rules = append(rules, ConversationRule{ID: "rule/server/" + rule.ID, ReferenceID: rule.ID, Name: rule.Name, Content: rule.Content, OwnershipType: rule.OwnershipType, User: rule.User, Revision: revisionOf(rule.Revision), Scope: rule.Scope, Origin: "server", Source: source, Required: rule.Required, NameI18n: rule.NameI18n, DescriptionI18n: rule.DescriptionI18n})
			ruleContents[rule.ID] = rule.Content
		}
	}
	userRules := l.local.MyRules()
	if strings.TrimSpace(userRules) != "" {
		rules = append(rules, ConversationRule{ID: "rule/local/my-rules", ReferenceID: "local/my-rules", Name: "我的规则", Content: userRules, Source: "personal", Origin: "local", Scope: "mine", Required: false})
		ruleContents["local/my-rules"] = userRules
	}
	l.Rules = rules
	if err := syncRuleFiles(l.profileDir, l.Rules, l.source == nil || l.source.RulesReady()); err != nil {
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
			serverSummary = append(serverSummary, []any{expert.ID, expert.Version, expert.Available, expert.Issues})
			definition := ExpertDefinition{ID: expert.ID, Name: expert.Name, Description: expert.Description, BuiltinTools: store.ToolFilter{}, SkillIDs: []string{}, RuleIDs: []string{}, Connectors: []ConnectorDependency{}}
			private := map[string]string{}
			if m := expert.Manifest; m != nil {
				definition.Prompt = m.Prompt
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
		data, _ := json.MarshalIndent(l.expertVersions, "", "  ")
		_ = os.MkdirAll(filepath.Join(l.root, "experts"), 0o700)
		_ = os.WriteFile(filepath.Join(l.root, "experts", ".compiled.json"), append(data, '\n'), 0o600)
		l.expertIndex = string(index)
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
		out = append(out, []any{expert.ID, expert.Version, expert.Enabled, expert.Error})
	}
	return out
}

func (l *Library) compileLocalSkill(skill LocalSkill) (CompiledSkill, error) {
	entries, err := readSkillDirectory(skill.Path)
	if err != nil {
		return CompiledSkill{}, err
	}
	var manifest *zipEntry
	for i := range entries {
		if entries[i].name == "SKILL.md" {
			manifest = &entries[i]
		}
	}
	if manifest == nil {
		return CompiledSkill{}, errors.New("missing SKILL.md")
	}
	meta, err := ParseSkillMeta(string(manifest.data))
	if err != nil {
		return CompiledSkill{}, err
	}
	if packageVersion(entries) != skill.Version {
		l.log(fmt.Sprintf("本机技能 %s 的包内容与记录的版本不符（可能被改动过，或是在另一种系统语言下导入的旧版本）：请重新导入", skill.Name))
		return CompiledSkill{}, errors.New("Local skill version was modified")
	}
	l.current[skill.Path] = true
	l.known[skill.Path] = true
	invokable := meta.Invokable
	return CompiledSkill{ID: skill.ID, Path: skill.Path, Version: skill.Version, Enabled: true, Scope: "mine", Origin: "local", Name: meta.Name, Description: meta.Description, CommandName: meta.Name, Invokable: &invokable}, nil
}

func (l *Library) compileExpert(d ExpertDefinition, available, server bool, ownership expertOwnership, rules map[string]string, packages map[string]*CompiledSkill) CompiledExpert {
	base := CompiledExpert{ID: d.ID, Scope: ownership.Scope, Origin: ownership.Origin, OwnershipType: ownership.OwnershipType, User: ownership.User, SharedUsers: ownership.SharedUsers, SharedGroups: ownership.SharedGroups, Definition: d, Skills: []ExpertSkill{}, Server: server}
	fail := func(reason string) CompiledExpert {
		out := base
		out.Path = filepath.Join(l.root, ".unavailable", hashHex([]byte(d.ID)))
		out.Version = "unavailable"
		out.Error = reason
		return out
	}
	if !available {
		return fail("expert_unavailable")
	}
	files := []zipEntry{{name: "agents/expert.md", data: []byte(d.Prompt)}}
	// 编包输入的指纹：定义本身 + 私有规则正文 + 每个技能包的版本。它们不变，包内容就不变。
	inputs := []string{}
	// 可见的规则走 resource_config.rules，个人规则仍可选；专家私有的规则留在它自己的指令里
	conversationRules := map[string]bool{"local/my-rules": true}
	for _, rule := range l.Rules {
		conversationRules[rule.ReferenceID] = true
	}
	type ref struct {
		Name string `json:"name"`
		Path string `json:"path"`
	}
	ruleRefs := []ref{}
	for _, id := range d.RuleIDs {
		if conversationRules[id] {
			continue
		}
		content, ok := rules[id]
		if !ok {
			return fail("expert_rule_unavailable")
		}
		path := fmt.Sprintf("rules/%d.md", len(ruleRefs))
		files = append(files, zipEntry{name: path, data: []byte(content)})
		inputs = append(inputs, hashHex([]byte(content)))
		ruleRefs = append(ruleRefs, ref{Name: "rule/" + id, Path: path})
	}
	type dependency struct {
		Path      string `json:"path"`
		Version   string `json:"version"`
		Immutable bool   `json:"immutable"`
	}
	dependencies := []dependency{}
	var remotePackages []resourcesync.ExpertPackage
	if server && l.source != nil {
		remotePackages = l.source.ExpertSkillPackages()
	}
	for _, id := range d.SkillIDs {
		var path, version string
		immutable := false
		if server {
			for _, pkg := range remotePackages {
				if pkg.ExpertID == d.ID && "skill/server/"+pkg.ID == id {
					path, version, immutable = pkg.PackageDir, pkg.PackageSHA256, true
				}
			}
		} else if skill := packages[id]; skill != nil {
			path, version, immutable = skill.Path, skill.Version, skill.Origin == "server"
		}
		if path == "" || version == "" {
			return fail("expert_skill_unavailable")
		}
		dependencies = append(dependencies, dependency{Path: path, Version: version, Immutable: immutable})
	}
	keyData, _ := json.Marshal([]any{d, inputs, ownership.Scope, ownership.Origin, dependencies})
	key := string(keyData)
	remembered, hasRemembered := l.expertVersions[d.ID]
	folder := ResourceFolder(l.profileDir, "experts", ownership.Scope, d.ID, ownership.Origin)
	// 目录变化比较身份与版本：没变的专家直接复用已发布的包（重启后也一样），不必遍历依赖
	if hasRemembered && remembered.Key == key {
		path := filepath.Join(folder, remembered.Version)
		if _, err := os.Stat(path); err == nil {
			l.known[path] = true
			l.current[path] = true
			out := base
			out.Path, out.Version, out.Skills, out.Enabled = path, remembered.Version, remembered.Skills, true
			return out
		}
	}
	skillRefs := []map[string]string{}
	skills := []ExpertSkill{}
	for index, dep := range dependencies {
		path := fmt.Sprintf("skills/%d", index)
		contents, err := readSkillDirectory(dep.Path)
		if err != nil {
			return fail("expert_skill_unavailable")
		}
		var manifest *zipEntry
		for i := range contents {
			if contents[i].name == "SKILL.md" {
				manifest = &contents[i]
			}
		}
		if manifest == nil {
			return fail("expert_skill_unavailable")
		}
		meta, err := ParseSkillMeta(string(manifest.data))
		if err != nil {
			return fail("expert_skill_unavailable")
		}
		invokable := meta.Invokable
		skills = append(skills, ExpertSkill{ID: d.SkillIDs[index], Name: meta.Name, Description: meta.Description, Invokable: &invokable})
		for _, file := range contents {
			files = append(files, zipEntry{name: path + "/" + file.name, data: file.data})
		}
		skillRefs = append(skillRefs, map[string]string{"path": path})
	}
	type providerFilter struct {
		Whitelist []string `json:"whitelist"`
		Blacklist []string `json:"blacklist"`
	}
	type provider struct {
		Identifier string         `json:"identifier"`
		Required   bool           `json:"required"`
		ToolFilter providerFilter `json:"tool_filter"`
	}
	providers := []provider{}
	for _, c := range d.Connectors {
		allow := c.ToolAllowlist
		if allow == nil {
			allow = []string{}
		}
		deny := c.ToolDenylist
		if deny == nil {
			deny = []string{}
		}
		providers = append(providers, provider{Identifier: c.ConnectorID, Required: c.Required, ToolFilter: providerFilter{Whitelist: allow, Blacklist: deny}})
	}
	// expert.json 的键序与 TS 的 JSON.stringify 一致，两边算出同一个包版本
	manifest := struct {
		SchemaVersion      int                 `json:"schema_version"`
		ID                 string              `json:"id"`
		Name               string              `json:"name"`
		Description        string              `json:"description"`
		Category           string              `json:"category,omitempty"`
		Tags               json.RawMessage     `json:"tags,omitempty"`
		PromptFile         string              `json:"prompt_file"`
		DefaultModel       string              `json:"default_model"`
		BuiltinTools       store.ToolFilter    `json:"builtin_tools"`
		Rules              []ref               `json:"rules"`
		Skills             []map[string]string `json:"skills"`
		ConnectorProviders []provider          `json:"connector_providers"`
	}{SchemaVersion: 1, ID: d.ID, Name: d.Name, Description: d.Description, Category: d.Category, PromptFile: "agents/expert.md", DefaultModel: d.DefaultModel, BuiltinTools: d.BuiltinTools, Rules: ruleRefs, Skills: skillRefs, ConnectorProviders: providers}
	// tags 有就写（空数组也写），与 TS 的 JSON.stringify 一致
	if d.Tags != nil {
		manifest.Tags, _ = json.Marshal(d.Tags)
	}
	encoded, err := store.MarshalIndent(manifest)
	if err != nil {
		return fail(err.Error())
	}
	files = append(files, zipEntry{name: "expert.json", data: append(encoded, '\n')})
	version := ""
	if hasRemembered && remembered.Key == key {
		version = remembered.Version
	}
	path, err := publishPackage(folder, files, version)
	if err != nil {
		return fail(err.Error())
	}
	published := filepath.Base(path)
	l.known[path] = true
	l.current[path] = true
	l.expertVersions[d.ID] = cachedExpert{Key: key, Version: published, Skills: skills}
	out := base
	out.Path, out.Version, out.Skills, out.Enabled = path, published, skills, true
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
				return nil, errors.New("expert_unavailable: " + id)
			}
			copied := l.Experts[i]
			return &copied, nil
		}
	}
	return nil, errors.New("expert_unavailable: " + id)
}

// ruleDefault：没有明确选择时一条规则用不用。团队规则默认开启；个人规则默认跟随当前专家引用的规则。
func ruleDefault(rule *ConversationRule, expert *CompiledExpert) bool {
	if rule.Source == "team" {
		return true
	}
	if expert != nil {
		for _, id := range expert.Definition.RuleIDs {
			if id == rule.ReferenceID {
				return true
			}
		}
	}
	return false
}

// CapturePreferences：新会话拿一份默认选择的副本，包括当前可见的资源。
func (l *Library) CapturePreferences(expert *CompiledExpert) store.ResourcePreferences {
	l.mu.Lock()
	defer l.mu.Unlock()
	result := l.local.ResourcePreferences().Clone()
	// 先用目录和专家依赖的 ID 迁移旧选择，再补默认值；
	// 目录尚未同步时，也能保留按旧服务名保存的显式开关。
	ids := l.ConnectorIDs()
	if expert != nil {
		for _, dependency := range expert.Definition.Connectors {
			ids = append(ids, dependency.ConnectorID)
		}
	}
	result, _ = store.MigratePreferences(result, ids)
	for i := range l.Rules {
		rule := &l.Rules[i]
		if rule.Required {
			continue
		}
		if _, set := result.Enabled[rule.ID]; !set {
			result.Enabled[rule.ID] = ruleDefault(rule, expert)
		}
	}
	for _, server := range l.local.McpConfig() {
		key := "mcp/" + server.Name
		if _, set := result.Enabled[key]; !set {
			result.Enabled[key] = server.Enabled == nil || *server.Enabled
		}
		merged := map[string]bool{}
		for name, enabled := range server.ToolStates {
			merged[name] = enabled
		}
		for name, enabled := range result.ToolStates[server.Name] {
			merged[name] = enabled
		}
		result.ToolStates[server.Name] = merged
	}
	if l.source != nil {
		for _, connector := range l.source.Connectors() {
			id, _ := connector["id"].(string)
			key := store.ConnectorEnabledKey(id)
			if _, set := result.Enabled[key]; !set {
				result.Enabled[key] = false
			}
		}
	}
	if expert != nil {
		for _, dependency := range expert.Definition.Connectors {
			key := store.ConnectorEnabledKey(dependency.ConnectorID)
			if dependency.Required {
				result.Enabled[key] = true
			} else if _, set := result.Enabled[key]; !set {
				result.Enabled[key] = false
			}
		}
	}
	clean, err := store.ValidateResourcePreferences(result)
	if err != nil {
		return result
	}
	return clean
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

// ValidateChange 校验一次会话内的资源选择变化。
func (l *Library) ValidateChange(change store.PreferenceChange, expert *CompiledExpert) error {
	var selectedSkills []string
	if change.Kind == "skill_selection" {
		selectedSkills = change.IDs
	} else if change.Kind == "resource" && change.Enabled != nil && *change.Enabled {
		selectedSkills = []string{change.ID}
	}
	if l.source != nil && l.source.Ready("skills") {
		visible := map[string]bool{}
		for _, skill := range l.source.ServerSkills() {
			visible["skill/server/"+skill.ID] = true
		}
		for _, id := range selectedSkills {
			if strings.HasPrefix(id, "skill/server/") && !visible[id] {
				return errors.New("所选技能已不可用，请刷新技能列表后重新选择")
			}
		}
	}
	if err := l.ValidateRuleChange(change); err != nil {
		return err
	}
	if change.Kind == "resource" && change.Enabled != nil && !*change.Enabled && expert != nil {
		for _, c := range expert.Definition.Connectors {
			if c.Required && store.ConnectorEnabledKey(c.ConnectorID) == change.ID {
				return errors.New("专家必需的工具不能关闭")
			}
		}
	}
	if change.Kind == "connector_credential" {
		valid := false
		if l.source != nil {
			for _, connector := range l.source.Connectors() {
				if connector["id"] != change.ConnectorID || connector["authorization_mode"] != "independent" {
					continue
				}
				for _, item := range listAny(connector["credentials"]) {
					credential, _ := item.(map[string]any)
					if credential != nil && credential["id"] == change.CredentialID && credential["authorization_status"] == "authorized" && credential["mcp_gateway"] != nil {
						valid = true
					}
				}
			}
		}
		if !valid {
			return errors.New("凭证不存在或需要重新认证")
		}
	}
	return nil
}

// ResolveConnectors 解析会话的连接器；没有账号目录时只报缺失的必需依赖。
// 目录就绪后，绑定里指向已删除连接器或凭证的条目不再送去解析，也不再写回会话：
// 服务端会因为一个不存在的 ID 拒绝整次解析，而用户在工具菜单里已经看不到它，无从取消。
func (l *Library) ResolveConnectors(ctx context.Context, preferences store.ResourcePreferences, expert *CompiledExpert) (*Resolved, error) {
	var dependencies []ConnectorDependency
	if expert != nil {
		dependencies = expert.Definition.Connectors
	}
	var catalog []map[string]any
	catalogReady := false
	if l.source != nil {
		catalog = l.source.Connectors()
		catalogReady = l.source.Ready("connectors")
	}
	stale := staleBindings(preferences.ConnectorBindings, catalog, catalogReady)
	if len(stale) > 0 && l.log != nil {
		l.log("connector resolution: dropped bindings no longer in the directory: " + strings.Join(sortedKeys(stale), ", "))
	}
	selected := map[string]bool{}
	var order []string
	add := func(id string) {
		if !selected[id] {
			selected[id] = true
			order = append(order, id)
		}
	}
	for _, connector := range catalog {
		id, _ := connector["id"].(string)
		if preferences.Enabled[store.ConnectorEnabledKey(id)] {
			add(id)
		}
	}
	for _, id := range sortedKeys(preferences.ConnectorBindings) {
		if !stale[id] && preferences.Enabled[store.ConnectorEnabledKey(id)] {
			add(id)
		}
	}
	for _, c := range dependencies {
		if c.Required || preferences.Enabled[store.ConnectorEnabledKey(c.ConnectorID)] {
			add(c.ConnectorID)
		}
	}
	bindings := map[string]string{}
	for id, credential := range preferences.ConnectorBindings {
		if selected[id] && !stale[id] {
			bindings[id] = credential
		}
	}
	if l.source == nil {
		issues := []map[string]any{}
		for _, c := range dependencies {
			if c.Required {
				issues = append(issues, map[string]any{"connector_id": c.ConnectorID, "code": "missing_connector", "blocking": true})
			}
		}
		return &Resolved{Connectors: []map[string]any{}, Issues: issues, Bindings: bindings}, nil
	}
	serverExpert := expert != nil && expert.Server
	if len(selected) == 0 && !serverExpert {
		return &Resolved{Connectors: []map[string]any{}, Issues: []map[string]any{}, Bindings: bindings}, nil
	}
	ruleIDs := []string{}
	for _, rule := range l.SelectedRules(preferences, expert) {
		if strings.HasPrefix(rule.ID, "rule/server/") {
			ruleIDs = append(ruleIDs, rule.ReferenceID)
		}
	}
	skillIDs := []string{}
	l.mu.Lock()
	for _, skill := range l.Skills {
		if strings.HasPrefix(skill.ID, "skill/server/") && preferences.Enabled[skill.ID] {
			skillIDs = append(skillIDs, strings.TrimPrefix(skill.ID, "skill/server/"))
		}
	}
	l.mu.Unlock()
	connectorIDs := []string{}
	for _, id := range order {
		dependent := false
		for _, c := range dependencies {
			if c.ConnectorID == id {
				dependent = true
			}
		}
		if !serverExpert || !dependent {
			connectorIDs = append(connectorIDs, id)
		}
	}
	input := map[string]any{"rule_ids": ruleIDs, "skill_ids": skillIDs, "connector_ids": connectorIDs, "connector_bindings": bindings}
	if serverExpert {
		input["expert_id"] = expert.ID
	}
	result, err := l.source.Resolve(ctx, input)
	if err != nil {
		return nil, err
	}
	issues := []map[string]any{}
	for _, issue := range result.Issues {
		id, _ := issue["connector_id"].(string)
		if blocking, _ := issue["blocking"].(bool); blocking && l.log != nil {
			// 只记录身份与选择，避免凭据、网关地址或响应正文进入诊断日志。
			code, _ := issue["code"].(string)
			expertID := ""
			if expert != nil {
				expertID = expert.ID
			}
			l.log(fmt.Sprintf("connector resolution issue: connector_id=%q code=%q selected=%t selected_connector_ids=%q expert_id=%q", id, code, selected[id], order, expertID))
		}
		if id == "" || selected[id] {
			issues = append(issues, issue)
		}
	}
	connectors := []map[string]any{}
	for _, connector := range result.Connectors {
		id, _ := connector["id"].(string)
		if !selected[id] {
			continue
		}
		var dependency *ConnectorDependency
		for i := range dependencies {
			if dependencies[i].ConnectorID == id {
				dependency = &dependencies[i]
			}
		}
		if dependency != nil {
			tools := []any{}
			raw, hasRaw := connector[resourcesync.RawToolsKey].([]string)
			kept := []string{}
			for index, item := range listAny(connector["tools"]) {
				tool, _ := item.(map[string]any)
				name, _ := tool["name"].(string)
				if (len(dependency.ToolAllowlist) == 0 || containsString(dependency.ToolAllowlist, name)) && !containsString(dependency.ToolDenylist, name) {
					tools = append(tools, item)
					if hasRaw && index < len(raw) {
						kept = append(kept, raw[index])
					}
				}
			}
			connector["tools"] = tools
			if hasRaw {
				connector[resourcesync.RawToolsKey] = kept
			}
		}
		if connector["authorization_mode"] == "independent" {
			credential, _ := connector["credential_id"].(string)
			if credential == "" || (bindings[id] != "" && bindings[id] != credential) {
				return nil, errors.New("Invalid credential resolution")
			}
			bindings[id] = credential
		}
		if dependency != nil && dependency.Required && !anyToolEnabled(connector) {
			issues = append(issues, map[string]any{"connector_id": id, "code": "tools_unavailable", "blocking": true})
		}
		connectors = append(connectors, connector)
	}
	for _, d := range dependencies {
		if !d.Required {
			continue
		}
		present := false
		for _, connector := range connectors {
			if connector["id"] == d.ConnectorID {
				present = true
			}
		}
		blocked := false
		for _, issue := range issues {
			if b, _ := issue["blocking"].(bool); b && issue["connector_id"] == d.ConnectorID {
				blocked = true
			}
		}
		if !present && !blocked {
			issues = append(issues, map[string]any{"connector_id": d.ConnectorID, "code": "missing_connector", "blocking": true})
		}
	}
	anyBlocking := false
	for _, issue := range issues {
		if b, _ := issue["blocking"].(bool); b {
			anyBlocking = true
		}
	}
	generalIssue := false
	for _, issue := range result.Issues {
		if id, ok := issue["connector_id"].(string); !ok || id == "" {
			generalIssue = true
		}
	}
	if !result.Available && !anyBlocking && generalIssue {
		issues = append(issues, map[string]any{"code": "expert_unavailable", "blocking": true})
	}
	merged := map[string]string{}
	for id, credential := range preferences.ConnectorBindings {
		if !stale[id] {
			merged[id] = credential
		}
	}
	for id, credential := range bindings {
		merged[id] = credential
	}
	return &Resolved{Connectors: connectors, Issues: issues, Bindings: merged}, nil
}

// UnauthorizedBindings 列出绑定的凭证按目录已需要重新认证的连接器名字（按名字排序）。
// 服务端整体以 403 拒绝解析时不会说是哪一个，用它告诉用户；目录里没有名字就给 ID。
func (l *Library) UnauthorizedBindings(preferences store.ResourcePreferences) []string {
	if l.source == nil {
		return nil
	}
	var out []string
	for _, connector := range l.source.Connectors() {
		id, _ := connector["id"].(string)
		credential := preferences.ConnectorBindings[id]
		if credential == "" || !preferences.Enabled[store.ConnectorEnabledKey(id)] {
			continue
		}
		for _, item := range listAny(connector["credentials"]) {
			c, _ := item.(map[string]any)
			if c == nil || c["id"] != credential || c["authorization_status"] == "authorized" {
				continue
			}
			name, _ := connector["name"].(string)
			if name == "" {
				name = id
			}
			out = append(out, name)
		}
	}
	sort.Strings(out)
	return out
}

// staleBindings 找出目录里已经没有的绑定：连接器被删了，或独立授权连接器上绑定的凭证被删了。
// 目录未就绪时不下判断，沿用原绑定。
func staleBindings(bindings map[string]string, catalog []map[string]any, ready bool) map[string]bool {
	out := map[string]bool{}
	if !ready {
		return out
	}
	known := map[string]map[string]any{}
	for _, connector := range catalog {
		if id, _ := connector["id"].(string); id != "" {
			known[id] = connector
		}
	}
	for id, credential := range bindings {
		connector, listed := known[id]
		if !listed {
			out[id] = true
			continue
		}
		if connector["authorization_mode"] != "independent" {
			continue
		}
		found := false
		for _, item := range listAny(connector["credentials"]) {
			if c, _ := item.(map[string]any); c != nil && c["id"] == credential {
				found = true
			}
		}
		if !found {
			out[id] = true
		}
	}
	return out
}

func jsonText(value any) string {
	data, err := json.Marshal(value)
	if err != nil {
		return "null"
	}
	return string(data)
}

func sortedKeys[V any](m map[string]V) []string {
	keys := make([]string, 0, len(m))
	for key := range m {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	return keys
}

// enabledToolNames 是解析结果里没被停用的工具名。
func enabledToolNames(connector map[string]any) []string {
	names := []string{}
	for _, item := range listAny(connector["tools"]) {
		tool, _ := item.(map[string]any)
		if enabled, ok := tool["enabled"].(bool); ok && !enabled {
			continue
		}
		if name, ok := tool["name"].(string); ok {
			names = append(names, name)
		}
	}
	return names
}

func anyToolEnabled(connector map[string]any) bool {
	for _, item := range listAny(connector["tools"]) {
		tool, _ := item.(map[string]any)
		if enabled, ok := tool["enabled"].(bool); !ok || enabled {
			return true
		}
	}
	return false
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

// SplitToolNames 分出能下发的工具：含协议不接受的字符的一律放进 dropped（引擎不清理字符）；limit 大于 0 时，
// 完整名 mcp__<服务名>__<工具> 超出它的也放进 dropped。limit 为 0 表示长度交给引擎（超过 128 字节会缩成别名）。
func SplitToolNames(server string, tools []string, limit int) (kept, dropped []string) {
	kept = []string{}
	for _, tool := range tools {
		if !modelSafe.MatchString(tool) || limit > 0 && len("mcp__"+server+"__"+tool) > limit {
			dropped = append(dropped, tool)
			continue
		}
		kept = append(kept, tool)
	}
	return kept, dropped
}

// exactToolNames 留下引擎接受的工具名写法（非空、两端没有空白）；其余的不进过滤器，免得整份配置被拒。
func exactToolNames(names []string) []string {
	var out []string
	for _, name := range names {
		if name != "" && strings.TrimSpace(name) == name {
			out = append(out, name)
		}
	}
	return out
}

// Configuration 算出会话的 resource_config。limit 是运行时要替引擎守的工具名长度上限（见 engine.ModelConfig.ToolNameLimit，
// 0 表示长度交给引擎），名字不被模型接受的连接器工具不下发，记在 DroppedTools 上。
func (l *Library) Configuration(revision int64, gatewayKey string, expert *CompiledExpert, preferences *store.ResourcePreferences, resolved []map[string]any, limit int) *engine.ResourceConfig {
	l.mu.Lock()
	defer l.mu.Unlock()
	var prefs store.ResourcePreferences
	defaultEnabled := preferences == nil
	if preferences != nil {
		prefs = *preferences
	} else {
		prefs = l.local.ResourcePreferences()
	}
	locals := l.local.McpConfig()
	localNames := make([]string, 0, len(locals))
	for _, server := range locals {
		localNames = append(localNames, server.Name)
	}
	resolvedIDs := make([]string, 0, len(resolved))
	for _, connector := range resolved {
		if id, _ := connector["id"].(string); id != "" {
			resolvedIDs = append(resolvedIDs, id)
		}
	}
	names := l.ServerNamesFor(localNames, resolvedIDs)
	servers := []engine.MCPServer{}
	for _, server := range locals {
		server.PreferenceKey = server.Name
		server.DisplayName = server.Name
		server.Name = names.Local[server.Name]
		servers = append(servers, server)
	}
	// availableTools 是每个连接器没被停用的工具，用来判断「一个工具都下发不了」是不是名字造成的
	availableTools := map[string][]string{}
	var connectors []map[string]any
	if l.source != nil {
		connectors = l.source.Connectors()
	}
	for _, connector := range resolved {
		if gatewayKey == "" || !resourcesync.IsCallableConnector(connector) {
			continue
		}
		id, _ := connector["id"].(string)
		serverName := names.Connector(id)
		available := enabledToolNames(connector)
		tools, dropped := SplitToolNames(serverName, available, limit)
		filter := &engine.ToolFilter{Whitelist: tools}
		if blocked := exactToolNames(dropped); len(blocked) > 0 {
			// 超限的工具同时进黑名单：专家的白名单、能力的收窄规则改写白名单后也放不出它们
			filter.Blacklist = blocked
		}
		availableTools[id] = available
		var credential map[string]any
		for _, known := range connectors {
			if known["id"] != id {
				continue
			}
			for _, item := range listAny(known["credentials"]) {
				if c, _ := item.(map[string]any); c != nil && c["id"] == connector["credential_id"] {
					credential = c
				}
			}
		}
		// 引擎只在工具过滤变化时复用连接；公开的目录指纹让重新授权或结构变化时重连并发现当前工具
		var credentialRevision, configRevision any
		if credential != nil {
			credentialRevision, configRevision = credential["revision"], credential["config_revision"]
		}
		// 与 TS 的 JSON.stringify 同一串字节：tools 用服务端原文，键序不变
		fingerprint := []byte("[" + jsonText(connector["credential_id"]) + "," + jsonText(credentialRevision) + "," + jsonText(configRevision) + "," + jsonText(connector["tools_version"]) + "," + resourcesync.ToolsJSON(connector) + "]")
		gateway, _ := connector["mcp_gateway"].(map[string]any)
		gatewayURL, _ := gateway["url"].(string)
		displayName, _ := connector["name"].(string)
		description, _ := connector["description"].(string)
		// 解析结果可能只含连接信息，展示元数据从同 ID 的账号目录补齐。
		for _, known := range connectors {
			if known["id"] == id {
				if displayName == "" {
					displayName, _ = known["name"].(string)
				}
				if description == "" {
					description, _ = known["description"].(string)
				}
				break
			}
		}
		enabled := len(tools) > 0
		servers = append(servers, engine.MCPServer{Name: serverName, DisplayName: displayName, Description: description, Transport: "streamable-http", URL: gatewayURL, Headers: map[string]string{"Authorization": "Bearer " + gatewayKey, "X-MonkeyAI-Resource-Version": hashHex(fingerprint)}, Enabled: &enabled, ToolFilter: filter, Connector: &engine.MCPConnector{ID: id, Provider: id}, PreferenceKey: store.ConnectorServerKey(id), DroppedTools: dropped})
	}
	// 服务名按分配规则不会重复；万一重复，留第一个，引擎遇到重名会拒绝整份配置
	unique := map[string]bool{}
	kept := servers[:0]
	for _, server := range servers {
		if !unique[server.Name] {
			unique[server.Name] = true
			kept = append(kept, server)
		}
	}
	servers = kept
	for i := range servers {
		server := &servers[i]
		policyDisabled := false
		// nameBlocked：连接器本来有可用的工具，却因为名字不被模型接受一个都下发不了。白名单为空在引擎里表示不限，
		// 专家的白名单又会改写过滤器，所以按可用工具与丢弃记录判断，不看过滤器
		nameBlocked := false
		if server.Connector != nil {
			for _, connector := range resolved {
				id, _ := connector["id"].(string)
				if id == server.Connector.ID && !anyToolEnabled(connector) {
					policyDisabled = true
				}
			}
			if available := availableTools[server.Connector.ID]; len(available) > 0 && len(server.DroppedTools) == len(available) {
				nameBlocked = true
			}
		}
		if expert != nil && server.Connector != nil {
			for _, provider := range expert.Definition.Connectors {
				if provider.ConnectorID != server.Connector.ID {
					continue
				}
				// 显式过滤会在引擎里覆盖专家默认值：这里先取交集
				inheritedWhitelist := provider.ToolAllowlist
				explicitWhitelist := []string{}
				explicitBlacklist := []string{}
				if server.ToolFilter != nil {
					explicitWhitelist = server.ToolFilter.Whitelist
					explicitBlacklist = server.ToolFilter.Blacklist
				}
				var whitelist []string
				switch {
				case len(inheritedWhitelist) > 0 && len(explicitWhitelist) > 0:
					whitelist = []string{}
					for _, name := range inheritedWhitelist {
						if containsString(explicitWhitelist, name) {
							whitelist = append(whitelist, name)
						}
					}
					if len(whitelist) == 0 {
						policyDisabled = true
						// 专家允许的工具里有没被停用的，只是名字都不被接受
						for _, name := range inheritedWhitelist {
							if containsString(availableTools[server.Connector.ID], name) {
								nameBlocked = true
							}
						}
					}
				case len(inheritedWhitelist) > 0:
					whitelist = append([]string{}, inheritedWhitelist...)
				default:
					whitelist = append([]string{}, explicitWhitelist...)
				}
				blacklist := []string{}
				seen := map[string]bool{}
				for _, name := range append(append([]string{}, provider.ToolDenylist...), explicitBlacklist...) {
					if !seen[name] {
						seen[name] = true
						blacklist = append(blacklist, name)
					}
				}
				if whitelist == nil {
					whitelist = []string{}
				}
				server.ToolFilter = &engine.ToolFilter{Whitelist: whitelist, Blacklist: blacklist}
			}
		}
		enabled := false
		if value, set := prefs.Enabled["mcp/"+server.PreferenceKey]; set {
			enabled = value
		} else if defaultEnabled {
			enabled = server.Enabled == nil || *server.Enabled
		}
		server.NameBlocked = nameBlocked
		enabled = !policyDisabled && !nameBlocked && enabled
		server.Enabled = &enabled
		states := map[string]bool{}
		if defaultEnabled {
			for name, value := range server.ToolStates {
				states[name] = value
			}
		}
		for name, value := range prefs.ToolStates[server.PreferenceKey] {
			states[name] = value
		}
		server.ToolStates = states
	}
	requiredSkills := map[string]bool{}
	if expert != nil {
		for _, id := range expert.Definition.SkillIDs {
			requiredSkills[id] = true
		}
	}
	skills := []engine.ResourceRef{}
	for _, skill := range l.Skills {
		if !skill.Enabled || skill.Error != "" || !prefs.Enabled[skill.ID] || requiredSkills[skill.ID] {
			continue
		}
		enabled := skill.Enabled
		if value, set := prefs.Enabled[skill.ID]; set {
			enabled = enabled && value
		} else {
			enabled = enabled && defaultEnabled
		}
		skills = append(skills, engine.ResourceRef{ID: skill.ID, Path: skill.Path, Version: skill.Version, Enabled: enabled})
	}
	experts := []engine.ResourceRef{}
	for _, e := range l.Experts {
		if expert != nil && e.ID == expert.ID {
			continue
		}
		experts = append(experts, engine.ResourceRef{ID: e.ID, Path: e.Path, Version: e.Version, Enabled: e.Enabled})
	}
	if expert != nil {
		experts = append(experts, engine.ResourceRef{ID: expert.ID, Path: expert.Path, Version: expert.Version, Enabled: expert.Enabled})
	}
	builtin := engine.ToolFilter{Whitelist: prefs.BuiltinTools.Whitelist, Blacklist: prefs.BuiltinTools.Blacklist}
	return &engine.ResourceConfig{Revision: revision, Rules: l.ruleReferencesLocked(prefs, expert), Skills: skills, Experts: experts, BuiltinTools: builtin, MCPConfig: engine.MCPConfig{Servers: servers}}
}

// Retain 给一份配置登记租约：准备期间与活动会话引用的版本目录不被回收。
func (l *Library) Retain(sessionID string, config *engine.ResourceConfig, expert *CompiledExpert) {
	l.mu.Lock()
	defer l.mu.Unlock()
	paths := map[string]bool{}
	for _, ref := range append(append([]engine.ResourceRef{}, config.Skills...), config.Experts...) {
		if ref.Enabled && l.owned(ref.Path) {
			paths[ref.Path] = true
		}
	}
	l.leases[sessionID+"/"+fmt.Sprint(config.Revision)] = &lease{paths: paths, config: config}
	sources := l.leases[sessionID+"/sources"]
	if sources == nil {
		sources = &lease{paths: map[string]bool{}}
		l.leases[sessionID+"/sources"] = sources
	}
	for path := range paths {
		sources.paths[path] = true
	}
	if !strings.HasPrefix(sessionID, "create-") {
		previous := l.sessionSources[sessionID]
		if previous == nil {
			previous = map[string]bool{}
		}
		size := len(previous)
		for path := range sources.paths {
			previous[path] = true
		}
		if len(previous) != size {
			l.sessionSources[sessionID] = previous
			l.saveSessionSourcesLocked()
		}
	}
	if expert != nil {
		l.leases[sessionID+"/expert"] = &lease{paths: map[string]bool{expert.Path: true}}
	}
}

// Settled：引擎确认了某个 revision 之后，释放更早的准备期租约。
func (l *Library) Settled(sessionID string, snapshot *engine.ResourceSnapshot) {
	l.mu.Lock()
	defer l.mu.Unlock()
	for key, entry := range l.leases {
		if !strings.HasPrefix(key, sessionID+"/") || entry.config == nil || entry.config.Revision > snapshot.Revision {
			continue
		}
		pending := false
		for _, item := range snapshot.Items {
			if (item.Kind == "skill" || item.Kind == "expert") && item.Status == "preparing" {
				pending = true
			}
		}
		if !pending {
			delete(l.leases, key)
		}
	}
	l.collectLocked()
}

// Release 放掉一个会话（或准备期 id）的全部租约。
func (l *Library) Release(sessionID string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	for key := range l.leases {
		if strings.HasPrefix(key, sessionID+"/") {
			delete(l.leases, key)
		}
	}
	l.collectLocked()
}

// Discard 放掉某个 revision 的租约。
func (l *Library) Discard(sessionID string, revision int64) {
	l.mu.Lock()
	defer l.mu.Unlock()
	delete(l.leases, sessionID+"/"+fmt.Sprint(revision))
	l.collectLocked()
}

// ForgetSession：会话删除。
func (l *Library) ForgetSession(sessionID string) {
	l.mu.Lock()
	if _, ok := l.sessionSources[sessionID]; ok {
		delete(l.sessionSources, sessionID)
		l.saveSessionSourcesLocked()
	}
	l.mu.Unlock()
	l.Release(sessionID)
}

func (l *Library) saveSessionSourcesLocked() {
	out := map[string][]string{}
	for id, paths := range l.sessionSources {
		var list []string
		for path := range paths {
			rel, _ := filepath.Rel(l.root, path)
			list = append(list, filepath.ToSlash(rel))
		}
		sort.Strings(list)
		out[id] = list
	}
	data, _ := json.MarshalIndent(out, "", "  ")
	_ = os.MkdirAll(l.root, 0o700)
	_ = os.WriteFile(filepath.Join(l.root, ".session-resource-versions.json"), append(data, '\n'), 0o600)
}

var localPackage = regexp.MustCompile(`^(?:skills|experts)/(?:team|user|shared)/local/[^/]+/[a-f0-9]{64}$`)

func (l *Library) collectLocked() {
	keep := map[string]bool{}
	for path := range l.current {
		keep[path] = true
	}
	for _, entry := range l.leases {
		for path := range entry.paths {
			keep[path] = true
		}
	}
	for _, paths := range l.sessionSources {
		for path := range paths {
			keep[path] = true
		}
	}
	// 两个目录都拉到了才回收；清单缺失的专家由 PackagePaths 继续保护它上一轮的包
	if l.source == nil || l.source.CanPrunePackages() {
		var retired []string
		for path := range l.known {
			if keep[path] {
				continue
			}
			rel, _ := filepath.Rel(l.root, path)
			if l.source == nil && !localPackage.MatchString(filepath.ToSlash(rel)) {
				continue
			}
			retired = append(retired, path)
		}
		sort.Strings(retired)
		if l.source != nil {
			var owned []string
			for _, path := range retired {
				if l.owned(path) {
					owned = append(owned, path)
				}
			}
			l.source.ForgetPackages(owned)
		}
		for _, path := range retired {
			if l.owned(path) {
				_ = os.RemoveAll(path)
			}
			delete(l.known, path)
		}
	}
	var entries []string
	for path := range l.known {
		rel, _ := filepath.Rel(l.root, path)
		entries = append(entries, filepath.ToSlash(rel))
	}
	sort.Strings(entries)
	if entries == nil {
		entries = []string{}
	}
	serialized, _ := json.Marshal(entries)
	if string(serialized) == l.lastLedger {
		return
	}
	data, _ := json.MarshalIndent(entries, "", "  ")
	_ = os.MkdirAll(l.root, 0o700)
	_ = os.WriteFile(l.ledger, append(data, '\n'), 0o600)
	l.lastLedger = string(serialized)
}
