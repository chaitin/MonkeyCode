// [INPUT]: 依赖会话资源偏好、目录核验和异步技能准备任务。
// [OUTPUT]: 校验知识库权限并撤销旧范围；保存选择、调度技能准备并移除已失效技能；专家切换未决时拒绝交叉写入，明确切换的凭证记成新会话默认。
// [POS]: 用户选择与目录变化的写入边界，持久补丁统一递增配置版本。
// 会话准备遇到不可用的专家时保留原因码，供客户端提示重新选择角色。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"context"
	"errors"
	"fmt"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
	resourcesync "github.com/chaitin/MonkeyAI/runtime/internal/sync"
	"github.com/google/uuid"
	"maps"
	"slices"
	"strings"
	"time"
)

// change：会话内改资源选择，保存选择、热更新、返回最新状态。调用时不持锁。
func (r *Resources) change(ctx context.Context, s *LiveSession, change store.PreferenceChange, expectedRevision *uint64) (map[string]any, error) {
	if change.Kind == "knowledge_selection" && len(change.IDs) > 0 {
		if r.deps.knowledge == nil {
			return nil, errors.New("当前运行时不支持会话知识库选择")
		}
		if err := r.deps.knowledge.Validate(ctx, change.IDs); err != nil {
			return nil, err
		}
		if r.deps.resources != nil && !r.deps.resources.Ready("connectors") {
			r.deps.resources.Refresh(ctx, "connectors")
		}
		if err := r.library().validateKnowledgeService(); err != nil {
			return nil, err
		}
	}
	skillChange := change.Kind == "skill_selection" || (change.Kind == "resource" && strings.HasPrefix(change.ID, "skill/"))
	if skillChange && r.deps.resources != nil && !r.deps.resources.Ready("skills") {
		r.deps.resources.Refresh(ctx, "skills")
	}
	r.deps.lock()
	if err := ctx.Err(); err != nil {
		r.deps.unlock()
		return nil, err
	}
	if s.expertSwitching || s.stored.PendingExpertSwitch != nil {
		r.deps.unlock()
		return nil, invalidParams("expert_switch_in_progress")
	}
	if err := checkConfigurationRevision(s, expectedRevision); err != nil {
		r.deps.unlock()
		return nil, err
	}
	preferences, err := store.ChangeResourcePreferences(r.preferences(s), change)
	if err == nil && change.Kind == "knowledge_selection" && len(preferences.RequiredKnowledgeIDs) > 0 {
		oldUser := preferences.UserKnowledgeIDs
		preferences.UserKnowledgeIDs = nil
		for _, id := range preferences.RequiredKnowledgeIDs {
			if !slices.Contains(preferences.KnowledgeBaseIDs, id) {
				r.deps.unlock()
				return nil, errors.New("不能取消专家绑定的知识库")
			}
		}
		for _, id := range preferences.KnowledgeBaseIDs {
			if !slices.Contains(preferences.RequiredKnowledgeIDs, id) || slices.Contains(oldUser, id) {
				preferences.UserKnowledgeIDs = append(preferences.UserKnowledgeIDs, id)
			}
		}
	}
	if err != nil {
		r.deps.unlock()
		return nil, err
	}
	if err := r.library().ValidateChange(change, s.resourceExpert); err != nil {
		r.deps.unlock()
		return nil, err
	}
	patch := store.StatePatch{"resourcePreferences": preferences, "resourcePreferencesRevision": preferencesRevision(s) + 1, "skillSelectionVersion": 2}
	// 显式开启或选凭证会把这个连接器变成用户选择；其他资源修改不改变归属。
	var chosenKey string
	switch change.Kind {
	case "resource":
		chosenKey = change.ID
	case "connector_credential":
		chosenKey = store.ConnectorEnabledKey(change.ConnectorID)
	}
	if _, inherited := s.stored.TaskConnectorOverrides[chosenKey]; inherited {
		remaining := maps.Clone(s.stored.TaskConnectorOverrides)
		delete(remaining, chosenKey)
		patch["taskConnectorOverrides"] = remaining
	}
	if change.Kind == "skill_selection" {
		patch["skillSelectionNeedsReview"] = false
	}
	if err := r.deps.writeState(s, patch); err != nil {
		r.deps.unlock()
		return nil, err
	}
	s.connectorError = ""
	if change.Kind == "knowledge_selection" && r.deps.knowledge != nil {
		r.deps.knowledge.Forget(s.stored.ID)
	}
	if skillChange {
		r.mu.Lock()
		if task := r.skillTasks[s.stored.ID]; task != nil {
			task.cancel(errors.New("skill selection changed"))
		}
		r.mu.Unlock()
		r.deps.unlock()
		go func() {
			if err := r.prepareSkills(context.Background(), s); err == nil {
				r.queue(context.Background(), s)
			} else {
				r.deps.lock()
				r.notify(s)
				r.deps.unlock()
			}
		}()
		if change.Kind == "resource" && change.Enabled != nil && !*change.Enabled {
			r.queue(ctx, s)
		}
		r.deps.lock()
		r.notify(s)
		defer r.deps.unlock()
		return r.state(s), nil
	}
	r.notify(s)
	r.deps.unlock()
	if change.Kind == "connector_credential" {
		r.rememberBindings(map[string]string{change.ConnectorID: change.CredentialID}, false)
	}
	r.queue(ctx, s)
	r.deps.lock()
	defer r.deps.unlock()
	return r.state(s), nil
}

