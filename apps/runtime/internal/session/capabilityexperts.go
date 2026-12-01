/**
 * [INPUT]: 依赖能力清单声明、本机专家目录与资源包发布函数。
 * [OUTPUT]: 将校验后的能力专家加入资源目录，为只读详情保留包内规则正文与展示翻译；引擎清单不含展示翻译，读取或发布失败保留原因。
 * [POS]: Library.Refresh 的专家编译步骤；能力专家不能覆盖同 ID 的账号专家。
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
	"strconv"
	"strings"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

// 能力随清单带来的专家包（清单的 provides.experts，docs/RUNTIME-ARCHITECTURE.md 4.1）：从能力给的本机目录读出来，
// 校验后由资源库发布进专家目录。包的格式就是原来内置设计专家的格式：bundle.json 指向 expert.json。
// 与 sync/capability-experts.ts 对应。

type expertBundle struct {
	SchemaVersion int    `json:"schema_version"`
	Kind          string `json:"kind"`
	ID            string `json:"id"`
	Version       string `json:"version"`
	Entry         string `json:"entry"`
	Requires      *struct {
		HostTools       *[]string `json:"host_tools"`
		AgentMCPServers *[]string `json:"agent_mcp_servers"`
	} `json:"requires"`
}

type expertBundleManifest struct {
	SchemaVersion   int                    `json:"schema_version"`
	ID              string                 `json:"id"`
	Name            string                 `json:"name"`
	Description     *string                `json:"description"`
	NameI18n        controlplane.Localized `json:"name_i18n,omitempty"`
	DescriptionI18n controlplane.Localized `json:"description_i18n,omitempty"`
	Category        string                 `json:"category"`
	Tags            []string               `json:"tags"`
	PromptFile      string                 `json:"prompt_file"`
	BuiltinTools    *store.ToolFilter      `json:"builtin_tools"`
	Rules           []struct {
		Name string `json:"name"`
		Path string `json:"path"`
	} `json:"rules"`
	Skills []struct {
		Path string `json:"path"`
	} `json:"skills"`
	ConnectorProviders []any `json:"connector_providers"`
}

// BundleRule 是内置专家详情中的规则，不把包内路径暴露给客户端。
type BundleRule struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Content  string `json:"content"`
	Required bool   `json:"required"`
}

// loadedExpert 是读出并校验过的能力专家包。
type loadedExpert struct {
	files      []zipEntry
	definition ExpertDefinition
	skills     []ExpertSkill
	rules      []BundleRule
	digest     string
}

var semver = regexp.MustCompile(`^\d+\.\d+\.\d+$`)

// expertEntries 读目录里的全部普通文件；符号链接与特殊文件一律拒绝。
func expertEntries(root string) ([]zipEntry, error) {
	var entries []zipEntry
	err := filepath.Walk(root, func(path string, info os.FileInfo, err error) error {
		if err != nil {
			return err
		}
		if info.Mode()&os.ModeSymlink != 0 {
			return errors.New("capability_expert_symlink")
		}
		if info.IsDir() {
			return nil
		}
		if !info.Mode().IsRegular() {
			return errors.New("capability_expert_special_file")
		}
		data, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		rel, _ := filepath.Rel(root, path)
		entries = append(entries, zipEntry{name: filepath.ToSlash(rel), data: data})
		return nil
	})
	return entries, err
}

func bundleDigest(files []zipEntry) string {
	sorted := append([]zipEntry{}, files...)
	sort.SliceStable(sorted, func(i, j int) bool { return sorted[i].name < sorted[j].name })
	digest := sha256.New()
	for _, file := range sorted {
		digest.Write([]byte(strconv.Itoa(len(file.name)) + ":" + file.name))
		digest.Write([]byte(strconv.Itoa(len(file.data)) + ":"))
		digest.Write(file.data)
	}
	return hex.EncodeToString(digest.Sum(nil))
}

func expertText(files map[string][]byte, path string) (string, error) {
	if path == "" || strings.HasPrefix(path, "/") {
		return "", errors.New("capability_expert_path")
	}
	for _, part := range strings.Split(path, "/") {
		if part == ".." {
			return "", errors.New("capability_expert_path")
		}
	}
	data, ok := files[path]
	if !ok {
		return "", errors.New("capability_expert_missing_file: " + path)
	}
	return string(data), nil
}

// loadCapabilityExpert 读出并校验一个能力专家包；包里声明要用的工具与服务必须都是这项能力提供的。
func loadCapabilityExpert(source CapabilityExpert) (*loadedExpert, error) {
	root, err := filepath.Abs(source.Dir)
	if err != nil {
		return nil, err
	}
	files, err := expertEntries(root)
	if err != nil {
		return nil, err
	}
	byName := map[string][]byte{}
	for _, file := range files {
		byName[file.name] = file.data
	}
	bundleText, err := expertText(byName, "bundle.json")
	if err != nil {
		return nil, err
	}
	var bundle expertBundle
	if json.Unmarshal([]byte(bundleText), &bundle) != nil {
		return nil, errors.New("capability_expert_bundle")
	}
	if bundle.SchemaVersion != 1 || bundle.Kind != "expert" || bundle.ID != source.ID || !semver.MatchString(bundle.Version) || bundle.Entry != "expert.json" || bundle.Requires == nil || bundle.Requires.HostTools == nil || bundle.Requires.AgentMCPServers == nil {
		return nil, errors.New("capability_expert_bundle")
	}
	if packageText, ok := byName["package.json"]; ok {
		var pkg struct {
			Version any `json:"version"`
		}
		if json.Unmarshal(packageText, &pkg) != nil || pkg.Version != bundle.Version {
			return nil, errors.New("capability_expert_package")
		}
	}
	for _, tool := range *bundle.Requires.HostTools {
		if !containsString(source.Tools, tool) {
			return nil, errors.New("capability_expert_requirements")
		}
	}
	for _, server := range *bundle.Requires.AgentMCPServers {
		if !containsString(source.Servers, server) {
			return nil, errors.New("capability_expert_requirements")
		}
	}
	manifestText, err := expertText(byName, bundle.Entry)
	if err != nil {
		return nil, err
	}
	var manifest expertBundleManifest
	if json.Unmarshal([]byte(manifestText), &manifest) != nil {
		return nil, errors.New("capability_expert_manifest")
	}
	if manifest.SchemaVersion != 1 || manifest.ID != bundle.ID || strings.TrimSpace(manifest.Name) == "" || manifest.PromptFile == "" {
		return nil, errors.New("capability_expert_manifest")
	}
	if len(manifest.ConnectorProviders) > 0 {
		return nil, errors.New("capability_expert_connector")
	}
	rules := make([]BundleRule, 0, len(manifest.Rules))
	for _, rule := range manifest.Rules {
		content, err := expertText(byName, rule.Path)
		if err != nil {
			return nil, err
		}
		rules = append(rules, BundleRule{ID: rule.Name, Name: rule.Name, Content: content, Required: true})
	}
	skills := []ExpertSkill{}
	skillIDs := []string{}
	for _, ref := range manifest.Skills {
		markdown, err := expertText(byName, strings.TrimSuffix(ref.Path, "/")+"/SKILL.md")
		if err != nil {
			return nil, err
		}
		meta, err := ParseSkillMeta(markdown)
		if err != nil {
			return nil, err
		}
		invokable := meta.Invokable
		skills = append(skills, ExpertSkill{ID: "builtin/" + meta.Name, Name: meta.Name, Description: meta.Description, Invokable: &invokable})
		skillIDs = append(skillIDs, "builtin/"+meta.Name)
	}
	prompt, err := expertText(byName, manifest.PromptFile)
	if err != nil {
		return nil, err
	}
	definition := ExpertDefinition{ID: manifest.ID, Name: manifest.Name, NameI18n: manifest.NameI18n, DescriptionI18n: manifest.DescriptionI18n, Category: manifest.Category, Tags: manifest.Tags, Prompt: prompt, DefaultModel: "", SkillIDs: skillIDs, RuleIDs: []string{}, Connectors: []ConnectorDependency{}}
	if manifest.Description != nil {
		definition.Description = *manifest.Description
	}
	if manifest.BuiltinTools != nil {
		definition.BuiltinTools = *manifest.BuiltinTools
	}
	// 翻译由 runtime 向界面投影；引擎严格校验执行清单，不接受展示元数据。
	var execution map[string]json.RawMessage
	if err := json.Unmarshal([]byte(manifestText), &execution); err != nil {
		return nil, err
	}
	_, hasName := execution["name_i18n"]
	_, hasDescription := execution["description_i18n"]
	if hasName || hasDescription {
		delete(execution, "name_i18n")
		delete(execution, "description_i18n")
		data, err := json.Marshal(execution)
		if err != nil {
			return nil, err
		}
		for i := range files {
			if files[i].name == bundle.Entry {
				files[i].data = append(data, '\n')
			}
		}
	}
	return &loadedExpert{files: files, definition: definition, skills: skills, rules: rules, digest: bundleDigest(files)}, nil
}

type cachedCapabilityExpert struct {
	fingerprint string
	loaded      *loadedExpert
}

// capabilityExpert 读能力专家包；目录里文件的大小与修改时间都没变就用上次读的。
func (l *Library) capabilityExpert(source CapabilityExpert) (*loadedExpert, error) {
	fingerprint, err := store.SkillFingerprint(source.Dir)
	if err != nil {
		return nil, err
	}
	encoded, _ := json.Marshal([]any{fingerprint, source.Tools, source.Servers})
	key := source.Capability + "\x00" + source.ID + "\x00" + source.Dir
	if cached, ok := l.loadedExperts[key]; ok && cached.fingerprint == string(encoded) {
		return cached.loaded, nil
	}
	loaded, err := loadCapabilityExpert(source)
	if err != nil {
		return nil, err
	}
	if l.loadedExperts == nil {
		l.loadedExperts = map[string]cachedCapabilityExpert{}
	}
	l.loadedExperts[key] = cachedCapabilityExpert{fingerprint: string(encoded), loaded: loaded}
	return loaded, nil
}

// compileCapabilityExperts 把能力带来的专家追加进专家目录；能力的专家不能顶掉账号里同 ID 的专家。
func (l *Library) compileCapabilityExperts(experts []CompiledExpert) []CompiledExpert {
	if l.capabilityExperts == nil {
		return experts
	}
	for _, source := range l.capabilityExperts() {
		taken := false
		for _, expert := range experts {
			if expert.ID == source.ID {
				taken = true
			}
		}
		if taken {
			continue
		}
		loaded, err := l.capabilityExpert(source)
		if err != nil {
			experts = append(experts, CompiledExpert{ID: source.ID, Scope: "team", Origin: "local", Path: filepath.Join(l.root, ".unavailable", hashHex([]byte(source.ID))), Version: "unavailable", Definition: ExpertDefinition{ID: source.ID, Name: source.ID, Description: "", Prompt: "", DefaultModel: "", BuiltinTools: store.ToolFilter{}, SkillIDs: []string{}, RuleIDs: []string{}, Connectors: []ConnectorDependency{}}, Skills: []ExpertSkill{}, Server: false, Capability: source.Capability, Enabled: false, Error: err.Error()})
			continue
		}
		folder := ResourceFolder(l.profileDir, "experts", "team", source.ID, "local")
		path, err := publishPackage(folder, loaded.files, "")
		if err != nil {
			experts = append(experts, CompiledExpert{ID: source.ID, Scope: "team", Origin: "local", Path: filepath.Join(l.root, ".unavailable", hashHex([]byte(source.ID))), Version: "unavailable", Definition: loaded.definition, Skills: loaded.skills, Server: false, Capability: source.Capability, Enabled: false, Error: fmt.Sprintf("capability_expert_publish: %v", err)})
			continue
		}
		l.known[path] = true
		l.current[path] = true
		experts = append(experts, CompiledExpert{ID: source.ID, Path: path, Version: filepath.Base(path), Scope: "team", Origin: "local", Definition: loaded.definition, Skills: loaded.skills, BundleRules: loaded.rules, Server: false, Capability: source.Capability, Enabled: true})
	}
	return experts
}
