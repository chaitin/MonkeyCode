// [INPUT]: 依赖资源目录、Library 解析、知识库权限校验、共享的目录重试与错误提示规则、技能包和会话准备期限。
// [OUTPUT]: 准备专家、技能与资源配置，不按工具名长度过滤；新建重试固定默认选择并按最新目录校验，目录过期、凭证失效或授权方式不再支持绑定时同步一次，持续凭证失效时点名连接器；维护会话采用结果。
// [POS]: 创建与输入准备的资源阶段；默认库失效时跳过，显式选库严格校验，为后续引擎激活提供配置。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"context"
	"errors"
	"fmt"
	"github.com/chaitin/MonkeyAI/runtime/internal/controlplane"
	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	resourcesync "github.com/chaitin/MonkeyAI/runtime/internal/sync"
	"github.com/google/uuid"
	"strings"
	"sync"
	"time"
)

// prepareNew 在管理器锁外调用：确定专家、初始选择并解析连接，登记一份准备期引用（成功后由调用方释放）。
// 目录过期、凭证失效或不支持绑定时同步一次，保留本次默认选择并按新目录重新准备。每次失败都释放本次准备引用。
func (r *Resources) prepareNew(ctx context.Context, expertID string, changes []store.PreferenceChange, hasChanges bool, deadline time.Time) (*Prepared, error) {
	if r.deps.capabilities != nil {
		r.deps.capabilities.Ready(ctx)
	}
	defaults := r.deps.local.ResourcePreferences()
	syncedCatalogs := false
	for {
		prepared, err := r.bounded(ctx, deadline, func(ctx context.Context) (*Prepared, error) {
			return r.prepare(ctx, expertID, changes, hasChanges, defaults)
		})
		if err != nil {
			return nil, err
		}
		resolved, err := r.resolvePrepared(ctx, prepared)
		if err == nil {
			return resolved, nil
		}
		r.library().Release(prepared.PreparationID)
		if ctx.Err() != nil {
			return nil, context.Cause(ctx)
		}
		if needsCatalogSync(err) && !syncedCatalogs && r.deps.syncCatalogs != nil {
			syncedCatalogs = true
			r.deps.syncCatalogs(ctx)
			continue
		}
		if status, stale := staleCatalog(err); stale {
			return nil, fmt.Errorf("所选资源已在服务端删除或变更（HTTP %d），请重新选择专家、技能、规则或工具凭证后再试", status)
		}
		if controlplane.IsStatus(err, 403) {
			return nil, errors.New(connectorResolutionMessage(err, r.library().UnauthorizedBindings(prepared.Preferences)))
		}
		return nil, err
	}
}

// bounded：新建会话的准备没有调用方可取消，下载进度续期空闲计时，另有总截止时间，超时即中止下载等待。
func (r *Resources) bounded(parent context.Context, deadline time.Time, run func(ctx context.Context) (*Prepared, error)) (*Prepared, error) {
	ctx, cancel := context.WithCancelCause(parent)
	defer cancel(nil)
	timeout := errors.New("资源准备超时，请检查网络后重试")
	expire := func() { cancel(timeout) }
	idle := time.AfterFunc(preparationIdle, expire)
	remaining := time.Until(deadline)
	if remaining < 0 {
		remaining = 0
	}
	total := time.AfterFunc(remaining, expire)
	var unsubscribe func()
	if r.deps.resources != nil {
		unsubscribe = r.deps.resources.Packages().Subscribe(func(resourcesync.PackagesChanged) { idle.Reset(preparationIdle) })
	}
	defer func() {
		idle.Stop()
		total.Stop()
		if unsubscribe != nil {
			unsubscribe()
		}
	}()
	prepared, err := run(ctx)
	if err != nil && ctx.Err() != nil {
		return nil, context.Cause(ctx)
	}
	return prepared, err
}

// prepareExpert：新建前确认服务端专家（选模型需要它的清单），与 prepareNew 共用同一个截止时间。
func (r *Resources) prepareExpert(ctx context.Context, expertID string, deadline time.Time) error {
	if r.deps.resources == nil {
		return nil
	}
	_, err := r.bounded(ctx, deadline, func(ctx context.Context) (*Prepared, error) { return nil, r.deps.resources.EnsureExpert(ctx, expertID) })
	return err
}

