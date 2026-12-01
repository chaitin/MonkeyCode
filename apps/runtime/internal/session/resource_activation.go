// [INPUT]: 依赖引擎接口、资源快照和管理器状态锁。
// [OUTPUT]: 恢复时重传最新摘要生成偏好；激活会话、按客户端语言和当前定时工具归属合并热更新，保留长名称工具；专家切换期间暂停资源下发，资源引用保存失败时不下发，退出或关闭时回收资源任务。 恢复会话时同步真实目标快照并要求确认继续。
// [POS]: 资源到引擎的生命周期边界。关闭或被替换的实例不能进入激活阶段。关闭时撤销交付与知识库会话凭据。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"context"
	"errors"
	"fmt"
	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

// activate 在引擎里恢复会话实例；并发调用共享同一次。调用时不持锁。
func (r *Resources) activate(ctx context.Context, s *LiveSession, configuration *Configuration) (*engine.Session, error) {
	r.deps.lock()
	if s.activating != nil {
		pending := s.activating
		r.deps.unlock()
		<-pending.done
		return pending.result, pending.err
	}
	pending := &activation{done: make(chan struct{})}
	s.activating = pending
	r.deps.unlock()
	result, err := r.activateSession(ctx, s, configuration)
	r.deps.lock()
	pending.result, pending.err = result, err
	if s.activating == pending {
		s.activating = nil
	}
	r.deps.unlock()
	close(pending.done)
	return result, err
}

func (r *Resources) activateSession(ctx context.Context, s *LiveSession, configuration *Configuration) (*engine.Session, error) {
	if r.deps.closing() {
		return nil, errors.New("Runtime is shutting down")
	}
	r.deps.lock()
	if !r.deps.current(s) || s.phase == PhaseClosing {
		r.deps.unlock()
		return nil, errors.New("Session closed during activation")
	}
	setPhase(s, PhaseActivating, r.deps.log)
	r.deps.unlock()
	result, err := r.activateInEngine(ctx, s, configuration)
	r.deps.lock()
	if s.phase == PhaseActivating {
		setPhase(s, PhaseCreated, r.deps.log)
	}
	r.deps.unlock()
	return result, err
}

