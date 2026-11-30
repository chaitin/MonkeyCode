/**
 * [INPUT]: 依赖本机资源文件、store 共用的技能目录字节上限与原子写入，以及 Library 编目后的规则、技能和专家定义。
 * [OUTPUT]: 提供本机技能导入删除、专家定义读写、技能与专家包编译；按内容摘要发布版本目录，保留专家展示翻译。
 * [POS]: Library 的资源包边界；从定义与依赖生成引擎可读文件，目录编目由 library.go 驱动，引用和回收交给 library_lifetime。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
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

	"github.com/chaitin/MonkeyAI/runtime/internal/expertflow"
	"github.com/google/uuid"

	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	resourcesync "github.com/chaitin/MonkeyAI/runtime/internal/sync"
	"github.com/chaitin/MonkeyAI/runtime/internal/text"
)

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
		if err := store.CheckSkillDirectorySize(total); err != nil {
			return err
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
	if err := store.WriteJSON(filepath.Join(target, "resource.json"), record); err != nil {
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
	role, routes, flowErr := expertflow.Split(d.Prompt)
	if flowErr != nil {
		return fail(flowErr.Error())
	}
	files := []zipEntry{{name: "agents/expert.md", data: []byte(role)}}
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
	if len(routes) > 0 {
		root := "expert-flow-" + hashHex([]byte(d.ID))[:16]
		names := map[string]string{}
		taken := map[string]bool{root: true}
		for _, sk := range skills {
			if taken[sk.Name] {
				return fail("工作流技能名称重复：" + sk.Name)
			}
			taken[sk.Name] = true
			names[strings.TrimPrefix(sk.ID, "skill/server/")] = sk.Name
		}
		data, err := expertflow.Compile(routes, names)
		if err != nil {
			return fail(err.Error())
		}
		titles := []string{}
		for _, r := range routes {
			titles = append(titles, r.Name)
		}
		path := "skills/owned-flow"
		files = append(files, zipEntry{name: path + "/workflow.json", data: data}, zipEntry{name: path + "/SKILL.md", data: []byte("---\nname: " + root + "\ndescription: 运行此专家定义的工作流\n---\n按选定路线完成当前步骤。\n")})
		skillRefs = append(skillRefs, map[string]string{"path": path})
		skills = append(skills, ExpertSkill{ID: root, Name: root, Description: "专家工作流"})
		files[0].data = []byte(role + "\n\n匹配这些流程时，先加载技能 " + root + "，再选择对应路线：" + strings.Join(titles, "、"))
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
