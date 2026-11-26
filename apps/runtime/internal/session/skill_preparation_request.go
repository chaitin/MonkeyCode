// [INPUT]: 引擎提供的会话身份与技能目录 ID。
// [OUTPUT]: 复用斜杠菜单的会话选择和包准备，返回实际命令名。
// [POS]: 不在引擎的读取循环中等待热更新回执。
package session

import (
	"context"
	"errors"
	"slices"
	"time"

	"github.com/chaitin/MonkeyAI/runtime/internal/engine"
	"github.com/chaitin/MonkeyAI/runtime/internal/store"
)

func (m *Manager) onPrepareSkill(r engine.SkillPrepareRequest) {
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 75*time.Second)
		defer cancel()
		command, err := m.prepareCatalogSkill(ctx, r)
		reply, release := context.WithTimeout(context.Background(), 5*time.Second)
		defer release()
		if e := m.deps.Engine.RespondSkillPreparation(reply, r, command, err); e != nil {
			m.log("技能准备回执：" + e.Error())
		}
	}()
}

func (m *Manager) prepareCatalogSkill(ctx context.Context, r engine.SkillPrepareRequest) (string, error) {
	m.mu.Lock()
	s := m.sessions[r.SessionID]
	if s == nil || !isActive(s) || s.expertSwitching {
		m.mu.Unlock()
		return "", errors.New("会话已变化，无法准备技能")
	}
	revision := s.stored.ConfigurationRevision
	expert := s.resourceExpert
	m.mu.Unlock()
	lib := m.deps.Library
	lib.mu.Lock()
	candidates := lib.skillCandidatesLocked(expert)
	lib.mu.Unlock()
	if !slices.ContainsFunc(candidates, func(c engine.SkillCandidate) bool { return c.ID == r.SkillID }) {
		return "", errors.New("当前账号或会话不再提供这个技能")
	}
	yes := true
	_, err := m.resources.change(ctx, s, store.PreferenceChange{Kind: "resource", ID: r.SkillID, Enabled: &yes}, &revision)
	if err != nil {
		return "", err
	}
	if err = m.resources.prepareSkills(ctx, s); err != nil {
		return "", err
	}
	m.resources.queue(ctx, s)
	for _, sk := range lib.Snapshot().Skills {
		if sk.ID != r.SkillID {
			continue
		}
		if sk.Error != "" || sk.Invokable != nil && !*sk.Invokable {
			return "", errors.New("技能包不能直接调用")
		}
		name := sk.CommandName
		if name == "" {
			name = sk.Name
		}
		cmd := "/" + name
		selected, err := m.requestedSkill(s, cmd)
		if err != nil {
			return "", err
		}
		if selected == nil || len(selected.ids) != 1 || selected.ids[0] != sk.ID {
			return "", errors.New("技能名称冲突或选择已变化")
		}
		if err = m.waitForRequestedSkill(ctx, s, cmd, sk.Version); err != nil {
			return "", err
		}
		return name, nil
	}
	return "", errors.New("未取得所请求的技能包")
}
