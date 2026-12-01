// [INPUT]: 依赖显式专家选择、同会话引擎切换、资源目录和持久切换意图。
// [OUTPUT]: 按客户端展示语言原位双向切换专家，保持画布身份，串行输入和资源更新；旧专家不可用时临时恢复后切换，失败销毁恢复实例；中断提交按引擎身份读回，不因目录删除阻塞后续选择。
// 目标资源解析复用目录重试规则；确认切换到可用目标后清除旧专家的准备错误并启用目标必需 MCP。
// [POS]: 专家切换事务边界；画布属于任务，专家仅决定当前执行规则。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"context"
	"errors"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	resourcesync "github.com/chaitin/MonkeyAI/runtime/internal/sync"
)

const designExpertID = "monkeyai-design"

// recoverExpertSwitch is called with the configuration gate held. A lost RPC
// response never permits another switch or message until durable engine state
// identifies which side committed. No model turn is replayed here.
func (m *Manager) recoverExpertSwitch(ctx context.Context, s *LiveSession) error {
	m.mu.Lock()
	if err := m.checkSessionOpen(s); err != nil {
		m.mu.Unlock()
		return err
	}
	pending := s.stored.PendingExpertSwitch
	m.mu.Unlock()
	if pending == nil {
		return nil
	}
	state, err := m.deps.Engine.ExpertState(ctx, s.stored.ID)
	if err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := m.checkSessionOpen(s); err != nil {
		return err
	}
	patch := store.StatePatch{"pendingExpertSwitch": (*store.ExpertSwitchIntent)(nil)}
	if *state.ExpertID == pending.TargetID && *state.ResourceRevision == pending.ResourceRevision {
		patch["expertId"], patch["capabilities"] = pending.TargetID, pending.Capabilities
		patch["returnExpertId"] = pending.ReturnExpertID
		patch["taskConnectorOverrides"] = pending.TaskConnectorOverrides
		patch["resourceRevision"], patch["resourceIds"] = pending.ResourceRevision, pending.ResourceIDs
		patch["resourcePreferences"], patch["resourcePreferencesRevision"] = pending.Preferences, preferencesRevision(s)+1
	} else if *state.ExpertID != pending.PreviousID || *state.ResourceRevision >= pending.ResourceRevision {
		return errors.New("expert_switch_state_conflict")
	}
	if err := m.writeState(s, patch, false); err != nil {
		s.stored.PendingExpertSwitch = pending
		return err
	}
	expert, err := m.resources.library().Expert(s.stored.ExpertID)
	// 读回已确认提交结果，目录删除不能再把事务卡回未决状态。
	// 旧角色仍不可用时保留错误，用户可继续选择另一位专家。
	s.resourceError = ""
	if err != nil {
		s.resourceError = err.Error()
		if s.resourceExpert != nil && s.resourceExpert.ID == s.stored.ExpertID {
			expert = s.resourceExpert
		}
	} else if *state.ExpertID == pending.TargetID && s.skillPreparationError == resourcesync.ErrExpertUnavailable.Error() {
		s.skillPreparationError = ""
	}
	s.resourceExpert = expert
	s.resourceSignature = ""
	s.resourceSnapshot = nil
	m.resources.clearPending(s, true)
	if *state.ResourceRevision != pending.ResourceRevision {
		m.resources.library().Discard(s.stored.ID, pending.ResourceRevision)
	}
	return nil
}

func copyCapabilities(s *LiveSession) map[string]map[string]any {
	copy := s.stored.Clone()
	if copy.Capabilities == nil {
		return map[string]map[string]any{}
	}
	return *copy.Capabilities
}

// ensureDesignWorkspace attaches a persistent canvas once. Even if the expert
// subsequently fails to activate, the workspace remains available to coding.
func (m *Manager) ensureDesignWorkspace(ctx context.Context, s *LiveSession) error {
	m.mu.Lock()
	capabilities := copyCapabilities(s)
	design := capabilities["design"]
	if path, _ := design["localDesignPath"].(string); path != "" {
		m.mu.Unlock()
		return nil
	}
	view := viewOf(s)
	supportsImages := m.resources.deps.supportsImages(s)
	m.mu.Unlock()
	if m.deps.Capabilities == nil || !m.deps.Capabilities.Available("design") {
		return errors.New("design_capability_unavailable")
	}
	seed := map[string]any{"profile": "default", "templateRef": nil, "designSystemRef": nil, "mediaModelId": nil}
	scope := CapabilityScope{ID: view.ID, Cwd: view.Cwd, Capabilities: map[string]map[string]any{"design": seed}, NamedOnly: true}
	created, err := m.deps.Capabilities.Create(ctx, scope, view.Mode, supportsImages)
	if err != nil {
		return err
	}
	payload := created["design"]
	if path, _ := payload["localDesignPath"].(string); path == "" {
		return errors.New("design_workspace_init_failed")
	}
	payload["profile"] = "implementation"
	capabilities["design"] = payload
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.writeState(s, store.StatePatch{"capabilities": capabilities}, false)
}

