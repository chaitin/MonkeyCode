// [INPUT]: 依赖能力注册清单、引擎实例的存活状态、会话身份、引擎资源配置与能力调用通道。
// [OUTPUT]: 组装会话能力服务、规则与工具限制，把重置结果发布至对应注册实例，同步能力访问状态，保留 MCP 原始地址与请求头。
// [POS]: session 的能力适配层；准备阶段收窄访问，激活后按引擎采用的配置开放访问。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/capability"
	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

// 按清单把能力装进会话（docs/RUNTIME-ARCHITECTURE.md 4.3、4.4）：给引擎配置添服务、规则与内置工具限制，
// 并在会话状态变化时请求声明了 lifecycle 的能力。能力的凭据只进本次下发给引擎的配置，不进公开状态与会话记录。
//
// 访问的收放与引擎同步：preparing 在引擎采用新配置之前，只收窄不放宽；active 在采用之后给出实际访问。
// 能力没应答时：从未启用过它的会话记日志放过，不挡普通对话；启用过的会话必须得到应答，否则失败关闭。
// 与原 TS 内核（已删除）的 packages/runtime/src/capabilities/sessions.ts 对应。

// CapabilityScope 是会话在装配时可见的身份；新建会话在拿到 ID 之前没有 ID。
type CapabilityScope struct {
	active       bool
	taskExpert   bool
	adaptive     bool
	unattended   bool
	ID           string
	Cwd          string
	Capabilities map[string]map[string]any
	// NamedOnly：一次性会话只装点名的能力，不装 auto 的
	NamedOnly bool
}

// sessionView 是生命周期请求要用的会话字段，在管理器锁内取出。
type sessionView struct {
	active         bool
	taskExpert     bool
	adaptive       bool
	unattended     bool
	ID             string
	Cwd            string
	Mode           string
	Parent         bool
	Capabilities   map[string]map[string]any
	SupportsImages *bool
}

// viewOf 在持管理器锁时调用。
func viewOf(s *LiveSession) sessionView {
	view := sessionView{active: isActive(s), ID: s.stored.ID, Cwd: s.stored.Cwd, Mode: s.stored.Mode, Parent: s.stored.Parent != nil, SupportsImages: s.capabilitySupportsImages}
	view.taskExpert = s.stored.ReturnExpertID != nil
	if s.stored.Capabilities != nil {
		view.Capabilities = *s.stored.Capabilities
	}
	view.unattended = s.submission != nil && s.submission.unattended || s.turn != nil && s.turn.unattended
	view.adaptive = s.submission != nil && s.submission.adaptiveRun != "" || s.turn != nil && s.turn.adaptiveRun != ""
	return view
}

func (v sessionView) scope() CapabilityScope {
	return CapabilityScope{active: v.active, ID: v.ID, Cwd: v.Cwd, Capabilities: v.Capabilities, unattended: v.unattended, adaptive: v.adaptive, taskExpert: v.taskExpert}
}

// ScopeOf 是会话的能力身份（持管理器锁时调用）。
func ScopeOf(s *LiveSession) CapabilityScope { return viewOf(s).scope() }

// ServerAccess 是本能力装进会话的一台服务此刻是否启用、开放哪些工具。
type ServerAccess struct {
	Enabled bool     `json:"enabled"`
	Tools   []string `json:"tools"`
}

type registration struct {
	Servers        map[string]ServerAccess `json:"servers"`
	Mode           string                  `json:"mode"`
	SupportsImages bool                    `json:"supportsImages"`
	Stopped        bool                    `json:"stopped"`
}

type capabilityContext struct {
	cwd     string
	payload map[string]any
}

type applied struct {
	capability *capability.Registered
	profile    capability.Profile
	// named：会话负载点名了这项能力（不只是 auto）
	named   bool
	payload map[string]any
}

// CapabilityExpert 是能力随清单带来的专家包：runtime 从 Dir 读，按 ID 装进专家目录。
type CapabilityExpert struct {
	ID         string
	Dir        string
	Capability string
	// Tools 是这项能力给引擎的全部工具，校验专家包声明的依赖
	Tools   []string
	Servers []string
}

// CapabilityAvailability 是设置页与会话资源快照用的生效情况：只说是否生效与原因，不含地址与凭据。
type CapabilityAvailability struct {
	Available bool     `json:"available"`
	Reason    string   `json:"reason,omitempty"`
	Servers   []string `json:"servers"`
	Auto      bool     `json:"auto"`
}

// CapabilityDeps 是能力装配的依赖。
type CapabilityDeps struct {
	Registry *capability.Registry
	Engine   *engine.OhMyAgent
	// Alive 判断注册能力的连接是否还在
	Alive func(client Client) bool
	Log   func(line string)
	// Timeout / CreateTimeout 为零时用默认值
	Timeout       time.Duration
	CreateTimeout time.Duration
}

// creating 可能要下载模板等大文件，比别的生命周期请求等得久
const (
	capabilityTimeout       = 5 * time.Second
	capabilityCreateTimeout = 120 * time.Second
)

