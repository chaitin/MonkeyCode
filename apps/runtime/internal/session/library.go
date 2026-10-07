package session

import (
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

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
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

var frontmatter = regexp.MustCompile(`(?s)^---\r?\n(.*?)\r?\n(?:---|\.\.\.)(?:\r?\n|$)`)
var frontmatterLine = regexp.MustCompile(`^([A-Za-z_][A-Za-z0-9_-]*):\s*(.*)$`)

// ParseSkillMeta 读 name / description / visibility；读不到 name 或 description 报错。
func ParseSkillMeta(markdown string) (SkillMeta, error) {
	markdown = strings.TrimPrefix(markdown, "\uFEFF")
	match := frontmatter.FindStringSubmatch(markdown)
	if match == nil {
		return SkillMeta{}, errors.New("Invalid SKILL.md metadata")
	}
	fields := map[string]string{}
	for _, line := range strings.Split(match[1], "\n") {
		line = strings.TrimRight(line, "\r")
		if kv := frontmatterLine.FindStringSubmatch(line); kv != nil {
			value := strings.TrimSpace(kv[2])
			if len(value) >= 2 && (value[0] == '"' && value[len(value)-1] == '"' || value[0] == '\'' && value[len(value)-1] == '\'') {
				value = value[1 : len(value)-1]
			}
			fields[kv[1]] = value
		}
	}
	name, hasName := fields["name"]
	description, hasDescription := fields["description"]
	if !hasName || strings.TrimSpace(name) == "" || !hasDescription {
		return SkillMeta{}, errors.New("Invalid SKILL.md metadata")
	}
	invokable := fields["visibility"] != "internal" && !regexp.MustCompile(`[\s/\\]`).MatchString(name)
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
	if !filepath.IsAbs(source) {
		return nil, errors.New("Select a skill ZIP or folder")
	}
	info, err := os.Stat(source)
	if err != nil || !info.IsDir() {
		return nil, errors.New("Select a skill ZIP or folder")
	}
	entries, err := readSkillDirectory(source)
	if err != nil {
		return nil, err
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
	Resolve(input map[string]any) (map[string]any, error)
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

// Refresh 重新编目：规则文件、本机技能、本机专家包。
func (l *Library) Refresh() {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.current = map[string]bool{}
	userRules := l.local.MyRules()
	rules := []ConversationRule{}
	if strings.TrimSpace(userRules) != "" {
		rules = append(rules, ConversationRule{ID: "rule/local/my-rules", ReferenceID: "local/my-rules", Name: "我的规则", Content: userRules, Source: "personal", Origin: "local", Scope: "mine", Required: false})
	}
	l.Rules = rules
	if err := syncRuleFiles(l.profileDir, l.Rules, l.source == nil || l.source.RulesReady()); err != nil {
		l.log("rule files: " + err.Error())
	}
	skills := []CompiledSkill{}
	packages := map[string]*CompiledSkill{}
	for _, skill := range LocalSkills(l.profileDir) {
		compiled, err := l.compileLocalSkill(skill)
		if err != nil {
			skills = append(skills, CompiledSkill{ID: skill.ID, Path: filepath.Join(l.root, ".unavailable", hashHex([]byte(skill.ID))), Version: "unavailable", Enabled: true, Scope: "mine", Origin: "local", Name: skill.Name, Description: skill.Description, Error: "skill_package_unavailable"})
			continue
		}
		skills = append(skills, compiled)
		packages[compiled.ID] = &skills[len(skills)-1]
	}
	l.Skills = skills
	experts := []CompiledExpert{}
	definitions, err := LocalExperts(l.profileDir)
	if err != nil {
		l.log("local experts: " + err.Error())
	}
	ruleContents := map[string]string{}
	if strings.TrimSpace(userRules) != "" {
		ruleContents["local/my-rules"] = userRules
	}
	for _, definition := range definitions {
		experts = append(experts, l.compileExpert(definition, packages, ruleContents))
	}
	l.Experts = experts
	currentIDs := map[string]bool{}
	for _, definition := range definitions {
		currentIDs[definition.ID] = true
	}
	for id := range l.expertVersions {
		if !currentIDs[id] {
			delete(l.expertVersions, id)
		}
	}
	content, _ := json.Marshal([]any{l.Rules, l.Skills, expertSummaries(l.Experts), l.local.McpConfig()})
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

func (l *Library) compileExpert(d ExpertDefinition, packages map[string]*CompiledSkill, rules map[string]string) CompiledExpert {
	base := CompiledExpert{ID: d.ID, Scope: "mine", Origin: "local", Definition: d, Skills: []ExpertSkill{}}
	fail := func(reason string) CompiledExpert {
		out := base
		out.Path = filepath.Join(l.root, ".unavailable", hashHex([]byte(d.ID)))
		out.Version = "unavailable"
		out.Error = reason
		return out
	}
	files := []zipEntry{{name: "agents/expert.md", data: []byte(d.Prompt)}}
	var inputs []string
	conversationRules := map[string]bool{"local/my-rules": true}
	for _, rule := range l.Rules {
		conversationRules[rule.ReferenceID] = true
	}
	type ref struct {
		Name string `json:"name"`
		Path string `json:"path"`
	}
	ruleRefs := []ref{}
	for index, id := range d.RuleIDs {
		if conversationRules[id] {
			continue
		}
		content, ok := rules[id]
		if !ok {
			return fail("expert_rule_unavailable")
		}
		path := fmt.Sprintf("rules/%d.md", index)
		files = append(files, zipEntry{name: path, data: []byte(content)})
		inputs = append(inputs, hashHex([]byte(content)))
		ruleRefs = append(ruleRefs, ref{Name: "rule/" + id, Path: path})
	}
	type dependency struct {
		Path    string `json:"path"`
		Version string `json:"version"`
	}
	var dependencies []dependency
	for _, id := range d.SkillIDs {
		skill := packages[id]
		if skill == nil {
			return fail("expert_skill_unavailable")
		}
		dependencies = append(dependencies, dependency{Path: skill.Path, Version: skill.Version})
	}
	keyData, _ := json.Marshal([]any{d, inputs, "mine", "local", dependencies})
	key := string(keyData)
	remembered, hasRemembered := l.expertVersions[d.ID]
	folder := ResourceFolder(l.profileDir, "experts", "mine", d.ID, "local")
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
	providers := []map[string]any{}
	for _, c := range d.Connectors {
		allow := c.ToolAllowlist
		if allow == nil {
			allow = []string{}
		}
		deny := c.ToolDenylist
		if deny == nil {
			deny = []string{}
		}
		providers = append(providers, map[string]any{"identifier": c.ConnectorID, "required": c.Required, "tool_filter": map[string]any{"whitelist": allow, "blacklist": deny}})
	}
	manifest := map[string]any{"schema_version": 1, "id": d.ID, "name": d.Name, "description": d.Description, "prompt_file": "agents/expert.md", "default_model": d.DefaultModel, "builtin_tools": d.BuiltinTools, "rules": ruleRefs, "skills": skillRefs, "connector_providers": providers}
	if d.Category != "" {
		manifest["category"] = d.Category
	}
	if d.Tags != nil {
		manifest["tags"] = d.Tags
	}
	encoded, _ := json.MarshalIndent(manifest, "", "  ")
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
	if expert != nil {
		for _, dependency := range expert.Definition.Connectors {
			key := "mcp/" + store.ConnectorName(dependency.ConnectorID)
			if dependency.Required {
				result.Enabled[key] = true
			} else if _, set := result.Enabled[key]; !set {
				result.Enabled[key] = true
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
	if err := l.ValidateRuleChange(change); err != nil {
		return err
	}
	if change.Kind == "resource" && change.Enabled != nil && !*change.Enabled && expert != nil {
		for _, c := range expert.Definition.Connectors {
			if c.Required && "mcp/"+store.ConnectorName(c.ConnectorID) == change.ID {
				return errors.New("专家必需的工具不能关闭")
			}
		}
	}
	if change.Kind == "connector_credential" {
		return errors.New("凭证不存在或需要重新认证")
	}
	return nil
}

// ResolveConnectors 解析会话的连接器；没有账号目录时只报缺失的必需依赖。
func (l *Library) ResolveConnectors(preferences store.ResourcePreferences, expert *CompiledExpert) (*Resolved, error) {
	var dependencies []ConnectorDependency
	if expert != nil {
		dependencies = expert.Definition.Connectors
	}
	bindings := map[string]string{}
	for id, credential := range preferences.ConnectorBindings {
		bindings[id] = credential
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
	return &Resolved{Connectors: []map[string]any{}, Issues: []map[string]any{}, Bindings: bindings}, nil
}

// Configuration 算出会话的 resource_config。
func (l *Library) Configuration(revision int64, gatewayKey string, expert *CompiledExpert, preferences *store.ResourcePreferences, resolved []map[string]any) *engine.ResourceConfig {
	l.mu.Lock()
	defer l.mu.Unlock()
	var prefs store.ResourcePreferences
	defaultEnabled := preferences == nil
	if preferences != nil {
		prefs = *preferences
	} else {
		prefs = l.local.ResourcePreferences()
	}
	servers := []engine.MCPServer{}
	for _, server := range l.local.McpConfig() {
		servers = append(servers, server)
	}
	unique := map[string]bool{}
	for i := range servers {
		server := &servers[i]
		if unique[server.Name] {
			continue
		}
		unique[server.Name] = true
		enabled := false
		if value, set := prefs.Enabled["mcp/"+server.Name]; set {
			enabled = value
		} else if defaultEnabled {
			enabled = server.Enabled == nil || *server.Enabled
		}
		server.Enabled = &enabled
		states := map[string]bool{}
		if defaultEnabled {
			for name, value := range server.ToolStates {
				states[name] = value
			}
		}
		for name, value := range prefs.ToolStates[server.Name] {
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
	for path := range l.known {
		if keep[path] {
			continue
		}
		rel, _ := filepath.Rel(l.root, path)
		if l.source == nil && !localPackage.MatchString(filepath.ToSlash(rel)) {
			continue
		}
		if l.owned(path) {
			_ = os.RemoveAll(path)
		}
		delete(l.known, path)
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
