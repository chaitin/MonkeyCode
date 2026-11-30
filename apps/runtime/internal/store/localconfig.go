// [INPUT]: 依赖 profile 文件、引擎配置类型与 identity 的数据密钥加解密。
// [OUTPUT]: 提供当前账号的模型请求日志偏好、LocalConfig、各用途的默认模型、独立的摘要展示和默认关闭的生成偏好、资源路径与 MCP 配置校验函数；资源偏好校验交给 resource_preferences，持久保存并严格读取新目标默认预算，未自定义时使用 2 亿 Token。
// [POS]: runtime 的本机配置读写边界，逐段引用草稿限定原会话；在锁内合并单项资源默认值，串行保存执行偏好与草稿，读取时保留默认知识库并迁移旧连接器键；加密本机 MCP 凭据，明确选择立即记为默认绑定，建会话只初始化缺省绑定，换凭证清除该连接器的工具选择。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package store

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strings"
	"sync"
	"sync/atomic"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/identity"
)

// 本机偏好（prefs.json）、本机规则、本机 MCP（加密）与草稿。模型定义由服务端管理，不在这里保存。

// ResourceRoot 是引擎读取资源的根目录。
func ResourceRoot(profileDir string) string { return filepath.Join(profileDir, "runtime", "ohmyagent") }

// LocalMcpFile 是本机 MCP 配置的加密文件。
func LocalMcpFile(profileDir string) string {
	return filepath.Join(ResourceRoot(profileDir), "connectors", "user", "local.enc.json")
}

// LocalRulesFile 是本机规则文件。
func LocalRulesFile(profileDir string) string {
	return filepath.Join(ResourceRoot(profileDir), "rules", "user", "local", "my-rules.md")
}

// LocalSkillsDir 是本机导入技能的目录。
func LocalSkillsDir(profileDir string) string {
	return filepath.Join(ResourceRoot(profileDir), "skills", "user", "local")
}

// LocalExpertsFile 是本机专家定义文件。
func LocalExpertsFile(profileDir string) string {
	return filepath.Join(ResourceRoot(profileDir), "experts", "user", "local.json")
}

var uuidPattern = regexp.MustCompile(`^[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$`)

// ResourceID 校验并归一化一个资源或用户 ID（UUID，小写）。
func ResourceID(value string) (string, error) {
	if !uuidPattern.MatchString(value) {
		return "", errors.New("Invalid resource or user ID")
	}
	return strings.ToLower(value), nil
}

// DisplayPreferences 保存摘要展示与生成偏好。
type DisplayPreferences struct {
	ToolSummaries    bool `json:"tool_summaries"`
	ToolUseSummaries bool `json:"tool_use_summaries"`
}

const DefaultGoalTokenBudget int64 = 200_000_000

// GoalPreferences 只用于新建目标，不修改已有目标的额度。
type GoalPreferences struct {
	DefaultTokenBudget *int64 `json:"default_token_budget"`
}

// LocalConfig 读写 profile 根下的本机文件。
type LocalConfig struct {
	ProfileDir string
	// mu 串行化每一次读改写：RPC 请求并发执行，prefs.json、drafts.json、本机 MCP 配置密文都是整文件改写
	mu         sync.Mutex
	prefsFile  string
	draftsFile string
	mcpFile    string
	key        []byte
	ephemeral  bool
	// connectorIDs 给出账号连接器目录里的 ID，用来迁移旧版按服务名记的连接器选择；没登录时为空
	connectorIDs atomic.Pointer[func() []string]
}

// SetConnectorIDs 登记连接器目录的来源（组合根在资源同步就位后调用）。
func (l *LocalConfig) SetConnectorIDs(source func() []string) { l.connectorIDs.Store(&source) }

func (l *LocalConfig) catalogConnectorIDs() []string {
	if source := l.connectorIDs.Load(); source != nil {
		return (*source)()
	}
	return nil
}