// Capabilities 把在线能力装进会话并同步生命周期。
type Capabilities struct {
	deps          CapabilityDeps
	mu            sync.Mutex
	registrations map[string]*registration
	contexts      map[string]capabilityContext
	uncertain     map[string]bool
	conflicts     map[string]bool
	resetting     chan struct{}
	// owners 是各能力当前由哪个连接注册
	owners map[string]Client
	// rememberedExperts 是各能力最近一次在线时带来的专家包：能力下线（崩溃、重启中）期间仍发布，用它的会话还能对话，只是少了工具
	rememberedExperts map[string][]CapabilityExpert
	rememberedOrder   []string
	// unknownProfiles 是已记过日志的"点名了不存在的 profile"
	unknownProfiles map[string]bool
}

// NewCapabilities 建能力装配器并跟着注册表变化。
func NewCapabilities(deps CapabilityDeps) *Capabilities {
	if deps.Timeout <= 0 {
		deps.Timeout = capabilityTimeout
	}
	if deps.CreateTimeout <= 0 {
		deps.CreateTimeout = capabilityCreateTimeout
	}
	c := &Capabilities{deps: deps, registrations: map[string]*registration{}, contexts: map[string]capabilityContext{}, uncertain: map[string]bool{}, conflicts: map[string]bool{}, owners: map[string]Client{}, rememberedExperts: map[string][]CapabilityExpert{}, unknownProfiles: map[string]bool{}}
	for _, entry := range deps.Registry.List() {
		c.owners[entry.Manifest.ID] = entry.Owner
	}
	deps.Registry.OnChanged(c.ownersChanged)
	return c
}

