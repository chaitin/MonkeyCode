// [INPUT]: 依赖技能目录、包准备状态与会话资源。
// [OUTPUT]: 解析显式技能命令并等待指定版本准备完成。
// [POS]: 输入准备的技能依赖边界。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
package session

import (
	"context"
	"errors"
	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"regexp"
	"slices"
	"strings"
	"time"
)

// ---------- 显式技能调用 ----------

// skillCommandPattern 认消息开头的 "/名字"（与 TS 内核一致）：名字里不含空白、斜杠与反斜杠
var skillCommandPattern = regexp.MustCompile(`^\s*/([^\s/\\]+)(?:\s|$)`)

// requestedSkill 是用户点名要用的技能：专家固定的技能只记名字与专家版本，别的记启用的资源 id 与版本
type requestedSkill struct {
	name    string
	ids     []string
	version string
}

func (r *requestedSkill) same(other *requestedSkill) bool {
	return other != nil && r.name == other.name && r.version == other.version && slices.Equal(r.ids, other.ids)
}

// requestedSkill 解析消息开头的显式技能调用。没点名（或名字不是任何技能）返回 nil，消息照常发；
// 点名了就按会话的启用偏好在专家固定技能、本机资源库与服务端目录里找：不可直接使用、没启用或暂不可用、
// 同名的启用了多个，都报错——用户点名要的技能不能悄悄当普通消息送给引擎。
func (m *Manager) requestedSkill(s *LiveSession, text string) (*requestedSkill, error) {
	match := skillCommandPattern.FindStringSubmatch(text)
	if match == nil {
		return nil, nil
	}
	name := strings.ToLower(match[1])
	m.mu.Lock()
	expert := s.resourceExpert
	expertID := s.stored.ExpertID
	preferences := m.resources.preferences(s)
	m.mu.Unlock()
	if expert == nil && expertID != "" {
		// 从磁盘恢复、还没激活的会话（关闭后再发消息）还没装上专家：按会话记着的专家去资源库取，和激活时一样，
		// 不然专家固定的技能会被当成普通可选技能，按"未启用"误拒。专家现在用不了就不在这里下结论，交给激活报出原因
		compiled, err := m.deps.Library.Expert(expertID)
		if err != nil || compiled == nil {
			return nil, nil
		}
		expert = compiled
	}
	if expert != nil {
		for _, skill := range expert.Skills {
			if strings.ToLower(skill.Name) != name {
				continue
			}
			if skill.Invokable != nil && !*skill.Invokable {
				return nil, errors.New("此技能不能直接使用：" + skill.Name)
			}
			return &requestedSkill{name: skill.Name, version: expert.Version}, nil
		}
	}
	type candidate struct {
		id, command, version string
		usable               bool
	}
	var candidates []candidate
	known := map[string]bool{}
	for _, skill := range m.deps.Library.Snapshot().Skills {
		known[skill.ID] = true
		command := skill.Name
		if skill.CommandName != "" {
			command = skill.CommandName
		}
		candidates = append(candidates, candidate{id: skill.ID, command: command, version: skill.Version, usable: skill.Error == "" && (skill.Invokable == nil || *skill.Invokable)})
	}
	if m.deps.Resources != nil {
		for _, skill := range m.deps.Resources.ServerSkills() {
			id := "skill/server/" + skill.ID
			if known[id] {
				continue
			}
			command := skill.Name
			if skill.CommandName != nil {
				command = *skill.CommandName
			}
			candidates = append(candidates, candidate{id: id, command: command, version: skill.Version, usable: skill.Invokable == nil || *skill.Invokable})
		}
	}
	matched := false
	var selected []candidate
	for _, item := range candidates {
		if strings.ToLower(item.command) != name {
			continue
		}
		matched = true
		if preferences.Enabled[item.id] && item.usable {
			selected = append(selected, item)
		}
	}
	if !matched {
		return nil, nil
	}
	if len(selected) == 0 {
		return nil, errors.New("技能未启用或暂不可用：" + match[1])
	}
	if len(selected) > 1 {
		return nil, errors.New("有多个同名技能，请只启用其中一个：" + match[1])
	}
	return &requestedSkill{name: selected[0].command, ids: []string{selected[0].id}, version: selected[0].version}, nil
}

// markPreparing 把提交标成准备中并广播队列：等技能就绪可能要几秒，界面要显示"准备中"而不是已发出
func (m *Manager) markPreparing(s *LiveSession, sub *submission) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if sub.preparing || s.submission != sub {
		return
	}
	sub.preparing = true
	m.notifyQueue(s)
}

// waitForRequestedSkill 等点名的技能真的能用：资源准备是异步的，显式的 "/技能" 不能在技能还没就绪时当普通文字漏过去。
// 以引擎的 skill/list 与资源快照为准；期间技能的选择或版本变了就报错让用户重选；最多等 20 秒。
func (m *Manager) waitForRequestedSkill(ctx context.Context, s *LiveSession, text string, version string) error {
	deadline := time.Now().Add(20 * time.Second)
	for {
		if ctx.Err() != nil {
			return context.Cause(ctx)
		}
		skill, err := m.requestedSkill(s, text)
		if err != nil {
			return err
		}
		if skill == nil {
			return errors.New("技能已变化，请重新选择")
		}
		if version == "" {
			version = skill.version
		}
		if version != skill.version {
			return errors.New("技能已变化，请重新选择")
		}
		available, err := m.deps.Engine.ListSkills(ctx, s.stored.ID)
		if err != nil {
			return err
		}
		current, err := m.requestedSkill(s, text)
		if err != nil {
			return err
		}
		if !skill.same(current) {
			return errors.New("技能已变化，请重新选择")
		}
		snapshot, err := m.deps.Engine.ListResources(ctx, s.stored.ID)
		if err != nil {
			return err
		}
		versions := map[string]string{}
		for _, compiled := range m.deps.Library.Snapshot().Skills {
			versions[compiled.ID] = compiled.Version
		}
		var records []engine.ResourceItem
		for _, item := range snapshot.Items {
			if item.Kind == "skill" && (slices.Contains(skill.ids, item.ID) || (item.Source == "active_expert" && item.Name == skill.name)) {
				records = append(records, item)
			}
		}
		ready := false
		if len(skill.ids) > 0 {
			ready = true
			for _, id := range skill.ids {
				found := false
				for _, item := range records {
					if item.ID == id && item.Enabled && item.Available && item.Version == versions[id] {
						found = true
					}
				}
				if !found {
					ready = false
				}
			}
		} else {
			for _, item := range records {
				if item.Source == "active_expert" && item.Enabled && item.Available && item.Name == skill.name {
					ready = true
				}
			}
		}
		m.mu.Lock()
		var revision int64
		if s.stored.ResourceRevision != nil {
			revision = *s.stored.ResourceRevision
		}
		m.mu.Unlock()
		listed := false
		for _, item := range available {
			if strings.EqualFold(item.Name, skill.name) {
				listed = true
			}
		}
		if ready && snapshot.Revision >= revision && listed {
			return nil
		}
		if len(records) > 0 {
			stuck := true
			for _, item := range records {
				if item.Status != "failed" && item.Status != "disabled" && item.Reason != "workflow_internal" {
					stuck = false
				}
			}
			if stuck {
				return errors.New("技能暂不可用：" + skill.name)
			}
		}
		if !time.Now().Before(deadline) {
			return errors.New("技能仍在准备，请稍后重试：" + skill.name)
		}
		select {
		case <-time.After(30 * time.Millisecond):
		case <-ctx.Done():
			return context.Cause(ctx)
		}
	}
}
