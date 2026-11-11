// [INPUT]: 依赖 profile 文件、引擎配置类型与 identity 的数据密钥加解密。
// [OUTPUT]: 提供 LocalConfig、独立的摘要展示和默认关闭的生成偏好、资源路径及偏好和 MCP 配置校验函数，持久保存并严格读取新目标默认预算，未自定义时使用 2 亿 Token。
// [POS]: runtime 的本机配置读写边界；串行保存执行偏好与草稿，并加密本机 MCP 凭据；读出资源选择时迁移旧版连接器键；会话用过的凭证记成新会话的默认绑定。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package store

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"regexp"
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

// RememberConnectorBindings 记住会话实际用上的凭证，作为之后新会话的默认绑定（和记住模型一个思路）；
// 返回是否真的改了。ID 不合法的条目跳过，其余默认选择原样保留。
func (l *LocalConfig) RememberConnectorBindings(bindings map[string]string) (bool, error) {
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
		if current.ConnectorBindings[cleanID] == cleanCredential {
			continue
		}
		current.ConnectorBindings[cleanID] = cleanCredential
		changed = true
	}
	if !changed {
		return false, nil
	}
	return true, l.patch(map[string]any{"resources": current})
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

// ---------- 资源选择 ----------

// ToolFilterInput 校验内置工具过滤器：只认 whitelist/blacklist，名字去空、不含 mcp__ 前缀与基础设施工具，排序去重。
func ToolFilterInput(input ToolFilter) (ToolFilter, error) {
	out := ToolFilter{}
	for _, names := range [][]string{input.Whitelist, input.Blacklist} {
		for _, name := range names {
			if name == "" || name != strings.TrimSpace(name) || strings.HasPrefix(name, "mcp__") || infrastructureTools[name] {
				return ToolFilter{}, errors.New("Invalid builtin tool name")
			}
		}
	}
	clean := func(names []string) []string {
		seen := map[string]bool{}
		result := []string{}
		for _, name := range names {
			if !seen[name] {
				seen[name] = true
				result = append(result, name)
			}
		}
		sort.Strings(result)
		return result
	}
	out.Whitelist = clean(input.Whitelist)
	out.Blacklist = clean(input.Blacklist)
	return out, nil
}

// ValidateResourcePreferences 校验资源选择的形状。
func ValidateResourcePreferences(value ResourcePreferences) (ResourcePreferences, error) {
	flags := func(input map[string]bool) (map[string]bool, error) {
		if input == nil {
			return nil, errors.New("Invalid resource choices")
		}
		out := map[string]bool{}
		for key, enabled := range input {
			if key == "" || len(key) > 256 {
				return nil, errors.New("Invalid resource choice")
			}
			out[key] = enabled
		}
		return out, nil
	}
	enabled, err := flags(value.Enabled)
	if err != nil {
		return ResourcePreferences{}, err
	}
	if value.ToolStates == nil {
		return ResourcePreferences{}, errors.New("Invalid tool choices")
	}
	toolStates := map[string]map[string]bool{}
	for id, tools := range value.ToolStates {
		clean, err := flags(tools)
		if err != nil {
			return ResourcePreferences{}, err
		}
		toolStates[id] = clean
	}
	if value.ConnectorBindings == nil {
		return ResourcePreferences{}, errors.New("Invalid credential choices")
	}
	bindings := map[string]string{}
	for id, credential := range value.ConnectorBindings {
		cleanID, err := ResourceID(id)
		if err != nil {
			return ResourcePreferences{}, err
		}
		cleanCredential, err := ResourceID(credential)
		if err != nil {
			return ResourcePreferences{}, err
		}
		bindings[cleanID] = cleanCredential
	}
	builtin, err := ToolFilterInput(value.BuiltinTools)
	if err != nil {
		return ResourcePreferences{}, err
	}
	return ResourcePreferences{Enabled: enabled, ToolStates: toolStates, BuiltinTools: builtin, ConnectorBindings: bindings}, nil
}

// PreferenceChange 是会话内的一次资源选择变化。
type PreferenceChange struct {
	Kind         string   `json:"kind"`
	ID           string   `json:"id,omitempty"`
	IDs          []string `json:"ids,omitempty"`
	Enabled      *bool    `json:"enabled,omitempty"`
	Server       string   `json:"server,omitempty"`
	Name         string   `json:"name,omitempty"`
	ConnectorID  string   `json:"connectorId,omitempty"`
	CredentialID string   `json:"credentialId,omitempty"`
}