// NewLocalConfig 建本机配置；ephemeral 表示密钥只在内存里，不允许写加密文件。
func NewLocalConfig(profileDir string, dataKey []byte, ephemeral bool) *LocalConfig {
	return &LocalConfig{ProfileDir: profileDir, prefsFile: filepath.Join(profileDir, "prefs.json"), draftsFile: filepath.Join(profileDir, "drafts.json"), mcpFile: LocalMcpFile(profileDir), key: dataKey, ephemeral: ephemeral}
}

func (l *LocalConfig) preferences() (map[string]any, error) {
	var prefs map[string]any
	if _, err := readJSON(l.prefsFile, &prefs); err != nil {
		return nil, err
	}
	if prefs == nil {
		prefs = map[string]any{}
	}
	return prefs, nil
}

func (l *LocalConfig) patch(patch map[string]any) error {
	prefs, err := l.preferences()
	if err != nil {
		return err
	}
	for key, value := range patch {
		prefs[key] = value
	}
	return writeJSON(l.prefsFile, prefs)
}

// DefaultModel 是最近成功新建会话或切换时选用的模型。
func (l *LocalConfig) DefaultModel() string {
	prefs, _ := l.preferences()
	s, _ := prefs["default_model_id"].(string)
	return s
}

// SetDefaultModel 记住默认模型；空字符串清除。
func (l *LocalConfig) SetDefaultModel(id string) error {
	l.mu.Lock()
	defer l.mu.Unlock()
	var value any
	if id != "" {
		value = id
	}
	return l.patch(map[string]any{"default_model_id": value})
}

// DefaultMediaModel 读取图片或视频的最近选择；两类偏好独立于对话模型。
func (l *LocalConfig) DefaultMediaModel(kind string) string {
	if kind != "image" && kind != "video" {
		return ""
	}
	prefs, _ := l.preferences()
	id, _ := prefs["default_"+kind+"_model_id"].(string)
	return id
}