// serverExpertModel 是服务端专家清单里的默认模型；没有时为空。
func (r *Resources) serverExpertModel(expertID string) string {
	if r.deps.resources == nil {
		return ""
	}
	for _, expert := range r.deps.resources.ServerExperts() {
		if expert.ID == expertID && expert.Manifest != nil && expert.Manifest.DefaultModelID != nil {
			return *expert.Manifest.DefaultModelID
		}
	}
	return ""
}

// isServerExpert 判断专家是不是账号目录里的。
func (r *Resources) isServerExpert(expertID string) bool {
	if r.deps.resources == nil {
		return false
	}
	for _, expert := range r.deps.resources.ServerExperts() {
		if expert.ID == expertID {
			return true
		}
	}
	return false
}

func hasRemoteSkill(id string) bool { return strings.HasPrefix(id, "skill/server/") }

func (r *Resources) prepare(ctx context.Context, expertID string, changes []store.PreferenceChange, hasChanges bool, defaults store.ResourcePreferences) (*Prepared, error) {
	source := r.deps.resources
	needsSkills := false
	for id, enabled := range defaults.Enabled {
		if enabled && hasRemoteSkill(id) {
			needsSkills = true
		}
	}
	for _, change := range changes {
		if change.Kind == "resource" && change.Enabled != nil && *change.Enabled && hasRemoteSkill(change.ID) {
			needsSkills = true
		}
		if change.Kind == "skill_selection" {
			for _, id := range change.IDs {
				if hasRemoteSkill(id) {
					needsSkills = true
				}
			}
		}
	}
	if needsSkills && source != nil && !source.Ready("skills") {
		source.Refresh(ctx, "skills")
	}
	if ctx.Err() != nil {
		return nil, context.Cause(ctx)
	}
	expertDefaults := r.library().capturePreferences(nil, defaults)
	expertDefaults.Enabled = map[string]bool{}
	if changed, err := r.prepareSelected(ctx, expertDefaults, expertID, nil); err != nil {
		return nil, err
	} else if changed {
		r.RefreshCatalogs()
	}
	expert, err := r.library().Expert(expertID)
	if err != nil {
		return nil, err
	}
	preferences := r.library().capturePreferences(expert, defaults)
	// 新对话默认启用的技能可能已被删除或取消分享；设置页已看不到它，无法再关掉，这里跳过而不是让新建失败
	if source != nil && source.Ready("skills") {
		visible := map[string]bool{}
		for _, skill := range source.ServerSkills() {
			visible["skill/server/"+skill.ID] = true
		}
		for id := range preferences.Enabled {
			if hasRemoteSkill(id) && !visible[id] {
				delete(preferences.Enabled, id)
				r.deps.log("[session/new] skip unavailable default skill " + id)
			}
		}
	}
	explicitKnowledge := false
	if hasChanges {
		if len(changes) > 1000 {
			return nil, invalidParams("invalid_resource_choices")
		}
		for _, change := range changes {
			explicitKnowledge = explicitKnowledge || change.Kind == "knowledge_selection"
			next, err := store.ChangeResourcePreferences(preferences, change)
			if err != nil {
				return nil, err
			}
			preferences = next
			if err := r.library().ValidateChange(change, expert); err != nil {
				return nil, err
			}
		}
	}
	if err := r.validateKnowledgeSelection(ctx, &preferences, explicitKnowledge); err != nil {
		return nil, err
	}
	if err := setExpertKnowledge(&preferences, expert); err != nil {
		return nil, err
	}
	if len(preferences.RequiredKnowledgeIDs) > 0 {
		if err := r.validateKnowledgeSelection(ctx, &preferences, true); err != nil {
			return nil, err
		}
	}
	if len(preferences.KnowledgeBaseIDs) > 0 {
		if source != nil && !source.Ready("connectors") {
			source.Refresh(ctx, "connectors")
		}
		if err := r.library().validateKnowledgeService(); err != nil {
			return nil, err
		}
	}
	if changed, err := r.prepareSelected(ctx, preferences, expertID, nil); err != nil {
		return nil, err
	} else if changed {
		r.RefreshCatalogs()
	}
	preparationID := "create-" + uuid.NewString()
	if err := r.library().Retain(preparationID, r.library().Configuration(1, r.deps.apiKey(), expert, &preferences, nil), expert); err != nil {
		return nil, err
	}
	return &Prepared{Expert: expert, Preferences: preferences, PreparationID: preparationID}, nil
}