// ownersChanged：能力换了进程（或下线），新进程不知道旧进程收到过哪些会话，下次装配要把生命周期从头发给它。
func (c *Capabilities) ownersChanged() {
	current := map[string]Client{}
	for _, entry := range c.deps.Registry.List() {
		current[entry.Manifest.ID] = entry.Owner
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	for id, owner := range c.owners {
		if current[id] == owner {
			continue
		}
		prefix := id + "\x00"
		for key := range c.registrations {
			if strings.HasPrefix(key, prefix) {
				delete(c.registrations, key)
			}
		}
		for key := range c.contexts {
			if strings.HasPrefix(key, prefix) {
				delete(c.contexts, key)
			}
		}
		for key := range c.uncertain {
			if strings.HasPrefix(key, prefix) {
				delete(c.uncertain, key)
			}
		}
	}
	c.owners = current
}

// Revision 是注册表版本。
func (c *Capabilities) Revision() int64 { return c.deps.Registry.Revision() }

// Ready 等引擎重启后的能力重置结束。
func (c *Capabilities) Ready(ctx context.Context) {
	c.mu.Lock()
	resetting := c.resetting
	c.mu.Unlock()
	if resetting == nil {
		return
	}
	select {
	case <-resetting:
	case <-ctx.Done():
	}
}

// CapabilityOf 判断引擎可见的服务名属于哪项能力。
func (c *Capabilities) CapabilityOf(server string) string {
	entry, found := c.deps.Registry.Server(server)
	if entry == nil || !found.Agent {
		return ""
	}
	return entry.Manifest.ID
}

// Available 判断能力此刻能否装进会话。
func (c *Capabilities) Available(id string) bool { return c.reason(id) == "" }

func (c *Capabilities) reason(id string) string {
	entry := c.deps.Registry.Get(id)
	if entry == nil || !c.deps.Alive(entry.Owner) {
		return "capability_unavailable"
	}
	c.mu.Lock()
	conflict := c.conflicts[id]
	c.mu.Unlock()
	if conflict {
		return "mcp_name_conflict"
	}
	if entry.ResetFailed {
		return "capability_unresponsive"
	}
	if c.deps.Engine.Info() == nil {
		return "engine_not_started"
	}
	return ""
}

// Summary 是各能力的生效情况。
func (c *Capabilities) Summary() map[string]CapabilityAvailability {
	out := map[string]CapabilityAvailability{}
	for _, entry := range c.deps.Registry.List() {
		manifest := entry.Manifest
		reason := c.reason(manifest.ID)
		servers := []string{}
		for _, server := range manifest.AgentServers() {
			servers = append(servers, server.Name)
		}
		out[manifest.ID] = CapabilityAvailability{Available: reason == "", Reason: reason, Servers: servers, Auto: manifest.Session != nil && manifest.Session.Auto}
	}
	return out
}

func (c *Capabilities) applicable(scope CapabilityScope) []applied {
	var out []applied
	for _, entry := range c.deps.Registry.List() {
		manifest := entry.Manifest
		payload, named := scope.Capabilities[manifest.ID]
		if !named && (manifest.Session == nil || !manifest.Session.Auto || scope.NamedOnly) {
			continue
		}
		profileName := "default"
		if name, ok := payload["profile"].(string); ok {
			profileName = name
		}
		var profile *capability.Profile
		if manifest.Session != nil {
			if found, ok := manifest.Session.Profiles[profileName]; ok {
				copied := found
				profile = &copied
			}
		}
		if profile == nil && profileName == "default" {
			profile = &capability.Profile{}
		}
		// 点名了清单里没有的 profile：什么都不装，不能当成"没写 profile"装上全部服务
		if profile == nil {
			key := manifest.ID + "\x00" + profileName
			c.mu.Lock()
			seen := c.unknownProfiles[key]
			c.unknownProfiles[key] = true
			c.mu.Unlock()
			if !seen {
				c.deps.Log(fmt.Sprintf("capability %s: profile %s is not in its manifest; nothing installed for sessions naming it", manifest.ID, profileName))
			}
			continue
		}
		out = append(out, applied{capability: entry, profile: *profile, named: named, payload: capabilityPayload(payload)})
	}
	return out
}

// UnknownProfile：会话负载点名了清单里没有的 profile；新建会话时据此拒绝。返回能力 id 与 profile 名。
// 可选能力（required:false）不拦：普通任务点名 design 只为生图，profile 不认识就当没装。
func (c *Capabilities) UnknownProfile(scope CapabilityScope) (string, string, bool) {
	for id, payload := range scope.Capabilities {
		if optionalCapability(payload) {
			continue
		}
		entry := c.deps.Registry.Get(id)
		if entry == nil {
			continue
		}
		profile := "default"
		if name, ok := payload["profile"].(string); ok {
			profile = name
		}
		if profile == "default" {
			continue
		}
		if entry.Manifest.Session == nil {
			return id, profile, true
		}
		if _, ok := entry.Manifest.Session.Profiles[profile]; !ok {
			return id, profile, true
		}
	}
	return "", "", false
}

func installed(manifest *capability.Manifest, profile capability.Profile) []capability.MCPServer {
	agent := manifest.AgentServers()
	if profile.MCP == nil {
		return agent
	}
	var out []capability.MCPServer
	for _, server := range agent {
		if _, ok := profile.MCP[server.Name]; ok {
			out = append(out, server)
		}
	}
	return out
}

// Expert：点名的能力里第一个指定了专家的；它压过会话自己选的专家（设计会话总是用设计专家）。
func (c *Capabilities) Expert(scope CapabilityScope) string {
	for _, item := range c.applicable(scope) {
		if item.named && item.profile.Expert != "" {
			return item.profile.Expert
		}
	}
	return ""
}

// Experts 是能力带来的专家包。能力下线后沿用它最近一次在线时的清单：用它的会话照常能对话，只是这项能力的工具不在；
// 能力自己注销（Unregistered）才真的撤下。重启 runtime 后要等能力重新注册才有。
func (c *Capabilities) Experts() []CapabilityExpert {
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, entry := range c.deps.Registry.List() {
		if !c.deps.Alive(entry.Owner) {
			continue
		}
		manifest := entry.Manifest
		agent := manifest.AgentServers()
		var tools, servers []string
		for _, server := range agent {
			tools = append(tools, server.Tools...)
			servers = append(servers, server.Name)
		}
		var experts []CapabilityExpert
		for _, expert := range manifest.Provides.Experts {
			experts = append(experts, CapabilityExpert{ID: expert.ID, Dir: expert.Path, Capability: manifest.ID, Tools: tools, Servers: servers})
		}
		if len(experts) > 0 {
			if _, remembered := c.rememberedExperts[manifest.ID]; !remembered {
				c.rememberedOrder = append(c.rememberedOrder, manifest.ID)
			}
			c.rememberedExperts[manifest.ID] = experts
		} else {
			c.forgetExperts(manifest.ID)
		}
	}
	var out []CapabilityExpert
	for _, id := range c.rememberedOrder {
		out = append(out, c.rememberedExperts[id]...)
	}
	return out
}

func (c *Capabilities) forgetExperts(id string) {
	delete(c.rememberedExperts, id)
	for i, item := range c.rememberedOrder {
		if item == id {
			c.rememberedOrder = append(c.rememberedOrder[:i], c.rememberedOrder[i+1:]...)
			break
		}
	}
}

// Unregistered：能力自己注销了，它的专家包跟着撤下。
func (c *Capabilities) Unregistered(id string) {
	c.mu.Lock()
	c.forgetExperts(id)
	c.mu.Unlock()
}

// Missing 是点名但不在线的能力；新建会话时据此拒绝，免得建出一个缺了能力的会话。
// 负载写 required:false 的能力是可选增强（普通任务点名 design 只为生图），不在线时跳过。
func (c *Capabilities) Missing(scope CapabilityScope) []string {
	var out []string
	for id, payload := range scope.Capabilities {
		if optionalCapability(payload) {
			continue
		}
		if c.deps.Registry.Get(id) == nil || !c.Available(id) {
			out = append(out, id)
		}
	}
	return out
}

// optionalCapability：会话负载声明 required:false 的能力缺了也照常建会话。
func optionalCapability(payload map[string]any) bool {
	required, ok := payload["required"].(bool)
	return ok && !required
}

// Skipped 是点名了可选（required:false）但当前不在线的能力。
// 会话照常建，界面据此提示「少了一项增强」，而不是静默降级。
func (c *Capabilities) Skipped(scope CapabilityScope) []string {
	var out []string
	for id, payload := range scope.Capabilities {
		if !optionalCapability(payload) {
			continue
		}
		if c.deps.Registry.Get(id) == nil || !c.Available(id) {
			out = append(out, id)
		}
	}
	sort.Strings(out)
	return out
}

// capabilityPayload 去掉 runtime 自己的路由字段，剩下的才是能力的数据。
func capabilityPayload(payload map[string]any) map[string]any {
	if _, ok := payload["required"]; !ok {
		return payload
	}
	copied := make(map[string]any, len(payload))
	for key, value := range payload {
		if key != "required" {
			copied[key] = value
		}
	}
	return copied
}

type sessionRequest struct {
	Capability string                  `json:"capability"`
	SessionID  string                  `json:"sessionId"`
	Cwd        string                  `json:"cwd"`
	Phase      string                  `json:"phase"`
	Mode       string                  `json:"mode"`
	Model      map[string]bool         `json:"model"`
	Stopped    bool                    `json:"stopped"`
	Servers    map[string]ServerAccess `json:"servers"`
	Payload    map[string]any          `json:"payload,omitempty"`
}

func reasonOf(err error) string {
	var rpc *jsonrpc.Error
	if errors.As(err, &rpc) {
		if data, ok := rpc.Data.(map[string]any); ok {
			if reason, ok := data["reason"].(string); ok {
				return reason
			}
		}
	}
	return ""
}

// Create：新会话在引擎建会话之前，请求点名它的 lifecycle 能力（creating），能力准备自己的文件并可以补充负载。
// 返回合并后的负载；能力报错时原样带上它给的原因。
func (c *Capabilities) Create(ctx context.Context, scope CapabilityScope, mode string, supportsImages bool) (map[string]map[string]any, error) {
	c.Ready(ctx)
	if scope.Capabilities == nil {
		return nil, nil
	}
	merged := map[string]map[string]any{}
	for id, payload := range scope.Capabilities {
		copied := map[string]any{}
		for key, value := range capabilityPayload(payload) {
			copied[key] = value
		}
		merged[id] = copied
	}
	var targets []applied
	for _, item := range c.applicable(scope) {
		if item.named && item.capability.Manifest.Lifecycle {
			targets = append(targets, item)
		}
	}
	results := make([]error, len(targets))
	payloads := make([]map[string]any, len(targets))
	var wg sync.WaitGroup
	for index, item := range targets {
		wg.Add(1)
		go func(index int, item applied) {
			defer wg.Done()
			id := item.capability.Manifest.ID
			params := sessionRequest{Capability: id, SessionID: scope.ID, Cwd: scope.Cwd, Phase: "creating", Mode: mode, Model: map[string]bool{"supportsImages": supportsImages}, Stopped: false, Servers: map[string]ServerAccess{}, Payload: item.payload}
			raw, err := c.request(ctx, item.capability, "_monkeyai/capability/session", params, c.deps.CreateTimeout)
			if err != nil {
				reason := reasonOf(err)
				if reason == "" {
					c.deps.Log(fmt.Sprintf("capability %s could not prepare session %s: %v", id, scope.ID, err))
					reason = "capability_unavailable"
				} else {
					c.deps.Log(fmt.Sprintf("capability %s could not prepare session %s: %s", id, scope.ID, reason))
				}
				results[index] = jsonrpc.InvalidParamsData(map[string]any{"reason": reason, "capability": id})
				return
			}
			var response struct {
				Payload json.RawMessage `json:"payload"`
			}
			if len(raw) == 0 || string(raw) == "null" {
				return
			}
			if err := json.Unmarshal(raw, &response); err != nil || len(response.Payload) == 0 {
				if err != nil {
					results[index] = jsonrpc.InvalidParamsData(map[string]any{"reason": "invalid_capability_payload", "capability": id})
				}
				return
			}
			var payload map[string]any
			if err := json.Unmarshal(response.Payload, &payload); err != nil || payload == nil || len(response.Payload) > 16_384 {
				results[index] = jsonrpc.InvalidParamsData(map[string]any{"reason": "invalid_capability_payload", "capability": id})
				return
			}
			payloads[index] = payload
		}(index, item)
	}
	wg.Wait()
	var failed error
	for _, err := range results {
		if err != nil {
			failed = err
			break
		}
	}
	if failed != nil {
		// 别的能力已经为这个会话准备过了：会话建不成，让它们放掉
		var release sync.WaitGroup
		for index, item := range targets {
			if results[index] != nil {
				continue
			}
			release.Add(1)
			go func(item applied) {
				defer release.Done()
				params := sessionRequest{Capability: item.capability.Manifest.ID, SessionID: scope.ID, Cwd: scope.Cwd, Phase: "released", Mode: mode, Model: map[string]bool{"supportsImages": supportsImages}, Stopped: true, Servers: map[string]ServerAccess{}, Payload: item.payload}
				_, _ = c.request(ctx, item.capability, "_monkeyai/capability/session", params, c.deps.Timeout)
			}(item)
		}
		release.Wait()
		return nil, failed
	}
	for index, item := range targets {
		if payloads[index] == nil {
			continue
		}
		id := item.capability.Manifest.ID
		target := merged[id]
		if target == nil {
			target = map[string]any{}
			merged[id] = target
		}
		for key, value := range payloads[index] {
			target[key] = value
		}
	}
	return merged, nil
}

// Keep persisted service keys and permissions stable when changing model-facing names.
func builtinToolNamespace(server string) string {
	switch server {
	case "monkeyai-canvas":
		return "monkey_canvas"
	case "monkeyai_browser":
		return "monkey_browser"
	case "monkeyai-media":
		return "monkey_media"
	default:
		return ""
	}
}

func copyConfig(config *engine.ResourceConfig) *engine.ResourceConfig {
	copied := *config
	copied.Rules = append([]engine.ResourceRef{}, config.Rules...)
	copied.MCPConfig.Servers = append([]engine.MCPServer{}, config.MCPConfig.Servers...)
	return &copied
}

// Decorate 把会话该装的能力添进引擎配置；不改动传入的配置。
func (c *Capabilities) Decorate(config *engine.ResourceConfig, preferences store.ResourcePreferences, scope CapabilityScope) *engine.ResourceConfig {
	out := copyConfig(config)
	taken := map[string]bool{}
	for _, server := range config.MCPConfig.Servers {
		taken[server.Name] = true
	}
	for _, item := range c.applicable(scope) {
		id := item.capability.Manifest.ID
		installs := installed(item.capability.Manifest, item.profile)
		// 本机工具占了保留的服务名：不能把它当成能力，也不能用能力把它顶掉
		conflict := false
		for _, server := range installs {
			if taken[server.Name] {
				conflict = true
			}
		}
		c.mu.Lock()
		if conflict {
			c.conflicts[id] = true
		} else {
			delete(c.conflicts, id)
		}
		c.mu.Unlock()
		if conflict || !c.Available(id) {
			continue
		}
		for _, server := range installs {
			states := preferences.ToolStates[server.Name]
			allowed := server.Tools
			if entry, ok := item.profile.MCP[server.Name]; ok && entry.Whitelist != nil {
				allowed = entry.Whitelist
			}
			whitelist := []string{}
			for _, tool := range allowed {
				if value, set := states[tool]; set && !value {
					continue
				}
				whitelist = append(whitelist, tool)
			}
			headers := map[string]string{}
			for key, value := range server.Headers {
				headers[key] = value
			}
			if item.named && scope.ID != "" {
				headers[capability.SessionHeader] = scope.ID
			}
			// 能力在线就交给会话，除非用户在这个会话里手动关掉
			enabled := true
			if value, set := preferences.Enabled["mcp/"+server.Name]; set {
				enabled = value
			}
			toolStates := map[string]bool{}
			for key, value := range states {
				toolStates[key] = value
			}
			out.MCPConfig.Servers = append(out.MCPConfig.Servers, engine.MCPServer{Name: server.Name, ToolNamespace: builtinToolNamespace(server.Name), Transport: "streamable-http", URL: server.URL, Headers: headers, Enabled: &enabled, ToolFilter: &engine.ToolFilter{Whitelist: whitelist}, ToolStates: toolStates, PreferenceKey: server.Name})
		}
		for _, rule := range item.profile.Rules {
			path, ok := interpolate(rule.Path, scope, item.payload)
			if ok {
				out.Rules = append(out.Rules, engine.ResourceRef{ID: "capability/" + id + "/" + rule.ID, Path: path, Version: ruleVersion(path), Enabled: true})
			} else {
				c.deps.Log(fmt.Sprintf("capability %s: rule %s skipped, its path needs a value the session does not have", id, rule.ID))
			}
		}
		if item.profile.BuiltinTools != nil && item.profile.BuiltinTools.Whitelist != nil {
			allowed := item.profile.BuiltinTools.Whitelist
			if len(out.BuiltinTools.Whitelist) > 0 {
				filtered := []string{}
				for _, tool := range out.BuiltinTools.Whitelist {
					if containsString(allowed, tool) {
						filtered = append(filtered, tool)
					}
				}
				out.BuiltinTools.Whitelist = filtered
			} else {
				out.BuiltinTools.Whitelist = append([]string{}, allowed...)
			}
		}
		// 收窄会话里别的服务（不是这项能力自己的）
		for _, rule := range item.profile.RestrictServers {
			for index, server := range out.MCPConfig.Servers {
				own := false
				for _, mine := range installs {
					if mine.Name == server.Name {
						own = true
					}
				}
				if own {
					continue
				}
				var names []string
				if server.ToolFilter != nil {
					names = server.ToolFilter.Whitelist
				}
				matches := true
				for _, tool := range rule.Match {
					if !containsString(names, tool) {
						matches = false
					}
				}
				if !matches {
					continue
				}
				filter := engine.ToolFilter{}
				if server.ToolFilter != nil {
					filter = *server.ToolFilter
				}
				filter.Whitelist = append([]string{}, rule.Whitelist...)
				replaced := server
				replaced.ToolFilter = &filter
				out.MCPConfig.Servers[index] = replaced
			}
		}
	}
	return out
}

func containsString(list []string, item string) bool {
	for _, candidate := range list {
		if candidate == item {
			return true
		}
	}
	return false
}

// PreloadTools 是能力要求预加载的工具；只保留真的装进了这份配置、且启用着的服务上的。
func (c *Capabilities) PreloadTools(config *engine.ResourceConfig, scope CapabilityScope) []string {
	var wanted []string
	for _, item := range c.applicable(scope) {
		if !c.Available(item.capability.Manifest.ID) {
			continue
		}
		wanted = append(wanted, item.profile.PreloadTools...)
		for _, variant := range item.profile.Variants {
			matches := true
			for key, value := range variant.When {
				if item.payload == nil || item.payload[key] != value {
					matches = false
				}
			}
			if matches {
				wanted = append(wanted, variant.PreloadTools...)
			}
		}
	}
	seen := map[string]bool{}
	out := []string{}
	for _, name := range wanted {
		if seen[name] {
			continue
		}
		seen[name] = true
		var entry *engine.MCPServer
		for i := range config.MCPConfig.Servers {
			if strings.HasPrefix(name, "mcp__"+config.MCPConfig.Servers[i].Name+"__") {
				entry = &config.MCPConfig.Servers[i]
				break
			}
		}
		if entry == nil || (entry.Enabled != nil && !*entry.Enabled) {
			continue
		}
		registered, server := c.deps.Registry.Server(entry.Name)
		if registered == nil || entry.URL != server.URL || !c.Available(registered.Manifest.ID) {
			continue
		}
		// 用户在这个会话里关掉的工具不预加载
		tool := name[len("mcp__"+entry.Name+"__"):]
		if value, set := entry.ToolStates[tool]; set && !value {
			continue
		}
		if entry.ToolFilter != nil && len(entry.ToolFilter.Whitelist) > 0 && !containsString(entry.ToolFilter.Whitelist, tool) {
			continue
		}
		out = append(out, name)
	}
	return out
}

// ---------- 生命周期 ----------

func capabilityKey(id, sessionID string) string { return id + "\x00" + sessionID }

func (c *Capabilities) desired(item applied, view sessionView, config *engine.ResourceConfig, supportsImages bool) *registration {
	id := item.capability.Manifest.ID
	c.mu.Lock()
	old := c.registrations[capabilityKey(id, view.ID)]
	c.mu.Unlock()
	servers := map[string]ServerAccess{}
	available := c.Available(id)
	for _, server := range installed(item.capability.Manifest, item.profile) {
		var entry *engine.MCPServer
		for i := range config.MCPConfig.Servers {
			if config.MCPConfig.Servers[i].Name == server.Name {
				entry = &config.MCPConfig.Servers[i]
				break
			}
		}
		tools := []string{}
		if entry != nil {
			for _, tool := range server.Tools {
				if value, set := entry.ToolStates[tool]; set && !value {
					continue
				}
				if entry.ToolFilter != nil {
					if len(entry.ToolFilter.Whitelist) > 0 && !containsString(entry.ToolFilter.Whitelist, tool) {
						continue
					}
					if containsString(entry.ToolFilter.Blacklist, tool) {
						continue
					}
				}
				tools = append(tools, tool)
			}
		}
		enabled := entry != nil && entry.Enabled != nil && *entry.Enabled && entry.URL == server.URL && available
		servers[server.Name] = ServerAccess{Enabled: enabled, Tools: tools}
	}
	next := &registration{Servers: servers, Mode: view.Mode, SupportsImages: supportsImages}
	if view.SupportsImages != nil {
		next.SupportsImages = *view.SupportsImages
	} else if old != nil {
		next.SupportsImages = old.SupportsImages
	}
	if old != nil {
		next.Stopped = old.Stopped
	}
	return next
}

func (c *Capabilities) lifecycle(view sessionView) []applied {
	if view.Parent {
		return nil
	}
	var out []applied
	for _, item := range c.applicable(view.scope()) {
		if item.capability.Manifest.Lifecycle {
			out = append(out, item)
		}
	}
	return out
}

func anyEnabled(r *registration) bool {
	if r == nil {
		return false
	}
	for _, server := range r.Servers {
		if server.Enabled {
			return true
		}
	}
	return false
}

func sameRegistration(a, b *registration) bool {
	if a == nil || b == nil {
		return a == b
	}
	left, _ := json.Marshal(a)
	right, _ := json.Marshal(b)
	return string(left) == string(right)
}

// Prepare：引擎采用新配置之前，只收窄，新开放的访问等 Commit。
func (c *Capabilities) Prepare(ctx context.Context, view sessionView, config *engine.ResourceConfig, supportsImages bool) error {
	c.Ready(ctx)
	return c.each(c.lifecycle(view), func(item applied) error {
		next := c.desired(item, view, config, supportsImages)
		c.mu.Lock()
		old := c.registrations[capabilityKey(item.capability.Manifest.ID, view.ID)]
		c.mu.Unlock()
		servers := map[string]ServerAccess{}
		for name, access := range next.Servers {
			narrowed := ServerAccess{Tools: []string{}}
			if old != nil {
				if previous, ok := old.Servers[name]; ok {
					narrowed.Enabled = previous.Enabled && access.Enabled
					for _, tool := range access.Tools {
						if containsString(previous.Tools, tool) {
							narrowed.Tools = append(narrowed.Tools, tool)
						}
					}
				}
			}
			servers[name] = narrowed
		}
		narrowed := *next
		narrowed.Servers = servers
		return c.send(ctx, item.capability, view.ID, capabilityContext{cwd: view.Cwd, payload: item.payload}, &narrowed, "preparing")
	})
}

// Commit：引擎已采用，给出实际访问。
func (c *Capabilities) Commit(ctx context.Context, view sessionView, config *engine.ResourceConfig, supportsImages bool) error {
	c.Ready(ctx)
	return c.each(c.lifecycle(view), func(item applied) error {
		return c.send(ctx, item.capability, view.ID, capabilityContext{cwd: view.Cwd, payload: item.payload}, c.desired(item, view, config, supportsImages), "active")
	})
}

// each 并发处理每项，返回第一个错误。
func (c *Capabilities) each(items []applied, run func(item applied) error) error {
	if len(items) == 0 {
		return nil
	}
	results := make([]error, len(items))
	var wg sync.WaitGroup
	for index, item := range items {
		wg.Add(1)
		go func(index int, item applied) {
			defer wg.Done()
			results[index] = run(item)
		}(index, item)
	}
	wg.Wait()
	for _, err := range results {
		if err != nil {
			return err
		}
	}
	return nil
}

func (c *Capabilities) send(ctx context.Context, entry *capability.Registered, sessionID string, context capabilityContext, next *registration, phase string) error {
	key := capabilityKey(entry.Manifest.ID, sessionID)
	c.mu.Lock()
	old := c.registrations[key]
	if sameRegistration(old, next) {
		c.mu.Unlock()
		return nil
	}
	if anyEnabled(next) {
		c.uncertain[key] = true
	}
	uncertain := c.uncertain[key]
	c.mu.Unlock()
	params := sessionRequest{Capability: entry.Manifest.ID, SessionID: sessionID, Cwd: context.cwd, Phase: phase, Mode: next.Mode, Model: map[string]bool{"supportsImages": next.SupportsImages}, Stopped: next.Stopped, Servers: next.Servers, Payload: context.payload}
	if _, err := c.request(ctx, entry, "_monkeyai/capability/session", params, c.deps.Timeout); err != nil {
		// 能力从没为这个会话打开过访问：可选能力的故障不能挡住普通对话。
		// 打开访问的请求一旦可能到过对方，收回就必须得到应答。
		if !anyEnabled(next) && !anyEnabled(old) && !uncertain {
			c.deps.Log(fmt.Sprintf("capability %s unavailable for inactive session %s: %v", entry.Manifest.ID, sessionID, err))
			return nil
		}
		return err
	}
	c.mu.Lock()
	delete(c.uncertain, key)
	c.registrations[key] = next
	c.contexts[key] = context
	c.mu.Unlock()
	return nil
}

func (c *Capabilities) update(ctx context.Context, sessionID string, change func(old registration) registration, phase func(next registration) string) error {
	type pending struct {
		entry   *capability.Registered
		context capabilityContext
		next    registration
	}
	var work []pending
	c.mu.Lock()
	for key, old := range c.registrations {
		id, session, _ := strings.Cut(key, "\x00")
		if session != sessionID {
			continue
		}
		entry := c.deps.Registry.Get(id)
		if entry == nil {
			continue
		}
		context, ok := c.contexts[key]
		if !ok {
			context = capabilityContext{}
		}
		work = append(work, pending{entry: entry, context: context, next: change(*old)})
	}
	c.mu.Unlock()
	results := make([]error, len(work))
	var wg sync.WaitGroup
	for index, item := range work {
		wg.Add(1)
		go func(index int, item pending) {
			defer wg.Done()
			next := item.next
			results[index] = c.send(ctx, item.entry, sessionID, item.context, &next, phase(next))
		}(index, item)
	}
	wg.Wait()
	for _, err := range results {
		if err != nil {
			return err
		}
	}
	return nil
}

// Stopped 判断会话里是否有能力处在本轮取消后的停止状态。
func (c *Capabilities) Stopped(sessionID string) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	for key, r := range c.registrations {
		if strings.HasSuffix(key, "\x00"+sessionID) && r.Stopped {
			return true
		}
	}
	return false
}

