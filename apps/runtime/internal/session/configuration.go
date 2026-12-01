// [INPUT]: 依赖模型目录、会话资源与引擎配置。
// [OUTPUT]: 先恢复未知专家提交，再串行校验观察版本和修改配置；模式与媒体选择同步到所有观察端，成功保存的媒体选择记为同账号的新会话默认值。
// [POS]: 会话配置事务。保留显式档位，向活动引擎同步本次所需的档位表。完整配置生效时同步图片输入能力。切换模型的提示与模型设置在同一次写入提交。
// 恢复与配置写入共用会话锁。引擎就绪后仍有活动实例才下发模型与档位，未加载的会话直接保存选择。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"reflect"
	"slices"
	"sync"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/jsonrpc"
	"github.com/chaitin/MonkeyAI/runtime/internal/models"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

// ---------- 模型配置 ----------

func (m *Manager) rememberModel(model string) {
	if model == "" || m.deps.Local.DefaultModel() == model {
		return
	}
	if err := m.deps.Local.SetDefaultModel(model); err != nil {
		m.log("remember model: " + err.Error())
		return
	}
	m.deps.Clients.Broadcast("_monkeyai/config/changed", map[string]any{})
}

func (m *Manager) rememberMediaModel(kind, model string) {
	if m.deps.Local.DefaultMediaModel(kind) == model {
		return
	}
	if err := m.deps.Local.SetDefaultMediaModel(kind, model); err != nil {
		m.log("remember " + kind + " model: " + err.Error())
		return
	}
	m.deps.Clients.Broadcast("_monkeyai/config/changed", map[string]any{})
}

func (m *Manager) expertModel(expertID string) string {
	id := m.resources.serverExpertModel(expertID)
	if id == "" {
		experts, _ := LocalExperts(m.deps.ProfileDir)
		for _, expert := range experts {
			if expert.ID == expertID {
				id = expert.DefaultModel
			}
		}
	}
	if id == "" {
		return ""
	}
	if m.deps.Models.GatewayTargetOf(id) != nil {
		return id
	}
	return ""
}

func (m *Manager) sessionConfig(id string, thinking *engine.Thinking) (*Configuration, error) {
	if id == "" {
		return nil, jsonrpc.InvalidParams("model_unavailable")
	}
	config, err := m.deps.Models.RuntimeConfig(id, thinking)
	if err != nil {
		return nil, &jsonrpc.Error{Code: jsonrpc.CodeInternalError, Message: err.Error()}
	}
	if config == nil {
		return nil, jsonrpc.InvalidParams("model_unavailable")
	}
	return &Configuration{Model: id, ModelConfig: config, followModelDefault: thinking == nil && config.ThinkingEfforts != nil}, nil
}

func (m *Manager) creationConfig(model string, thinking *engine.Thinking, inheritThinking bool) (*Configuration, error) {
	if model == "" {
		model = m.deps.Models.DefaultID()
	}
	if inheritThinking && model != "" {
		if saved, ok := m.deps.Local.ModelThinking()[model]; ok {
			thinking = models.SavedThinking(&saved)
		}
	}
	return m.sessionConfig(model, thinking)
}

// 手动试跑来源聊天的任务时，只继承设置，不载入其对话历史。
func (m *Manager) ResolveScheduledSourceConfig(info *store.SessionInfo) (*Configuration, error) {
	cfg, err := m.savedSessionConfig(info.Model, info.Thinking)
	if err == nil && info.ResourcePreferences != nil {
		prefs := info.ResourcePreferences.Clone()
		cfg.sourcePreferences = &prefs
	}
	return cfg, err
}

func (m *Manager) savedSessionConfig(id string, thinking *engine.Thinking) (*Configuration, error) {
	return m.sessionConfig(id, models.SavedThinking(thinking))
}