// preparationExpert：活动会话保留专家快照；恢复时按当前目录版本匹配专家及依赖索引（锁内）。
func (r *Resources) preparationExpert(s *LiveSession) string {
	if isActive(s) && s.resourceExpert != nil {
		return ""
	}
	return s.stored.ExpertID
}

// needsPreparation：已准备且已发布到资源目录的同一版本，不必为下一条消息重新排队（锁内）。
func (r *Resources) needsPreparation(s *LiveSession) bool {
	r.mu.Lock()
	_, preparing := r.skillTasks[s.stored.ID]
	r.mu.Unlock()
	if preparing {
		return true
	}
	source := r.deps.resources
	if source == nil {
		return false
	}
	preferences := r.preferences(s)
	selected := map[string]bool{}
	for id, enabled := range preferences.Enabled {
		if enabled {
			selected[id] = true
		}
	}
	snapshot := r.library().Snapshot()
	if expertID := r.preparationExpert(s); expertID != "" {
		var expert *CompiledExpert
		for i := range snapshot.Experts {
			if snapshot.Experts[i].ID == expertID {
				expert = &snapshot.Experts[i]
			}
		}
		if expert == nil || !expert.Enabled || expert.Error != "" {
			return true
		}
		if expert.Server {
			if !source.ExpertPrepared(expertID) {
				return true
			}
		} else {
			for _, id := range expert.Definition.SkillIDs {
				selected[id] = true
			}
		}
	}
	prepared := map[string]*CompiledSkill{}
	for i := range snapshot.Skills {
		prepared[snapshot.Skills[i].ID] = &snapshot.Skills[i]
	}
	for id := range selected {
		if !hasRemoteSkill(id) {
			continue
		}
		skill := prepared[id]
		if skill == nil || !skill.Enabled || skill.Error != "" {
			return true
		}
		if !source.SkillPrepared(strings.TrimPrefix(id, "skill/server/"), &resourcesync.PreparedPackage{Path: skill.Path, Version: skill.Version}) {
			return true
		}
	}
	return false
}