func (r *Resources) activateInEngine(ctx context.Context, s *LiveSession, configuration *Configuration) (*engine.Session, error) {
	r.deps.lock()
	// 会话 id 在锁内取一次，整个函数都用它：下面几次放锁去调引擎、能力，会话记录可能正被别的请求（取消、改状态）改写
	id := s.stored.ID
	// 先认专家再读选择：读选择时要用专家依赖的连接器 ID 迁移旧版的选择
	expert, err := r.library().Expert(s.stored.ExpertID)
	if err != nil {
		r.deps.unlock()
		return nil, err
	}
	s.resourceExpert = expert
	preferences := r.preferences(s)
	baseRevision := int64(0)
	if s.stored.ResourceRevision != nil {
		baseRevision = *s.stored.ResourceRevision
	}
	if err := r.library().Retain(id, r.library().Configuration(baseRevision+1, r.deps.apiKey(), expert, &preferences, nil), expert); err != nil {
		r.deps.unlock()
		r.library().Release(id)
		return nil, err
	}
	catalog := r.library().CurrentRevision()
	r.deps.unlock()
	resolved, err := r.library().ResolveConnectors(ctx, preferences, expert)
	if err != nil && needsCatalogSync(err) && r.deps.syncCatalogs != nil {
		// 目录过期或凭证失效：同步后按新目录再试一次，别急着把会话标成连接不可用
		r.deps.log(fmt.Sprintf("session %s: connector resolution rejected by the server (%v); syncing catalogs before retrying", id, err))
		r.deps.syncCatalogs(ctx)
		r.deps.lock()
		if r.deps.closing() || !r.deps.current(s) {
			r.deps.unlock()
			r.library().Release(id)
			return nil, errors.New("Session closed during activation")
		}
		if expert, err = r.library().Expert(s.stored.ExpertID); err != nil {
			r.deps.unlock()
			r.library().Release(id)
			return nil, err
		}
		s.resourceExpert = expert
		preferences = r.preferences(s)
		if err := r.library().Retain(id, r.library().Configuration(baseRevision+1, r.deps.apiKey(), expert, &preferences, nil), expert); err != nil {
			r.deps.unlock()
			r.library().Release(id)
			return nil, err
		}
		catalog = r.library().CurrentRevision()
		r.deps.unlock()
		resolved, err = r.library().ResolveConnectors(ctx, preferences, expert)
	}
	if err != nil {
		r.library().Release(id)
		r.deps.log(fmt.Sprintf("session %s: connector resolution failed: %v", id, err))
		unauthorized := r.library().UnauthorizedBindings(preferences)
		r.deps.lock()
		s.connectorError = connectorResolutionMessage(err, unauthorized)
		s.connectorIssues = []map[string]any{{"code": "resolution_failed", "blocking": true}}
		s.hasConnectors = true
		r.notify(s)
		r.deps.unlock()
		return nil, errors.New(s.connectorError)
	}
	r.deps.lock()
	if r.deps.closing() || !r.deps.current(s) {
		r.deps.unlock()
		r.library().Release(id)
		return nil, errors.New("Session closed during activation")
	}
	r.rememberConnections(s, resolved)
	if s.connectorError != "" {
		problem := s.connectorError
		r.deps.unlock()
		r.library().Release(id)
		return nil, errors.New(problem)
	}
	baseRevision = 0
	if s.stored.ResourceRevision != nil {
		baseRevision = *s.stored.ResourceRevision
	}
	resourceConfig := r.decorate(r.library().Configuration(baseRevision+1, r.deps.apiKey(), expert, &preferences, resolved.Connectors), preferences, ScopeOf(s), expert, r.language(id))
	if problem := r.nameProblem(resourceConfig, expert); problem != "" {
		s.connectorError = problem
		r.notify(s)
		r.deps.unlock()
		r.library().Release(id)
		return nil, errors.New(problem)
	}
	r.instanceSeq++
	instance := r.instanceSeq
	s.resourceInstance = instance
	s.resourceSnapshot = nil
	// 激活按 meta 里已生效的 revision 起算，之前那个引擎实例上发过的尝试不再计入
	s.resourceAttempt = 0
	r.clearPending(s, false)
	if err := r.library().Retain(id, resourceConfig, expert); err != nil {
		r.deps.unlock()
		r.library().Release(id)
		return nil, err
	}
	view := viewOf(s)
	supportsImages := configuration.ModelConfig.SupportsImages != nil && *configuration.ModelConfig.SupportsImages
	params := engine.CreateSessionParams{ToolUseSummaries: boolPtr(r.deps.local.DisplayPreferences().ToolUseSummaries), GoalMode: true, Cwd: s.stored.Cwd, Resume: id, PermissionMode: s.stored.Mode, Model: configuration.Model, ModelConfig: configuration.ModelConfig, ExpertID: s.stored.ExpertID, ResourceConfig: resourceConfig, PreloadTools: r.preloadTools(resourceConfig, view.scope())}
	r.deps.unlock()
	if r.deps.capabilities != nil {
		if err := r.deps.capabilities.Prepare(ctx, view, resourceConfig, supportsImages); err != nil {
			r.library().Release(id)
			return nil, err
		}
	}
	created, err := r.deps.engine.CreateSession(ctx, params)
	if err != nil && engine.IsStrayInstance(err) {
		// 引擎里有一个运行时不知道的实例。运行时的记录才是权威：销毁它重来
		r.deps.log("session " + id + ": engine holds an instance the runtime does not track; destroying it before resuming")
		_ = r.deps.engine.DestroySession(ctx, id)
		created, err = r.deps.engine.CreateSession(ctx, params)
	}
	if err != nil {
		r.library().Release(id)
		return nil, err
	}
	r.deps.lock()
	if r.deps.closing() || !r.deps.current(s) || s.resourceInstance != instance {
		r.deps.unlock()
		_ = r.deps.engine.DestroySession(ctx, created.SessionID)
		r.library().Release(id)
		return nil, errors.New("Session closed during activation")
	}
	setPhase(s, PhaseReady, r.deps.log)
	s.capabilitySupportsImages = boolPtr(configuration.ModelConfig.SupportsImages != nil && *configuration.ModelConfig.SupportsImages)
	s.resourceExpert = expert
	s.resourceError = ""
	r.sent(s, resourceConfig)
	patch := store.StatePatch{"goal": created.Goal, "goalModeAvailable": created.GoalModeAvailable, "resourceRevision": resourceConfig.Revision, "resourceIds": r.ids(resourceConfig)}
	if created.ExpertID != "" {
		patch["expertId"] = created.ExpertID
	}
	r.deps.writeState(s, patch)
	if created.Resources != nil {
		r.accept(s, created.Resources)
	}
	blocking := false
	for _, issue := range resolved.Issues {
		if b, _ := issue["blocking"].(bool); b {
			blocking = true
		}
	}
	if !blocking {
		bound := preferences.Clone()
		bound.ConnectorBindings = resolved.Bindings
		r.mu.Lock()
		r.resolvedFor[s] = &resolvedEntry{key: r.resolutionKey(bound, expert, catalog), resolved: resolved}
		r.mu.Unlock()
	}
	view = viewOf(s)
	r.deps.unlock()
	if r.deps.capabilities != nil {
		if err := r.deps.capabilities.Commit(ctx, view, resourceConfig, supportsImages); err != nil {
			r.library().Release(id)
			return nil, err
		}
	}
	r.queue(ctx, s)
	r.deps.lock()
	defer r.deps.unlock()
	if r.deps.closing() || !r.deps.current(s) || s.resourceInstance != instance {
		r.library().Release(id)
		return nil, errors.New("Session closed during activation")
	}
	return created, nil
}