// ResolveScheduledConfig 与普通新聊天共用默认值；续聊检查和新建都用同一个执行时快照。
func (m *Manager) ResolveScheduledConfig(model, effort string) (*Configuration, error) {
	if effort == "default" {
		return m.creationConfig(model, nil, true)
	}
	requested := engine.Thinking{Enabled: true, Effort: effort}
	return m.creationConfig(model, &requested, false)
}

func (m *Manager) stale(configuration *Configuration, thinking *engine.Thinking) bool {
	current, _ := m.deps.Models.RuntimeConfig(configuration.Model, models.SavedThinking(thinking))
	a, _ := json.Marshal(configuration.ModelConfig)
	b, _ := json.Marshal(current)
	return string(a) != string(b)
}

func (m *Manager) ensureActive(ctx context.Context, s *LiveSession) error {
	resumed, err := m.resumeIfInactive(ctx, s)
	if err != nil {
		return err
	}
	if !resumed {
		m.resources.queue(ctx, s)
	}
	m.mu.Lock()
	problem := s.resourceError
	apply := s.modelConfigStale && s.turn == nil && s.stored.Status != "running"
	m.mu.Unlock()
	if !resumed && problem != "" {
		return errors.New(problem)
	}
	if apply {
		return m.applySessionConfig(ctx, s)
	}
	return nil
}

// 读取已保存的模型和恢复实例共用配置锁，避免并发切换成功后又用旧模型启动。
func (m *Manager) resumeIfInactive(ctx context.Context, s *LiveSession) (bool, error) {
	s.configuring.Lock()
	defer s.configuring.Unlock()
	if err := ctx.Err(); err != nil {
		return false, err
	}
	if err := m.checkWorkspace(ctx, s); err != nil {
		return false, err
	}
	m.mu.Lock()
	configuration, configErr := m.savedSessionConfig(s.stored.Model, s.stored.Thinking)
	pendingExpert := s.stored.PendingExpertSwitch != nil
	m.mu.Unlock()
	if configErr != nil && !pendingExpert {
		return false, configErr
	}
	if err := m.deps.EnsureEngine(ctx); err != nil {
		return false, err
	}
	if err := m.recoverExpertSwitch(ctx, s); err != nil {
		return false, err
	}
	if configErr != nil {
		return false, configErr
	}
	m.mu.Lock()
	active := isActive(s)
	m.mu.Unlock()
	if active {
		return false, nil
	}
	if _, err := m.resources.activate(ctx, s, configuration); err != nil {
		return false, err
	}
	m.mu.Lock()
	s.modelConfigStale = m.stale(configuration, s.stored.Thinking)
	m.mu.Unlock()
	return true, nil
}

func folderAvailable(path string) bool {
	info, err := os.Stat(path)
	return err == nil && info.IsDir()
}

// checkWorkspace：工作目录还在不在；项目被指到新文件夹时会话跟着搬。
func (m *Manager) checkWorkspace(ctx context.Context, s *LiveSession) error {
	m.mu.Lock()
	if err := m.checkSessionOpen(s); err != nil {
		m.mu.Unlock()
		return err
	}
	if folderAvailable(s.stored.Cwd) {
		s.workspaceError = ""
		m.mu.Unlock()
		return nil
	}
	var project *store.Project
	// 工作树丢失时不可回退到项目目录，否则下一次写入会修改原文件。
	if s.stored.ProjectID != "" && !s.stored.ChatWorktree {
		projects, _ := store.Projects(m.deps.ProfileDir)
		for i := range projects {
			if projects[i].ID == s.stored.ProjectID {
				project = &projects[i]
			}
		}
	}
	if project != nil && project.Cwd != s.stored.Cwd && folderAvailable(project.Cwd) && s.turn == nil && s.stored.Status != "running" {
		s.stored.Cwd = project.Cwd
		m.writeState(s, store.StatePatch{"cwd": project.Cwd}, false)
		active := isActive(s)
		m.mu.Unlock()
		if active {
			_ = m.deps.Engine.DestroySession(ctx, s.stored.ID)
			m.mu.Lock()
			setPhase(s, PhaseCreated, m.log)
			m.mu.Unlock()
		}
		m.mu.Lock()
		s.workspaceError = ""
		m.mu.Unlock()
		return nil
	}
	reason := "workspace_missing"
	if project != nil {
		reason = "project_folder_missing"
	}
	s.workspaceError = reason
	cwd := s.stored.Cwd
	m.mu.Unlock()
	return jsonrpc.InvalidParamsData(map[string]any{"reason": reason, "cwd": cwd})
}