func activeOrStopped(next registration) string {
	if next.Stopped {
		return "stopped"
	}
	return "active"
}

// Stop：本轮被取消。
func (c *Capabilities) Stop(ctx context.Context, sessionID string) error {
	return c.update(ctx, sessionID, func(old registration) registration { old.Stopped = true; return old }, func(registration) string { return "stopped" })
}

// Resume：下一轮开始。
func (c *Capabilities) Resume(ctx context.Context, sessionID string) error {
	return c.update(ctx, sessionID, func(old registration) registration { old.Stopped = false; return old }, func(registration) string { return "resumed" })
}

// Mode：权限模式变了。
func (c *Capabilities) Mode(ctx context.Context, sessionID, mode string) error {
	return c.update(ctx, sessionID, func(old registration) registration { old.Mode = mode; return old }, activeOrStopped)
}

// Model：模型能否看图变了。
func (c *Capabilities) Model(ctx context.Context, sessionID string, supportsImages bool) error {
	return c.update(ctx, sessionID, func(old registration) registration { old.SupportsImages = supportsImages; return old }, activeOrStopped)
}

// Revoke：会话关闭（remove 为假）或删除，每个可能给它开过访问的能力都要收回。
func (c *Capabilities) Revoke(ctx context.Context, sessionID string, remove bool, scope *CapabilityScope) error {
	targets := map[string]*capability.Registered{}
	var order []string
	c.mu.Lock()
	for key := range c.registrations {
		id, session, _ := strings.Cut(key, "\x00")
		if session != sessionID {
			continue
		}
		if entry := c.deps.Registry.Get(id); entry != nil {
			if _, seen := targets[id]; !seen {
				order = append(order, id)
			}
			targets[id] = entry
		}
	}
	c.mu.Unlock()
	effective := CapabilityScope{}
	if scope != nil {
		effective = *scope
	}
	for _, item := range c.applicable(effective) {
		if item.capability.Manifest.Lifecycle {
			id := item.capability.Manifest.ID
			if _, seen := targets[id]; !seen {
				order = append(order, id)
			}
			targets[id] = item.capability
		}
	}
	phase := "closed"
	if remove {
		phase = "released"
	}
	results := make([]error, len(order))
	var wg sync.WaitGroup
	for index, id := range order {
		wg.Add(1)
		go func(index int, entry *capability.Registered) {
			defer wg.Done()
			key := capabilityKey(entry.Manifest.ID, sessionID)
			c.mu.Lock()
			old := c.registrations[key]
			context, hasContext := c.contexts[key]
			uncertain := c.uncertain[key]
			c.mu.Unlock()
			if !hasContext {
				context = capabilityContext{cwd: effective.Cwd}
			}
			params := sessionRequest{Capability: entry.Manifest.ID, SessionID: sessionID, Cwd: context.cwd, Phase: phase, Mode: "", Model: map[string]bool{"supportsImages": false}, Stopped: true, Servers: map[string]ServerAccess{}, Payload: context.payload}
			if old != nil {
				params.Mode = old.Mode
				params.Model["supportsImages"] = old.SupportsImages
			}
			if _, err := c.request(ctx, entry, "_monkeyai/capability/session", params, c.deps.Timeout); err != nil {
				if !anyEnabled(old) && !uncertain {
					c.deps.Log(fmt.Sprintf("capability %s revoke skipped for %s: %v", entry.Manifest.ID, sessionID, err))
					c.mu.Lock()
					delete(c.registrations, key)
					delete(c.contexts, key)
					c.mu.Unlock()
					return
				}
				results[index] = err
				return
			}
			c.mu.Lock()
			delete(c.registrations, key)
			delete(c.contexts, key)
			delete(c.uncertain, key)
			c.mu.Unlock()
		}(index, targets[id])
	}
	wg.Wait()
	for _, err := range results {
		if err != nil {
			return err
		}
	}
	return nil
}