// prepareSkills：消息只等它自己的明确选择，浏览从不调用。调用时不持锁。
func (r *Resources) prepareSkills(ctx context.Context, s *LiveSession) error {
	if ctx.Err() != nil {
		return context.Cause(ctx)
	}
	r.deps.lock()
	r.preferences(s)
	if s.stored.SkillSelectionNeedsReview != nil && *s.stored.SkillSelectionNeedsReview {
		r.deps.unlock()
		return errors.New("旧会话未记录技能选择，请在技能菜单确认本次使用的技能")
	}
	if !r.needsPreparation(s) {
		s.skillPreparationError = ""
		r.deps.unlock()
		return nil
	}
	version := preferencesRevision(s)
	s.skillPreparationError = ""
	r.deps.unlock()
	r.mu.Lock()
	pending := r.skillTasks[s.stored.ID]
	if pending == nil || pending.version != version || pending.isCancelled() {
		if pending != nil {
			pending.cancel(errors.New("superseded"))
		}
		taskCtx, cancel := context.WithCancelCause(context.Background())
		task := &skillTask{version: version, ctx: taskCtx, cancel: cancel, done: make(chan struct{})}
		r.skillTasks[s.stored.ID] = task
		pending = task
		r.mu.Unlock()
		go r.runSkillTask(taskCtx, s, task)
	} else {
		r.mu.Unlock()
	}
	select {
	case <-pending.done:
		return pending.err
	case <-ctx.Done():
		pending.cancel(context.Cause(ctx))
		return context.Cause(ctx)
	}
}

// isCancelled：任务被取消（可能还没收尾）或已结束，都不再复用。
func (t *skillTask) isCancelled() bool {
	select {
	case <-t.done:
		return true
	default:
		return t.ctx.Err() != nil
	}
}

// runSkillTask 跑一次技能准备：老会话可能留着很多技能，它们自己的下载进度续期空闲预算，另有总截止时间。
func (r *Resources) runSkillTask(ctx context.Context, s *LiveSession, task *skillTask) {
	timeout := errors.New("会话资源准备超时，请重试或在技能菜单检查本次选择")
	expire := func() { task.cancel(timeout) }
	idle := time.AfterFunc(preparationIdle, expire)
	deadline := time.AfterFunc(5*time.Minute, expire)
	progress := func() {
		if ctx.Err() == nil {
			idle.Reset(preparationIdle)
		}
	}
	defer func() {
		idle.Stop()
		deadline.Stop()
	}()
	// 选择里有目录已确认删除的技能时先移出，版本随之前进；目录没同步成功则保留选择
	prune := func(verify bool) {
		if r.removeMissingSkills(ctx, s, verify) {
			r.deps.lock()
			r.mu.Lock()
			task.version = preferencesRevision(s)
			r.mu.Unlock()
			r.deps.unlock()
		}
	}
	run := func() (bool, error) {
		prune(true)
		r.deps.lock()
		preferences := r.preferences(s)
		expertID := r.preparationExpert(s)
		r.deps.unlock()
		changed, err := r.prepareSelected(ctx, preferences, expertID, progress)
		if err == nil {
			return changed, nil
		}
		// 下载时才发现被删（目录已在 EnsureSkill 里重新同步）：移出后再准备一次
		var failure *skillPreparationFailure
		if !errors.As(err, &failure) || !failure.removed {
			return false, err
		}
		r.deps.log(fmt.Sprintf("session %s: skill preparation failed (%s): %v", s.stored.ID, failure.resourceID, failure.cause))
		before := task.version
		prune(false)
		if task.version == before {
			return false, err
		}
		r.deps.lock()
		preferences = r.preferences(s)
		expertID = r.preparationExpert(s)
		r.deps.unlock()
		return r.prepareSelected(ctx, preferences, expertID, progress)
	}
	changed, err := run()
	if err == nil && ctx.Err() != nil {
		err = context.Cause(ctx)
	}
	if err == nil {
		r.deps.lock()
		current := r.deps.current(s) && !r.deps.closing()
		r.deps.unlock()
		if current && changed {
			r.RefreshCatalogs()
			r.deps.broadcast("_monkeyai/config/changed", map[string]any{})
		}
	} else {
		r.deps.lock()
		if (ctx.Err() == nil || errors.Is(err, timeout)) && r.deps.current(s) && task.version == preferencesRevision(s) {
			var failure *skillPreparationFailure
			isSkill := errors.As(err, &failure)
			detail := err.Error()
			if isSkill {
				detail = failure.cause.Error()
				r.deps.log(fmt.Sprintf("session %s: resource preparation failed (%s): %s", s.stored.ID, failure.resourceID, detail))
			} else {
				r.deps.log(fmt.Sprintf("session %s: resource preparation failed: %s", s.stored.ID, detail))
			}
			switch {
			case errors.Is(err, timeout):
				s.skillPreparationError = timeout.Error()
			case isSkill:
				s.skillPreparationError = failure.Error()
			case errors.Is(err, resourcesync.ErrExpertUnavailable):
				s.skillPreparationError = resourcesync.ErrExpertUnavailable.Error()
			case err.Error() == "skills_directory_unavailable":
				s.skillPreparationError = "技能列表暂时无法加载，请检查网络连接后重试"
			default:
				s.skillPreparationError = "对话资源暂时无法加载，请重试"
			}
			err = errors.New(s.skillPreparationError)
		}
		r.deps.unlock()
		task.cancel(err)
	}
	task.err = err
	r.mu.Lock()
	if r.skillTasks[s.stored.ID] == task {
		delete(r.skillTasks, s.stored.ID)
	}
	r.mu.Unlock()
	close(task.done)
	r.deps.lock()
	r.notify(s)
	r.deps.unlock()
}