// ---------- 热更新 ----------

// queue 把当前选择同步给引擎；同一会话串行，请求期间的改动会再跑一轮。调用时不持锁；返回时本轮已结束。
func (r *Resources) queue(ctx context.Context, s *LiveSession) {
	r.deps.lock()
	instance := s.resourceInstance
	current := func() bool {
		return !r.deps.closing() && !s.expertSwitching && s.stored.PendingExpertSwitch == nil && isActive(s) && s.resourceInstance == instance && r.deps.current(s)
	}
	if !current() {
		r.deps.unlock()
		return
	}
	// 在管理器锁外读取会话的 cron.json。旧提醒结束后，本轮即可换用设备工具。
	scope := ScopeOf(s)
	r.deps.unlock()
	server := r.scheduleServer(scope)
	r.deps.lock()
	if !current() {
		r.deps.unlock()
		return
	}
	currentScope := ScopeOf(s)
	if scope.unattended != currentScope.unattended || scope.adaptive != currentScope.adaptive {
		server = r.scheduleServer(currentScope)
	}
	stamp := r.configurationStamp(s, server != nil)
	r.mu.Lock()
	applied := r.applied[s]
	r.mu.Unlock()
	if s.resourceTask == nil && s.resourcePending == nil && s.resourceError == "" && s.connectorError == "" && r.ruleProblem(s) == "" && applied == stamp {
		r.deps.unlock()
		return
	}
	s.resourceWanted = true
	if s.resourceTask != nil {
		task := s.resourceTask
		r.deps.unlock()
		<-task
		return
	}
	task := make(chan struct{})
	s.resourceTask = task
	retryRules := r.ruleProblem(s) != ""
	r.notify(s)
	r.deps.unlock()
	syncedCatalogs := false
	defer func() {
		r.deps.lock()
		if s.resourceTask == task {
			s.resourceTask = nil
		}
		applied := current() && s.resourceError == "" && s.connectorError == "" && stamp == r.configurationStamp(s, server != nil)
		r.mu.Lock()
		if applied {
			r.applied[s] = stamp
		} else {
			delete(r.applied, s)
		}
		r.mu.Unlock()
		r.notify(s)
		r.deps.unlock()
		close(task)
	}()
	for {
		r.deps.lock()
		if !(s.resourceWanted && current()) {
			r.deps.unlock()
			return
		}
		s.resourceWanted = false
		if r.deps.capabilities != nil {
			r.deps.unlock()
			r.deps.capabilities.Ready(ctx)
			r.deps.lock()
			if !current() {
				r.deps.unlock()
				return
			}
		}
		// 失败后保留的请求只在选择与目录都没动过时原样重试；用户改了开关就必须作废
		if s.resourcePending != nil && s.resourcePendingStamp != nil {
			server = r.scheduleServer(ScopeOf(s))
			if *s.resourcePendingStamp != r.pendingStamp(s, server != nil) {
				r.clearPending(s, true)
			}
		}
		config := s.resourcePending
		var resolvedConnectors []map[string]any
		if config == nil {
			preferences := r.preferences(s).Clone()
			version := preferencesRevision(s)
			catalogVersion := r.library().CurrentRevision()
			key := r.resolutionKey(preferences, s.resourceExpert, catalogVersion)
			r.mu.Lock()
			reusable := r.resolvedFor[s]
			r.mu.Unlock()
			expert := s.resourceExpert
			r.deps.unlock()
			var resolved *Resolved
			if reusable != nil && reusable.key == key {
				resolved = reusable.resolved
			} else {
				var err error
				resolved, err = r.library().ResolveConnectors(ctx, preferences, expert)
				if err != nil {
					r.deps.log(fmt.Sprintf("session %s: connector resolution failed: %v", s.stored.ID, err))
					r.mu.Lock()
					delete(r.resolvedFor, s)
					r.mu.Unlock()
					if needsCatalogSync(err) && !syncedCatalogs && r.deps.syncCatalogs != nil {
						// 目录过期或凭证失效：同步一次后按新目录重新解析；只同步一次，免得服务端持续拒绝时空转
						syncedCatalogs = true
						r.deps.syncCatalogs(ctx)
						r.deps.lock()
						if current() {
							s.resourceWanted = true
						}
						r.deps.unlock()
						continue
					}
					resolved = &Resolved{Connectors: []map[string]any{}, Issues: []map[string]any{{"code": "resolution_failed", "blocking": true}}, Bindings: preferences.ConnectorBindings, Problem: connectorResolutionMessage(err, r.library().UnauthorizedBindings(preferences))}
				} else {
					blocking := false
					for _, issue := range resolved.Issues {
						if b, _ := issue["blocking"].(bool); b {
							blocking = true
						}
					}
					r.mu.Lock()
					if blocking {
						delete(r.resolvedFor, s)
					} else {
						r.resolvedFor[s] = &resolvedEntry{key: key, resolved: resolved}
					}
					r.mu.Unlock()
				}
			}
			r.deps.lock()
			if !current() {
				r.deps.unlock()
				return
			}
			if version != preferencesRevision(s) || catalogVersion != r.library().CurrentRevision() {
				s.resourceWanted = true
				r.deps.unlock()
				continue
			}
			r.rememberConnections(s, resolved)
			prefs := r.preferences(s)
			server = r.scheduleServer(ScopeOf(s))
			config = r.decorateWithSchedule(r.library().Configuration(r.nextRevision(s), r.deps.apiKey(), s.resourceExpert, &prefs, resolved.Connectors), prefs, ScopeOf(s), s.resourceExpert, r.language(s.stored.ID), server)
			// 专家必需的连接器一个工具都下发不了：照常下发（服务已停用），拦住发送并说明原因
			if problem := r.nameProblem(config, s.resourceExpert); problem != "" && s.connectorError == "" {
				s.connectorError = problem
			}
			resolvedConnectors = resolved.Connectors
		}
		_ = resolvedConnectors
		signature := fingerprint(config)
		if signature == s.resourceSignature && s.resourceError == "" && !retryRules {
			if r.deps.capabilities == nil {
				r.deps.unlock()
				continue
			}
			view := viewOf(s)
			supportsImages := r.deps.supportsImages(s)
			r.deps.unlock()
			if err := r.deps.capabilities.Commit(ctx, view, config, supportsImages); err != nil {
				r.deps.lock()
				if current() {
					s.resourceError = err.Error()
				}
				r.deps.unlock()
			}
			continue
		}
		retryRules = false
		s.resourcePending = config
		stampNow := r.pendingStamp(s, server != nil)
		s.resourcePendingStamp = &stampNow
		if config.Revision > s.resourceAttempt {
			s.resourceAttempt = config.Revision
		}
		if err := r.library().Retain(s.stored.ID, config, s.resourceExpert); err != nil {
			s.resourceError = err.Error()
			r.deps.unlock()
			return
		}
		view := viewOf(s)
		supportsImages := r.deps.supportsImages(s)
		r.deps.unlock()
		var err error
		if r.deps.capabilities != nil {
			err = r.deps.capabilities.Prepare(ctx, view, config, supportsImages)
		}
		if err == nil {
			err = r.deps.engine.UpdateResources(ctx, s.stored.ID, config)
		}
		if err == nil {
			r.deps.lock()
			if !current() {
				r.deps.unlock()
				return
			}
			if r.deps.capabilities != nil {
				r.deps.unlock()
				err = r.deps.capabilities.Commit(ctx, view, config, supportsImages)
				r.deps.lock()
				if !current() {
					r.deps.unlock()
					return
				}
			}
			if err == nil {
				r.accepted(s, config)
				s.resourceWanted = true // 复查请求在途期间的改动
				r.deps.unlock()
				snapshot, listErr := r.deps.engine.ListResources(ctx, s.stored.ID)
				r.deps.lock()
				if listErr == nil {
					r.accept(s, snapshot)
				}
				r.deps.unlock()
				continue
			}
			r.deps.unlock()
		}
		r.deps.lock()
		if !current() {
			r.deps.unlock()
			return
		}
		s.resourceError = err.Error()
		pending := s.resourcePending
		r.deps.unlock()
		if pending == nil {
			continue
		}
		snapshot, listErr := r.deps.engine.ListResources(ctx, s.stored.ID)
		r.deps.lock()
		if !current() {
			r.deps.unlock()
			return
		}
		if listErr == nil {
			if snapshot.Revision == pending.Revision {
				if r.deps.capabilities != nil {
					view := viewOf(s)
					supportsImages := r.deps.supportsImages(s)
					r.deps.unlock()
					commitErr := r.deps.capabilities.Commit(ctx, view, pending, supportsImages)
					r.deps.lock()
					if !current() {
						r.deps.unlock()
						return
					}
					if commitErr != nil {
						// 保留原样的请求，下一轮幂等重试
						r.deps.unlock()
						continue
					}
				}
				r.accepted(s, pending)
				s.resourceWanted = true
			} else {
				var rpcErr *engine.RPCError
				if errors.As(err, &rpcErr) && rpcErr.Code == -32602 {
					r.clearPending(s, true)
				}
			}
			r.accept(s, snapshot)
		}
		r.deps.unlock()
	}
}

