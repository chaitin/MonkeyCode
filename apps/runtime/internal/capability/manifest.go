// [INPUT]: 依赖能力协议字段、回环地址与配置插值规则。
// [OUTPUT]: 校验能力清单，定义服务、会话配置和逐工具远程策略。
// [POS]: 能力进程进入 runtime 的声明边界；未声明的服务不开放远程访问。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
// Package capability 是能力协议的登记与清单（docs/RUNTIME-ARCHITECTURE.md 第 4 节）：能力就是一组 MCP 服务加一份清单。
// 能力进程以 ACP 客户端身份连 runtime 注册清单；runtime 按清单把能力装进会话，并在会话状态变化时请求能力进程。
// 与 packages/protocol/src/capabilities.ts 与原 TS 内核（已删除）的 packages/runtime/src/capabilities/registry.ts 对应。
package capability

import (
	"net/url"
	"regexp"
	"strconv"
	"strings"

	"github.com/chaitin/MonkeyAI/runtime/internal/text"
)

// SessionHeader：按会话装进引擎的服务带上这个头，能力进程据此知道请求属于哪个会话。
const SessionHeader = "X-MonkeyAI-Session-ID"

// MCPServer 是清单里的一台服务。
type MCPServer struct {
	// Name 是引擎配置里的服务名，也是 /cap/<name>/mcp 的路径段
	Name string `json:"name"`
	// URL 只接受本机 http 地址
	URL     string            `json:"url"`
	Headers map[string]string `json:"headers,omitempty"`
	// Agent 为真时注入引擎配置；界面专用的服务为假
	Agent      bool          `json:"agent"`
	RemoteRead bool          `json:"remote_read,omitempty"`
	Remote     *RemotePolicy `json:"remote,omitempty"`
	Tools      []string      `json:"tools"`
}

// Rule 是 profile 里的一条规则；路径支持 ${cwd}、${sessionId}、${capability.<字段>} 插值。
type Rule struct {
	ID   string `json:"id"`
	Path string `json:"path"`
}

// ProfileServer 是 profile 点名的服务；Whitelist 为 nil 表示该服务的全部工具。
type ProfileServer struct {
	Whitelist []string `json:"whitelist,omitempty"`
}

// Variant 按会话负载里的字段追加预加载工具。
type Variant struct {
	When         map[string]any `json:"when"`
	PreloadTools []string       `json:"preload_tools,omitempty"`
}

// RestrictRule：会话里别的 MCP 服务若开放了 Match 里的全部工具，就只留 Whitelist。
type RestrictRule struct {
	Match     []string `json:"match"`
	Whitelist []string `json:"whitelist"`
}

// BuiltinTools 是 profile 对内置工具的限制。
type BuiltinTools struct {
	Whitelist []string `json:"whitelist,omitempty"`
}

// Profile 是会话装配的一套选择。
type Profile struct {
	Expert string `json:"expert,omitempty"`
	Rules  []Rule `json:"rules,omitempty"`
	// MCP 为 nil 时装上所有 agent 服务
	MCP             map[string]ProfileServer `json:"mcp,omitempty"`
	PreloadTools    []string                 `json:"preload_tools,omitempty"`
	BuiltinTools    *BuiltinTools            `json:"builtin_tools,omitempty"`
	Variants        []Variant                `json:"variants,omitempty"`
	RestrictServers []RestrictRule           `json:"restrict_servers,omitempty"`
}

// Expert 是能力带来的专家包：本机目录的绝对路径。
type Expert struct {
	ID   string `json:"id"`
	Path string `json:"path"`
}

// Session 是清单的会话装配部分。
type Session struct {
	// Auto 为真时装进每个会话；否则只装进 _meta.capabilities 点名的会话
	Auto     bool               `json:"auto"`
	Profiles map[string]Profile `json:"profiles,omitempty"`
}

// Requires 是能力依赖的别的能力。
type Requires struct {
	Capabilities []string `json:"capabilities,omitempty"`
}

// Manifest 是校验并规范化后的清单。
type Manifest struct {
	SchemaVersion int    `json:"schema_version"`
	Kind          string `json:"kind"`
	ID            string `json:"id"`
	Version       string `json:"version"`
	Provides      struct {
		MCP     []MCPServer `json:"mcp,omitempty"`
		Experts []Expert    `json:"experts,omitempty"`
	} `json:"provides"`
	Requires *Requires `json:"requires,omitempty"`
	// Lifecycle 为真时会话状态变化收 _monkeyai/capability/session
	Lifecycle bool     `json:"lifecycle,omitempty"`
	Session   *Session `json:"session,omitempty"`
}

