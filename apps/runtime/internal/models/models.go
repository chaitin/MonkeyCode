/**
 * [INPUT]: 依赖内嵌引擎能力表、服务端模型目录、本机偏好与 serverhttp 已验证的产品 CA 源。
 * [OUTPUT]: 提供随包引擎版本、模型目录及执行凭据就绪状态、按用途校验显式与默认媒体选择、网关模型身份、直连配置与思考设置校验；产品 CA 源自动携带引擎 insecure。
 * [POS]: runtime 的模型边界。服务端声明可选强度，引擎的原生协议决定能否关闭思考。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
// Package models 是模型目录的运行时视图：目录项、默认选择、给引擎的内联配置，以及思考设置的校验。
// 身份和默认选择都用资源 id；只有协议边界使用网关调用标识 上游型号@资源id。
package models

import (
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"sort"
	"strings"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/identity"
	"github.com/chaitin/MonkeyAI/runtime/internal/serverhttp"
)

//go:embed engine-models.json
var engineCatalogData []byte

// ChatProtocols 是能拿来对话的协议。
var ChatProtocols = []string{"openai_chat_completions", "openai_responses", "anthropic"}

var engineProtocol = map[string]string{"openai_chat_completions": "openai-chat", "openai_responses": "openai-responses", "anthropic": "anthropic"}

// Efforts 是思考深度的全部取值。
var Efforts = []string{"minimal", "low", "medium", "high", "xhigh", "max"}

// UserSummary 是目录里的用户摘要。
type UserSummary struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Email string `json:"email,omitempty"`
}

type GroupSummary struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	ParentID string `json:"parent_id,omitempty"`
}

// AgentModel 是服务端目录里的一个模型。
type AgentModel struct {
	ID                  string           `json:"id"`
	Model               string           `json:"model"`
	DisplayName         string           `json:"display_name"`
	Protocol            string           `json:"protocol"`
	Kind                string           `json:"kind,omitempty"`
	ImageConfig         json.RawMessage  `json:"image_config,omitempty"`
	ImagePricing        json.RawMessage  `json:"image_pricing,omitempty"`
	VideoConfig         json.RawMessage  `json:"video_config,omitempty"`
	VideoPricing        json.RawMessage  `json:"video_pricing,omitempty"`
	OwnershipType       string           `json:"ownership_type"`
	User                *UserSummary     `json:"user"`
	SharedUsers         []UserSummary    `json:"shared_users,omitempty"`
	SharedGroups        []GroupSummary   `json:"shared_groups,omitempty"`
	ContextWindowTokens int64            `json:"context_window_tokens"`
	MaxOutputTokens     int64            `json:"max_output_tokens"`
	SupportsVision      bool             `json:"supports_vision"`
	SupportsReasoning   *bool            `json:"supports_reasoning,omitempty"`
	Reasoning           *ReasoningConfig `json:"reasoning,omitempty"`
	CreditMultiplier    float64          `json:"credit_multiplier"`
}

// ChatKind 判断这个类型能不能对话：只有文本模型；kind 缺省按 text（老服务端不带这个字段）。
func ChatKind(kind string) bool { return kind == "" || kind == "text" }

// IsChat 判断能不能拿它跑对话：文本模型配对话协议。生图、视频等其他类型留在目录里展示，不参与对话。
func (m *AgentModel) IsChat() bool {
	if !ChatKind(m.Kind) {
		return false
	}
	for _, protocol := range ChatProtocols {
		if m.Protocol == protocol {
			return true
		}
	}
	return false
}

// Listing 是给客户端看的目录项：归属分组与就绪状态。
type Listing struct {
	AgentModel
	Scope  string `json:"scope"`
	Origin string `json:"origin"`
	Source string `json:"source"`
	Ready  bool   `json:"ready"`
}

// Gateway 是模型网关。
type Gateway struct {
	BaseURL        string `json:"base_url"`
	Authentication string `json:"authentication"`
}

// Catalog 是模型注册表读取目录与密钥的来源。
type Catalog interface {
	Models() []AgentModel
	Gateway() *Gateway
	Key() *identity.GatewayKey
	UserID() string
}

// Local 是本机偏好里注册表要读的部分。
type Local interface {
	DefaultModel() string
	DefaultMediaModel(kind string) string
}

// UpstreamModel 去掉服务端可能已经拼上的 @资源id 后缀。
func UpstreamModel(id, model string) string {
	suffix := "@" + id
	if strings.HasSuffix(model, suffix) && len(model) > len(suffix) {
		return strings.TrimSuffix(model, suffix)
	}
	return model
}

// GatewayModel 是送给引擎和网关的 model：上游型号@资源id。
func GatewayModel(id, model string) string {
	upstream := UpstreamModel(id, model)
	if upstream == id {
		return id
	}
	return upstream + "@" + id
}

// Scope 是资源的归属分组：team / mine / shared。
func Scope(ownershipType string, user *UserSummary, userID string) string {
	if ownershipType == "system" {
		return "team"
	}
	if ownershipType == "user" {
		if userID != "" && user != nil && user.ID == userID {
			return "mine"
		}
		return "shared"
	}
	return "team"
}

// Registry 是模型注册表。
type Registry struct {
	local   Local
	catalog Catalog
}

// NewRegistry 建注册表；catalog 为 nil 时没有账号。
func NewRegistry(local Local, catalog Catalog) *Registry {
	return &Registry{local: local, catalog: catalog}
}

// ExecutionReady 区分首次目录尚未同步、凭据尚未获取和已经同步的空目录。
func (r *Registry) ExecutionReady() bool {
	if r == nil || r.catalog == nil {
		return false
	}
	list := r.catalog.Models()
	return list != nil && (len(list) == 0 || (r.catalog.Gateway() != nil && r.catalog.Key() != nil))
}

// List 是目录里的全部模型。
func (r *Registry) List() []Listing {
	out := []Listing{}
	if r.catalog == nil {
		return out
	}
	userID := r.catalog.UserID()
	ready := r.catalog.Key() != nil
	for _, m := range r.catalog.Models() {
		source := "shared"
		if m.OwnershipType == "system" {
			source = "system"
		} else if m.User != nil && m.User.ID == userID {
			source = "mine"
		}
		out = append(out, Listing{AgentModel: m, Scope: Scope(m.OwnershipType, m.User, userID), Origin: "server", Source: source, Ready: ready})
	}
	return out
}

// ChatModels 是能选来发消息的模型。
func (r *Registry) ChatModels() []Listing {
	out := []Listing{}
	for _, m := range r.List() {
		if m.IsChat() {
			out = append(out, m)
		}
	}
	return out
}

// DefaultID 是新会话默认的模型：记住的那个，不可用时目录里的第一个。
func (r *Registry) DefaultID() string {
	list := r.ChatModels()
	preferred := r.local.DefaultModel()
	for _, m := range list {
		if m.ID == preferred {
			return m.ID
		}
	}
	if len(list) > 0 {
		return list[0].ID
	}
	return ""
}

// DefaultMediaID 恢复该用途的最近选择；失效时取同类首个就绪模型。
func (r *Registry) DefaultMediaID(kind string) string {
	return r.ResolveMediaID(kind, r.local.DefaultMediaModel(kind))
}

// ResolveMediaID 校验指定选择的用途与就绪状态；失效时取同类首个就绪模型。
func (r *Registry) ResolveMediaID(kind, preferred string) string {
	if kind != "image" && kind != "video" {
		return ""
	}
	fallback := ""
	for _, m := range r.List() {
		if m.Kind != kind || !m.Ready {
			continue
		}
		if m.ID == preferred {
			return m.ID
		}
		if fallback == "" {
			fallback = m.ID
		}
	}
	return fallback
}

func (r *Registry) find(id string) *AgentModel {
	if r.catalog == nil {
		return nil
	}
	for _, m := range r.catalog.Models() {
		if m.ID == id {
			copied := m
			return &copied
		}
	}
	return nil
}

// ModelThinkingCapabilities 只读取本机目录。编辑计划不需要连接网关或读取密钥。
func (r *Registry) ModelThinkingCapabilities(id string) (Capabilities, bool) {
	m := r.find(id)
	if m == nil || !m.IsChat() {
		return Capabilities{}, false
	}
	baseURL := ""
	if gateway := r.catalog.Gateway(); gateway != nil {
		baseURL = gateway.BaseURL
	}
	return m.thinkingCapabilities(baseURL), true
}

func (m *AgentModel) thinkingCapabilities(baseURL string) Capabilities {
	caps := ThinkingCapabilities(m.Protocol, UpstreamModel(m.ID, m.Model), baseURL)
	if m.SupportsReasoning != nil && !*m.SupportsReasoning {
		caps.Efforts, caps.DefaultEffort = []string{}, "none"
	} else if m.Reasoning != nil {
		caps.Efforts, caps.DefaultEffort = m.Reasoning.SupportedEfforts, m.Reasoning.DefaultEffort
	}
	return caps
}

// SavedThinking 允许恢复早于目录变更的选择；失效时重新跟随默认。
func (r *Registry) SavedThinking(id string, saved *engine.Thinking) *engine.Thinking {
	if saved == nil {
		return nil
	}
	caps, ok := r.ModelThinkingCapabilities(id)
	if ok && saved.Enabled && (caps.DefaultEffort != "" || saved.Effort != "") && !contains(caps.Efforts, saved.Effort) {
		return nil
	}
	if ok && !saved.Enabled && caps.DefaultEffort != "" && !caps.CanDisable {
		return nil
	}
	return saved
}

// RuntimeConfig 是给引擎的内联模型配置；没有这个模型、网关或密钥时为 nil。
func (r *Registry) RuntimeConfig(id string, thinking *engine.Thinking) (*engine.ModelConfig, error) {
	m := r.find(id)
	if m == nil || !m.IsChat() {
		return nil, nil
	}
	gateway, key := r.catalog.Gateway(), r.catalog.Key()
	if gateway == nil || key == nil {
		return nil, nil
	}
	caps := m.thinkingCapabilities(gateway.BaseURL)
	preference, err := ValidateThinking(thinking, caps)
	if err != nil {
		return nil, err
	}
	supports := m.SupportsVision
	config := &engine.ModelConfig{Name: m.ID, Model: GatewayModel(m.ID, m.Model), Type: engineProtocol[m.Protocol], BaseURL: gateway.BaseURL, TLSInsecureSkipVerify: serverhttp.UsesProductCA(gateway.BaseURL), APIKey: key.APIKey, ContextWindow: m.ContextWindowTokens, MaxOutput: m.MaxOutputTokens, SupportsImages: &supports, Thinking: &preference}
	if caps.DefaultEffort != "" {
		config.ThinkingEfforts = &caps.Efforts
	}
	return config, nil
}

// GatewayTarget 是已就绪的对话模型网关目标。
type GatewayTarget struct {
	Protocol string `json:"protocol"`
	BaseURL  string `json:"base_url"`
	APIKey   string `json:"api_key"`
	ModelID  string `json:"model_id"`
}

// GatewayTargetOf 与真实对话同一条路径：网关地址加网关密钥。
func (r *Registry) GatewayTargetOf(id string) *GatewayTarget {
	m := r.find(id)
	if m == nil || !m.IsChat() {
		return nil
	}
	gateway, key := r.catalog.Gateway(), r.catalog.Key()
	if gateway == nil || key == nil {
		return nil
	}
	return &GatewayTarget{Protocol: m.Protocol, BaseURL: gateway.BaseURL, APIKey: key.APIKey, ModelID: GatewayModel(m.ID, m.Model)}
}

// ---------- 思考设置 ----------

type engineEntry struct {
	ContextWindow   *int64                  `json:"context_window"`
	MaxOutput       *int64                  `json:"max_output"`
	SupportsImages  *bool                   `json:"supports_images"`
	ThinkingControl string                  `json:"thinking_control"`
	ThinkingEfforts []string                `json:"thinking_efforts"`
	Protocols       map[string]*engineEntry `json:"protocols"`
}

type modelCatalog struct {
	Revision string                  `json:"revision"`
	Models   map[string]*engineEntry `json:"models"`
}

var engineCatalog = func() modelCatalog {
	var catalog modelCatalog
	if err := json.Unmarshal(engineCatalogData, &catalog); err != nil {
		panic("engine-models.json: " + err.Error())
	}
	return catalog
}()

// BundledEngineVersion 与 scripts/engine-source.mjs 的引擎构建版本一致，保留开发构建的 -dirty 后缀。
func BundledEngineVersion() string {
	commit, dirty := strings.CutSuffix(engineCatalog.Revision, "-dirty")
	version := commit[:min(12, len(commit))]
	if dirty {
		return version + "-dirty"
	}
	return version
}

var regexMeta = regexp.MustCompile(`[.+^${}()|\[\]\\]`)

// EngineModelEntry 与引擎的 catalogLookup 一致：先精确匹配型号，再按最长的 model: 通配规则，最后按接口主机名。
func EngineModelEntry(model, baseURL string) *engineEntry {
	if entry, ok := engineCatalog.Models[model]; ok {
		return entry
	}
	var patterns []string
	for key := range engineCatalog.Models {
		if strings.HasPrefix(key, "model:") {
			patterns = append(patterns, key)
		}
	}
	sort.SliceStable(patterns, func(i, j int) bool {
		if len(patterns[i]) != len(patterns[j]) {
			return len(patterns[i]) > len(patterns[j])
		}
		return patterns[i] < patterns[j]
	})
	for _, key := range patterns {
		pattern := regexMeta.ReplaceAllString(key[6:], `\$0`)
		pattern = strings.ReplaceAll(pattern, "*", ".*")
		pattern = strings.ReplaceAll(pattern, "?", ".")
		if matched, _ := regexp.MatchString("(?i)^"+pattern+"$", model); matched {
			return engineCatalog.Models[key]
		}
	}
	if parsed, err := url.Parse(baseURL); err == nil && parsed.Hostname() != "" {
		if entry, ok := engineCatalog.Models["host:"+strings.ToLower(parsed.Hostname())]; ok {
			return entry
		}
	}
	return &engineEntry{}
}

// ReasoningConfig 是账号模型定义，none 只用于默认值。
type ReasoningConfig struct {
	SupportedEfforts []string `json:"supported_efforts"`
	DefaultEffort    string   `json:"default_effort"`
}

func (r ReasoningConfig) Valid() bool {
	if r.SupportedEfforts == nil || (r.DefaultEffort != "none" && !contains(r.SupportedEfforts, r.DefaultEffort)) {
		return false
	}
	for i, e := range r.SupportedEfforts {
		if !contains(Efforts, e) || contains(r.SupportedEfforts[:i], e) {
			return false
		}
	}
	return true
}

// Capabilities 是某模型的思考能力：能否关闭、可选深度。
type Capabilities struct {
	DefaultEffort string
	CanDisable    bool
	Efforts       []string
}

var defaultThinkingEfforts = []string{"minimal", "low", "medium", "high", "xhigh"}

// ThinkingCapabilities 与引擎的模型目录及按协议的覆盖一致。
func ThinkingCapabilities(protocol, model, baseURL string) Capabilities {
	entry := EngineModelEntry(model, baseURL)
	control := entry.ThinkingControl
	efforts := entry.ThinkingEfforts
	if override := entry.Protocols[engineProtocol[protocol]]; override != nil {
		if override.ThinkingControl != "" {
			control = override.ThinkingControl
		}
		if override.ThinkingEfforts != nil {
			efforts = override.ThinkingEfforts
		}
	}
	if control == "" {
		control = "standard"
	}
	if efforts == nil {
		efforts = defaultThinkingEfforts
	}
	return Capabilities{CanDisable: control != "effort" && control != "always", Efforts: append([]string{}, efforts...)}
}

func contains(list []string, value string) bool {
	for _, item := range list {
		if item == value {
			return true
		}
	}
	return false
}

// ThinkingPreference：默认与记住的选择都必须对这个模型有效。
func ThinkingPreference(value *engine.Thinking, capabilities Capabilities) engine.Thinking {
	if capabilities.DefaultEffort != "" {
		if value != nil && !value.Enabled {
			return engine.Thinking{}
		}
		effort := capabilities.DefaultEffort
		if value != nil && contains(capabilities.Efforts, value.Effort) {
			effort = value.Effort
		}
		if effort == "none" {
			return engine.Thinking{}
		}
		return engine.Thinking{Enabled: true, Effort: effort}
	}
	if value != nil && !value.Enabled && capabilities.CanDisable {
		return engine.Thinking{Enabled: false}
	}
	if len(capabilities.Efforts) == 0 {
		return engine.Thinking{Enabled: true}
	}
	if value != nil && !value.Enabled {
		effort := capabilities.Efforts[0]
		if contains(capabilities.Efforts, "low") {
			effort = "low"
		}
		return engine.Thinking{Enabled: true, Effort: effort}
	}
	fallback := capabilities.Efforts[0]
	if contains(capabilities.Efforts, "medium") {
		fallback = "medium"
	}
	effort := fallback
	if value != nil && value.Effort != "" && contains(capabilities.Efforts, value.Effort) {
		effort = value.Effort
	}
	return engine.Thinking{Enabled: true, Effort: effort}
}

// ValidateThinking 校验客户端给的思考设置并归一化；nil 表示用模型默认。
func ValidateThinking(value *engine.Thinking, capabilities Capabilities) (engine.Thinking, error) {
	if value != nil && value.Effort != "" && !contains(Efforts, value.Effort) {
		return engine.Thinking{}, errors.New("Invalid thinking effort")
	}
	if value != nil && value.Enabled && value.Effort != "" && (capabilities.DefaultEffort != "" || len(capabilities.Efforts) > 0) && !contains(capabilities.Efforts, value.Effort) {
		return engine.Thinking{}, fmt.Errorf("thinking effort %q is not supported by this model (supported: %s)", value.Effort, strings.Join(capabilities.Efforts, ", "))
	}
	preference := ThinkingPreference(value, capabilities)
	if !preference.Enabled && !capabilities.CanDisable {
		return engine.Thinking{}, errors.New("this model cannot disable thinking with its native protocol")
	}
	return preference, nil
}