// removeMissingSkills 把目录已确认不再列出的服务端技能移出会话选择。只剩一个 ID 的选择无法让用户自己识别和取消，
// 所以自动清除；但只认同步成功的目录：verify 时先重新拉一次，拉取失败（网络或服务端问题）就保留选择。
func (r *Resources) removeMissingSkills(ctx context.Context, s *LiveSession, verify bool) bool {
	source := r.deps.resources
	if source == nil {
		return false
	}
	missing := func() []string {
		r.deps.lock()
		defer r.deps.unlock()
		var out []string
		if s.stored.ResourcePreferences == nil {
			return out
		}
		for _, id := range sortedKeys(s.stored.ResourcePreferences.Enabled) {
			if hasRemoteSkill(id) && !source.SkillListed(strings.TrimPrefix(id, "skill/server/")) {
				out = append(out, id)
			}
		}
		return out
	}
	if len(missing()) == 0 {
		return false
	}
	if verify {
		source.Refresh(ctx, "skills")
		if ctx.Err() != nil {
			return false
		}
	}
	removed := missing()
	r.deps.lock()
	defer r.deps.unlock()
	if !source.SkillsConfirmed() || len(removed) == 0 || !r.deps.current(s) || r.deps.closing() {
		return false
	}
	preferences := r.preferences(s)
	next := preferences.Clone()
	for _, id := range removed {
		delete(next.Enabled, id)
	}
	r.deps.writeState(s, store.StatePatch{"resourcePreferences": next, "resourcePreferencesRevision": preferencesRevision(s) + 1})
	r.deps.log(fmt.Sprintf("session %s: removed skills no longer in the directory: %s", s.stored.ID, strings.Join(removed, ", ")))
	// 只有启用中的选择会影响对话，值得告诉用户；关着的残留静默清理
	noticed := []map[string]any{}
	for _, id := range removed {
		if preferences.Enabled[id] {
			var name any
			if found := source.SkillName(strings.TrimPrefix(id, "skill/server/")); found != "" {
				name = found
			}
			noticed = append(noticed, map[string]any{"id": id, "name": name})
		}
	}
	if len(noticed) > 0 {
		s.removedSkills = map[string]any{"notice": uuid.NewString(), "at": time.Now().UnixMilli(), "skills": noticed}
	}
	return true
}

// invalidParams 是带原因码的参数错误（由管理器转成 JSON-RPC 错误）。
type invalidParams string

func (e invalidParams) Error() string { return string(e) }

var _ = time.Now
