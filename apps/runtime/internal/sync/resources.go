/**
 * [INPUT]: 依赖控制面分页目录、store 和 SkillPackages。
 * [OUTPUT]: 提供账号资源目录、专家依赖和按需准备入口；目录行的多语言、标签与头像路径清洗后透传。
 * [POS]: sync 的资源投影，目录刷新与技能包下载分离。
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
	"fmt"
	"net"
	"net/url"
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
	ExpertID       string           `json:"expert_id"`
	Name           string           `json:"name,omitempty"`
	Prompt         string           `json:"prompt"`
	DefaultModelID *string          `json:"default_model_id,omitempty"`
	Version        string           `json:"version"`
	Available      bool             `json:"available"`
	Rules          []map[string]any `json:"rules"`
	Skills         []AgentSkill     `json:"skills"`
	Connectors     []map[string]any `json:"connectors"`
	Issues         []map[string]any `json:"issues"`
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

// Status 是各目录的同步状态。
func (r *ResourceSync) Status() map[string]map[string]any {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := map[string]map[string]any{}
	for _, kind := range ResourceKinds {
		state := "idle"
		switch {
		case r.refreshing[kind] != nil:
			state = "syncing"
		case r.errors[kind] != "":
			state = "error"
		case r.published[kind]:
			state = "ok"
		}
		var errText any
		if text := r.errors[kind]; text != "" {
			errText = text
		}
		out[kind] = map[string]any{"state": state, "error": errText}
	}
	return out
}

// LastError 把各目录的错误连起来。
func (r *ResourceSync) LastError() string {
	r.mu.Lock()
	defer r.mu.Unlock()
	var parts []string
	for _, kind := range ResourceKinds {
		if text := r.errors[kind]; text != "" {
			parts = append(parts, text)
		}
	}
	return strings.Join(parts, "; ")
}

// Refresh 刷新给定目录（默认全部）；同一目录并发的刷新共享同一次。返回是否有内容变化。
func (r *ResourceSync) Refresh(ctx context.Context, kinds ...string) bool {
	if len(kinds) == 0 {
		kinds = ResourceKinds
	}
	r.mu.Lock()
	if r.stopped {
		r.mu.Unlock()
		return false
	}
	var tasks []*refreshTask
	for _, kind := range kinds {
		if running := r.refreshing[kind]; running != nil {
			tasks = append(tasks, running)
			continue
		}
		task := &refreshTask{done: make(chan struct{})}
		r.refreshing[kind] = task
		tasks = append(tasks, task)
		go r.runRefresh(kind, task)
	}
	r.mu.Unlock()
	changed := false
	for _, task := range tasks {
		select {
		case <-task.done:
		case <-ctx.Done():
			return changed
		}
		if task.changed {
			changed = true
		}
	}
	return changed
}

// RefreshSync 实现 configsync.Resources：刷新全部目录。
func (r *ResourceSync) RefreshAll(ctx context.Context) error {
	r.Refresh(ctx)
	return nil
}

func (r *ResourceSync) runRefresh(kind string, task *refreshTask) {
	changed, err := r.refreshKind(kind)
	r.mu.Lock()
	if err != nil {
		r.errors[kind] = err.Error()
		if kind == "rules" {
			delete(r.published, kind)
		}
		changed = false
	}
	task.changed = changed
	delete(r.refreshing, kind)
	r.mu.Unlock()
	close(task.done)
	if r.OnStatus != nil {
		r.OnStatus()
	}
}

// RefreshAfterMutation 等正在跑的刷新结束，再刷一遍。
func (r *ResourceSync) RefreshAfterMutation(ctx context.Context, kinds []string) {
	r.mu.Lock()
	var pending []*refreshTask
	for _, kind := range kinds {
		if running := r.refreshing[kind]; running != nil {
			pending = append(pending, running)
		}
	}
	r.mu.Unlock()
	for _, task := range pending {
		select {
		case <-task.done:
		case <-ctx.Done():
			return
		}
	}
	r.Refresh(ctx, kinds...)
}

// skillProblem：技能包的完整性与下载路径必须严格；不合格的技能只跳过自身。
func skillProblem(row map[string]any) string {
	sha, _ := row["package_sha256"].(string)
	if !sha256Pattern.MatchString(sha) {
		return "package_sha256"
	}
	path, ok := row["download_path"].(string)
	if !ok || !strings.HasPrefix(path, "/") || strings.HasPrefix(path, "//") {
		return "download_path"
	}
	return ""
}

// unsupportedGateway：网关契约里不认识的取值让连接器按不可调用处理（安全侧），这里给出原因便于诊断。
func unsupportedGateway(connector map[string]any) string {
	gateway, ok := connector["mcp_gateway"].(map[string]any)
	if !ok {
		return ""
	}
	if gateway["transport"] != "streamable_http" {
		return "transport " + fmt.Sprint(gateway["transport"])
	}
	if gateway["authentication"] != "api_key" {
		return "authentication " + fmt.Sprint(gateway["authentication"])
	}
	if gateway["required_scope"] != "mcp:invoke" {
		return "required_scope " + fmt.Sprint(gateway["required_scope"])
	}
	return ""
}

// IsCallableConnector 判断连接器能否经网关调用。
func IsCallableConnector(connector map[string]any) bool {
	gateway, ok := connector["mcp_gateway"].(map[string]any)
	if !ok || gateway["authentication"] != "api_key" || gateway["transport"] != "streamable_http" || gateway["required_scope"] != "mcp:invoke" {
		return false
	}
	capabilities, _ := connector["capabilities"].([]any)
	hasInvoke := false
	for _, capability := range capabilities {
		if capability == "invoke" {
			hasInvoke = true
		}
	}
	if !hasInvoke {
		return false
	}
	status, _ := connector["authorization_status"].(string)
	if status != "authorized" && status != "not_required" {
		return false
	}
	raw, _ := gateway["url"].(string)
	parsed, err := url.Parse(raw)
	if err != nil {
		return false
	}
	return parsed.Scheme == "http" || parsed.Scheme == "https"
}

// AvailableCredentials：凭证是可选的上下文；独立授权没有连接级的兜底。
func AvailableCredentials(connector map[string]any) []map[string]any {
	out := []map[string]any{}
	credentials, _ := connector["credentials"].([]any)
	for _, item := range credentials {
		credential, ok := item.(map[string]any)
		if !ok {
			continue
		}
		if credential["authorization_status"] == "authorized" && credential["mcp_gateway"] != nil {
			out = append(out, credential)
		}
	}
	return out
}

// ConnectorDefaultEnabled 是连接器在新会话里默认开不开：独立授权的要能定下用哪份凭证——
// 记住的绑定仍可用就用它，没记过则只有一份可用时自动选；记住的凭证已失效不回退到别的。
func ConnectorDefaultEnabled(connector map[string]any, bindings map[string]string) bool {
	if connector["authorization_mode"] == "independent" {
		available := AvailableCredentials(connector)
		id, _ := connector["id"].(string)
		if bound := bindings[id]; bound != "" {
			for _, credential := range available {
				if credential["id"] == bound {
					return true
				}
			}
			return false
		}
		return len(available) == 1
	}
	return IsCallableConnector(connector)
}

func (r *ResourceSync) report(key, line string) {
	r.mu.Lock()
	seen := r.reported[key+line]
	r.reported[key+line] = true
	r.mu.Unlock()
	if !seen {
		r.log(line)
	}
}

// imagePathKey 是各类目录里头像/图标路径的字段名；路径不是本服务器的绝对路径就丢掉，界面退回占位图。
var imagePathKey = map[string]string{"experts": "avatar_path", "connectors": "icon_path"}

// normalizeRow：展示字段只丢自身——多语言映射只留合法条目，标签只留 id 与名称都有的，
// 头像路径必须是本服务器路径；技能说明缺省为空。
func (r *ResourceSync) normalizeRow(kind string, row map[string]any) map[string]any {
	out := map[string]any{}
	for key, value := range row {
		out[key] = value
	}
	id, _ := row["id"].(string)
	if kind == "skills" {
		if _, ok := row["description"].(string); !ok {
			out["description"] = ""
		}
	}
	controlplane.LocalizedFields(out)
	if rawTags, present := row["tags"]; present && kind != "rules" {
		tags, dropped := controlplane.SanitizeTags(rawTags)
		if dropped {
			r.report(kind+" tags "+id, fmt.Sprintf("资源目录 %s %s 的部分标签格式无效，已忽略", kind, id))
		}
		list := make([]any, 0, len(tags))
		for _, tag := range tags {
			list = append(list, tag)
		}
		out["tags"] = list
	}
	if key := imagePathKey[kind]; key != "" {
		if value, present := row[key]; present {
			if _, ok := controlplane.ResourcePath(value); !ok {
				// 服务端用 null 或空串表示没有头像（专家列表里没头像就是 null），不算格式问题
				if text, isString := value.(string); value != nil && (!isString || text != "") {
					r.report(kind+" "+key+" "+id, fmt.Sprintf("资源目录 %s %s 的 %s 无效，已忽略", kind, id, key))
				}
				delete(out, key)
			}
		}
	}
	return out
}

func (r *ResourceSync) validateDirectory(kind string) controlplane.Validate {
	return func(value controlplane.Document) (controlplane.Document, error) {
		if value == nil {
			return nil, fmt.Errorf("Invalid %s directory", kind)
		}
		if _, ok := value["version"].(string); !ok {
			return nil, fmt.Errorf("Invalid %s directory", kind)
		}
		rows, ok := value[kind].([]any)
		if !ok {
			return nil, fmt.Errorf("Invalid %s directory", kind)
		}
		// 身份不对无法可靠引用，整份目录不提交；其余问题只跳过这一行，不连累同类的其他资源
		kept := []any{}
		for index, item := range rows {
			row, ok := item.(map[string]any)
			id, hasID := row["id"].(string)
			if !ok || !hasID || id == "" {
				return nil, fmt.Errorf("Invalid %s resource #%d: id", kind, index+1)
			}
			problem := ""
			if _, ok := row["name"].(string); !ok {
				problem = "name"
			} else if kind == "skills" {
				problem = skillProblem(row)
			}
			if problem != "" {
				r.report(kind+" "+id, fmt.Sprintf("资源目录跳过 %s %s：%s", kind, id, problem))
				continue
			}
			kept = append(kept, r.normalizeRow(kind, row))
		}
		out := controlplane.Document{}
		for key, item := range value {
			out[key] = item
		}
		out[kind] = kept
		return out, nil
	}
}

func decode(value any, out any) error {
	data, err := json.Marshal(value)
	if err != nil {
		return err
	}
	return json.Unmarshal(data, out)
}

func (r *ResourceSync) stateJSON() string {
	data, _ := json.Marshal([]any{r.rules, r.skills, r.experts, r.connections})
	return string(data)
}

func (r *ResourceSync) refreshKind(kind string) (bool, error) {
	r.mu.Lock()
	wasReady := r.published[kind]
	catalog := r.catalogs[kind]
	if catalog == nil {
		catalog = &controlplane.Catalog{}
		r.catalogs[kind] = catalog
	}
	r.mu.Unlock()
	ctx, cancel := context.WithTimeout(r.ctx, catalogTimeout)
	_, err := catalog.RefreshList(ctx, r.o.API, "/api/v1/"+kind, kind, r.validateDirectory(kind))
	cancel()
	r.mu.Lock()
	if err != nil {
		r.errors[kind] = err.Error()
		r.log(err.Error())
		if kind != "rules" || catalog.Current() == nil {
			r.mu.Unlock()
			return false, nil
		}
	} else {
		delete(r.errors, kind)
	}
	if r.stopped {
		r.mu.Unlock()
		return false, nil
	}
	bundle := catalog.Current()
	before := r.stateJSON()
	switch kind {
	case "rules":
		r.rules = []ServerRule{}
		for _, item := range listOf(bundle["rules"]) {
			var rule struct {
				ID              string                 `json:"id"`
				Name            string                 `json:"name"`
				NameI18n        controlplane.Localized `json:"name_i18n"`
				DescriptionI18n controlplane.Localized `json:"description_i18n"`
				Content         string                 `json:"content"`
				SHA256          string                 `json:"sha256"`
				Required        bool                   `json:"required"`
				OwnershipType   string                 `json:"ownership_type"`
				User            any                    `json:"user"`
				SharedUsers     any                    `json:"shared_users"`
				SharedGroups    any                    `json:"shared_groups"`
				Revision        any                    `json:"revision"`
				Scope           string                 `json:"scope"`
			}
			if decode(item, &rule) != nil {
				continue
			}
			row := r.row(rule.ID, rule.Name, rule.OwnershipType, rule.User, rule.SharedUsers, rule.SharedGroups, rule.Revision, rule.Scope, "rule", rule.SHA256, "")
			row.Required = rule.Required
			row.NameI18n, row.DescriptionI18n = rule.NameI18n, rule.DescriptionI18n
			r.rules = append(r.rules, ServerRule{ResourceRow: row, Content: rule.Content})
		}
		serialized, _ := json.Marshal(bundle)
		if string(serialized) != r.rulesCache {
			_ = store.WriteJSON(rulesCacheFile(r.o.ProfileDir), bundle)
			r.rulesCache = string(serialized)
		}
	case "connectors":
		next := []map[string]any{}
		for _, item := range listOf(bundle["connectors"]) {
			connector, ok := item.(map[string]any)
			if !ok {
				continue
			}
			copied := map[string]any{}
			for key, value := range connector {
				copied[key] = value
			}
			ownershipType, _ := connector["ownership_type"].(string)
			scope, _ := connector["scope"].(string)
			copied["scope"] = Category(ownershipType, connector["user"], scope, "server", r.o.UserID)
			copied["origin"] = "server"
			next = append(next, copied)
		}
		for _, connector := range next {
			if reason := unsupportedGateway(connector); reason != "" {
				id, _ := connector["id"].(string)
				r.mu.Unlock()
				r.report("connector "+id, fmt.Sprintf("连接器 %s 不可调用：%s", id, reason))
				r.mu.Lock()
			}
		}
		previous, _ := json.Marshal(r.connections)
		current, _ := json.Marshal(next)
		if string(previous) != string(current) {
			for i := range r.experts {
				r.experts[i].Manifest = nil
				r.experts[i].Prepared = false
			}
		}
		r.connections = next
	case "skills":
		r.allowedMu.Lock()
		for id, skill := range r.skillSources {
			delete(r.allowedPackages, "skill/server/"+id)
			r.retiredSkillNames[id] = skill.Name
		}
		r.allowedMu.Unlock()
		r.skillSources = map[string]AgentSkill{}
		r.skillOrder = nil
		r.skills = []ServerSkill{}
		for _, item := range listOf(bundle["skills"]) {
			var skill AgentSkill
			if decode(item, &skill) != nil {
				continue
			}
			r.skillSources[skill.ID] = skill
			r.skillOrder = append(r.skillOrder, skill.ID)
			source := r.sourceLocked(skill, "")
			r.allowedMu.Lock()
			r.allowedPackages[source.ResourceID] = source
			r.allowedMu.Unlock()
			cached := r.packages.Cached(source)
			if cached != nil {
				r.preparedSkills[skill.ID] = *cached
			} else {
				delete(r.preparedSkills, skill.ID)
			}
			row := ServerSkill{ResourceRow: r.row(skill.ID, skill.Name, skill.OwnershipType, skill.User, skill.SharedUsers, skill.SharedGroups, skill.Revision, skill.Scope, "skill", skill.PackageSHA256, skill.Description), Tags: []Tag{}}
			row.NameI18n, row.DescriptionI18n = skill.NameI18n, skill.DescriptionI18n
			if skill.Tags != nil {
				row.Tags = skill.Tags
			}
			if cached != nil {
				dir := cached.Path
				row.PackageDir = &dir
			}
			row.CommandName = skill.CommandName
			row.Invokable = skill.Invokable
			if row.CommandName == nil && cached != nil {
				name := cached.CommandName
				row.CommandName = &name
			}
			if row.Invokable == nil && cached != nil {
				invokable := cached.Invokable
				row.Invokable = &invokable
			}
			r.skills = append(r.skills, row)
		}
		for id, prepared := range r.preparedSkills {
			if skill, ok := r.skillSources[id]; !ok || skill.PackageSHA256 != prepared.Version {
				delete(r.preparedSkills, id)
			}
		}
	case "experts":
		previous := map[string]ServerExpert{}
		for _, expert := range r.experts {
			previous[expert.ID] = expert
		}
		r.experts = []ServerExpert{}
		for _, item := range listOf(bundle["experts"]) {
			var expert struct {
				ID              string                 `json:"id"`
				Name            string                 `json:"name"`
				Description     string                 `json:"description"`
				NameI18n        controlplane.Localized `json:"name_i18n"`
				DescriptionI18n controlplane.Localized `json:"description_i18n"`
				Tags            []Tag                  `json:"tags"`
				AvatarPath      string                 `json:"avatar_path"`
				Version         string                 `json:"version"`
				Available       bool                   `json:"available"`
				Issues          []map[string]any       `json:"issues"`
				OwnershipType   string                 `json:"ownership_type"`
				User            any                    `json:"user"`
				SharedUsers     any                    `json:"shared_users"`
				SharedGroups    any                    `json:"shared_groups"`
				Revision        any                    `json:"revision"`
				Scope           string                 `json:"scope"`
			}
			if decode(item, &expert) != nil {
				continue
			}
			old, hadOld := previous[expert.ID]
			same := hadOld && old.Version == expert.Version
			issues := expert.Issues
			if issues == nil {
				issues = []map[string]any{}
			}
			available := expert.Available
			if !available {
				blocking := false
				allRecoverable := true
				for _, issue := range issues {
					if b, _ := issue["blocking"].(bool); b {
						blocking = true
						code, _ := issue["code"].(string)
						if code != "authorization_required" && code != "credential_selection_required" {
							allRecoverable = false
						}
					}
				}
				available = blocking && allRecoverable
			}
			if !same || !available {
				r.allowedMu.Lock()
				for key := range r.allowedPackages {
					if strings.HasPrefix(key, "expert/"+expert.ID+"/") {
						delete(r.allowedPackages, key)
					}
				}
				r.allowedMu.Unlock()
			}
			row := ServerExpert{ResourceRow: r.row(expert.ID, expert.Name, expert.OwnershipType, expert.User, expert.SharedUsers, expert.SharedGroups, expert.Revision, expert.Scope, "expert", expert.Version, expert.Description), Available: available, Issues: issues, Tags: expert.Tags, AvatarPath: expert.AvatarPath}
			row.NameI18n, row.DescriptionI18n = expert.NameI18n, expert.DescriptionI18n
			if same {
				row.Manifest = old.Manifest
				row.Prepared = old.Prepared
			}
			r.experts = append(r.experts, row)
		}
		ids := map[string]bool{}
		for _, expert := range r.experts {
			ids[expert.ID] = true
		}
		r.allowedMu.Lock()
		for key := range r.allowedPackages {
			if strings.HasPrefix(key, "expert/") {
				parts := strings.Split(key, "/")
				if len(parts) < 2 || !ids[parts[1]] {
					delete(r.allowedPackages, key)
				}
			}
		}
		r.allowedMu.Unlock()
		kept := []ExpertPackage{}
		for _, pkg := range r.expertSkills {
			if ids[pkg.ExpertID] {
				kept = append(kept, pkg)
			}
		}
		r.expertSkills = kept
		r.saveExpertPackagesLocked()
	}
	r.mu.Unlock()
	r.packages.Invalidate()
	r.mu.Lock()
	r.published[kind] = true
	if kind == "experts" || kind == "connectors" {
		r.restoreManifestsLocked()
	}
	changed := !wasReady || before != r.stateJSON()
	r.mu.Unlock()
	// 每个目录各自发布；慢的无关目录从不拖累规则
	if changed && r.OnChanged != nil {
		r.OnChanged(kind)
	}
	return changed, nil
}

func listOf(value any) []any {
	list, _ := value.([]any)
	return list
}

func (r *ResourceSync) sourceLocked(skill AgentSkill, expertID string) PackageSource {
	category := Category(skill.OwnershipType, skill.User, skill.Scope, "server", r.o.UserID)
	if expertID != "" {
		for _, expert := range r.experts {
			if expert.ID == expertID {
				category = expert.Scope
			}
		}
	}
	source := PackageSource{ID: skill.ID, Name: skill.Name, PackageSHA256: skill.PackageSHA256, DownloadPath: skill.DownloadPath, PackageSizeBytes: skill.PackageSizeBytes, Category: category, StorageID: skill.ID, ResourceID: "skill/server/" + skill.ID}
	if expertID != "" {
		sum := sha256.Sum256([]byte(expertID + "/" + skill.ID))
		source.StorageID = "expert-" + hex.EncodeToString(sum[:])
		source.ExpertID = expertID
		source.ResourceID = "expert/" + expertID + "/" + skill.ID
	}
	return source
}

func (r *ResourceSync) expertSkillSourceLocked(skill AgentSkill, expertID string) PackageSource {
	if visible, ok := r.skillSources[skill.ID]; ok && visible.PackageSHA256 == skill.PackageSHA256 {
		return r.sourceLocked(visible, "")
	}
	return r.sourceLocked(skill, expertID)
}

// temporaryAPIError：网络不通（TS 里的 status 0）、超时、限流与 5xx 都值得刷新目录后再试一次。
func temporaryAPIError(err error) bool {
	var apiErr *controlplane.Error
	if errors.As(err, &apiErr) {
		return apiErr.Status == 0 || apiErr.Status == 408 || apiErr.Status == 429 || (apiErr.Status >= 500 && apiErr.Status < 600)
	}
	var urlErr *url.Error
	var netErr net.Error
	return errors.As(err, &urlErr) || errors.As(err, &netErr)
}

func staleAPIError(err error) bool {
	var apiErr *controlplane.Error
	if errors.As(err, &apiErr) {
		return apiErr.Status == 404 || apiErr.Status == 409 || apiErr.Status == 410
	}
	switch err.Error() {
	case "skill_unavailable", "skill_version_changed", "skill_checksum_mismatch":
		return true
	}
	return false
}

// EnsureSkill 让一个技能的包就绪；目录里没有它时先刷新一次。
func (r *ResourceSync) EnsureSkill(ctx context.Context, id string, priority int) error {
	if err := ctx.Err(); err != nil {
		return context.Cause(ctx)
	}
	if r.SkillPrepared(id, nil) {
		return nil
	}
	r.mu.Lock()
	_, listed := r.skillSources[id]
	ready := r.published["skills"]
	r.mu.Unlock()
	if !ready || !listed {
		r.Refresh(ctx, "skills")
	}
	if err := ctx.Err(); err != nil {
		return context.Cause(ctx)
	}
	r.mu.Lock()
	skill, ok := r.skillSources[id]
	r.mu.Unlock()
	if !ok {
		return errors.New("skill_not_found: " + id)
	}
	err := r.prepareSkill(ctx, skill, priority)
	if err == nil {
		return nil
	}
	if ctx.Err() != nil {
		return context.Cause(ctx)
	}
	r.mu.Lock()
	stopped := r.stopped
	r.mu.Unlock()
	if stopped {
		return err
	}
	temporary := temporaryAPIError(err)
	stale := staleAPIError(err)
	if !temporary && !stale {
		return err
	}
	// 历史选择可能比内存目录活得久：重新校验一次，只重试这个选中的包，不改任何已保存的选择
	r.Refresh(ctx, "skills")
	if ctx.Err() != nil {
		return context.Cause(ctx)
	}
	r.mu.Lock()
	current, ok := r.skillSources[id]
	stopped = r.stopped
	r.mu.Unlock()
	if !ok || stopped {
		return err
	}
	changed := current.PackageSHA256 != skill.PackageSHA256 || current.DownloadPath != skill.DownloadPath || Category(current.OwnershipType, current.User, current.Scope, "server", r.o.UserID) != Category(skill.OwnershipType, skill.User, skill.Scope, "server", r.o.UserID)
	if !temporary && !changed {
		return err
	}
	return r.prepareSkill(ctx, current, priority)
}

// RetrySkill 丢掉这个技能的缓存记录后重新准备。
func (r *ResourceSync) RetrySkill(ctx context.Context, id string) error {
	r.mu.Lock()
	skill, ok := r.skillSources[id]
	var source PackageSource
	if ok {
		source = r.sourceLocked(skill, "")
		delete(r.preparedSkills, id)
	}
	r.mu.Unlock()
	if ok {
		r.packages.Forget(source)
	}
	return r.EnsureSkill(ctx, id, 1)
}

func (r *ResourceSync) prepareSkill(ctx context.Context, skill AgentSkill, priority int) error {
	r.mu.Lock()
	source := r.sourceLocked(skill, "")
	r.mu.Unlock()
	prepared, err := r.packages.Ensure(ctx, source, priority)
	if err != nil {
		return err
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	for i := range r.skills {
		row := &r.skills[i]
		if row.ID == skill.ID && row.Version == prepared.Version {
			dir := prepared.Path
			name := prepared.CommandName
			invokable := prepared.Invokable
			row.PackageDir = &dir
			row.CommandName = &name
			row.Invokable = &invokable
			r.preparedSkills[skill.ID] = prepared
			return nil
		}
	}
	return errors.New("skill_version_changed")
}

// SkillPrepared 判断技能当前版本的包是否已就绪；expected 给出时还要求路径与版本一致。
func (r *ResourceSync) SkillPrepared(id string, expected *PreparedPackage) bool {
	r.mu.Lock()
	skill, hasSkill := r.skillSources[id]
	prepared, hasPrepared := r.preparedSkills[id]
	if !hasSkill || !hasPrepared || prepared.Version != skill.PackageSHA256 || (expected != nil && (expected.Version != prepared.Version || expected.Path != prepared.Path)) {
		r.mu.Unlock()
		return false
	}
	source := r.sourceLocked(skill, "")
	r.mu.Unlock()
	cached := r.packages.Cached(source)
	return cached != nil && prepared.Path == cached.Path && r.packages.Ready(source)
}

// ExpertPrepared：按当前专家描述匹配它已发布的依赖索引，不探测磁盘。
func (r *ResourceSync) ExpertPrepared(id string) bool {
	r.mu.Lock()
	var expert *ServerExpert
	for i := range r.experts {
		if r.experts[i].ID == id {
			expert = &r.experts[i]
		}
	}
	if r.stopped || expert == nil || !expert.Available || !expert.Prepared || expert.Manifest == nil {
		r.mu.Unlock()
		return false
	}
	prepared := map[string]ExpertPackage{}
	for _, pkg := range r.expertSkills {
		if pkg.ExpertID == id {
			prepared[pkg.ID] = pkg
		}
	}
	type check struct {
		source     PackageSource
		dependency ExpertPackage
		ok         bool
	}
	var checks []check
	for _, skill := range expert.Manifest.Skills {
		dependency, ok := prepared[skill.ID]
		checks = append(checks, check{source: r.expertSkillSourceLocked(skill, id), dependency: dependency, ok: ok && dependency.PackageSHA256 == skill.PackageSHA256})
	}
	r.mu.Unlock()
	for _, item := range checks {
		if !item.ok {
			return false
		}
		cached := r.packages.Cached(item.source)
		if cached == nil || item.dependency.PackageDir != cached.Path || !r.packages.Ready(item.source) {
			return false
		}
	}
	return true
}

func (r *ResourceSync) connectorsKeyLocked() string {
	data, _ := json.Marshal(r.connections)
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

// restoreManifestsLocked：重启后按版本复用已缓存的清单；连接器目录变过就重新拉取。
func (r *ResourceSync) restoreManifestsLocked() {
	if !r.published["experts"] || !r.published["connectors"] || r.manifests.Connectors != r.connectorsKeyLocked() {
		return
	}
	for i := range r.experts {
		expert := &r.experts[i]
		manifest := r.manifests.Manifests[expert.ID]
		if expert.Manifest == nil && expert.Available && manifest != nil && manifest.Version == expert.Version {
			expert.Manifest = manifest
		}
	}
}

func (r *ResourceSync) rememberManifestLocked(manifest *ExpertManifest) {
	if !r.published["connectors"] || !r.published["experts"] {
		return
	}
	connectors := r.connectorsKeyLocked()
	ids := map[string]bool{}
	for _, expert := range r.experts {
		ids[expert.ID] = true
	}
	manifests := map[string]*ExpertManifest{}
	if r.manifests.Connectors == connectors {
		for id, item := range r.manifests.Manifests {
			if ids[id] {
				manifests[id] = item
			}
		}
	}
	stripped := *manifest
	stripped.Connectors = []map[string]any{}
	for _, connector := range manifest.Connectors {
		entry := map[string]any{}
		for _, key := range []string{"id", "name", "name_i18n", "description_i18n", "required", "tool_allowlist", "tool_denylist"} {
			if value, ok := connector[key]; ok {
				entry[key] = value
			}
		}
		stripped.Connectors = append(stripped.Connectors, entry)
	}
	manifests[manifest.ExpertID] = &stripped
	r.manifests = manifestCache{Connectors: connectors, Manifests: manifests}
	if err := store.WriteJSON(expertManifestsFile(r.o.ProfileDir), r.manifests); err != nil {
		r.log("expert manifest cache write failed: " + err.Error())
	}
}

// EnsureExpert 拉取专家清单并准备它的全部依赖包。
func (r *ResourceSync) EnsureExpert(ctx context.Context, id string) error {
	r.mu.Lock()
	ready := r.published["experts"]
	r.mu.Unlock()
	if !ready {
		r.Refresh(ctx, "experts")
	}
	if ctx.Err() != nil {
		return context.Cause(ctx)
	}
	// 同一次新建会多次确认专家；清单与依赖都已就绪时不再逐个排队包任务
	if r.ExpertPrepared(id) {
		return nil
	}
	r.mu.Lock()
	var row *ServerExpert
	for i := range r.experts {
		if r.experts[i].ID == id {
			row = &r.experts[i]
		}
	}
	if row == nil || !row.Available {
		r.mu.Unlock()
		return errors.New("expert_unavailable: " + id)
	}
	version := row.Version
	manifest := row.Manifest
	r.mu.Unlock()
	current := func() *ServerExpert {
		for i := range r.experts {
			if r.experts[i].ID == id && r.experts[i].Version == version && r.experts[i].Available {
				return &r.experts[i]
			}
		}
		return nil
	}
	if manifest == nil {
		loaded, err := r.loadManifest(ctx, id, version)
		if err != nil {
			return err
		}
		manifest = loaded
	}
	if ctx.Err() != nil {
		return context.Cause(ctx)
	}
	r.mu.Lock()
	if r.stopped || current() == nil {
		r.mu.Unlock()
		return errors.New("expert_unavailable")
	}
	current().Manifest = manifest
	type job struct {
		skill  AgentSkill
		source PackageSource
	}
	var jobs []job
	r.allowedMu.Lock()
	for _, skill := range manifest.Skills {
		source := r.expertSkillSourceLocked(skill, id)
		r.allowedPackages[source.ResourceID] = source
		jobs = append(jobs, job{skill: skill, source: source})
	}
	r.allowedMu.Unlock()
	r.mu.Unlock()
	groupCtx, cancelGroup := context.WithCancelCause(ctx)
	defer cancelGroup(nil)
	results := make([]*ExpertPackage, len(jobs))
	failures := make([]error, len(jobs))
	var wg gosync.WaitGroup
	for index, item := range jobs {
		wg.Add(1)
		go func(index int, item job) {
			defer wg.Done()
			prepared, err := r.packages.Ensure(groupCtx, item.source, 2)
			if err != nil {
				failures[index] = err
				cancelGroup(err)
				return
			}
			results[index] = &ExpertPackage{AgentSkill: item.skill, ExpertID: id, PackageDir: prepared.Path}
		}(index, item)
	}
	wg.Wait()
	var packages []ExpertPackage
	for _, result := range results {
		if result != nil {
			packages = append(packages, *result)
		}
	}
	r.mu.Lock()
	if !r.stopped {
		// 兄弟包失败也记住已完成的依赖：重试复用它们，目录移除时仍能回收这些半成品
		for _, pkg := range packages {
			exists := false
			for _, old := range r.expertSkills {
				if old.ExpertID == id && old.ID == pkg.ID && old.PackageSHA256 == pkg.PackageSHA256 && old.PackageDir == pkg.PackageDir {
					exists = true
				}
			}
			if !exists {
				r.expertSkills = append(r.expertSkills, pkg)
			}
		}
		r.saveExpertPackagesLocked()
	}
	stopped := r.stopped
	live := current()
	r.mu.Unlock()
	if ctx.Err() != nil {
		return context.Cause(ctx)
	}
	if stopped || live == nil {
		return errors.New("expert_unavailable")
	}
	for _, err := range failures {
		if err != nil {
			return err
		}
	}
	r.mu.Lock()
	kept := []ExpertPackage{}
	for _, pkg := range r.expertSkills {
		if pkg.ExpertID != id {
			kept = append(kept, pkg)
		}
	}
	r.expertSkills = append(kept, packages...)
	if live := current(); live != nil {
		live.Prepared = true
	}
	r.saveExpertPackagesLocked()
	r.mu.Unlock()
	return nil
}

func (r *ResourceSync) loadManifest(ctx context.Context, id, version string) (*ExpertManifest, error) {
	key := id + "/" + version
	r.mu.Lock()
	loading := r.expertPreparations[key]
	if loading == nil {
		var descriptor map[string]any
		if catalog := r.catalogs["experts"]; catalog != nil {
			if current := catalog.Current(); current != nil {
				for _, item := range listOf(current["experts"]) {
					if row, ok := item.(map[string]any); ok && row["id"] == id {
						descriptor = row
					}
				}
			}
		}
		if descriptor == nil {
			r.mu.Unlock()
			return nil, errors.New("expert_unavailable")
		}
		path, _ := descriptor["manifest_path"].(string)
		loading = &manifestLoad{done: make(chan struct{})}
		r.expertPreparations[key] = loading
		r.mu.Unlock()
		go func() {
			manifest, err := r.fetchManifest(path, id, version)
			loading.manifest, loading.err = manifest, err
			r.mu.Lock()
			delete(r.expertPreparations, key)
			r.mu.Unlock()
			close(loading.done)
		}()
	} else {
		r.mu.Unlock()
	}
	select {
	case <-loading.done:
		return loading.manifest, loading.err
	case <-ctx.Done():
		return nil, context.Cause(ctx)
	}
}

func (r *ResourceSync) fetchManifest(path, id, version string) (*ExpertManifest, error) {
	ctx, cancel := context.WithTimeout(r.ctx, catalogTimeout)
	defer cancel()
	var raw json.RawMessage
	if err := r.o.API.Request(ctx, path, "GET", nil, &raw); err != nil {
		return nil, err
	}
	var probe map[string]any
	if json.Unmarshal(raw, &probe) != nil || probe == nil {
		return nil, errors.New("Invalid expert manifest")
	}
	_, hasPrompt := probe["prompt"].(string)
	_, hasSkills := probe["skills"].([]any)
	if probe["expert_id"] != id || probe["version"] != version || !hasPrompt || !hasSkills {
		return nil, errors.New("Invalid expert manifest")
	}
	var manifest ExpertManifest
	if err := json.Unmarshal(raw, &manifest); err != nil {
		return nil, errors.New("Invalid expert manifest")
	}
	_, hasAvailable := probe["available"].(bool)
	_, hasRules := probe["rules"].([]any)
	_, hasConnectors := probe["connectors"].([]any)
	_, hasIssues := probe["issues"].([]any)
	if hasAvailable && hasRules && hasConnectors && hasIssues {
		r.mu.Lock()
		r.rememberManifestLocked(&manifest)
		r.mu.Unlock()
	}
	return &manifest, nil
}

// SkillStates 是给定（或全部）服务端技能的包状态。
func (r *ResourceSync) SkillStates(ids []string) []PackageState {
	var selected map[string]bool
	if ids != nil {
		selected = map[string]bool{}
		for _, id := range ids {
			selected[id] = true
		}
	}
	r.mu.Lock()
	var sources []PackageSource
	for _, id := range r.skillOrder {
		skill := r.skillSources[id]
		if selected != nil && !selected["skill/server/"+id] {
			continue
		}
		sources = append(sources, r.sourceLocked(skill, ""))
	}
	r.mu.Unlock()
	out := []PackageState{}
	for _, source := range sources {
		out = append(out, r.packages.State(source))
	}
	return out
}

func (r *ResourceSync) saveExpertPackagesLocked() {
	if r.expertSkills == nil {
		r.expertSkills = []ExpertPackage{}
	}
	serialized, _ := json.Marshal(r.expertSkills)
	if string(serialized) == r.expertPackagesJSON {
		return
	}
	_ = store.WriteJSON(expertPackagesFile(r.o.ProfileDir), r.expertSkills)
	r.expertPackagesJSON = string(serialized)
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