// AgentServers 是注入引擎配置的服务。
func (m *Manifest) AgentServers() []MCPServer {
	var out []MCPServer
	for _, server := range m.Provides.MCP {
		if server.Agent {
			out = append(out, server)
		}
	}
	return out
}

// ServerNames 是清单里全部服务名。
func (m *Manifest) ServerNames() []string {
	out := []string{}
	for _, server := range m.Provides.MCP {
		out = append(out, server.Name)
	}
	return out
}

// Error 是清单不合法的原因，形如 invalid_capability_*。
type Error struct{ Reason string }

func (e *Error) Error() string { return e.Reason }

var (
	namePattern    = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$`)
	toolPattern    = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$`)
	preloadPattern = regexp.MustCompile(`^[A-Za-z0-9_.-]{1,256}$`)
	headerPattern  = regexp.MustCompile(`^[A-Za-z0-9-]{1,64}$`)
	absolutePath   = regexp.MustCompile(`^(?:/|[A-Za-z]:[\\/])`)
	loopback       = map[string]bool{"127.0.0.1": true, "localhost": true, "::1": true}
)

func isRecord(value any) (map[string]any, bool) {
	object, ok := value.(map[string]any)
	return object, ok
}

func stringList(value any, pattern *regexp.Regexp, reason string, max, min int) ([]string, error) {
	list, ok := value.([]any)
	if !ok || len(list) > max || len(list) < min {
		return nil, &Error{reason}
	}
	out := make([]string, 0, len(list))
	for _, item := range list {
		s, ok := item.(string)
		if !ok || !pattern.MatchString(s) {
			return nil, &Error{reason}
		}
		out = append(out, s)
	}
	return out, nil
}

// whitelist 不能是空数组：引擎把空白名单当作"不限制"，和字面意思相反
func whitelist(value any, max int) ([]string, error) {
	return stringList(value, toolPattern, "invalid_capability_profile", max, 1)
}

func contains(list []string, item string) bool {
	for _, candidate := range list {
		if candidate == item {
			return true
		}
	}
	return false
}

func parseProfile(value any, servers map[string]MCPServer) (Profile, error) {
	object, ok := isRecord(value)
	if !ok {
		return Profile{}, &Error{"invalid_capability_profile"}
	}
	var out Profile
	if raw, present := object["expert"]; present {
		s, ok := raw.(string)
		if !ok || s == "" {
			return Profile{}, &Error{"invalid_capability_profile"}
		}
		out.Expert = s
	}
	if raw, present := object["rules"]; present {
		list, ok := raw.([]any)
		if !ok || len(list) > 32 {
			return Profile{}, &Error{"invalid_capability_profile"}
		}
		out.Rules = []Rule{}
		for _, item := range list {
			rule, ok := isRecord(item)
			if !ok {
				return Profile{}, &Error{"invalid_capability_rule"}
			}
			id, _ := rule["id"].(string)
			path, hasPath := rule["path"].(string)
			if !namePattern.MatchString(id) || !hasPath || path == "" || text.CodePointLength(path) > 4096 {
				return Profile{}, &Error{"invalid_capability_rule"}
			}
			out.Rules = append(out.Rules, Rule{ID: id, Path: path})
		}
	}
	if raw, present := object["mcp"]; present {
		entries, ok := isRecord(raw)
		if !ok {
			return Profile{}, &Error{"invalid_capability_profile"}
		}
		out.MCP = map[string]ProfileServer{}
		for name, entry := range entries {
			server, known := servers[name]
			record, isObject := isRecord(entry)
			if !known || !server.Agent || !isObject {
				return Profile{}, &Error{"invalid_capability_profile"}
			}
			var allowed []string
			if rawList, present := record["whitelist"]; present {
				list, err := whitelist(rawList, 512)
				if err != nil {
					return Profile{}, err
				}
				for _, tool := range list {
					if !contains(server.Tools, tool) {
						return Profile{}, &Error{"invalid_capability_profile"}
					}
				}
				allowed = list
			}
			out.MCP[name] = ProfileServer{Whitelist: allowed}
		}
	}
	if raw, present := object["preload_tools"]; present {
		list, err := stringList(raw, preloadPattern, "invalid_capability_profile", 128, 0)
		if err != nil {
			return Profile{}, err
		}
		out.PreloadTools = list
	}
	if raw, present := object["builtin_tools"]; present {
		record, ok := isRecord(raw)
		if !ok {
			return Profile{}, &Error{"invalid_capability_profile"}
		}
		out.BuiltinTools = &BuiltinTools{}
		if rawList, present := record["whitelist"]; present {
			list, err := whitelist(rawList, 512)
			if err != nil {
				return Profile{}, err
			}
			out.BuiltinTools.Whitelist = list
		}
	}
	if raw, present := object["restrict_servers"]; present {
		list, ok := raw.([]any)
		if !ok || len(list) > 8 {
			return Profile{}, &Error{"invalid_capability_profile"}
		}
		out.RestrictServers = []RestrictRule{}
		for _, item := range list {
			rule, ok := isRecord(item)
			if !ok {
				return Profile{}, &Error{"invalid_capability_profile"}
			}
			match, err := stringList(rule["match"], toolPattern, "invalid_capability_profile", 32, 1)
			if err != nil {
				return Profile{}, err
			}
			allowed, err := whitelist(rule["whitelist"], 128)
			if err != nil {
				return Profile{}, err
			}
			out.RestrictServers = append(out.RestrictServers, RestrictRule{Match: match, Whitelist: allowed})
		}
	}
	if raw, present := object["variants"]; present {
		list, ok := raw.([]any)
		if !ok || len(list) > 16 {
			return Profile{}, &Error{"invalid_capability_profile"}
		}
		out.Variants = []Variant{}
		for _, item := range list {
			variant, ok := isRecord(item)
			if !ok {
				return Profile{}, &Error{"invalid_capability_profile"}
			}
			when, ok := isRecord(variant["when"])
			if !ok {
				return Profile{}, &Error{"invalid_capability_profile"}
			}
			copied := map[string]any{}
			for key, value := range when {
				switch value.(type) {
				case string, float64, bool:
					copied[key] = value
				default:
					return Profile{}, &Error{"invalid_capability_profile"}
				}
			}
			parsed := Variant{When: copied}
			if rawTools, present := variant["preload_tools"]; present {
				tools, err := stringList(rawTools, preloadPattern, "invalid_capability_profile", 128, 0)
				if err != nil {
					return Profile{}, err
				}
				parsed.PreloadTools = tools
			}
			out.Variants = append(out.Variants, parsed)
		}
	}
	return out, nil
}