// SetDefaultMediaModel 只修改指定用途的默认模型；空字符串清除。
func (l *LocalConfig) SetDefaultMediaModel(kind, id string) error {
	if kind != "image" && kind != "video" {
		return errors.New("Invalid media model kind")
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	var value any
	if id != "" {
		value = id
	}
	return l.patch(map[string]any{"default_" + kind + "_model_id": value})
}

// ModelThinking 是每个模型记住的思考深度。
func (l *LocalConfig) ModelThinking() map[string]engine.Thinking {
	prefs, _ := l.preferences()
	out := map[string]engine.Thinking{}
	raw, _ := prefs["model_thinking"].(map[string]any)
	for model, value := range raw {
		data, _ := json.Marshal(value)
		var thinking engine.Thinking
		if json.Unmarshal(data, &thinking) == nil {
			out[model] = thinking
		}
	}
	return out
}

// RememberThinking 记住某模型下次的思考深度。
func (l *LocalConfig) RememberThinking(model string, thinking engine.Thinking) error {
	l.mu.Lock()
	defer l.mu.Unlock()
	all := l.ModelThinking()
	all[model] = thinking
	return l.patch(map[string]any{"model_thinking": all})
}

// ModelEffortOverrides 只保存执行设备上此账号手动指定的模型能力。
func (l *LocalConfig) ModelEffortOverrides() map[string][]string {
	prefs, _ := l.preferences()
	out := map[string][]string{}
	entries, _ := prefs["model_effort_overrides"].(map[string]any)
	for id, raw := range entries {
		data, err := json.Marshal(raw)
		var levels []string
		if err == nil && json.Unmarshal(data, &levels) == nil && levels != nil {
			out[id] = levels
		}
	}
	return out
}

// nil 恢复继承；非 nil 的空列表是本机显式不传强度。
func (l *LocalConfig) SetModelEffortOverride(id string, levels []string) error {
	l.mu.Lock()
	defer l.mu.Unlock()
	prefs, err := l.preferences()
	if err != nil {
		return err
	}
	entries, _ := prefs["model_effort_overrides"].(map[string]any)
	if entries == nil {
		entries = map[string]any{}
	}
	if levels == nil {
		if _, exists := entries[id]; !exists {
			return nil
		}
		delete(entries, id)
	} else {
		entries[id] = levels
	}
	prefs["model_effort_overrides"] = entries
	return writeJSON(l.prefsFile, prefs)
}

// AdditionalDirectories 是引擎可访问的额外目录。
func (l *LocalConfig) AdditionalDirectories() []string {
	prefs, _ := l.preferences()
	raw, _ := prefs["additional_directories"].([]any)
	out := []string{}
	for _, item := range raw {
		if s, ok := item.(string); ok {
			out = append(out, s)
		}
	}
	return out
}

// SetAdditionalDirectories 保存额外目录（去空、去重）。
func (l *LocalConfig) SetAdditionalDirectories(dirs []string) ([]string, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	seen := map[string]bool{}
	clean := []string{}
	for _, dir := range dirs {
		dir = strings.TrimSpace(dir)
		if dir == "" || seen[dir] {
			continue
		}
		seen[dir] = true
		clean = append(clean, dir)
	}
	return clean, l.patch(map[string]any{"additional_directories": clean})
}

// MyRules 是本机规则正文。
func (l *LocalConfig) MyRules() string {
	data, err := os.ReadFile(LocalRulesFile(l.ProfileDir))
	if err != nil {
		return ""
	}
	return string(data)
}

// SetMyRules 保存本机规则；空内容删除文件。
func (l *LocalConfig) SetMyRules(content string) error {
	l.mu.Lock()
	defer l.mu.Unlock()
	path := LocalRulesFile(l.ProfileDir)
	if strings.TrimSpace(content) == "" {
		if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
		return nil
	}
	return writeText(path, []byte(content))
}

// ResourcePreferences 是新会话的资源默认选择。旧版按服务名记的连接器选择在读出时迁到新键，并写回一次。
func (l *LocalConfig) ResourcePreferences() ResourcePreferences {
	out := l.storedResourcePreferences()
	if _, changed := MigratePreferences(out, l.catalogConnectorIDs()); !changed {
		return out
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	// 锁内重读再迁移：读出到加锁之间可能有别的写入
	current, changed := MigratePreferences(l.storedResourcePreferences(), l.catalogConnectorIDs())
	if changed {
		_ = l.patch(map[string]any{"resources": current})
	}
	return current
}

func (l *LocalConfig) storedResourcePreferences() ResourcePreferences {
	prefs, _ := l.preferences()
	out := ResourcePreferences{Enabled: map[string]bool{}, ToolStates: map[string]map[string]bool{}, ConnectorBindings: map[string]string{}}
	if raw, ok := prefs["resources"]; ok {
		data, _ := json.Marshal(raw)
		var value ResourcePreferences
		if json.Unmarshal(data, &value) == nil {
			out.KnowledgeBaseIDs = value.KnowledgeBaseIDs
			if value.Enabled != nil {
				out.Enabled = value.Enabled
			}
			if value.ToolStates != nil {
				out.ToolStates = value.ToolStates
			}
			out.BuiltinTools = migrateToolFilter(value.BuiltinTools)
			if value.ConnectorBindings != nil {
				out.ConnectorBindings = value.ConnectorBindings
			}
		}
	}
	return out
}

// SetResourcePreferences 保存默认选择（先校验）。
func (l *LocalConfig) SetResourcePreferences(value ResourcePreferences) (ResourcePreferences, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	clean, err := ValidateResourcePreferences(value)
	if err != nil {
		return ResourcePreferences{}, err
	}
	return clean, l.patch(map[string]any{"resources": clean, "skillSelectionVersion": 2})
}

// ChangeDefaultResource 在同一把锁内读取、合并和保存；返回实际前后值供技能准备使用。
func (l *LocalConfig) ChangeDefaultResource(change PreferenceChange) (ResourcePreferences, ResourcePreferences, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	previous, _ := MigratePreferences(l.storedResourcePreferences(), l.catalogConnectorIDs())
	switch change.Kind {
	case "resource", "builtin_tool", "mcp_tool":
	case "knowledge_base":
		id, err := ResourceID(change.ID)
		if err != nil || change.Enabled == nil {
			return previous, previous, errors.New("Invalid knowledge base choice")
		}
		ids := slices.Clone(previous.KnowledgeBaseIDs)
		if index := slices.Index(ids, id); index >= 0 && !*change.Enabled {
			ids = slices.Delete(ids, index, index+1)
		} else if index < 0 && *change.Enabled {
			ids = append(ids, id)
		}
		change = PreferenceChange{Kind: "knowledge_selection", IDs: ids}
	default:
		return previous, previous, errors.New("Invalid default resource choice kind")
	}
	next, err := ChangeResourcePreferences(previous, change)
	if err != nil {
		return previous, previous, err
	}
	return previous, next, l.patch(map[string]any{"resources": next, "skillSelectionVersion": 2})
}

// RememberConnectorBindings 记住用户明确选择的凭证，作为之后新会话的默认绑定；
// 返回是否真的改了。ID 不合法的条目跳过，换凭证清除该连接器的工具选择，其余默认偏好原样保留。
func (l *LocalConfig) RememberConnectorBindings(bindings map[string]string) (bool, error) {
	return l.rememberConnectorBindings(bindings, false)
}

// InitializeConnectorBindings 仅补充首次实际使用的凭证，不覆盖用户已经确认的选择。
func (l *LocalConfig) InitializeConnectorBindings(bindings map[string]string) (bool, error) {
	return l.rememberConnectorBindings(bindings, true)
}

func (l *LocalConfig) rememberConnectorBindings(bindings map[string]string, initializeOnly bool) (bool, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	current := l.storedResourcePreferences()
	changed := false
	for id, credential := range bindings {
		cleanID, err := ResourceID(id)
		if err != nil {
			continue
		}
		cleanCredential, err := ResourceID(credential)
		if err != nil {
			continue
		}
		if current.ConnectorBindings[cleanID] == cleanCredential || initializeOnly && current.ConnectorBindings[cleanID] != "" {
			continue
		}
		if !initializeOnly {
			delete(current.ToolStates, ConnectorServerKey(cleanID))
		}
		current.ConnectorBindings[cleanID] = cleanCredential
		changed = true
	}
	if !changed {
		return false, nil
	}
	return true, l.patch(map[string]any{"resources": current})
}

// RequestLogging 的旧配置和新账号均默认关闭。
func (l *LocalConfig) RequestLogging() (bool, error) {
	prefs, err := l.preferences()
	enabled, _ := prefs["requestLogging"].(bool)
	return enabled, err
}

func (l *LocalConfig) SetRequestLogging(enabled bool) error {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.patch(map[string]any{"requestLogging": enabled})
}

// DisplayPreferences 缺省开启工具小结展示，关闭摘要生成。
func (l *LocalConfig) DisplayPreferences() DisplayPreferences {
	prefs, _ := l.preferences()
	out := DisplayPreferences{ToolSummaries: true, ToolUseSummaries: false}
	if display, ok := prefs["display"].(map[string]any); ok {
		if value, ok := display["tool_summaries"].(bool); ok {
			out.ToolSummaries = value
		}
		if value, ok := display["tool_use_summaries"].(bool); ok {
			out.ToolUseSummaries = value
		}
	}
	return out
}

// SetDisplayPreferences 独立修改摘要展示和生成偏好。
func (l *LocalConfig) SetDisplayPreferences(toolSummaries, toolUseSummaries *bool) (DisplayPreferences, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	current := l.DisplayPreferences()
	if toolSummaries != nil {
		current.ToolSummaries = *toolSummaries
	}
	if toolUseSummaries != nil {
		current.ToolUseSummaries = *toolUseSummaries
	}
	return current, l.patch(map[string]any{"display": current})
}

func (l *LocalConfig) GoalPreferences() (GoalPreferences, error) {
	prefs, err := l.preferences()
	if err != nil {
		return GoalPreferences{}, err
	}
	var result GoalPreferences
	if raw, exists := prefs["goals"]; exists {
		data, err := json.Marshal(raw)
		if err != nil {
			return result, err
		}
		if err := json.Unmarshal(data, &result); err != nil {
			return result, err
		}
	}
	if value := result.DefaultTokenBudget; value != nil && (*value < 1 || *value > 9_007_199_254_740_991) {
		return GoalPreferences{}, errors.New("invalid_default_token_budget")
	}
	if result.DefaultTokenBudget == nil {
		budget := DefaultGoalTokenBudget
		result.DefaultTokenBudget = &budget
	}
	return result, nil
}

func (l *LocalConfig) SetGoalPreferences(budget *int64) (GoalPreferences, error) {
	if budget == nil {
		value := DefaultGoalTokenBudget
		budget = &value
	}
	if *budget < 1 || *budget > 9_007_199_254_740_991 {
		return GoalPreferences{}, errors.New("invalid_default_token_budget")
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	result := GoalPreferences{DefaultTokenBudget: budget}
	return result, l.patch(map[string]any{"goals": result})
}

// LastWorkspace 是最近用过的工作目录。
func (l *LocalConfig) LastWorkspace() string {
	prefs, _ := l.preferences()
	s, _ := prefs["last_workspace"].(string)
	return s
}

// SetLastWorkspace 记住最近的工作目录。
func (l *LocalConfig) SetLastWorkspace(path string) error {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.patch(map[string]any{"last_workspace": path})
}

// ---------- 草稿 ----------

// Drafts 读草稿本。
func (l *LocalConfig) Drafts() (*DraftBook, error) { return Drafts(l.ProfileDir) }

// SetDraft 保存或清除一个输入框的草稿；draft 为 nil 表示清除。
func (l *LocalConfig) SetDraft(sessionID, newSession string, draft *RawDraft) (*DraftBook, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	book, err := l.Drafts()
	if err != nil {
		return nil, err
	}
	group := book.Sessions
	key := sessionID
	if sessionID == "" {
		group = book.NewSessions
		key = newSession
	}
	if draft == nil {
		delete(group, key)
	} else {
		quote, quotes, err := ParseMessageQuoteFields(draft.Quote, draft.Quotes)
		if err != nil {
			return nil, errors.New("invalid_message_quote")
		}
		for _, item := range MessageQuotes(quote, quotes) {
			if item.SessionID != sessionID {
				return nil, errors.New("invalid_message_quote")
			}
		}
		clean, ok := validateDraft(*draft)
		if !ok {
			text, _ := draft.Text.(string)
			if len(text) > maxDraftText*2 {
				return nil, errors.New("Draft too large")
			}
			if len(draft.Files) > maxDraftFiles {
				return nil, errors.New("Too many draft files")
			}
			if len(draft.Files) > 0 {
				return nil, errors.New("Invalid draft file")
			}
			delete(group, key)
		} else {
			group[key] = clean
		}
	}
	return book, l.writeDrafts(book)
}

// ForgetSessionDraft：会话删了，它的草稿也没有意义了。
func (l *LocalConfig) ForgetSessionDraft(sessionID string) error {
	l.mu.Lock()
	defer l.mu.Unlock()
	book, err := l.Drafts()
	if err != nil {
		return err
	}
	if _, ok := book.Sessions[sessionID]; !ok {
		return nil
	}
	delete(book.Sessions, sessionID)
	return l.writeDrafts(book)
}

func (l *LocalConfig) writeDrafts(book *DraftBook) error {
	if len(book.Sessions) == 0 && len(book.NewSessions) == 0 {
		err := os.Remove(l.draftsFile)
		if err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
		return nil
	}
	return writeJSON(l.draftsFile, book)
}

// ---------- 本机 MCP ----------

// MCPServer 是本机 MCP 配置里的一台服务器；与引擎的 MCPServer 同形。
type MCPServer = engine.MCPServer

// MaskedMCPServer 是给客户端看的形状：headers/env 的值全部遮蔽。
type MaskedMCPServer struct {
	MCPServer
	MaskedKeys struct {
		Headers []string `json:"headers"`
		Env     []string `json:"env"`
	} `json:"maskedKeys"`
}

type mcpEnvelope struct {
	Ciphertext string `json:"ciphertext"`
	Nonce      string `json:"nonce"`
}

// ListMcp 严格读取：文件存在但读不出来就报错，供编辑路径拒绝覆盖。
func (l *LocalConfig) ListMcp() ([]MCPServer, error) {
	var value mcpEnvelope
	found, err := readJSON(l.mcpFile, &value)
	if err != nil {
		return nil, err
	}
	if !found {
		return []MCPServer{}, nil
	}
	ciphertext, err := base64.StdEncoding.DecodeString(value.Ciphertext)
	if err != nil {
		return nil, err
	}
	nonce, err := base64.StdEncoding.DecodeString(value.Nonce)
	if err != nil {
		return nil, err
	}
	plaintext, err := identity.Open(l.key, ciphertext, nonce)
	if err != nil {
		return nil, err
	}
	var servers []MCPServer
	if err := json.Unmarshal(plaintext, &servers); err != nil {
		return nil, err
	}
	if servers == nil {
		servers = []MCPServer{}
	}
	return servers, nil
}

// McpConfig 是运行用途的宽松读取：读不出来按没有本机 MCP 处理。
func (l *LocalConfig) McpConfig() []MCPServer {
	servers, err := l.ListMcp()
	if err != nil {
		return []MCPServer{}
	}
	return servers
}

// McpError 是本机 MCP 读不出来的原因；正常时为空。
func (l *LocalConfig) McpError() string {
	if _, err := l.ListMcp(); err != nil {
		return "本机 MCP 配置无法读取（数据密钥不匹配或文件损坏）：" + err.Error()
	}
	return ""
}

// McpView 是遮蔽后的视图。
func (l *LocalConfig) McpView() []MaskedMCPServer {
	servers := l.McpConfig()
	out := make([]MaskedMCPServer, 0, len(servers))
	for _, server := range servers {
		out = append(out, MaskMcpServer(server))
	}
	return out
}

// MaskMcpServer 把 headers/env 的值全部遮蔽，只告诉客户端哪些键在磁盘上有值。
func MaskMcpServer(server MCPServer) MaskedMCPServer {
	masked := MaskedMCPServer{MCPServer: server}
	masked.MaskedKeys.Headers = []string{}
	masked.MaskedKeys.Env = []string{}
	if server.Headers != nil {
		blank := map[string]string{}
		for key, value := range server.Headers {
			blank[key] = ""
			if value != "" {
				masked.MaskedKeys.Headers = append(masked.MaskedKeys.Headers, key)
			}
		}
		masked.MCPServer.Headers = blank
	}
	if server.Env != nil {
		blank := map[string]string{}
		for key, value := range server.Env {
			blank[key] = ""
			if value != "" {
				masked.MaskedKeys.Env = append(masked.MaskedKeys.Env, key)
			}
		}
		masked.MCPServer.Env = blank
	}
	sort.Strings(masked.MaskedKeys.Headers)
	sort.Strings(masked.MaskedKeys.Env)
	return masked
}

const invalidMcpName = "MCP names must be nonempty and unique without spaces, slashes or double underscores"

var mcpNameForbidden = regexp.MustCompile(`[\s/]`)

func cleanMcpServer(server MCPServer) (MCPServer, error) {
	name := strings.TrimSpace(server.Name)
	if name == "" || mcpNameForbidden.MatchString(name) || strings.Contains(name, "__") {
		return MCPServer{}, errors.New(invalidMcpName)
	}
	if name == "monkeyai_browser" {
		return MCPServer{}, errors.New("monkeyai_browser is reserved for the desktop browser")
	}
	if server.Transport != "stdio" && server.Transport != "streamable-http" {
		return MCPServer{}, errors.New("Invalid MCP transport")
	}
	server.Name = name
	return server, nil
}

func mergeSecrets(incoming, previous map[string]string) map[string]string {
	merged := map[string]string{}
	for key, value := range incoming {
		if value == "" && previous != nil && previous[key] != "" {
			merged[key] = previous[key]
		} else {
			merged[key] = value
		}
	}
	return merged
}

func withStoredSecrets(definition MCPServer, previous *MCPServer) MCPServer {
	if definition.Headers != nil {
		var old map[string]string
		if previous != nil {
			old = previous.Headers
		}
		definition.Headers = mergeSecrets(definition.Headers, old)
	}
	if definition.Env != nil {
		var old map[string]string
		if previous != nil {
			old = previous.Env
		}
		definition.Env = mergeSecrets(definition.Env, old)
	}
	return definition
}

// SetMcp 保存本机 MCP：同名服务器里值为空串的 header/env 键保留已保存的值，非空覆盖，缺失即删除。
func (l *LocalConfig) SetMcp(servers []MCPServer) ([]MCPServer, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.ephemeral {
		return nil, errors.New("MONKEYAI_DATA_KEY is required to save local MCP configuration: without it nothing encrypted can be persisted")
	}
	stored, err := l.ListMcp()
	if err != nil {
		return nil, errors.New("本机 MCP 配置无法读取，拒绝覆盖已保存的凭证；请恢复数据密钥或删除该文件后重试。本机 MCP 配置无法读取（数据密钥不匹配或文件损坏）：" + err.Error())
	}
	previous := map[string]*MCPServer{}
	for i := range stored {
		previous[stored[i].Name] = &stored[i]
	}
	names := map[string]bool{}
	clean := make([]MCPServer, 0, len(servers))
	for _, server := range servers {
		definition, err := cleanMcpServer(server)
		if err != nil {
			return nil, err
		}
		if names[definition.Name] {
			return nil, errors.New(invalidMcpName)
		}
		names[definition.Name] = true
		clean = append(clean, withStoredSecrets(definition, previous[definition.Name]))
	}
	plaintext, err := json.Marshal(clean)
	if err != nil {
		return nil, err
	}
	ciphertext, nonce, err := identity.Seal(l.key, plaintext)
	if err != nil {
		return nil, err
	}
	if err := writeJSON(l.mcpFile, mcpEnvelope{Ciphertext: base64.StdEncoding.EncodeToString(ciphertext), Nonce: base64.StdEncoding.EncodeToString(nonce)}); err != nil {
		return nil, err
	}
	return clean, nil
}

// ResolveMcp 校验一条配置并用已保存的值补齐空的 header/env；不写盘。
func (l *LocalConfig) ResolveMcp(server MCPServer) (MCPServer, error) {
	definition, err := cleanMcpServer(server)
	if err != nil {
		return MCPServer{}, err
	}
	stored, readErr := l.ListMcp()
	if readErr != nil {
		blank := false
		for _, value := range definition.Headers {
			if value == "" {
				blank = true
			}
		}
		for _, value := range definition.Env {
			if value == "" {
				blank = true
			}
		}
		if blank {
			return MCPServer{}, errors.New("本机 MCP 配置无法读取，无法补齐已保存的凭证；请恢复数据密钥或重新填写完整的值。" + readErr.Error())
		}
	}
	var previous *MCPServer
	for i := range stored {
		if stored[i].Name == definition.Name {
			previous = &stored[i]
		}
	}
	return withStoredSecrets(definition, previous), nil
}