// ---------- 生命周期钩子（锁内） ----------

func (r *Resources) onEngineExit(s *LiveSession) {
	r.mu.Lock()
	delete(r.applied, s)
	delete(r.resolvedFor, s)
	r.mu.Unlock()
	r.instanceSeq++
	s.resourceInstance = r.instanceSeq
	s.resourceSnapshot = nil
	s.resourceSignature = ""
	s.serverKeys = nil
	s.serverKeysRevision = 0
	s.toolNameIssues = nil
	s.resourceAttempt = 0
	r.clearPending(s, false)
	r.library().Release(s.stored.ID)
	r.notify(s)
}

func (r *Resources) onClosing(s *LiveSession) {
	if r.deps.knowledge != nil {
		r.deps.knowledge.Forget(s.stored.ID)
	}
	r.mu.Lock()
	delete(r.applied, s)
	delete(r.resolvedFor, s)
	r.mu.Unlock()
	r.instanceSeq++
	s.resourceInstance = r.instanceSeq
}

func (r *Resources) onClosed(s *LiveSession) {
	s.resourceSnapshot = nil
	s.resourceError = ""
	r.notify(s)
	if s.activating == nil {
		r.library().Release(s.stored.ID)
	}
}

// refreshState：引擎里的会话实例已确认存在时补查一次实际状态。调用时不持锁。
func (r *Resources) refreshState(ctx context.Context, s *LiveSession) (map[string]any, error) {
	r.deps.lock()
	active := isActive(s)
	failed := s.skillPreparationError != ""
	r.deps.unlock()
	if failed {
		if err := r.prepareSkills(ctx, s); err == nil {
			r.queue(ctx, s)
		}
	}
	if active {
		snapshot, err := r.deps.engine.ListResources(ctx, s.stored.ID)
		r.deps.lock()
		if err == nil {
			r.accept(s, snapshot)
		}
		state := r.state(s)
		r.deps.unlock()
		return state, nil
	}
	r.deps.lock()
	defer r.deps.unlock()
	return r.state(s), nil
}