// parseServerURL 与 WHATWG URL 一致：只接受 http、本机地址、不带用户名密码；返回规范化后的地址。
func parseServerURL(value any) (string, bool) {
	raw, ok := value.(string)
	if !ok {
		if value == nil {
			raw = "null"
		} else {
			return "", false
		}
	}
	parsed, err := url.Parse(raw)
	if err != nil || strings.ToLower(parsed.Scheme) != "http" || parsed.User != nil || !loopback[strings.ToLower(parsed.Hostname())] {
		return "", false
	}
	if port := parsed.Port(); port != "" {
		number, err := strconv.Atoi(port)
		if err != nil || number < 0 || number > 65535 {
			return "", false
		}
	}
	parsed.Scheme = "http"
	parsed.Host = strings.ToLower(parsed.Host)
	if parsed.Path == "" {
		parsed.Path = "/"
	}
	return parsed.String(), true
}

// Parse 校验并规范化一份清单；不合法时返回带 reason 的 *Error。
func Parse(value any) (*Manifest, error) {
	object, ok := isRecord(value)
	if !ok || object["schema_version"] != float64(1) || object["kind"] != "capability" {
		return nil, &Error{"invalid_capability_manifest"}
	}
	id, _ := object["id"].(string)
	if !namePattern.MatchString(id) {
		return nil, &Error{"invalid_capability_id"}
	}
	version, ok := object["version"].(string)
	if !ok || version == "" || text.CodePointLength(version) > 64 {
		return nil, &Error{"invalid_capability_version"}
	}
	provides, ok := isRecord(object["provides"])
	if !ok {
		return nil, &Error{"invalid_capability_manifest"}
	}
	manifest := &Manifest{SchemaVersion: 1, Kind: "capability", ID: id, Version: version}
	servers := map[string]MCPServer{}
	if raw, present := provides["mcp"]; present {
		list, ok := raw.([]any)
		if !ok || len(list) > 16 {
			return nil, &Error{"invalid_capability_server"}
		}
		for _, item := range list {
			record, ok := isRecord(item)
			if !ok {
				return nil, &Error{"invalid_capability_server"}
			}
			name, _ := record["name"].(string)
			if !namePattern.MatchString(name) {
				return nil, &Error{"invalid_capability_server"}
			}
			if _, duplicate := servers[name]; duplicate {
				return nil, &Error{"invalid_capability_server"}
			}
			href, ok := parseServerURL(record["url"])
			if !ok {
				return nil, &Error{"invalid_capability_server"}
			}
			var headers map[string]string
			if rawHeaders, present := record["headers"]; present {
				entries, ok := isRecord(rawHeaders)
				if !ok || len(entries) > 16 {
					return nil, &Error{"invalid_capability_server"}
				}
				headers = map[string]string{}
				for key, header := range entries {
					s, ok := header.(string)
					if !headerPattern.MatchString(key) || !ok || text.CodePointLength(s) > 4096 || strings.ContainsAny(s, "\r\n") {
						return nil, &Error{"invalid_capability_server"}
					}
					headers[key] = s
				}
			}
			agent := false
			if rawAgent, present := record["agent"]; present {
				flag, ok := rawAgent.(bool)
				if !ok {
					return nil, &Error{"invalid_capability_server"}
				}
				agent = flag
			}
			tools, err := stringList(record["tools"], toolPattern, "invalid_capability_server", 512, 0)
			if err != nil {
				return nil, err
			}
			remoteRead := false
			if raw, present := record["remote_read"]; present {
				flag, ok := raw.(bool)
				if !ok || (flag && agent) {
					return nil, &Error{"invalid_capability_server"}
				}
				remoteRead = flag
			}
			var remote *RemotePolicy
			if raw, present := record["remote"]; present {
				if agent || remoteRead {
					return nil, &Error{"invalid_capability_policy"}
				}
				var err error
				remote, err = parseRemotePolicy(raw, tools)
				if err != nil {
					return nil, err
				}
			}
			server := MCPServer{Remote: remote, Name: name, URL: href, Headers: headers, Agent: agent, Tools: tools, RemoteRead: remoteRead}
			servers[name] = server
			manifest.Provides.MCP = append(manifest.Provides.MCP, server)
		}
	}
	if err := validateOperationServers(servers); err != nil {
		return nil, err
	}
	if raw, present := provides["experts"]; present {
		list, ok := raw.([]any)
		if !ok || len(list) > 8 {
			return nil, &Error{"invalid_capability_expert"}
		}
		manifest.Provides.Experts = []Expert{}
		for _, item := range list {
			record, ok := isRecord(item)
			if !ok {
				return nil, &Error{"invalid_capability_expert"}
			}
			expertID, _ := record["id"].(string)
			path, hasPath := record["path"].(string)
			// 本机目录的绝对路径：runtime 从这里读专家包
			if !namePattern.MatchString(expertID) || !hasPath || text.CodePointLength(path) > 4096 || !absolutePath.MatchString(path) {
				return nil, &Error{"invalid_capability_expert"}
			}
			manifest.Provides.Experts = append(manifest.Provides.Experts, Expert{ID: expertID, Path: path})
		}
	}
	if raw, present := object["requires"]; present {
		record, ok := isRecord(raw)
		if !ok {
			return nil, &Error{"invalid_capability_manifest"}
		}
		manifest.Requires = &Requires{}
		if rawList, present := record["capabilities"]; present {
			list, err := stringList(rawList, namePattern, "invalid_capability_manifest", 16, 0)
			if err != nil {
				return nil, err
			}
			manifest.Requires.Capabilities = list
		}
	}
	if raw, present := object["lifecycle"]; present {
		flag, ok := raw.(bool)
		if !ok {
			return nil, &Error{"invalid_capability_manifest"}
		}
		manifest.Lifecycle = flag
	}
	if raw, present := object["session"]; present {
		record, ok := isRecord(raw)
		if !ok {
			return nil, &Error{"invalid_capability_manifest"}
		}
		session := &Session{}
		if rawAuto, present := record["auto"]; present {
			flag, ok := rawAuto.(bool)
			if !ok {
				return nil, &Error{"invalid_capability_manifest"}
			}
			session.Auto = flag
		}
		if rawProfiles, present := record["profiles"]; present {
			entries, ok := isRecord(rawProfiles)
			if !ok || len(entries) > 16 {
				return nil, &Error{"invalid_capability_profile"}
			}
			session.Profiles = map[string]Profile{}
			for name, entry := range entries {
				if !namePattern.MatchString(name) {
					return nil, &Error{"invalid_capability_profile"}
				}
				profile, err := parseProfile(entry, servers)
				if err != nil {
					return nil, err
				}
				session.Profiles[name] = profile
			}
		}
		manifest.Session = session
	}
	return manifest, nil
}
