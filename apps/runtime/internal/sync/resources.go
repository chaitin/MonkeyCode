/**
 * [INPUT]: 依赖控制面资源客户端、store 和 SkillPackages。
 * [OUTPUT]: 创建账号资源同步器，恢复缓存并提供规则、技能、专家和连接器的运行时视图。
 * [POS]: sync 的资源状态入口。resource_refresh.go 刷新目录，resource_preparation.go 准备执行依赖，resource_publish.go 发布目录与写入回执。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package sync

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	gosync "sync"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

// 账号资源目录（与 sync/resources.ts 对应）：规则、技能、专家、连接器各自独立拉取、只在内存保留正文；
// 技能包仍按内容摘要缓存为文件。每个目录各自发布，慢的目录不拖累规则。

// ResourceKinds 是四个目录。
var ResourceKinds = []string{"rules", "skills", "experts", "connectors"}

const catalogTimeout = 20 * time.Second

var (
	uuidPattern      = regexp.MustCompile(`^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$`)
	storageIDRegular = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$`)
)

func storageID(id string) string {
	if storageIDRegular.MatchString(id) {
		return id
	}
	sum := sha256.Sum256([]byte(id))
	return hex.EncodeToString(sum[:])
}

func resourceGroup(category string) string {
	if category == "mine" {
		return "user"
	}
	return category
}

// ResourceFolder 是某类资源某个 id 的目录（与 store/resource-paths.ts 一致）。
func ResourceFolder(profileDir, kind, category, id, origin string) string {
	parts := []string{store.ResourceRoot(profileDir), kind, resourceGroup(category)}
	if origin == "local" {
		parts = append(parts, "local")
	}
	parts = append(parts, storageID(id))
	return filepath.Join(parts...)
}

// ExpertSkillFolder 是专家私有技能包的目录。
func ExpertSkillFolder(profileDir, category, expertID, skillID string) string {
	return filepath.Join(ResourceFolder(profileDir, "experts", category, expertID, "server"), "skills", storageID(skillID))
}

// Category 是资源的归类（resourceCategory）：本机的归"我的"；内置或系统的归团队；个人资源看是不是自己的。
func Category(ownershipType string, user any, scope, origin, userID string) string {
	if origin == "local" {
		return "mine"
	}
	if origin == "builtin" || ownershipType == "system" {
		return "team"
	}
	if ownershipType == "user" {
		if owner, ok := user.(map[string]any); ok && userID != "" && owner["id"] == userID {
			return "mine"
		}
		return "shared"
	}
	if scope != "" {
		return scope
	}
	return "team"
}

// Tag 是技能、专家或连接器的标签。
type Tag struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// AgentSkill 是目录里的一个技能。
type AgentSkill struct {
	ID               string  `json:"id"`
	Name             string  `json:"name"`
	Description      string  `json:"description"`
	PackageSHA256    string  `json:"package_sha256"`
	PackageSizeBytes *int64  `json:"package_size_bytes,omitempty"`
	FileCount        *int64  `json:"file_count,omitempty"`
	DownloadPath     string  `json:"download_path"`
	CommandName      *string `json:"command_name,omitempty"`
	Invokable        *bool   `json:"invokable,omitempty"`
	Tags             []Tag   `json:"tags,omitempty"`
	// 多语言展示文本原样透传，界面按当前语言挑选；格式不对的条目在解码时丢掉
	NameI18n        controlplane.Localized `json:"name_i18n,omitempty"`
	DescriptionI18n controlplane.Localized `json:"description_i18n,omitempty"`
	OwnershipType   string                 `json:"ownership_type,omitempty"`
	User            any                    `json:"user,omitempty"`
	SharedUsers     any                    `json:"shared_users,omitempty"`
	SharedGroups    any                    `json:"shared_groups,omitempty"`
	Revision        any                    `json:"revision,omitempty"`
	Scope           string                 `json:"scope,omitempty"`
}

// ResourceRow 是设置页里一行服务端资源。
type ResourceRow struct {
	ID            string `json:"id"`
	Name          string `json:"name"`
	Type          string `json:"type"`
	Source        string `json:"source"`
	Scope         string `json:"scope"`
	Origin        string `json:"origin"`
	OwnershipType string `json:"ownership_type,omitempty"`
	User          any    `json:"user,omitempty"`
	SharedUsers   any    `json:"shared_users,omitempty"`
	SharedGroups  any    `json:"shared_groups,omitempty"`
	Revision      any    `json:"revision,omitempty"`
	Version       string `json:"version"`
	Description   string `json:"description"`
	Required      bool   `json:"required"`
	UpdatedAt     string `json:"updated_at"`
	// 多语言展示文本；没有翻译时不下发，界面用基础 name / description
	NameI18n        controlplane.Localized `json:"name_i18n,omitempty"`
	DescriptionI18n controlplane.Localized `json:"description_i18n,omitempty"`
}

// ServerRule 是服务端规则。
type ServerRule struct {
	ResourceRow
	Content string `json:"content"`
}

// ServerSkill 是服务端技能及其本机包状态。
type ServerSkill struct {
	ResourceRow
	PackageDir  *string `json:"package_dir"`
	CommandName *string `json:"command_name,omitempty"`
	Invokable   *bool   `json:"invokable,omitempty"`
	Tags        []Tag   `json:"tags"`
}

// ExpertManifest 是专家清单。
type ExpertManifest struct {
	KnowledgeBaseIDs []string         `json:"knowledge_base_ids,omitempty"`
	ExpertID         string           `json:"expert_id"`
	Name             string           `json:"name,omitempty"`
	Prompt           string           `json:"prompt"`
	DefaultModelID   *string          `json:"default_model_id,omitempty"`
	Version          string           `json:"version"`
	Available        bool             `json:"available"`
	Rules            []map[string]any `json:"rules"`
	Skills           []AgentSkill     `json:"skills"`
	Connectors       []map[string]any `json:"connectors"`
	Issues           []map[string]any `json:"issues"`
}

// ServerExpert 是服务端专家及其准备状态。
type ServerExpert struct {
	ResourceRow
	Manifest  *ExpertManifest  `json:"manifest"`
	Available bool             `json:"available"`
	Prepared  bool             `json:"prepared"`
	Issues    []map[string]any `json:"issues"`
	Tags      []Tag            `json:"tags,omitempty"`
	// AvatarPath 是头像的读取路径（带 ?v= 内容摘要），经 ResourceImage 取图；没有头像时为空
	AvatarPath string `json:"avatar_path,omitempty"`
}

// ExpertPackage 是专家私有技能包的归属记录。
type ExpertPackage struct {
	AgentSkill
	PackageDir string `json:"package_dir"`
	ExpertID   string `json:"expert_id"`
}

type manifestCache struct {
	Connectors string                     `json:"connectors"`
	Manifests  map[string]*ExpertManifest `json:"manifests"`
}

// ResourceOptions 配置目录同步。
type ResourceOptions struct {
	ProfileDir string
	UserID     string
	API        *controlplane.API
	Log        func(line string)
}

// ResourceSync 同步账号资源目录。
type ResourceSync struct {
	o                  ResourceOptions
	mu                 gosync.Mutex
	catalogs           map[string]*controlplane.Catalog
	rules              []ServerRule
	skills             []ServerSkill
	experts            []ServerExpert
	expertSkills       []ExpertPackage
	connections        []map[string]any
	rulesCache         string
	expertPackagesJSON string
	manifests          manifestCache
	packages           *SkillPackages
	skillSources       map[string]AgentSkill
	skillOrder         []string
	retiredSkillNames  map[string]string
	// tags 是技能、专家、连接器各自的标签目录（按 kind），只在内存里
	tags map[string]*tagDirectory
	// images 是专家头像与连接器图标的缓存，只在内存里；磁盘副本在 runtime/ohmyagent/images
	images         *imageCache
	preparedSkills map[string]PreparedPackage
	// allowedPackages 由 allowedMu 单独保护：技能包缓存持着自己的锁回调 valid，不能再等 mu
	allowedMu          gosync.Mutex
	allowedPackages    map[string]PackageSource
	halted             bool
	refreshing         map[string]*refreshTask
	published          map[string]bool
	errors             map[string]string
	reported           map[string]bool
	expertPreparations map[string]*manifestLoad
	stopped            bool
	ctx                context.Context
	cancel             context.CancelFunc
	// OnChanged 在某个目录内容变化后调用；OnStatus 在同步状态变化后调用
	OnChanged func(kind string)
	OnStatus  func()
}

type refreshTask struct {
	done    chan struct{}
	changed bool
	// 已有读取者看到了 syncing，结束时需要通知它读取最终状态。
	observed bool
}

type manifestLoad struct {
	done     chan struct{}
	manifest *ExpertManifest
	err      error
}

func rulesCacheFile(profileDir string) string {
	return filepath.Join(store.ResourceRoot(profileDir), "rules", ".directory.json")
}

func expertPackagesFile(profileDir string) string {
	return filepath.Join(store.ResourceRoot(profileDir), "experts", ".packages.json")
}

func expertManifestsFile(profileDir string) string {
	return filepath.Join(store.ResourceRoot(profileDir), "experts", ".manifests.json")
}

// NewResourceSync 建同步器并读取冷启动缓存。
func NewResourceSync(o ResourceOptions) *ResourceSync {
	ctx, cancel := context.WithCancel(context.Background())
	r := &ResourceSync{o: o, catalogs: map[string]*controlplane.Catalog{}, skillSources: map[string]AgentSkill{}, retiredSkillNames: map[string]string{}, preparedSkills: map[string]PreparedPackage{}, allowedPackages: map[string]PackageSource{}, refreshing: map[string]*refreshTask{}, published: map[string]bool{}, errors: map[string]string{}, reported: map[string]bool{}, expertPreparations: map[string]*manifestLoad{}, ctx: ctx, cancel: cancel, manifests: manifestCache{Manifests: map[string]*ExpertManifest{}}}
	r.packages = NewSkillPackages(o.ProfileDir, o.API, func(source PackageSource) bool {
		r.allowedMu.Lock()
		defer r.allowedMu.Unlock()
		current, ok := r.allowedPackages[source.ResourceID]
		return !r.halted && ok && current.PackageSHA256 == source.PackageSHA256 && current.Category == source.Category && current.StorageID == source.StorageID && current.ExpertID == source.ExpertID
	})
	r.expertSkills = readExpertPackages(o.ProfileDir)
	encoded, _ := json.Marshal(r.expertSkills)
	r.expertPackagesJSON = string(encoded)
	r.manifests = readManifestCache(o.ProfileDir)
	if cached := readRulesCache(o.ProfileDir); cached != nil {
		catalog := &controlplane.Catalog{}
		catalog.Seed(cached)
		r.catalogs["rules"] = catalog
		serialized, _ := json.Marshal(cached)
		r.rulesCache = string(serialized)
	}
	return r
}

func (r *ResourceSync) log(line string) {
	if r.o.Log != nil {
		r.o.Log(line)
	}
}

// Packages 是技能包缓存。
func (r *ResourceSync) Packages() *SkillPackages { return r.packages }

// UserID 是当前用户。
func (r *ResourceSync) UserID() string { return r.o.UserID }

// 规则目录的冷启动缓存。规则正文本来就以明文 Markdown 落在 rules/ 下，这里不多暴露任何东西，
// 但它让"规则目录这一刻拉不到"不再等于"这台机器不知道有哪些规则"。只作为失败时的垫底。
func readRulesCache(profileDir string) controlplane.Document {
	data, err := os.ReadFile(rulesCacheFile(profileDir))
	if err != nil {
		return nil
	}
	var value controlplane.Document
	if json.Unmarshal(data, &value) != nil {
		return nil
	}
	version, ok := value["version"].(string)
	rules, isList := value["rules"].([]any)
	if !ok || !isList {
		return nil
	}
	if total, present := value["total_count"]; present {
		if count, ok := total.(float64); !ok || int(count) != len(rules) {
			return nil
		}
	}
	_ = version
	return value
}

func readManifestCache(profileDir string) manifestCache {
	empty := manifestCache{Manifests: map[string]*ExpertManifest{}}
	data, err := os.ReadFile(expertManifestsFile(profileDir))
	if err != nil {
		return empty
	}
	var raw struct {
		Connectors *string                    `json:"connectors"`
		Manifests  map[string]json.RawMessage `json:"manifests"`
	}
	if json.Unmarshal(data, &raw) != nil || raw.Connectors == nil || raw.Manifests == nil {
		return empty
	}
	out := manifestCache{Connectors: *raw.Connectors, Manifests: map[string]*ExpertManifest{}}
	for id, encoded := range raw.Manifests {
		var probe map[string]any
		if json.Unmarshal(encoded, &probe) != nil || probe == nil {
			continue
		}
		_, hasVersion := probe["version"].(string)
		_, hasPrompt := probe["prompt"].(string)
		_, hasAvailable := probe["available"].(bool)
		_, hasSkills := probe["skills"].([]any)
		_, hasRules := probe["rules"].([]any)
		_, hasConnectors := probe["connectors"].([]any)
		_, hasIssues := probe["issues"].([]any)
		if probe["expert_id"] != id || !hasVersion || !hasPrompt || !hasAvailable || !hasSkills || !hasRules || !hasConnectors || !hasIssues {
			continue
		}
		var manifest ExpertManifest
		if json.Unmarshal(encoded, &manifest) != nil {
			continue
		}
		out.Manifests[id] = &manifest
	}
	return out
}

func readExpertPackages(profileDir string) []ExpertPackage {
	data, err := os.ReadFile(expertPackagesFile(profileDir))
	if err != nil {
		return []ExpertPackage{}
	}
	var raw []json.RawMessage
	if json.Unmarshal(data, &raw) != nil {
		return []ExpertPackage{}
	}
	out := []ExpertPackage{}
	for _, item := range raw {
		var probe map[string]any
		if json.Unmarshal(item, &probe) != nil || probe == nil {
			continue
		}
		if _, ok := probe["expert_id"].(string); !ok {
			continue
		}
		if _, ok := probe["package_dir"].(string); !ok {
			continue
		}
		var pkg ExpertPackage
		if json.Unmarshal(item, &pkg) == nil {
			out = append(out, pkg)
		}
	}
	return out
}

// Resolve 请求服务端解析一组资源。
func (r *ResourceSync) Resolve(ctx context.Context, input map[string]any) (*ExpertManifest, error) {
	var raw json.RawMessage
	if err := r.o.API.Request(ctx, "/api/v1/resources/resolve", "POST", input, &raw); err != nil {
		return nil, err
	}
	var probe map[string]any
	if json.Unmarshal(raw, &probe) != nil || probe == nil {
		return nil, errors.New("Invalid resource resolution")
	}
	_, hasAvailable := probe["available"].(bool)
	_, hasConnectors := probe["connectors"].([]any)
	_, hasIssues := probe["issues"].([]any)
	if !hasAvailable || !hasConnectors || !hasIssues {
		return nil, errors.New("Invalid resource resolution")
	}
	var manifest ExpertManifest
	if err := json.Unmarshal(raw, &manifest); err != nil {
		return nil, errors.New("Invalid resource resolution")
	}
	if manifest.Connectors == nil {
		manifest.Connectors = []map[string]any{}
	}
	if manifest.Issues == nil {
		manifest.Issues = []map[string]any{}
	}
	AttachRawTools(raw, manifest.Connectors)
	return &manifest, nil
}

// RawToolsKey 下挂着连接器 tools 原样的 JSON 文本（逐条）：引擎看到的目录指纹要与 TS 的 JSON.stringify 一致，
// 而 Go 的 map 丢了键序。只在进程内用，发给客户端前由 StripRawTools 去掉。
const RawToolsKey = "__raw_tools"

// AttachRawTools 把响应里每个连接器的 tools 原文挂到解析出的连接器上。
func AttachRawTools(raw json.RawMessage, connectors []map[string]any) {
	var envelope struct {
		Connectors []json.RawMessage `json:"connectors"`
	}
	if json.Unmarshal(raw, &envelope) != nil || len(envelope.Connectors) != len(connectors) {
		return
	}
	for i, item := range envelope.Connectors {
		var fields struct {
			Tools []json.RawMessage `json:"tools"`
		}
		if json.Unmarshal(item, &fields) != nil || fields.Tools == nil {
			continue
		}
		texts := []string{}
		for _, tool := range fields.Tools {
			var compact bytes.Buffer
			if json.Compact(&compact, tool) == nil {
				texts = append(texts, compact.String())
			}
		}
		if len(texts) == len(fields.Tools) {
			connectors[i][RawToolsKey] = texts
		}
	}
}

// StripRawTools 去掉只在进程内用的原文字段。
func StripRawTools(connectors []map[string]any) []map[string]any {
	out := make([]map[string]any, 0, len(connectors))
	for _, connector := range connectors {
		copied := map[string]any{}
		for key, value := range connector {
			if key != RawToolsKey {
				copied[key] = value
			}
		}
		out = append(out, copied)
	}
	return out
}

// ToolsJSON 是连接器 tools 的 JSON 文本：有原文就按原文拼，否则按 Go 的编码；没有 tools 时与 JSON.stringify 一样是 null。
func ToolsJSON(connector map[string]any) string {
	if texts, ok := connector[RawToolsKey].([]string); ok {
		return "[" + strings.Join(texts, ",") + "]"
	}
	if connector["tools"] == nil {
		return "null"
	}
	data, _ := json.Marshal(connector["tools"])
	return string(data)
}

func (r *ResourceSync) row(id, name, ownershipType string, user, sharedUsers, sharedGroups, revision any, scope, kind, version, description string) ResourceRow {
	return ResourceRow{ID: id, Name: name, Type: kind, Source: "server", Scope: Category(ownershipType, user, scope, "server", r.o.UserID), Origin: "server", OwnershipType: ownershipType, User: user, SharedUsers: sharedUsers, SharedGroups: sharedGroups, Revision: revision, Version: version, Description: description, Required: false, UpdatedAt: ""}
}

// Stop 停止一切网络活动。
func (r *ResourceSync) Stop() {
	r.mu.Lock()
	r.stopped = true
	r.mu.Unlock()
	r.allowedMu.Lock()
	r.halted = true
	r.allowedMu.Unlock()
	r.cancel()
	r.packages.Stop()
}

// ServerRules 是服务端规则。
func (r *ResourceSync) ServerRules() []ServerRule {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]ServerRule{}, r.rules...)
}

// RulesReady 判断规则目录是否已发布。
func (r *ResourceSync) RulesReady() bool { return r.Ready("rules") }

// Ready 判断某个目录是否已发布。
func (r *ResourceSync) Ready(kind string) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.published[kind]
}

// SkillsConfirmed：最近一次技能目录同步成功，此时目录里没有的技能可以确认已被删除或不再可见。
func (r *ResourceSync) SkillsConfirmed() bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.published["skills"] && r.errors["skills"] == ""
}

// SkillListed 判断技能是否在当前目录里。
func (r *ResourceSync) SkillListed(id string) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	_, ok := r.skillSources[id]
	return ok
}

// SkillName：当前目录名称，其次是消失前的目录名称，最后是本机包索引里的命令名。
func (r *ResourceSync) SkillName(id string) string {
	r.mu.Lock()
	if skill, ok := r.skillSources[id]; ok {
		r.mu.Unlock()
		return skill.Name
	}
	if name, ok := r.retiredSkillNames[id]; ok {
		r.mu.Unlock()
		return name
	}
	r.mu.Unlock()
	return r.packages.CommandNameOf(id)
}

// ServerSkills 是服务端技能。
func (r *ResourceSync) ServerSkills() []ServerSkill {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]ServerSkill{}, r.skills...)
}

// SkillContent：详情是显式需求，按可见 ID 准备当前包并读取正文，不改变会话或默认选择。
func (r *ResourceSync) SkillContent(ctx context.Context, id string) (map[string]any, error) {
	r.mu.Lock()
	var skill *ServerSkill
	for i := range r.skills {
		if r.skills[i].ID == id {
			copied := r.skills[i]
			skill = &copied
		}
	}
	r.mu.Unlock()
	if skill == nil {
		return nil, errors.New("skill_not_found")
	}
	needsPackage := skill.PackageDir == nil
	if !needsPackage {
		if _, err := os.Stat(filepath.Join(*skill.PackageDir, "SKILL.md")); err != nil {
			needsPackage = true
		}
	}
	if needsPackage {
		version := skill.Version
		if skill.PackageDir != nil {
			r.mu.Lock()
			source := r.sourceLocked(r.skillSources[id], "")
			r.mu.Unlock()
			r.packages.Forget(source)
		}
		if err := r.EnsureSkill(r.ctx, id, 2); err != nil {
			r.log(err.Error())
			if err.Error() == "skill_content_too_large" {
				return nil, err
			}
			return nil, errors.New("skill_content_unavailable")
		}
		// 加载期间目录可能换过行
		r.mu.Lock()
		skill = nil
		for i := range r.skills {
			if r.skills[i].ID == id && r.skills[i].Version == version {
				copied := r.skills[i]
				skill = &copied
			}
		}
		r.mu.Unlock()
	}
	if skill == nil || skill.PackageDir == nil || skill.Version == "" {
		return nil, errors.New("skill_content_unavailable")
	}
	path := filepath.Join(*skill.PackageDir, "SKILL.md")
	root := store.ResourceRoot(r.o.ProfileDir)
	realRoot, err := filepath.EvalSymlinks(root)
	if err != nil {
		return nil, errors.New("skill_content_unavailable")
	}
	folder, _ := filepath.Rel(root, ResourceFolder(r.o.ProfileDir, "skills", skill.Scope, skill.ID, "server"))
	realPath, err := filepath.EvalSymlinks(path)
	if err != nil || realPath != filepath.Join(realRoot, folder, skill.Version, "SKILL.md") {
		return nil, errors.New("skill_content_unavailable")
	}
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() {
		return nil, errors.New("skill_content_unavailable")
	}
	const limit = 512 * 1024
	if info.Size() > limit {
		return nil, errors.New("skill_content_too_large")
	}
	data, err := os.ReadFile(path)
	if err != nil || len(data) > limit {
		if err == nil {
			return nil, errors.New("skill_content_too_large")
		}
		return nil, errors.New("skill_content_unavailable")
	}
	if !utf8Valid(data) {
		return nil, errors.New("skill_content_unavailable")
	}
	markdown := skillBody.ReplaceAllString(string(data), "")
	return map[string]any{"content": strings.TrimSpace(markdown)}, nil
}

var skillBody = regexp.MustCompile(`(?s)^\x{FEFF}?---\r?\n.*?\r?\n(?:---|\.\.\.)(?:\r?\n|$)`)

// ExpertPickerDirectory captures public expert and skill rows together, never after logout.
func (r *ResourceSync) ExpertPickerDirectory() ([]ServerExpert, []ServerSkill) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.stopped {
		return nil, nil
	}
	return append([]ServerExpert(nil), r.experts...), append([]ServerSkill(nil), r.skills...)
}

// ServerExperts 是服务端专家。
func (r *ResourceSync) ServerExperts() []ServerExpert {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]ServerExpert{}, r.experts...)
}

// Connectors 是账号里的连接器。
func (r *ResourceSync) Connectors() []map[string]any {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]map[string]any{}, r.connections...)
}

// ExpertSkillPackages 是专家私有技能包的归属记录。
func (r *ResourceSync) ExpertSkillPackages() []ExpertPackage {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]ExpertPackage{}, r.expertSkills...)
}

// PackagePaths 是当前目录引用的已下载版本；生命周期归 runtime。
func (r *ResourceSync) PackagePaths() []string {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := []string{}
	for _, id := range r.skillOrder {
		skill := r.skillSources[id]
		out = append(out, filepath.Join(ResourceFolder(r.o.ProfileDir, "skills", Category(skill.OwnershipType, skill.User, skill.Scope, "server", r.o.UserID), skill.ID, "server"), skill.PackageSHA256))
	}
	for _, pkg := range r.expertSkills {
		out = append(out, pkg.PackageDir)
	}
	return out
}

// RetiredPackagePaths 是迁移留下的旧位置。
func (r *ResourceSync) RetiredPackagePaths() []string { return r.packages.RetiredPaths() }

// ForgetPackages：回收器删掉这些路径前先清索引。
func (r *ResourceSync) ForgetPackages(paths []string) {
	if len(paths) == 0 {
		return
	}
	_ = r.packages.ForgetPaths(paths)
	retired := map[string]bool{}
	for _, path := range paths {
		retired[path] = true
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	for id, prepared := range r.preparedSkills {
		if retired[prepared.Path] {
			delete(r.preparedSkills, id)
		}
	}
}

// CanPrunePackages：两个目录都拉到了就可以回收。
func (r *ResourceSync) CanPrunePackages() bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.published["skills"] && r.published["experts"]
}

// SkillCategory 是一个服务端技能的归类。
func (r *ResourceSync) SkillCategory(skill AgentSkill) string {
	return Category(skill.OwnershipType, skill.User, skill.Scope, "server", r.o.UserID)
}

var _ = sort.Strings
var _ = uuidPattern
