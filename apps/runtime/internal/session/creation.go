/**
 * [INPUT]: 依赖引擎、资源协调器、能力生命周期与会话存储。
 * [OUTPUT]: 交付资源先预分配可信会话 ID，失败撤销范围；按本机偏好传入摘要生成开关；按客户端当前展示语言提供普通和单轮会话创建；操作请求先持久登记预分配 ID，各阶段共享截止时间；建成前保存资源引用，失败回收实例；持久会话建成后通知其他界面，并记住所用模型、初始化缺省凭证。 正常会话协商目标能力并在创建回执中返回快照，单轮会话不启用目标。
 * [POS]: session 的创建边界；媒体选择按当前目录校验，未指定时恢复账号偏好；建成后只记住仍有效的显式选择，继承与回退不改写偏好；只以本次实际解析使用的独立凭证补充缺省默认值，已有默认值和会话选择保持独立；Manager 继续承担已建会话的调度与恢复。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
package session

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/models"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	"github.com/chaitin/MonkeyAI/runtime/internal/workspace"
)

// ---------- 生命周期 ----------

// 创建链路共用 150 秒；回收再限 10 秒，早于 ACP 客户端的 180 秒等待上限。
const (
	newSessionTimeout      = 150 * time.Second
	creationCleanupTimeout = 10 * time.Second
)

func creationCleanupContext(ctx context.Context) (context.Context, context.CancelFunc) {
	return context.WithTimeout(context.WithoutCancel(ctx), creationCleanupTimeout)
}

var capabilityIDPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$`)

func capabilityPayloads(value any) (map[string]map[string]any, error) {
	if value == nil {
		return nil, nil
	}
	object, ok := value.(map[string]any)
	if !ok {
		return nil, jsonrpc.InvalidParams("invalid_capabilities")
	}
	if len(object) == 0 {
		return nil, nil
	}
	encoded, _ := json.Marshal(object)
	if len(object) > 8 || len(encoded) > 16_384 {
		return nil, jsonrpc.InvalidParams("invalid_capabilities")
	}
	out := map[string]map[string]any{}
	for id, payload := range object {
		inner, ok := payload.(map[string]any)
		if !capabilityIDPattern.MatchString(id) || !ok {
			return nil, jsonrpc.InvalidParams("invalid_capabilities")
		}
		out[id] = inner
	}
	return out, nil
}

func thinkingOf(value any, present bool) (*engine.Thinking, bool) {
	if !present || value == nil {
		return nil, present
	}
	data, _ := json.Marshal(value)
	var thinking engine.Thinking
	if json.Unmarshal(data, &thinking) != nil {
		return nil, present
	}
	return &thinking, present
}

// newOneShot 建一次性会话。
func (m *Manager) newOneShot(ctx context.Context, cwd string, meta map[string]any, client Client) (map[string]any, error) {
	if strings.TrimSpace(cwd) == "" || !filepath.IsAbs(cwd) || !folderAvailable(cwd) {
		return nil, jsonrpc.InvalidParams("invalid_cwd")
	}
	model, _ := meta["model"].(string)
	if model == "" {
		return nil, jsonrpc.InvalidParams("missing_model")
	}
	mode := "bypassPermissions"
	if value, ok := meta["mode"].(string); ok {
		mode = value
	}
	if !knownMode(mode) {
		return nil, jsonrpc.InvalidParams("unknown_permission_mode")
	}
	capabilities, err := capabilityPayloads(meta["capabilities"])
	if err != nil {
		return nil, err
	}
	parentID, _ := meta["parentSessionId"].(string)
	var parent *store.SessionInfo
	if parentID != "" {
		if !m.deps.Clients.IsCapability(client) {
			return nil, jsonrpc.InvalidParams("capability_only")
		}
		parent, err = m.deps.Store.Get(parentID)
		if err != nil || parent == nil || parent.Parent != nil {
			return nil, jsonrpc.InvalidParams("invalid_parent_session")
		}
	}
	thinkingValue, present := meta["thinking"]
	thinking, _ := thinkingOf(thinkingValue, present)
	if !present {
		if parent != nil {
			thinking = parent.Thinking
		} else if remembered, ok := m.deps.Local.ModelThinking()[model]; ok {
			copied := remembered
			thinking = &copied
		}
		thinking = models.SavedThinking(thinking)
	}
	configuration, err := m.sessionConfig(model, thinking)
	if err != nil {
		return nil, err
	}
	if err := m.deps.EnsureEngine(ctx); err != nil {
		return nil, err
	}
	if m.deps.Capabilities != nil {
		m.deps.Capabilities.Ready(ctx)
	}
	preparedID := ""
	if capabilities != nil {
		preparedID, err = m.deps.Engine.PrepareSession(ctx)
		if err != nil {
			return nil, err
		}
	}
	scope := CapabilityScope{ID: preparedID, Cwd: cwd, Capabilities: capabilities, NamedOnly: true}
	empty := &engine.ResourceConfig{Revision: 1, Rules: []engine.ResourceRef{}, Skills: []engine.ResourceRef{}, Experts: []engine.ResourceRef{}, BuiltinTools: engine.ToolFilter{}, MCPConfig: engine.MCPConfig{Servers: []engine.MCPServer{}}}
	resourceConfig := m.resources.decorate(empty, store.ResourcePreferences{Enabled: map[string]bool{}, ToolStates: map[string]map[string]bool{}, ConnectorBindings: map[string]string{}}, scope, nil, m.deps.Clients.Language(client))
	sessionID, err := m.oneShots.create(ctx, engine.CreateSessionParams{ToolUseSummaries: boolPtr(m.deps.Local.DisplayPreferences().ToolUseSummaries), SessionID: preparedID, Cwd: cwd, Model: configuration.Model, ModelConfig: configuration.ModelConfig, PermissionMode: mode, ResourceConfig: resourceConfig, PreloadTools: m.resources.preloadTools(resourceConfig, scope)}, client)
	if err != nil {
		return nil, err
	}
	release := func() {
		cleanup, cancel := creationCleanupContext(ctx)
		defer cancel()
		m.oneShots.release(cleanup, sessionID)
	}
	if err := ctx.Err(); err != nil {
		release()
		return nil, err
	}
	if parent != nil {
		info := &store.SessionInfo{ID: sessionID, Cwd: cwd, CreatedAt: time.Now().UTC().Format(time.RFC3339Nano), Model: model, Thinking: thinking, Mode: mode, Parent: &store.Parent{SessionID: parentID}}
		if err := m.oneShots.attachReporting(sessionID, info); err != nil {
			release()
			return nil, err
		}
	}
	return map[string]any{"sessionId": sessionID, "modes": ModeState(mode), "_meta": map[string]any{"runOnce": true, "cwd": cwd, "model": model}}, nil
}

// errorDetail 把原因码一起带出来。jsonrpc.Error.Error() 只有 code 和通用 message
// （"jsonrpc -32602: Invalid params"），reason / capability 这类定位信息全在 Data 里，
// 不带上日志就只剩一句 "Invalid params"，达不到本文件「失败要留痕」的目的。
func errorDetail(err error) string {
	text := err.Error()
	var rpcErr *jsonrpc.Error
	if errors.As(err, &rpcErr) && rpcErr.Data != nil {
		if data, marshalErr := json.Marshal(rpcErr.Data); marshalErr == nil {
			text += " data=" + string(data)
		}
	}
	return text
}

// NewSession 新建会话；失败要留痕。界面拿到的是原因码，引擎和能力的原文只在这里看得到，
// 不然"新建会话失败"在日志里没有任何痕迹，只能靠用户复述屏幕上的那句话。
func (m *Manager) NewSession(ctx context.Context, cwd string, meta map[string]any, client Client) (map[string]any, error) {
	result, err := m.newSession(ctx, cwd, meta, client, nil, nil)
	if err != nil {
		m.log("[session/new] " + errorDetail(err))
	}
	return result, err
}

// mediaModelsFromMeta 读取显式媒体选择；缺失或类型错误时由创建入口恢复默认值。
func mediaModelsFromMeta(meta map[string]any) (string, string) {
	media, ok := meta["mediaModels"].(map[string]any)
	if !ok {
		return "", ""
	}
	image, _ := media["image"].(string)
	video, _ := media["video"].(string)
	return image, video
}

// NewSessionForOperation 在创建前交出预分配 ID；登记失败必须停止后续副作用。
func (m *Manager) NewSessionForOperation(ctx context.Context, cwd string, meta map[string]any, client Client, persistID func(string) error) (map[string]any, error) {
	if persistID == nil || meta["runOnce"] == true {
		return nil, jsonrpc.InvalidParams("unsupported_operation")
	}
	result, err := m.newSession(ctx, cwd, meta, client, persistID, nil)
	if err != nil {
		m.log("[session/new] " + err.Error())
	}
	return result, err
}

// NewScheduledSession 使用本轮已解析的模型快照；后台任务不是用户在新聊天中选择模型。
func (m *Manager) NewScheduledSession(ctx context.Context, cwd, project, expert, resources, imageModel, videoModel string, config *Configuration, bind func(string) error) (map[string]any, error) {
	return m.NewScheduledSessionWithMode(ctx, cwd, project, expert, resources, imageModel, videoModel, config, bind, ScheduledPermissionMode)
}
func (m *Manager) NewScheduledSessionWithMode(ctx context.Context, cwd, project, expert, resources, imageModel, videoModel string, config *Configuration, bind func(string) error, mode string) (map[string]any, error) {
	if !knownMode(mode) {
		return nil, jsonrpc.InvalidParams("invalid_schedule_mode")
	}
	if bind == nil || config == nil {
		return nil, jsonrpc.InvalidParams("invalid_schedule")
	}
	var changes []any
	if resources != "" && json.Unmarshal([]byte(resources), &changes) != nil {
		return nil, jsonrpc.InvalidParams("invalid_resource_choices")
	}
	return m.newSession(ctx, cwd, map[string]any{"projectId": project, "profile": expert, "resourceChanges": changes, "mode": mode, "mediaModels": map[string]any{"image": imageModel, "video": videoModel}}, nil, bind, config)
}

type restrictedDesignKey struct{}

// 持久任务不继承连接上下文，只传递本次请求已经确定的设计限制。
func WithoutDesignCreation(ctx context.Context) context.Context {
	return context.WithValue(ctx, restrictedDesignKey{}, true)
}

func (m *Manager) newSession(ctx context.Context, cwd string, meta map[string]any, client Client, persistID func(string) error, scheduledConfig *Configuration) (map[string]any, error) {
	ctx, cancel := context.WithTimeout(ctx, newSessionTimeout)
	defer cancel()
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if m.deps.Closing() {
		return nil, errors.New("Runtime is shutting down")
	}
	if meta == nil {
		meta = map[string]any{}
	}
	var forkSource string
	var chatWorktree bool
	var forkEnd, forkCursor int64
	var forkAnchor store.ForkAnchor
	var newTree string
	var keepTree bool
	if raw, exists := meta["chatFork"]; exists {
		input, ok := raw.(map[string]any)
		if !ok || client == nil || m.deps.Clients.IsCapability(client) || persistID == nil || meta["runOnce"] == true {
			return nil, jsonrpc.InvalidParams("invalid_chat_fork")
		}
		forkSource, _ = input["source"].(string)
		answer, _ := input["answer"].(string)
		dest, _ := input["destination"].(string)
		if forkSource == "" || answer == "" || (dest != "shared" && dest != "worktree") {
			return nil, jsonrpc.InvalidParams("invalid_chat_fork")
		}
		src, err := m.deps.Store.Get(forkSource)
		if err != nil || src == nil || src.Parent != nil {
			return nil, jsonrpc.InvalidParams("fork_source_missing")
		}
		if ctx.Value(restrictedDesignKey{}) == true && src.ExpertID == "monkeyai-design" {
			return nil, jsonrpc.InvalidParams("remote_host_unsupported")
		}
		forkEnd, forkCursor, forkAnchor, err = m.deps.Store.ResolveChatFork(forkSource, answer)
		if err != nil {
			return nil, err
		}
		cwd = src.Cwd
		if src.ChatWorktree && !folderAvailable(cwd) {
			return nil, jsonrpc.InvalidParams("chat_worktree_missing")
		}
		meta = map[string]any{"model": src.Model, "mode": src.Mode, "profile": src.ExpertID, "thinking": src.Thinking}
		meta["projectId"] = src.ProjectID
		chatWorktree = src.ChatWorktree || dest == "worktree"
		if dest == "worktree" {
			parent := filepath.Join(m.deps.ProfileDir, "chat-worktrees")
			if err := os.MkdirAll(parent, 0700); err != nil {
				return nil, err
			}
			newTree, err = workspace.NewChatWorktree(cwd, parent)
			if err != nil {
				return nil, err
			}
			cwd = newTree
			defer func() {
				if !keepTree {
					workspace.DiscardUnusedChatWorktree(src.Cwd, newTree, parent)
				}
			}()
		}
	}
	if meta["runOnce"] == true {
		return m.newOneShot(ctx, cwd, meta, client)
	}
	projectID, _ := meta["projectId"].(string)
	capabilities, err := capabilityPayloads(meta["capabilities"])
	if err != nil {
		return nil, err
	}
	if projectID != "" {
		projects, _ := store.Projects(m.deps.ProfileDir)
		var project *store.Project
		for i := range projects {
			if projects[i].ID == projectID {
				project = &projects[i]
			}
		}
		if project == nil {
			return nil, jsonrpc.ResourceNotFound(projectID)
		}
		// 只有从服务端会话继承或由本次创建的工作树才允许使用独立目录。
		if project.Cwd != cwd && !chatWorktree {
			return nil, jsonrpc.InvalidParams("project_folder_mismatch")
		}
		if !folderAvailable(cwd) {
			return nil, jsonrpc.InvalidParams("project_folder_missing")
		}
	}
	if strings.TrimSpace(cwd) != "" && !(filepath.IsAbs(cwd) && folderAvailable(cwd)) {
		return nil, jsonrpc.InvalidParams("invalid_cwd")
	}
	mode := "auto"
	if value, ok := meta["mode"].(string); ok {
		mode = value
	}
	if !knownMode(mode) {
		return nil, jsonrpc.InvalidParams("unknown_permission_mode")
	}
	expertID, _ := meta["profile"].(string)
	// 点名的能力指定了专家时用它的（设计会话总是用设计专家）
	if capabilities != nil && m.deps.Capabilities != nil {
		if expert := m.deps.Capabilities.Expert(CapabilityScope{Cwd: cwd, Capabilities: capabilities}); expert != "" {
			expertID = expert
		}
	}
	preparationDeadline := time.Now().Add(newSessionPreparation)
	if expertID != "" && m.resources.isServerExpert(expertID) {
		if err := m.resources.prepareExpert(ctx, expertID, preparationDeadline); err != nil {
			return nil, err
		}
	}
	configuration := scheduledConfig
	if configuration == nil {
		modelID, _ := meta["model"].(string)
		if modelID == "" && expertID != "" {
			modelID = m.expertModel(expertID)
		}
		value, present := meta["thinking"]
		thinking, _ := thinkingOf(value, present)
		configuration, err = m.creationConfig(modelID, thinking, !present)
		if err != nil {
			return nil, err
		}
	}
	modelID := configuration.Model
	selectedThinking := configuration.StoredThinking()
	var skipped []string
	if err := m.deps.EnsureEngine(ctx); err != nil {
		return nil, err
	}
	if capabilities != nil {
		// 点名的能力不在线就不建：建出来的会话会缺它的工具和文件
		if m.deps.Capabilities == nil {
			return nil, jsonrpc.InvalidParamsData(map[string]any{"reason": "capability_unavailable"})
		}
		m.deps.Capabilities.Ready(ctx)
		scope := CapabilityScope{Cwd: cwd, Capabilities: capabilities}
		if missing := m.deps.Capabilities.Missing(scope); len(missing) > 0 {
			sort.Strings(missing)
			return nil, jsonrpc.InvalidParamsData(map[string]any{"reason": "capability_unavailable", "capability": missing[0]})
		}
		if id, profile, unknown := m.deps.Capabilities.UnknownProfile(scope); unknown {
			return nil, jsonrpc.InvalidParamsData(map[string]any{"reason": "unknown_capability_profile", "capability": id, "profile": profile})
		}
		// 可选能力不在线：会话照建，把降级过的能力回给界面去提示
		skipped = m.deps.Capabilities.Skipped(scope)
	}
	var changes []store.PreferenceChange
	rawChanges, hasChanges := meta["resourceChanges"]
	if hasChanges {
		list, ok := rawChanges.([]any)
		if !ok {
			return nil, jsonrpc.InvalidParams("invalid_resource_choices")
		}
		for _, item := range list {
			data, _ := json.Marshal(item)
			var change store.PreferenceChange
			if err := json.Unmarshal(data, &change); err != nil {
				return nil, jsonrpc.InvalidParams("invalid_resource_choices")
			}
			changes = append(changes, change)
		}
	}
	prepared, err := m.resources.prepareNew(ctx, expertID, changes, hasChanges, preparationDeadline, configuration.sourcePreferences)
	if err != nil {
		var invalid invalidParams
		if errors.As(err, &invalid) {
			return nil, jsonrpc.InvalidParams(string(invalid))
		}
		return nil, err
	}
	defer m.resources.release(prepared.PreparationID)
	isDefaultWorkspace := strings.TrimSpace(cwd) == ""
	createdWorkspace := ""
	if isDefaultWorkspace {
		workspaces := filepath.Join(m.deps.ProfileDir, "workspaces")
		if err := os.MkdirAll(workspaces, 0o700); err != nil {
			return nil, err
		}
		cwd = filepath.Join(workspaces, defaultWorkspaceID())
		if err := os.Mkdir(cwd, 0o700); err != nil {
			return nil, err
		}
		createdWorkspace = cwd
	}
	supportsImages := configuration.ModelConfig.SupportsImages != nil && *configuration.ModelConfig.SupportsImages
	// 点名能力或持久操作需要提前拿 ID；PrepareSession 同时准备引擎目录。
	preparedID := ""
	// 能力的 creating 已经做完：之后失败要给它发 released，让它丢掉为这个会话准备的东西
	var creatingScope *CapabilityScope
	engineStarted := false
	// 会话没建成：引擎没碰过工作区时里面只有能力在 creating 阶段写的文件，一起删；引擎写过文件就保留，只删空目录
	abandon := func(activated string) {
		if m.deps.Knowledge != nil {
			m.deps.Knowledge.Forget(preparedID)
		}
		cleanup, cancel := creationCleanupContext(ctx)
		defer cancel()
		if activated != "" {
			_ = m.deps.Engine.DestroySession(cleanup, activated)
			m.resources.release(activated)
		} else if preparedID != "" {
			_, _ = m.deps.Engine.DeleteSession(cleanup, preparedID)
		}
		if creatingScope != nil && m.deps.Capabilities != nil {
			_ = m.deps.Capabilities.Revoke(cleanup, creatingScope.ID, true, creatingScope)
		}
		if createdWorkspace != "" && !engineStarted {
			_ = os.RemoveAll(createdWorkspace)
		} else if createdWorkspace != "" {
			_ = os.Remove(createdWorkspace)
		}
	}
	if capabilities != nil || persistID != nil || len(prepared.Preferences.KnowledgeBaseIDs) > 0 || m.deps.ScheduleTools != nil || m.deps.SkillTools != nil {
		id, err := m.deps.Engine.PrepareSession(ctx)
		if err != nil {
			abandon("")
			return nil, err
		}
		if id == "" {
			abandon("")
			return nil, jsonrpc.InvalidParamsData(map[string]any{"reason": "capability_unavailable"})
		}
		preparedID = id
		if persistID != nil {
			if err := persistID(preparedID); err != nil {
				abandon("")
				return nil, err
			}
		}
	}
	if capabilities != nil {
		creatingScope = &CapabilityScope{ID: preparedID, Cwd: cwd, Capabilities: capabilities}
		// 点名的 lifecycle 能力先准备它自己的文件（设计能力建画布、下载模板），应答里补充的负载并进会话记录
		merged, err := m.deps.Capabilities.Create(ctx, CapabilityScope{ID: preparedID, Cwd: cwd, Capabilities: capabilities}, mode, supportsImages)
		if err != nil {
			abandon("")
			return nil, err
		}
		if merged != nil {
			capabilities = merged
		}
		creatingScope = &CapabilityScope{ID: preparedID, Cwd: cwd, Capabilities: capabilities}
	}
	scope := CapabilityScope{ID: preparedID, Cwd: cwd, Capabilities: capabilities}
	resourceConfig := m.resources.decorate(prepared.Config, prepared.Preferences, scope, prepared.Expert, m.deps.Clients.Language(client))
	engineStarted = true
	created, err := m.deps.Engine.CreateSession(ctx, engine.CreateSessionParams{ForkSource: forkSource, ForkCursor: forkCursor, ForkCompleted: forkAnchor.Completed, ForkDigest: forkAnchor.Digest, ForkAt: forkAnchor.At, ToolUseSummaries: boolPtr(m.deps.Local.DisplayPreferences().ToolUseSummaries), GoalMode: true, SessionID: preparedID, Cwd: cwd, Model: configuration.Model, ModelConfig: configuration.ModelConfig, PermissionMode: mode, ExpertID: expertID, ResourceConfig: resourceConfig, PreloadTools: m.resources.preloadTools(resourceConfig, scope)})
	if err != nil {
		abandon("")
		return nil, err
	}
	if err := ctx.Err(); err != nil {
		abandon(created.SessionID)
		return nil, err
	}
	if m.deps.Closing() {
		abandon(created.SessionID)
		return nil, errors.New("Runtime is shutting down")
	}
	if err := m.resources.library().Retain(created.SessionID, resourceConfig, prepared.Expert); err != nil {
		abandon(created.SessionID)
		return nil, err
	}
	if !isDefaultWorkspace && scheduledConfig == nil {
		_ = m.deps.Local.SetLastWorkspace(cwd)
	}
	now := time.Now().UTC().Format("2006-01-02T15:04:05.000Z")
	revision := resourceConfig.Revision
	ids := m.resources.ids(resourceConfig)
	preferences := prepared.Preferences
	one := int64(1)
	two := int64(2)
	info := &store.SessionInfo{Goal: created.Goal, GoalModeAvailable: created.GoalModeAvailable, ID: created.SessionID, ProjectID: projectID, Cwd: cwd, Model: modelID, ExpertID: created.ExpertID, ResourceRevision: &revision, ResourceIDs: &ids, ResourcePreferences: &preferences, ResourcePreferencesRevision: &one, SkillSelectionVersion: &two, Thinking: selectedThinking, Mode: mode, Status: "created", CreatedAt: now, UpdatedAt: now, Files: []store.FileChange{}}
	if isDefaultWorkspace {
		flag := true
		info.IsDefaultWorkspace = &flag
	}
	info.ChatWorktree = chatWorktree
	info.ScheduledSession = scheduledConfig != nil
	if created.ContextWindow > 0 {
		info.Context = &store.Context{Used: 0, Window: created.ContextWindow}
	}
	if capabilities != nil {
		info.Capabilities = &capabilities
	}
	// 显式选择也须匹配当前目录；未指定的用途复制默认值，之后不随偏好变化。
	imageChoice, videoChoice := mediaModelsFromMeta(meta)
	if imageChoice == "" {
		info.MediaImageModelID = m.deps.Models.DefaultMediaID("image")
	} else {
		info.MediaImageModelID = m.deps.Models.ResolveMediaID("image", imageChoice)
	}
	if videoChoice == "" {
		info.MediaVideoModelID = m.deps.Models.DefaultMediaID("video")
	} else {
		info.MediaVideoModelID = m.deps.Models.ResolveMediaID("video", videoChoice)
	}
	if _, err := m.deps.Store.Create(info); err != nil {
		abandon(created.SessionID)
		return nil, err
	}
	if forkSource != "" {
		if err := m.deps.Store.ImportForkHistory(forkSource, created.SessionID, forkEnd); err != nil {
			abandon(created.SessionID)
			_ = m.deps.Store.Delete(created.SessionID)
			return nil, err
		}
	}
	if err := m.deps.Reporting.Register(info, false); err != nil {
		abandon(created.SessionID)
		_ = m.deps.Store.Delete(created.SessionID)
		return nil, err
	}
	stored, _ := m.deps.Store.Live(created.SessionID)
	keepTree = true
	m.mu.Lock()
	live := newLiveSession(stored, PhaseReady)
	live.capabilitySupportsImages = boolPtr(supportsImages)
	live.modelConfigStale = m.stale(configuration, selectedThinking)
	m.sessions[stored.ID] = live
	m.deps.Clients.Watch(stored.ID, client)
	m.resources.adopt(live, prepared, resourceConfig, created.Resources)
	// 只记住有效的显式选择；先于发布，防止创建尾声覆盖观察端的新选择。
	if scheduledConfig == nil && imageChoice != "" && info.MediaImageModelID == imageChoice {
		m.rememberMediaModel("image", imageChoice)
	}
	if scheduledConfig == nil && videoChoice != "" && info.MediaVideoModelID == videoChoice {
		m.rememberMediaModel("video", videoChoice)
	}
	m.notifySummary(live, map[string]any{"scheduledSession": info.ScheduledSession})
	m.mu.Unlock()
	m.resources.queue(ctx, live)
	if scheduledConfig == nil {
		m.rememberModel(modelID)
	}
	// 首次使用可以补充默认凭证；迟到的创建回执不能覆盖用户在其他草稿或会话里的新选择。
	usedBindings := map[string]string{}
	for _, connector := range prepared.Resolved.Connectors {
		if connector["authorization_mode"] != "independent" {
			continue
		}
		id, _ := connector["id"].(string)
		if credential := prepared.Resolved.Bindings[id]; credential != "" {
			usedBindings[id] = credential
		}
	}
	m.resources.rememberBindings(usedBindings, true)
	response := map[string]any{"goal": created.Goal, "goalModeAvailable": created.GoalModeAvailable, "cwd": cwd, "isDefaultWorkspace": isDefaultWorkspace, "model": modelID, "thinking": selectedThinking, "contextWindow": nil}
	if forkSource != "" {
		if stored.Title != nil {
			response["title"] = *stored.Title
		}
		response["createdAt"] = stored.CreatedAt
		response["updatedAt"] = stored.UpdatedAt
	}
	if info.MediaImageModelID != "" {
		response["mediaImageModelId"] = info.MediaImageModelID
	}
	if info.MediaVideoModelID != "" {
		response["mediaVideoModelId"] = info.MediaVideoModelID
	}
	if created.ExpertID != "" {
		response["expertId"] = created.ExpertID
	}
	if created.ContextWindow > 0 {
		response["contextWindow"] = created.ContextWindow
	}
	if projectID != "" {
		response["projectId"] = projectID
	}
	if capabilities != nil {
		response["capabilities"] = capabilities
	}
	if len(skipped) > 0 {
		response["skippedCapabilities"] = skipped
	}
	return map[string]any{"sessionId": stored.ID, "modes": ModeState(mode), "_meta": response}, nil
}