func cloneBoolMap(input map[string]bool) map[string]bool {
	out := map[string]bool{}
	for k, v := range input {
		out[k] = v
	}
	return out
}

// Clone 深拷贝。
func (p ResourcePreferences) Clone() ResourcePreferences {
	out := ResourcePreferences{Enabled: cloneBoolMap(p.Enabled), ToolStates: map[string]map[string]bool{}, ConnectorBindings: map[string]string{}}
	for k, v := range p.ToolStates {
		out.ToolStates[k] = cloneBoolMap(v)
	}
	for k, v := range p.ConnectorBindings {
		out.ConnectorBindings[k] = v
	}
	if p.BuiltinTools.Whitelist != nil {
		out.BuiltinTools.Whitelist = append([]string{}, p.BuiltinTools.Whitelist...)
	}
	if p.BuiltinTools.Blacklist != nil {
		out.BuiltinTools.Blacklist = append([]string{}, p.BuiltinTools.Blacklist...)
	}
	return out
}

// ChangeResourcePreferences 应用一次变化并校验结果。
func ChangeResourcePreferences(previous ResourcePreferences, change PreferenceChange) (ResourcePreferences, error) {
	if change.Kind != "connector_credential" && change.Kind != "skill_selection" && change.Enabled == nil {
		return ResourcePreferences{}, errors.New("Invalid resource choice")
	}
	key := func(value string) (string, error) {
		if value == "" || len(value) > 256 || value != strings.TrimSpace(value) {
			return "", errors.New("Invalid resource identity")
		}
		return value, nil
	}
	next := previous.Clone()
	switch change.Kind {
	case "skill_selection":
		if len(change.IDs) > 10000 {
			return ResourcePreferences{}, errors.New("Invalid skill selection")
		}
		for id := range next.Enabled {
			if strings.HasPrefix(id, "skill/") {
				delete(next.Enabled, id)
			}
		}
		for _, id := range change.IDs {
			clean, err := key(id)
			if err != nil {
				return ResourcePreferences{}, err
			}
			if !strings.HasPrefix(clean, "skill/") {
				return ResourcePreferences{}, errors.New("Invalid skill identity")
			}
			next.Enabled[clean] = true
		}
	case "connector_credential":
		id, err := ResourceID(change.ConnectorID)
		if err != nil {
			return ResourcePreferences{}, err
		}
		credential, err := ResourceID(change.CredentialID)
		if err != nil {
			return ResourcePreferences{}, err
		}
		if next.ConnectorBindings[id] != credential {
			delete(next.ToolStates, ConnectorServerKey(id))
		}
		next.ConnectorBindings[id] = credential
		next.Enabled[ConnectorEnabledKey(id)] = true
	case "resource":
		id, err := key(change.ID)
		if err != nil {
			return ResourcePreferences{}, err
		}
		next.Enabled[id] = *change.Enabled
	case "mcp_tool":
		server, err := key(change.Server)
		if err != nil {
			return ResourcePreferences{}, err
		}
		name, err := key(change.Name)
		if err != nil {
			return ResourcePreferences{}, err
		}
		if next.ToolStates[server] == nil {
			next.ToolStates[server] = map[string]bool{}
		}
		next.ToolStates[server][name] = *change.Enabled
	case "builtin_tool":
		name, err := key(change.Name)
		if err != nil {
			return ResourcePreferences{}, err
		}
		if infrastructureTools[name] {
			return ResourcePreferences{}, errors.New("Invalid builtin tool name")
		}
		if *change.Enabled && len(next.BuiltinTools.Whitelist) > 0 {
			next.BuiltinTools.Whitelist = append(next.BuiltinTools.Whitelist, name)
		}
		blacklist := []string{}
		if *change.Enabled {
			for _, item := range next.BuiltinTools.Blacklist {
				if item != name {
					blacklist = append(blacklist, item)
				}
			}
		} else {
			blacklist = append(append(blacklist, next.BuiltinTools.Blacklist...), name)
		}
		next.BuiltinTools.Blacklist = blacklist
	default:
		return ResourcePreferences{}, errors.New("Invalid resource choice kind")
	}
	next.BuiltinTools = migrateToolFilter(next.BuiltinTools)
	return ValidateResourcePreferences(next)
}