// Reset：引擎重启，旧实例的访问全部作废；能力换新凭据、重新注册后应答，之后的装配用新清单。
func (c *Capabilities) Reset() {
	c.mu.Lock()
	c.registrations = map[string]*registration{}
	c.contexts = map[string]capabilityContext{}
	if c.resetting != nil {
		c.mu.Unlock()
		return
	}
	var targets []*capability.Registered
	for _, entry := range c.deps.Registry.List() {
		if entry.Manifest.Lifecycle && c.deps.Alive(entry.Owner) {
			targets = append(targets, entry)
		}
	}
	if len(targets) == 0 {
		c.mu.Unlock()
		return
	}
	done := make(chan struct{})
	c.resetting = done
	c.mu.Unlock()
	go func() {
		var wg sync.WaitGroup
		for _, entry := range targets {
			wg.Add(1)
			go func(entry *capability.Registered) {
				defer wg.Done()
				_, err := c.request(context.Background(), entry, "_monkeyai/capability/reset", map[string]any{"capability": entry.Manifest.ID}, c.deps.Timeout)
				c.deps.Registry.SetResetFailed(entry, err != nil)
				if err != nil {
					c.deps.Log(fmt.Sprintf("capability %s reset failed: %v", entry.Manifest.ID, err))
				}
			}(entry)
		}
		wg.Wait()
		c.mu.Lock()
		c.uncertain = map[string]bool{}
		c.resetting = nil
		c.mu.Unlock()
		close(done)
	}()
}

