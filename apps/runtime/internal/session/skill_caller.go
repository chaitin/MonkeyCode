package session

import "github.com/chaitin/MonkeyAI/runtime/internal/access"

// SkillCaller 不借用观察者身份，也不把无人值守或子会话升级为账号管理者。
func (m *Manager) SkillCaller(id string) (owner Client, cwd, mode string, done <-chan struct{}) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.skillCallerLocked(id)
}

func (m *Manager) skillCallerLocked(id string) (owner Client, cwd, mode string, done <-chan struct{}) {
	s := m.sessions[id]
	if s == nil || s.turn == nil || s.turn.unattended || s.stored.Parent != nil || s.phase != PhaseRunning || s.cancelling != nil {
		return
	}
	c := s.turn.skillOwner
	if c == nil || access.FromContext(c.Context()) != nil || !m.deps.Clients.IsPage(c) || !m.deps.Clients.Alive(c) {
		return
	}
	return c, s.stored.Cwd, s.stored.Mode, s.turn.done
}