// checkConfigurationRevision 的调用方持有管理器锁。
func checkConfigurationRevision(s *LiveSession, expected *uint64) error {
	if expected != nil && *expected != s.stored.ConfigurationRevision {
		return jsonrpc.InvalidParamsData(map[string]any{"reason": "configuration_conflict", "configurationRevision": s.stored.ConfigurationRevision})
	}
	return nil
}

// 调用方持有管理器锁。拒绝为已关闭或重新打开的会话提交旧实例的配置。
func (m *Manager) checkSessionOpen(s *LiveSession) error {
	if m.sessions[s.stored.ID] != s || s.phase == PhaseClosing {
		return jsonrpc.ResourceNotFound(s.stored.ID)
	}
	return nil
}

// configureSession：会话配置与恢复串行；需要更新活动引擎的操作等待回执后再提交。
func (m *Manager) configureSession(ctx context.Context, s *LiveSession, whileRunning bool, expectedRevision *uint64, operation func() error) error {
	return m.configure(ctx, s, whileRunning, expectedRevision, false, operation)
}
func (m *Manager) configure(ctx context.Context, s *LiveSession, whileRunning bool, expectedRevision *uint64, internal bool, operation func() error) error {
	s.configuring.Lock()
	defer s.configuring.Unlock()
	if s.scheduled && !internal {
		return jsonrpc.InvalidRequest("scheduled_turn_active")
	}
	m.mu.Lock()
	hasPendingExpert := s.stored.PendingExpertSwitch != nil
	m.mu.Unlock()
	if hasPendingExpert {
		if err := m.deps.EnsureEngine(ctx); err != nil {
			return err
		}
		if err := m.recoverExpertSwitch(ctx, s); err != nil {
			return err
		}
	}
	m.mu.Lock()
	pending := s.activating
	m.mu.Unlock()
	if pending != nil {
		select {
		case <-pending.done:
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	m.mu.Lock()
	if err := m.checkSessionOpen(s); err != nil {
		m.mu.Unlock()
		return err
	}
	if err := checkConfigurationRevision(s, expectedRevision); err != nil {
		m.mu.Unlock()
		return err
	}
	if s.handoff != nil && !internal {
		m.mu.Unlock()
		return jsonrpc.InvalidRequest("expert_handoff_pending")
	}
	if !whileRunning && (s.turn != nil || s.stored.Status == "running" || m.deps.Store.HasPending(s.stored.ID)) {
		m.mu.Unlock()
		return jsonrpc.InvalidParams("session_running")
	}
	m.mu.Unlock()
	if err := operation(); err != nil {
		var rpcErr *engine.RPCError
		if errors.As(err, &rpcErr) {
			return &jsonrpc.Error{Code: rpcErr.Code, Message: rpcErr.Message}
		}
		return err
	}
	return nil
}

func (m *Manager) applySessionConfig(ctx context.Context, s *LiveSession) error {
	for {
		m.mu.Lock()
		if !(isActive(s) && s.modelConfigStale) {
			m.mu.Unlock()
			return nil
		}
		m.mu.Unlock()
		err := m.configure(ctx, s, false, nil, true, func() error {
			m.mu.Lock()
			configuration, err := m.savedSessionConfig(s.stored.Model, s.stored.Thinking)
			m.mu.Unlock()
			if err != nil {
				return err
			}
			if _, err := m.switchActiveModel(ctx, s, configuration); err != nil {
				return err
			}
			m.mu.Lock()
			s.modelConfigStale = m.stale(configuration, s.stored.Thinking)
			m.mu.Unlock()
			return nil
		})
		if err != nil {
			return err
		}
		// 模型更新后同步能力资源；配置没变就不会重发
		m.resources.queue(ctx, s)
	}
}

// 引擎接受完整模型配置后，能力服务才采用这份配置的图片输入开关。
func (m *Manager) switchActiveModel(ctx context.Context, s *LiveSession, configuration *Configuration) (int64, error) {
	config := configuration.ModelConfig
	_, window, err := m.deps.Engine.SwitchModel(ctx, s.stored.ID, configuration.Model, config)
	if err != nil {
		return 0, err
	}
	supportsImages := config.SupportsImages != nil && *config.SupportsImages
	m.mu.Lock()
	s.capabilitySupportsImages = boolPtr(supportsImages)
	m.mu.Unlock()
	if m.deps.Capabilities != nil {
		if err := m.deps.Capabilities.Model(ctx, s.stored.ID, supportsImages); err != nil {
			m.log("capability model synchronization failed: " + err.Error())
			_ = m.deps.Capabilities.Stop(ctx, s.stored.ID)
		}
	}
	return window, nil
}

// capabilityOf 判断服务名属于哪项能力。
func (m *Manager) capabilityOf(server string) string {
	if m.deps.Capabilities == nil {
		return ""
	}
	return m.deps.Capabilities.CapabilityOf(server)
}

// ApplyConfigChange：资源在轮次进行中也可更新；模型设置在各会话空闲时应用。
func (m *Manager) ApplyConfigChange(ctx context.Context) {
	if m.deps.Closing() {
		return
	}
	m.mu.Lock()
	m.restartPending = false
	var pending []*LiveSession
	for _, s := range m.sessions {
		if !isActive(s) || s.stored.Model == "" {
			continue
		}
		if m.deps.Models.GatewayTargetOf(s.stored.Model) == nil {
			continue
		}
		s.modelConfigStale = true
		if s.turn != nil || s.stored.Status == "running" {
			m.restartPending = true
			continue
		}
		pending = append(pending, s)
	}
	m.mu.Unlock()
	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		m.resources.Apply(ctx)
	}()
	for _, s := range pending {
		wg.Add(1)
		go func(s *LiveSession) {
			defer wg.Done()
			if err := m.applySessionConfig(ctx, s); err != nil {
				m.mu.Lock()
				s.modelConfigStale = true
				m.mu.Unlock()
				m.log("Could not apply model settings: " + err.Error())
			}
		}(s)
	}
	wg.Wait()
	m.deps.Clients.Broadcast("_monkeyai/config/changed", map[string]any{})
}

// SetMode 切换权限模式；切到免审批时把还在等用户点的审批一并放行。
func (m *Manager) SetMode(ctx context.Context, id, modeID string, client Client, expectedRevision *uint64) (map[string]any, error) {
	s, err := m.must(id)
	if err != nil {
		return nil, err
	}
	var result map[string]any
	err = m.configureSession(ctx, s, true, expectedRevision, func() error {
		if !knownMode(modeID) {
			return jsonrpc.InvalidParams("unknown_permission_mode")
		}
		if err := m.deps.EnsureEngine(ctx); err != nil {
			return err
		}
		m.mu.Lock()
		active := isActive(s)
		configuration, configErr := m.savedSessionConfig(s.stored.Model, s.stored.Thinking)
		m.mu.Unlock()
		if !active {
			if configErr != nil {
				return configErr
			}
			if _, err := m.resources.activate(ctx, s, configuration); err != nil {
				return err
			}
		}
		wasStopped := false
		if m.deps.Capabilities != nil {
			wasStopped = m.deps.Capabilities.Stopped(s.stored.ID)
			if err := m.deps.Capabilities.Stop(ctx, s.stored.ID); err != nil {
				return err
			}
		}
		mode, err := m.deps.Engine.SwitchMode(ctx, s.stored.ID, modeID)
		if err != nil {
			if m.deps.Capabilities != nil && !wasStopped {
				_ = m.deps.Capabilities.Resume(ctx, s.stored.ID)
			}
			return err
		}
		// 能力同步失败不能谎报已经切换成功的引擎权限模式：让能力保持停止，如实发布
		if m.deps.Capabilities != nil {
			if err := m.deps.Capabilities.Mode(ctx, s.stored.ID, mode); err != nil {
				m.log("capability mode synchronization failed: " + err.Error())
			} else if !wasStopped {
				if err := m.deps.Capabilities.Resume(ctx, s.stored.ID); err != nil {
					m.log("capability mode synchronization failed: " + err.Error())
				}
			}
		}
		m.watch(s, client)
		m.mu.Lock()
		if err := m.writeState(s, store.StatePatch{"mode": mode}, false); err != nil {
			m.mu.Unlock()
			return err
		}
		revision := s.stored.ConfigurationRevision
		eventSeq := m.deps.Store.Sequence(s.stored.ID)
		m.mu.Unlock()
		result = map[string]any{}
		if expectedRevision != nil {
			result["_meta"] = map[string]any{"configurationRevision": revision}
		}
		for _, observer := range m.deps.Clients.Targets(s.stored.ID) {
			observer.Notify("session/update", map[string]any{"sessionId": s.stored.ID, "update": Update{"sessionUpdate": "current_mode_update", "currentModeId": mode}, "_meta": map[string]any{"eventSeq": eventSeq, "configurationRevision": revision}})
		}
		if mode != "bypassPermissions" {
			return nil
		}
		for _, entry := range m.approvals.ApprovePermissions(ctx, s.stored.ID) {
			m.notifyRequestClosed(s.stored.ID, entry.RequestID, entry, "approved")
		}
		return nil
	})
	return result, err
}

// SetModel 给会话换模型；thinking 未给出时用该模型记住的深度。
func (m *Manager) SetModel(ctx context.Context, id, model string, thinking *engine.Thinking, provided bool, client Client, expectedRevision *uint64) (map[string]any, error) {
	s, err := m.must(id)
	if err != nil {
		return nil, err
	}
	var result map[string]any
	err = m.configureSession(ctx, s, false, expectedRevision, func() error {
		selectedThinking := thinking
		if !provided {
			if remembered, ok := m.deps.Local.ModelThinking()[model]; ok {
				copied := remembered
				selectedThinking = models.SavedThinking(&copied)
			}
		}
		m.mu.Lock()
		previousModel := s.stored.Model
		configuration, err := m.sessionConfig(model, selectedThinking)
		m.mu.Unlock()
		if err != nil {
			return err
		}
		contextWindow := configuration.ModelConfig.ContextWindow
		active, err := m.activeForModelChange(ctx, s)
		if err != nil {
			return err
		}
		if active {
			window, err := m.switchActiveModel(ctx, s, configuration)
			if err != nil {
				return err
			}
			contextWindow = window
		}
		m.watch(s, client)
		m.mu.Lock()
		if err := m.checkSessionOpen(s); err != nil {
			m.mu.Unlock()
			return err
		}
		patch := store.StatePatch{"model": model, "thinking": configuration.StoredThinking()}
		if previousModel != "" && previousModel != model {
			change := store.ModelSwitch{At: time.Now().UnixMilli(), From: previousModel, To: model}
			for _, entry := range m.deps.Models.ChatModels() {
				if entry.DisplayName == "" {
					continue
				}
				if entry.ID == previousModel {
					change.From = entry.DisplayName
				}
				if entry.ID == model {
					change.To = entry.DisplayName
				}
			}
			patch["modelSwitches"] = append(slices.Clone(s.stored.ModelSwitches), change)
		}
		if contextWindow > 0 {
			used := int64(0)
			if s.stored.Context != nil {
				used = s.stored.Context.Used
			}
			patch["context"] = store.Context{Used: used, Window: contextWindow}
		}
		if err := m.writeState(s, patch, false); err != nil {
			m.mu.Unlock()
			return err
		}
		s.modelConfigStale = active && m.stale(configuration, configuration.StoredThinking())
		revision := s.stored.ConfigurationRevision
		m.mu.Unlock()
		m.rememberModel(model)
		var window any
		if contextWindow > 0 {
			window = contextWindow
		}
		result = map[string]any{"model": model, "thinking": configuration.StoredThinking(), "contextWindow": window}
		if expectedRevision != nil {
			result["_meta"] = map[string]any{"configurationRevision": revision}
		}
		return nil
	})
	if err == nil {
		// 模型更新后同步能力资源；配置没变就不会重发
		m.resources.queue(ctx, s)
	}
	return result, err
}

// SetThinking 修改会话的思考深度。
func (m *Manager) SetThinking(ctx context.Context, id string, provided bool, thinking *engine.Thinking, client Client, expectedRevision *uint64) (map[string]any, error) {
	s, err := m.must(id)
	if err != nil {
		return nil, err
	}
	var result map[string]any
	err = m.configureSession(ctx, s, false, expectedRevision, func() error {
		if !provided {
			return jsonrpc.InvalidParams("thinking_required")
		}
		m.mu.Lock()
		configuration, err := m.sessionConfig(s.stored.Model, thinking)
		m.mu.Unlock()
		if err != nil {
			return err
		}
		active, err := m.activeForModelChange(ctx, s)
		if err != nil {
			return err
		}
		if active {
			if err := m.setActiveThinking(ctx, s, configuration); err != nil {
				return err
			}
		}
		m.watch(s, client)
		m.mu.Lock()
		if err := m.checkSessionOpen(s); err != nil {
			m.mu.Unlock()
			return err
		}
		if err := m.writeState(s, store.StatePatch{"thinking": configuration.StoredThinking()}, false); err != nil {
			m.mu.Unlock()
			return err
		}
		revision := s.stored.ConfigurationRevision
		m.mu.Unlock()
		result = map[string]any{"thinking": configuration.StoredThinking()}
		if expectedRevision != nil {
			result["_meta"] = map[string]any{"configurationRevision": revision}
		}
		return nil
	})
	return result, err
}

// 配置锁防止并发恢复；引擎在启动检查期间仍可能重启并卸载原实例。
func (m *Manager) activeForModelChange(ctx context.Context, s *LiveSession) (bool, error) {
	m.mu.Lock()
	active := isActive(s)
	m.mu.Unlock()
	if !active {
		return false, nil
	}
	if err := m.deps.EnsureEngine(ctx); err != nil {
		return false, err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	return isActive(s), m.checkSessionOpen(s)
}

func (m *Manager) setActiveThinking(ctx context.Context, s *LiveSession, configuration *Configuration) error {
	m.mu.Lock()
	stale := s.modelConfigStale
	if !stale {
		// 跨出原生档位时要同步引擎的档位表，单改 thinking 不会更新它。
		previous, _ := m.deps.Models.RuntimeConfig(configuration.Model, models.SavedThinking(s.stored.Thinking))
		stale = previous == nil || !reflect.DeepEqual(previous.ThinkingEfforts, configuration.ModelConfig.ThinkingEfforts)
	}
	m.mu.Unlock()
	if stale {
		if _, err := m.switchActiveModel(ctx, s, configuration); err != nil {
			return err
		}
		m.mu.Lock()
		s.modelConfigStale = m.stale(configuration, configuration.StoredThinking())
		m.mu.Unlock()
		return nil
	}
	applied, err := m.deps.Engine.SetThinking(ctx, s.stored.ID, *configuration.ModelConfig.Thinking)
	if err == nil && configuration.ModelConfig.ThinkingEfforts == nil {
		configuration.ModelConfig.Thinking = applied
	}
	return err
}

// Compact 手动压缩上下文。
func (m *Manager) Compact(ctx context.Context, id string) (map[string]any, error) {
	s, err := m.must(id)
	if err != nil {
		return nil, err
	}
	var result map[string]any
	err = m.configureSession(ctx, s, false, nil, func() error {
		if err := m.deps.EnsureEngine(ctx); err != nil {
			return err
		}
		m.mu.Lock()
		active := isActive(s)
		configuration, configErr := m.savedSessionConfig(s.stored.Model, s.stored.Thinking)
		s.compaction = nil
		m.mu.Unlock()
		if !active {
			if configErr != nil {
				return configErr
			}
			if _, err := m.resources.activate(ctx, s, configuration); err != nil {
				return err
			}
		}
		used, window, err := m.deps.Engine.Compact(ctx, s.stored.ID)
		if err != nil {
			return err
		}
		m.mu.Lock()
		var contextValue any
		if window != nil {
			value := store.Context{Window: *window}
			if used != nil {
				value.Used = *used
			}
			m.writeState(s, store.StatePatch{"context": value}, false)
			contextValue = value
		} else if s.stored.Context != nil {
			contextValue = *s.stored.Context
		}
		outcome := s.compaction
		s.compaction = nil
		m.mu.Unlock()
		result = map[string]any{"context": contextValue, "skipped": outcome != nil && outcome.skipped}
		if outcome != nil && outcome.tokensSaved != nil {
			result["tokensSaved"] = *outcome.tokensSaved
		}
		return nil
	})
	return result, err
}

func (m *Manager) GenerateContentTitle(ctx context.Context, id, prompt string) (string, error) {
	s, err := m.must(id)
	if err != nil {
		return "", err
	}
	if err := m.ensureActive(ctx, s); err != nil {
		return "", err
	}
	// 标题模型运行期间不占用配置锁，避免阻塞其他容器和正常对话。
	if err := m.configureSession(ctx, s, true, nil, func() error { return nil }); err != nil {
		return "", err
	}
	return m.deps.Engine.GenerateContentTitle(ctx, id, prompt)
}

// GenerateTitle 让容器输入复用正常标题生成，不提交对话轮次。
func (m *Manager) GenerateTitle(ctx context.Context, id, prompt string) error {
	s, err := m.must(id)
	if err != nil {
		return err
	}
	if err := m.ensureActive(ctx, s); err != nil {
		return err
	}
	return m.configureSession(ctx, s, true, nil, func() error {
		return m.deps.Engine.GenerateTitle(ctx, id, prompt)
	})
}

// SetMediaModels 保存本会话的媒体模型，并记住本次修改的用途；与其他配置共用版本、锁和状态广播。
func (m *Manager) SetMediaModels(ctx context.Context, id string, patch store.StatePatch, client Client, expectedRevision *uint64) (map[string]any, error) {
	s, err := m.must(id)
	if err != nil {
		return nil, err
	}
	var result map[string]any
	err = m.configureSession(ctx, s, true, expectedRevision, func() error {
		m.watch(s, client)
		m.mu.Lock()
		defer m.mu.Unlock()
		if err := m.writeState(s, patch, false); err != nil {
			return err
		}
		result = map[string]any{"mediaImageModelId": s.stored.MediaImageModelID, "mediaVideoModelId": s.stored.MediaVideoModelID}
		if expectedRevision != nil {
			result["_meta"] = map[string]any{"configurationRevision": s.stored.ConfigurationRevision}
		}
		if _, changed := patch["mediaImageModelId"]; changed {
			m.rememberMediaModel("image", s.stored.MediaImageModelID)
		}
		if _, changed := patch["mediaVideoModelId"]; changed {
			m.rememberMediaModel("video", s.stored.MediaVideoModelID)
		}
		return nil
	})
	return result, err
}