func (c *Capabilities) request(ctx context.Context, entry *capability.Registered, method string, params any, timeout time.Duration) (json.RawMessage, error) {
	if !c.deps.Alive(entry.Owner) {
		return nil, errors.New("capability_unavailable")
	}
	bounded, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	raw, err := entry.Owner.Request(bounded, method, params)
	if err != nil && errors.Is(err, context.DeadlineExceeded) {
		return nil, errors.New("capability_timeout")
	}
	return raw, err
}

// ruleVersion 是规则文件的版本：内容的摘要。引擎按 path+version 记住规则并核对内容，版本不变而内容变了会被它当作被篡改而丢掉；
// 能力的任务文件会在会话进行中改写，所以版本要跟着内容走。读不到时给个固定值，由引擎报 resource_unavailable。
func ruleVersion(path string) string {
	data, err := os.ReadFile(path)
	if err != nil {
		return "missing"
	}
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

var placeholder = regexp.MustCompile(`\$\{([a-zA-Z0-9_.]+)\}`)

// interpolate 填 ${cwd}、${sessionId}、${capability.<字段>}；缺值时第二个返回值为假。
func interpolate(template string, scope CapabilityScope, payload map[string]any) (string, bool) {
	missing := false
	out := placeholder.ReplaceAllStringFunc(template, func(match string) string {
		name := match[2 : len(match)-1]
		var value any
		switch {
		case name == "cwd":
			value = scope.Cwd
		case name == "sessionId":
			value = scope.ID
		case strings.HasPrefix(name, "capability."):
			if payload != nil {
				value = payload[strings.TrimPrefix(name, "capability.")]
			}
		}
		switch v := value.(type) {
		case string:
			if v == "" {
				missing = true
				return ""
			}
			return v
		case float64:
			data, _ := json.Marshal(v)
			return string(data)
		default:
			missing = true
			return ""
		}
	})
	if missing {
		return "", false
	}
	return out, true
}