// skillPreparationFailure 是某个技能准备失败的原因；界面按技能展示。
type skillPreparationFailure struct {
	resourceID string
	name       string
	cause      error
	removed    bool
	expert     string
}

func (e *skillPreparationFailure) Error() string {
	if e.expert != "" {
		return fmt.Sprintf("专家「%s」依赖的技能「%s」暂时无法加载：%s", e.expert, e.name, e.cause.Error())
	}
	return fmt.Sprintf("技能「%s」暂时无法加载：%s", e.name, e.cause.Error())
}

// prepareSelected 准备选择里的服务端技能与专家依赖；返回编目是否要刷新。
func (r *Resources) prepareSelected(ctx context.Context, preferences store.ResourcePreferences, expertID string, onProgress func()) (bool, error) {
	source := r.deps.resources
	if source == nil {
		return false, nil
	}
	changed := false
	type previousSkill struct {
		path, version string
		enabled       bool
	}
	previous := map[string]previousSkill{}
	for _, skill := range r.library().Snapshot().Skills {
		previous[skill.ID] = previousSkill{path: skill.Path, version: skill.Version, enabled: skill.Enabled}
	}
	if ctx.Err() != nil {
		return false, context.Cause(ctx)
	}
	selected := map[string]bool{}
	var order []string
	for _, id := range sortedKeys(preferences.Enabled) {
		if preferences.Enabled[id] && hasRemoteSkill(id) {
			skillID := strings.TrimPrefix(id, "skill/server/")
			if !selected[skillID] {
				selected[skillID] = true
				order = append(order, skillID)
			}
		}
	}
	if onProgress != nil {
		type progressEntry struct {
			bytes int64
			phase int
		}
		progress := map[string]progressEntry{}
		var progressMu sync.Mutex
		unsubscribe := source.Packages().Subscribe(func(notification resourcesync.PackagesChanged) {
			var dependencies []resourcesync.AgentSkill
			if expertID != "" {
				for _, expert := range source.ServerExperts() {
					if expert.ID == expertID && expert.Manifest != nil {
						dependencies = expert.Manifest.Skills
					}
				}
			}
			progressMu.Lock()
			defer progressMu.Unlock()
			for _, item := range notification.Items {
				id := strings.TrimPrefix(item.ResourceID, "skill/server/")
				relevant := false
				if hasRemoteSkill(item.ResourceID) {
					relevant = selected[id]
					for _, skill := range dependencies {
						if skill.ID == id {
							relevant = true
						}
					}
				}
				if expertID != "" && strings.HasPrefix(item.ResourceID, "expert/"+expertID+"/") {
					relevant = true
				}
				if !relevant {
					continue
				}
				key := item.ResourceID + "/" + item.PackageVersion
				old := progress[key]
				bytes := old.bytes
				if item.DownloadedBytes != nil && *item.DownloadedBytes > bytes {
					bytes = *item.DownloadedBytes
				}
				phase := old.phase
				switch item.Status {
				case "ready":
					if phase < 2 {
						phase = 2
					}
				case "verifying":
					if phase < 1 {
						phase = 1
					}
				}
				progress[key] = progressEntry{bytes: bytes, phase: phase}
				if bytes > old.bytes || phase > old.phase {
					onProgress()
				}
			}
		})
		defer unsubscribe()
	}
	if len(selected) > 0 && !source.Ready("skills") {
		source.Refresh(ctx, "skills")
		if ctx.Err() != nil {
			return false, context.Cause(ctx)
		}
		if !source.Ready("skills") {
			return false, errors.New("skills_directory_unavailable")
		}
		if onProgress != nil {
			onProgress()
		}
	}
	expertDependencies := map[string]string{}
	if expertID != "" {
		var local *ExpertDefinition
		localExperts, _ := LocalExperts(r.deps.profileDir)
		for i := range localExperts {
			if localExperts[i].ID == expertID {
				local = &localExperts[i]
			}
		}
		if local != nil {
			for _, id := range local.SkillIDs {
				if !hasRemoteSkill(id) {
					continue
				}
				skillID := strings.TrimPrefix(id, "skill/server/")
				if !selected[skillID] {
					expertDependencies[skillID] = local.Name
					selected[skillID] = true
					order = append(order, skillID)
				}
			}
		} else if !r.library().IsCapabilityExpert(expertID) {
			compiled := false
			for _, expert := range r.library().Snapshot().Experts {
				if expert.ID == expertID && expert.Enabled && expert.Error == "" {
					compiled = true
				}
			}
			changed = !source.ExpertPrepared(expertID) || !compiled
			if err := source.EnsureExpert(ctx, expertID); err != nil {
				return false, err
			}
		}
	}
	failures := make([]error, len(order))
	var wg sync.WaitGroup
	for index, id := range order {
		wg.Add(1)
		go func(index int, id string) {
			defer wg.Done()
			if err := source.EnsureSkill(ctx, id, 1); err != nil {
				if ctx.Err() != nil {
					failures[index] = context.Cause(ctx)
					return
				}
				// 历史选择可能不在内存目录里；EnsureSkill 失败前会刷新目录，名字要在这之后才查得到
				name := source.SkillName(id)
				if name == "" && expertID != "" {
					name = r.library().ExpertSkillName(expertID, "skill/server/"+id)
				}
				if name == "" {
					name = id
				}
				failures[index] = &skillPreparationFailure{resourceID: "skill/server/" + id, name: name, cause: err, removed: source.SkillsConfirmed() && !source.SkillListed(id), expert: expertDependencies[id]}
			}
		}(index, id)
	}
	wg.Wait()
	for _, err := range failures {
		if err != nil {
			return false, err
		}
	}
	if ctx.Err() != nil {
		return false, context.Cause(ctx)
	}
	for _, skill := range source.ServerSkills() {
		if !selected[skill.ID] {
			continue
		}
		old, had := previous["skill/server/"+skill.ID]
		if !had || !old.enabled || skill.PackageDir == nil || old.path != *skill.PackageDir || old.version != skill.Version {
			changed = true
		}
	}
	return changed, nil
}