func (m *Manager) SetExpert(ctx context.Context, id, target string, client Client, expectedRevision *uint64) (map[string]any, error) {
	return m.setExpert(ctx, id, target, client, expectedRevision, nil)
}

func (m *Manager) setExpert(ctx context.Context, id, target string, client Client, expectedRevision *uint64, handoff *expertHandoff) (map[string]any, error) {
	s, err := m.must(id)
	if err != nil {
		return nil, err
	}
	var result map[string]any
	err = m.configure(ctx, s, false, expectedRevision, handoff != nil, func() error {
		if handoff != nil && !handoff.valid() {
			return errors.New("专家交接已失效")
		}
		if err := m.deps.EnsureEngine(ctx); err != nil {
			return err
		}
		if !m.deps.Engine.Info().Has("session/switchExpert") || !m.deps.Engine.Info().Has("session/expert/status") {
			return errors.New("expert_switch_unavailable")
		}
		if err := m.recoverExpertSwitch(ctx, s); err != nil {
			return err
		}
		m.mu.Lock()
		var returnID *string
		if handoff != nil && handoff.mode == "task" {
			returnID = s.stored.ReturnExpertID
			if returnID == nil && target != s.stored.ExpertID {
				previous := s.stored.ExpertID
				returnID = &previous
			}
			if returnID != nil && *returnID == target {
				returnID = nil
			}
		}
		if s.stored.ExpertID == target && (returnID == nil) == (s.stored.ReturnExpertID == nil) {
			result = map[string]any{"expertId": target, "_meta": map[string]any{"configurationRevision": s.stored.ConfigurationRevision}}
			m.mu.Unlock()
			m.watch(s, client)
			return nil
		}
		s.expertSwitching = true
		resourceTask := s.resourceTask
		m.mu.Unlock()
		defer func() { m.mu.Lock(); s.expertSwitching = false; m.resources.notify(s); m.mu.Unlock() }()
		if resourceTask != nil {
			select {
			case <-resourceTask:
			case <-ctx.Done():
				return ctx.Err()
			}
		}
		m.mu.Lock()
		preferences := m.resources.preferences(s).Clone()
		// 先从用户自己的选择解析新角色，不能把上一位临时专家的依赖带过去。
		for key, explicitlyOff := range s.stored.TaskConnectorOverrides {
			if explicitlyOff {
				preferences.Enabled[key] = false
			} else {
				delete(preferences.Enabled, key)
			}
		}
		model, err := m.savedSessionConfig(s.stored.Model, s.stored.Thinking)
		active := isActive(s)
		m.mu.Unlock()
		if err != nil {
			return err
		}
		var expert *CompiledExpert
		var resolved *Resolved
		syncedCatalogs := false
		for {
			if ctx.Err() != nil {
				return context.Cause(ctx)
			}
			changed, err := m.resources.prepareSelected(ctx, preferences, target, nil)
			if err != nil {
				return err
			}
			if changed {
				m.resources.RefreshCatalogs()
			}
			expert, err = m.resources.library().Expert(target)
			if err != nil {
				return err
			}
			if err := m.resources.prepareExpertKnowledge(ctx, &preferences, expert); err != nil {
				return err
			}
			if len(preferences.RequiredKnowledgeIDs) > 0 {
				if err := m.resources.library().validateKnowledgeService(); err != nil {
					return err
				}
			}
			resolved, err = m.resources.library().ResolveConnectors(ctx, preferences, expert)
			if err == nil {
				break
			}
			if ctx.Err() != nil {
				return context.Cause(ctx)
			}
			if needsCatalogSync(err) && !syncedCatalogs && m.resources.deps.syncCatalogs != nil {
				syncedCatalogs = true
				m.resources.deps.syncCatalogs(ctx)
				continue
			}
			return err
		}
		if problem := m.resources.connectorProblem(resolved.Issues); problem != "" {
			return errors.New(problem)
		}
		if resolved.Problem != "" {
			return errors.New(resolved.Problem)
		}
		preferences.ConnectorBindings = resolved.Bindings
		var overrides map[string]bool
		if expert != nil {
			for _, dependency := range expert.Definition.Connectors {
				if dependency.Required {
					key := store.ConnectorEnabledKey(dependency.ConnectorID)
					if on, exists := preferences.Enabled[key]; returnID != nil && !on {
						if overrides == nil {
							overrides = make(map[string]bool)
						}
						overrides[key] = exists
					}
					preferences.Enabled[key] = true
				}
			}
		}
		if target == designExpertID {
			if err := m.ensureDesignWorkspace(ctx, s); err != nil {
				return err
			}
		}
		var recovered *engine.Session
		adopted := false
		if !active {
			m.mu.Lock()
			_, previousErr := m.resources.library().Expert(s.stored.ExpertID)
			m.mu.Unlock()
			if previousErr == nil {
				if _, err := m.resources.activate(ctx, s, model); err != nil {
					return err
				}
			} else {
				var cleanup func()
				recovered, cleanup, err = m.resumeUnavailableExpert(ctx, s, model)
				if err != nil {
					return err
				}
				defer func() {
					if !adopted {
						cleanupCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
						defer cancel()
						if err := m.deps.Engine.DestroySession(cleanupCtx, id); err != nil {
							m.log("expert switch recovery shutdown: " + err.Error())
						}
					}
					cleanup()
				}()
			}
		}
		m.mu.Lock()
		capabilities := copyCapabilities(s)
		if design := capabilities["design"]; design != nil {
			if path, _ := design["localDesignPath"].(string); path != "" {
				design["profile"] = "implementation"
				if target == designExpertID {
					design["profile"] = "default"
				}
			}
		}
		view := viewOf(s)
		view.Capabilities = capabilities
		view.taskExpert = returnID != nil
		cfg := m.resources.decorate(m.resources.library().Configuration(m.resources.nextRevision(s), m.resources.deps.apiKey(), expert, &preferences, resolved.Connectors), preferences, view.scope(), expert, m.deps.Clients.Language(client))
		if problem := m.resources.nameProblem(cfg, expert); problem != "" {
			m.mu.Unlock()
			return errors.New(problem)
		}
		if err := m.resources.library().Retain(id, cfg, expert); err != nil {
			m.mu.Unlock()
			return err
		}
		pending := &store.ExpertSwitchIntent{PreviousID: s.stored.ExpertID, TargetID: target, ReturnExpertID: returnID, TaskConnectorOverrides: overrides, ResourceRevision: cfg.Revision, ResourceIDs: m.resources.ids(cfg), Capabilities: capabilities, Preferences: preferences}
		if err := m.writeState(s, store.StatePatch{"pendingExpertSwitch": pending}, false); err != nil {
			s.stored.PendingExpertSwitch = nil
			m.mu.Unlock()
			m.resources.library().Discard(id, cfg.Revision)
			return err
		}
		s.resourceAttempt = cfg.Revision
		m.mu.Unlock()
		if m.deps.Capabilities != nil {
			if err := m.deps.Capabilities.Prepare(ctx, view, cfg, model.ModelConfig.SupportsImages != nil && *model.ModelConfig.SupportsImages); err != nil {
				recoverCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
				defer cancel()
				_ = m.recoverExpertSwitch(recoverCtx, s)
				return err
			}
		}
		snapshot, switchErr := m.deps.Engine.SwitchExpert(ctx, id, target, cfg, m.resources.preloadTools(cfg, view.scope()))
		// Read-back uses an independent bounded context: caller cancellation or a
		// lost response must not turn an unknown commit into a false rollback.
		recoverCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if err := m.recoverExpertSwitch(recoverCtx, s); err != nil {
			return err
		}
		m.mu.Lock()
		adopted = s.stored.ExpertID == target && s.stored.ResourceRevision != nil && *s.stored.ResourceRevision == cfg.Revision
		if adopted {
			if recovered != nil {
				setPhase(s, PhaseReady, m.log)
				s.capabilitySupportsImages = boolPtr(model.ModelConfig.SupportsImages != nil && *model.ModelConfig.SupportsImages)
				if err := m.writeState(s, store.StatePatch{"goal": recovered.Goal, "goalModeAvailable": recovered.GoalModeAvailable}, false); err != nil {
					m.mu.Unlock()
					return err
				}
			}
			s.resourceExpert = expert
			m.resources.sent(s, cfg)
			m.resources.rememberConnections(s, resolved)
			if snapshot != nil {
				m.resources.accept(s, snapshot)
			}
		}
		revision := s.stored.ConfigurationRevision
		m.mu.Unlock()
		if !adopted {
			if switchErr != nil {
				return switchErr
			}
			return errors.New("expert_switch_not_adopted")
		}
		if m.deps.Capabilities != nil {
			if err := m.deps.Capabilities.Commit(recoverCtx, view, cfg, model.ModelConfig.SupportsImages != nil && *model.ModelConfig.SupportsImages); err != nil {
				m.mu.Lock()
				s.resourceError = err.Error()
				m.mu.Unlock()
				return err
			}
		}
		m.watch(s, client)
		result = map[string]any{"expertId": target, "_meta": map[string]any{"configurationRevision": revision}}
		return nil
	})
	// Reapply access after a rollback as well. Pending commits stay blocked.
	m.mu.Lock()
	ready := s.stored.PendingExpertSwitch == nil
	m.mu.Unlock()
	if ready {
		m.resources.queue(context.Background(), s)
	}
	return result, err
}