func (r *Resources) resolvePrepared(ctx context.Context, prepared *Prepared) (*Prepared, error) {
	catalog := r.library().CurrentRevision()
	resolved, err := r.library().ResolveConnectors(ctx, prepared.Preferences, prepared.Expert)
	if err != nil {
		return nil, err
	}
	if problem := r.connectorProblem(resolved.Issues); problem != "" {
		return nil, errors.New(problem)
	}
	bound := prepared.Preferences.Clone()
	bound.ConnectorBindings = resolved.Bindings
	resolution := r.resolutionKey(bound, prepared.Expert, catalog)
	if r.deps.capabilities != nil {
		r.deps.capabilities.Ready(ctx)
	}
	// 能力在会话拿到 ID 和工作目录之后再装（NewSession），这里只是账号资源
	config := r.library().Configuration(1, r.deps.apiKey(), prepared.Expert, &bound, resolved.Connectors)
	if problem := r.nameProblem(config, prepared.Expert); problem != "" {
		return nil, errors.New(problem)
	}
	if err := r.library().Retain(prepared.PreparationID, config, prepared.Expert); err != nil {
		return nil, err
	}
	return &Prepared{Expert: prepared.Expert, Preferences: bound, PreparationID: prepared.PreparationID, Resolved: resolved, Config: config, Resolution: resolution}, nil
}

// adopt：创建入口已持久保存资源引用；登记会话资源字段并接收首个快照（锁内）。
// adopt 让新建的会话接手准备好的资源；config 是装了能力之后真正下发给引擎的配置。
func (r *Resources) adopt(s *LiveSession, prepared *Prepared, config *engine.ResourceConfig, snapshot *engine.ResourceSnapshot) {
	blocking := false
	for _, issue := range prepared.Resolved.Issues {
		if b, _ := issue["blocking"].(bool); b {
			blocking = true
		}
	}
	if prepared.Resolution != "" && !blocking {
		r.mu.Lock()
		r.resolvedFor[s] = &resolvedEntry{key: prepared.Resolution, resolved: prepared.Resolved}
		r.mu.Unlock()
	}
	s.resourceExpert = prepared.Expert
	s.connectors = prepared.Resolved.Connectors
	s.connectorIssues = prepared.Resolved.Issues
	s.hasConnectors = true
	r.sent(s, config)
	r.instanceSeq++
	s.resourceInstance = r.instanceSeq
	if snapshot != nil {
		r.accept(s, snapshot)
	}
}

func (r *Resources) release(id string) { r.library().Release(id) }

// ---------- 激活 ----------
